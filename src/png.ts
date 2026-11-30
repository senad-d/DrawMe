import { isUtf8 } from "node:buffer";
import { readFile, writeFile } from "node:fs/promises";
import { crc32, inflateSync, type Inflate } from "node:zlib";
import { DEFAULT_XML_BYTES } from "./diagram-files";
import { MAX_FINAL_RASTER_PIXELS } from "./export-plan";

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const IEND = Buffer.from([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
// Draw.io's zTXt payload URI-encodes the UTF-8 source (at most three bytes per input byte).
const MAX_TEXT_BYTES = 3 * DEFAULT_XML_BYTES;

const COLOR_TYPES = new Map([
  [0, { channels: 1, depths: [1, 2, 4, 8, 16] }], // grayscale
  [2, { channels: 3, depths: [8, 16] }],          // RGB
  [3, { channels: 1, depths: [1, 2, 4, 8] }],     // palette index
  [4, { channels: 2, depths: [8, 16] }],          // grayscale + alpha
  [6, { channels: 4, depths: [8, 16] }],          // RGBA
]);

// Pass layout: starting x/y and x/y stride. Each pass has its own row filters.
const ADAM7 = [
  [0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2],
];

function badPng(): Error {
  return new Error("draw.io output is not a complete PNG");
}

function readChunk(data: Buffer, offset: number) {
  const size = data.readUInt32BE(offset);
  const crcOffset = offset + 8 + size;
  if (size > 0x7fff_ffff || crcOffset + 4 > data.length) throw badPng();
  const type = data.toString("latin1", offset + 4, offset + 8);
  if (!/^[A-Za-z]{2}[A-Z][A-Za-z]$/.test(type) || crc32(data.subarray(offset + 4, crcOffset)) !== data.readUInt32BE(crcOffset)) {
    throw badPng();
  }
  return { type, body: data.subarray(offset + 8, crcOffset), next: crcOffset + 4 };
}

function readHeader(data: Buffer) {
  if (data.length < 33 || !data.subarray(0, SIGNATURE.length).equals(SIGNATURE)) throw badPng();
  const { type, body, next } = readChunk(data, SIGNATURE.length);
  if (type !== "IHDR" || body.length !== 13) throw badPng();
  const width = body.readUInt32BE(0);
  const height = body.readUInt32BE(4);
  const [depth, color, compression, filter, interlace] = body.subarray(8);
  const mode = COLOR_TYPES.get(color);
  if (!width || !height || width > 0x7fff_ffff || height > 0x7fff_ffff || !mode?.depths.includes(depth)
    || compression !== 0 || filter !== 0 || interlace > 1) throw badPng();
  if (width * height > MAX_FINAL_RASTER_PIXELS) {
    throw new Error(`draw.io output exceeds the ${MAX_FINAL_RASTER_PIXELS}-pixel PNG limit`);
  }
  return { width, height, depth, color, bitsPerPixel: depth * mode.channels, interlace, next };
}

type Header = ReturnType<typeof readHeader>;

function inflateBounded(input: Buffer, maxBytes: number): Buffer {
  // info=true returns the zlib engine as well as output, but the Node type declares Buffer only.
  let output: { buffer: Buffer; engine: Inflate };
  try {
    output = inflateSync(input, { info: true, maxOutputLength: Math.max(1, maxBytes) }) as unknown as typeof output;
  } catch {
    throw badPng();
  }
  if (output.engine.bytesWritten !== input.length || output.buffer.length > maxBytes) throw badPng();
  return output.buffer;
}

function paeth(left: number, above: number, diagonal: number): number {
  const guess = left + above - diagonal;
  const a = Math.abs(guess - left);
  const b = Math.abs(guess - above);
  const c = Math.abs(guess - diagonal);
  return a <= b && a <= c ? left : b <= c ? above : diagonal;
}

/** Indexed rows with fewer than 2^depth entries can contain invalid samples after unfiltering. */
function checkIndices(pixels: Buffer, start: number, previous: number | undefined, width: number, depth: number, filter: number, entries: number): void {
  const mask = (1 << depth) - 1;
  const bytes = Math.ceil(width * depth / 8);
  for (let i = 0; i < bytes && filter !== 0; i++) {
    const left = i === 0 ? 0 : pixels[start + i - 1];
    const above = previous === undefined ? 0 : pixels[previous + i];
    const diagonal = previous === undefined || i === 0 ? 0 : pixels[previous + i - 1];
    const bias = filter === 1 ? left : filter === 2 ? above : filter === 3 ? (left + above) >> 1 : paeth(left, above, diagonal);
    pixels[start + i] = (pixels[start + i] + bias) & 0xff;
  }
  for (let bit = 0; bit < width * depth; bit += depth) {
    const sample = (pixels[start + (bit >> 3)] >> (8 - depth - (bit & 7))) & mask;
    if (sample >= entries) throw badPng();
  }
}

function checkScanlines(header: Header, idat: Buffer[], paletteEntries: number): void {
  const passes = (header.interlace ? ADAM7 : [[0, 0, 1, 1]]).flatMap(([x, y, dx, dy]) => {
    const width = Math.ceil((header.width - x) / dx);
    const height = Math.ceil((header.height - y) / dy);
    return width > 0 && height > 0 ? [{ width, height, rowBytes: Math.ceil(width * header.bitsPerPixel / 8) }] : [];
  });
  const expected = passes.reduce((bytes, pass) => bytes + (1 + pass.rowBytes) * pass.height, 0);
  const pixels = inflateBounded(idat.length === 1 ? idat[0] : Buffer.concat(idat), expected);
  if (pixels.length !== expected) throw badPng();
  const checkPalette = header.color === 3 && paletteEntries < 2 ** header.depth;
  let offset = 0;
  for (const { width, height, rowBytes } of passes) {
    for (let row = 0; row < height; row++) {
      const filter = pixels[offset];
      if (filter > 4) throw badPng();
      if (checkPalette) checkIndices(pixels, offset + 1, row === 0 ? undefined : offset - rowBytes, width, header.depth, filter, paletteEntries);
      offset += 1 + rowBytes;
    }
  }
}

function checkTransparency(body: Buffer, header: Header, paletteEntries: number): void {
  if (header.color === 3) {
    if (!body.length || body.length > paletteEntries) throw badPng();
    return;
  }
  const length = header.color === 0 ? 2 : header.color === 2 ? 6 : 0;
  if (!length || body.length !== length) throw badPng();
  for (let offset = 0; offset < length; offset += 2) {
    if (body.readUInt16BE(offset) >= 2 ** header.depth) throw badPng();
  }
}

function internationalText(fields: Buffer, remaining: number): Buffer {
  const flag = fields[0];
  if (fields.length < 4 || (flag !== 0 && flag !== 1) || (flag === 1 && fields[1] !== 0)) throw badPng();
  const languageEnd = fields.indexOf(0, 2);
  if (languageEnd < 0 || !/^[A-Za-z0-9-]*$/.test(fields.toString("latin1", 2, languageEnd))) throw badPng();
  const translationEnd = fields.indexOf(0, languageEnd + 1);
  if (translationEnd < 0 || !isUtf8(fields.subarray(languageEnd + 1, translationEnd))) throw badPng();
  const text = fields.subarray(translationEnd + 1);
  const decoded = flag === 1 ? inflateBounded(text, remaining) : text;
  if (!isUtf8(decoded)) throw badPng();
  return decoded;
}

function readText(type: string, body: Buffer, remaining: number) {
  const end = body.subarray(0, 80).indexOf(0);
  if (end < 1) throw badPng();
  const key = body.toString("latin1", 0, end);
  if (key !== key.trim() || /[^\x20-\x7e\xa1-\xff]|\x20{2}/u.test(key)) throw badPng();
  const fields = body.subarray(end + 1);
  let text = fields;
  if (type === "zTXt") {
    if (fields[0] !== 0) throw badPng();
    text = inflateBounded(fields.subarray(1), remaining);
  } else if (type === "iTXt") {
    text = internationalText(fields, remaining);
  }
  if (text.length > remaining || text.includes(0)) throw badPng();
  // Both are draw.io's recognized editable-metadata keys. Text mentioning the
  // name elsewhere (e.g. in a comment or image bytes) is not editable metadata.
  return { editable: key === "mxGraphModel" || key === "mxfile", length: text.length };
}

interface PngInfo {
  width: number;
  height: number;
  editable: boolean;
}

function inspect(data: Buffer, allowMissingTail: boolean): PngInfo & { complete: boolean; end: number } {
  const header = readHeader(data);
  const idat: Buffer[] = [];
  let offset = header.next;
  let imageStarted = false;
  let imageEnded = false;
  let paletteEntries = 0;
  let transparency = false;
  let remainingText = MAX_TEXT_BYTES;
  let editable = false;
  while (offset + 12 <= data.length) {
    const { type, body, next } = readChunk(data, offset);
    if (type === "IEND") break;
    if (type !== "IDAT" && imageStarted) imageEnded = true;
    switch (type) {
      case "PLTE":
        if (imageStarted || transparency || paletteEntries || header.color === 0 || header.color === 4
          || !body.length || body.length % 3 || body.length > 256 * 3) throw badPng();
        paletteEntries = body.length / 3;
        if (header.color === 3 && paletteEntries > 2 ** header.depth) throw badPng();
        break;
      case "tRNS":
        if (imageStarted || transparency) throw badPng();
        checkTransparency(body, header, paletteEntries);
        transparency = true;
        break;
      case "IDAT":
        if (imageEnded || (header.color === 3 && !paletteEntries)) throw badPng();
        imageStarted = true;
        if (body.length) idat.push(body);
        break;
      case "tEXt":
      case "zTXt":
      case "iTXt": {
        const text = readText(type, body, remainingText);
        remainingText -= text.length;
        editable ||= text.editable;
        break;
      }
      default:
        // IHDR must not repeat, and an unknown critical chunk may change pixel decoding.
        if (type[0] === type[0].toUpperCase()) throw badPng();
    }
    offset = next;
  }
  const tail = data.subarray(offset);
  const complete = tail.equals(IEND);
  if (!complete && !(allowMissingTail && (tail.length === 0 || (tail.length === 4 && tail.readUInt32BE(0) === 0)))) throw badPng();
  if (!idat.length) throw badPng();
  checkScanlines(header, idat, paletteEntries);
  return { width: header.width, height: header.height, editable, complete, end: offset };
}

/** Verify the complete PNG, including its decoded scanlines and draw.io metadata. */
export function inspectPng(data: Buffer): PngInfo {
  const { width, height, editable } = inspect(data, false);
  return { width, height, editable };
}

/** Repair only the missing IEND tail of otherwise valid draw.io -e output. */
export function repairPngBuffer(data: Buffer, embedded = true): Buffer | null {
  const { complete, end } = inspect(data, embedded);
  if (complete) return null;
  // draw.io-desktop issue #8: sometimes only the four-byte IEND length remains.
  return Buffer.concat([data.subarray(0, end), IEND]);
}

/** Verify the PNG and return whether its truncated tail had to be repaired. */
export async function repairPng(path: string, embedded = true): Promise<boolean> {
  const fixed = repairPngBuffer(await readFile(path), embedded);
  if (!fixed) return false;
  await writeFile(path, fixed);
  return true;
}
