import { describe, it, expect } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { inspectPng, repairPng, repairPngBuffer } from "../src/png";
import { TINY_PNG } from "./fixtures";

const PNG = Buffer.from(TINY_PNG, "base64");
const signature = PNG.subarray(0, 8);
const iend = PNG.subarray(-12);
const diagram = '<mxfile><diagram><mxGraphModel><root/></mxGraphModel></diagram></mxfile>';

function chunk(type: string, data = Buffer.alloc(0)): Buffer {
  const bytes = Buffer.concat([Buffer.alloc(4), Buffer.from(type, "ascii"), data, Buffer.alloc(4)]);
  bytes.writeUInt32BE(data.length);
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
  return bytes;
}

function ihdr(width: number, height: number, depth = 8, color = 0, interlace = 0): Buffer {
  const data = Buffer.alloc(13);
  data.writeUInt32BE(width, 0);
  data.writeUInt32BE(height, 4);
  data[8] = depth;
  data[9] = color;
  data[12] = interlace;
  return chunk("IHDR", data);
}

function image(...chunks: Buffer[]): Buffer {
  return Buffer.concat([signature, ...chunks, iend]);
}

const withText = (...text: Buffer[]) => image(PNG.subarray(8, 33), ...text, PNG.subarray(33, -12));
const embedded = withText(chunk("zTXt", Buffer.concat([
  Buffer.from("mxGraphModel\0\0"), deflateSync(encodeURIComponent(diagram)),
])));

it("repairs a valid embedded PNG with the existing one-argument file API", async () => {
  const dir = await mkdtemp(join(tmpdir(), "drawme-repair-png-"));
  try {
    const path = join(dir, "embedded.png");
    await writeFile(path, embedded.subarray(0, -8));
    expect(await repairPng(path)).toBe(true);
    expect(await readFile(path)).toEqual(embedded);
    expect(await repairPng(path)).toBe(false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

describe("repairPngBuffer", () => {
  it("appends a full IEND chunk when it is entirely missing", () => {
    expect(repairPngBuffer(embedded.subarray(0, -12))).toEqual(embedded);
  });

  it("replaces a bare trailing length field with a full IEND chunk (the draw.io -e case)", () => {
    expect(repairPngBuffer(embedded.subarray(0, -8))).toEqual(embedded);
  });

  it("is a no-op when the file already ends with a valid IEND chunk", () => {
    expect(repairPngBuffer(PNG)).toBeNull();
  });

  it("does not repair a truncated unembedded PNG", () => {
    expect(() => repairPngBuffer(PNG.subarray(0, -8), false)).toThrow("not a complete PNG");
  });

  const validIDAT = deflateSync(Buffer.from([0, 42]));

  it.each([
    ["a broken zlib stream", Buffer.from([1, 2, 3])],
    ["missing pixel samples", deflateSync(Buffer.from([0]))],
    ["excess inflated data", deflateSync(Buffer.alloc(1024 * 1024))],
    ["an invalid scanline filter", deflateSync(Buffer.from([5, 42]))],
    ["garbage after the zlib stream", Buffer.concat([validIDAT, Buffer.from([0, 1])])],
  ])("rejects %s with or without a complete tail, even when chunk CRCs match", (_name, compressed) => {
    const png = image(ihdr(1, 1), chunk("IDAT", compressed));
    for (const candidate of [png, png.subarray(0, -12), png.subarray(0, -8)]) {
      expect(() => repairPngBuffer(candidate)).toThrow("not a complete PNG");
    }
  });

  it("rejects invalid checksums before acceptance or repair", () => {
    const crcBroken = Buffer.from(PNG);
    crcBroken[crcBroken.length - 13] ^= 1;
    for (const candidate of [crcBroken, crcBroken.subarray(0, -12), crcBroken.subarray(0, -8)]) {
      expect(() => repairPngBuffer(candidate)).toThrow("not a complete PNG");
    }
  });

  it("rejects malformed or trailing IEND bytes instead of rewriting them", () => {
    const badEnd = Buffer.from(PNG);
    badEnd[badEnd.length - 1] ^= 1;
    for (const candidate of [badEnd, PNG.subarray(0, -5), Buffer.concat([PNG, iend])]) {
      expect(() => repairPngBuffer(candidate)).toThrow("not a complete PNG");
    }
  });

  it("does not treat empty or wrong-format file bytes as repairable", () => {
    for (const candidate of [Buffer.alloc(0), Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')]) {
      expect(() => repairPngBuffer(candidate)).toThrow("not a complete PNG");
    }
  });
});

describe("inspectPng", () => {
  it("reports an actual long-side-over-review PNG with legal total area", () => {
    const tall = image(ihdr(1000, 3000), chunk("IDAT", deflateSync(Buffer.alloc(1001 * 3000))));
    expect(inspectPng(tall)).toEqual({ width: 1000, height: 3000, editable: false });
  });

  it("rejects over-area raster headers and incomplete tails", () => {
    const oversized = image(ihdr(2001, 3000), chunk("IDAT", deflateSync(Buffer.alloc(1))));
    expect(() => inspectPng(oversized)).toThrow(/pixel.*limit|pixel.*budget/i);
    expect(() => inspectPng(embedded.subarray(0, -8))).toThrow("not a complete PNG");
  });

  it("identifies editable metadata in all three PNG text encodings", () => {
    const utf8 = Buffer.from(diagram.replace("<diagram>", '<diagram name="Crème ☕">'));
    for (const png of [
      embedded,
      withText(chunk("tEXt", Buffer.from(`mxfile\0${diagram}`))),
      withText(chunk("iTXt", Buffer.concat([Buffer.from("mxGraphModel\0\0\0en\0Draw.io\0"), utf8]))),
      withText(chunk("iTXt", Buffer.concat([Buffer.from("mxGraphModel\0\x01\0\0\0"), deflateSync(utf8)]))),
    ]) {
      expect(inspectPng(png)).toEqual({ width: 1, height: 1, editable: true });
    }
    expect(inspectPng(withText(chunk("tEXt", Buffer.from("Comment\0a mention of mxGraphModel is not editable"))))).toEqual({
      width: 1, height: 1, editable: false,
    });
  });

  it("rejects invalid compressed text instead of treating its name alone as an editable receipt", () => {
    const invalid = withText(chunk("zTXt", Buffer.from("mxGraphModel\0\0not deflate")));
    expect(() => inspectPng(invalid)).toThrow("not a complete PNG");
  });

  it("requires legal IHDR, palette and contiguous IDAT ordering", () => {
    const idat = chunk("IDAT", deflateSync(Buffer.from([0, 0])));
    const palette = chunk("PLTE", Buffer.alloc(6));
    for (const png of [
      image(idat, ihdr(1, 1)),
      image(ihdr(1, 1, 4, 6), idat), // RGBA cannot be four bits deep
      image(ihdr(1, 1, 2, 3), idat), // indexed images need a palette
      image(ihdr(1, 1, 2, 3), idat, palette),
      image(ihdr(1, 1), idat, chunk("tEXt", Buffer.from("Comment\0ok")), idat),
    ]) {
      expect(() => inspectPng(png)).toThrow("not a complete PNG");
    }
  });

  it("accepts packed indexed, 16-bit RGBA and Adam7 scanline layouts, including split IDAT", () => {
    const indexed = image(ihdr(2, 1, 2, 3), chunk("PLTE", Buffer.alloc(6)), chunk("IDAT", deflateSync(Buffer.from([0, 0x40]))));
    const rgba16 = image(ihdr(1, 2, 16, 6), chunk("IDAT", deflateSync(Buffer.alloc(9 * 2))));
    // 3×3 Adam7 greyscale: passes 2 and 3 are empty; the others have one 1px row,
    // one 1px row, one 2px row, two 1px rows and one 3px row, each with a filter byte.
    const adam7 = deflateSync(Buffer.alloc(2 + 2 + 3 + 4 + 4));
    const interlaced = image(ihdr(3, 3, 8, 0, 1), chunk("IDAT", adam7.subarray(0, 3)), chunk("IDAT", adam7.subarray(3)));
    for (const [png, width, height] of [[indexed, 2, 1], [rgba16, 1, 2], [interlaced, 3, 3]] as const) {
      expect(inspectPng(png)).toEqual({ width, height, editable: false });
    }
  });

  it("requires indexed transparency to follow the palette and address only listed entries", () => {
    const header = ihdr(2, 1, 2, 3);
    const palette = chunk("PLTE", Buffer.alloc(6));
    const alpha = chunk("tRNS", Buffer.from([0, 255]));
    const pixels = chunk("IDAT", deflateSync(Buffer.from([0, 0x40])));
    expect(inspectPng(image(header, palette, alpha, pixels))).toEqual({ width: 2, height: 1, editable: false });
    expect(() => inspectPng(image(header, alpha, palette, pixels))).toThrow("not a complete PNG");
    expect(() => inspectPng(image(header, palette, chunk("tRNS", Buffer.alloc(3)), pixels))).toThrow("not a complete PNG");
  });

  it("checks palette indices after reversing row filters, not on raw compressed samples", () => {
    const palette = chunk("PLTE", Buffer.alloc(6));
    const header = ihdr(2, 2, 2, 3);
    const upFiltered = (second: number) => image(header, palette, chunk("IDAT", deflateSync(Buffer.from([0, 0x40, 2, second]))));
    // Up adds the previous row's 0x40: 0xc0 wraps to black, 0x40 becomes unlisted index 2.
    expect(inspectPng(upFiltered(0xc0))).toEqual({ width: 2, height: 2, editable: false });
    expect(() => inspectPng(upFiltered(0x40))).toThrow("not a complete PNG");
  });
});
