import { addAbortListener } from "node:events";
import { constants, type Stats } from "node:fs";
import { lstat, open, readlink, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, sep } from "node:path";
import { StringDecoder } from "node:string_decoder";

export const DEFAULT_XML_BYTES = 8 * 1024 * 1024;

export class DiagramLimitError extends Error {
  readonly reason = "bytes";

  constructor(maxBytes: number) {
    super(`diagram XML exceeds the ${maxBytes}-byte limit`);
    this.name = "DiagramLimitError";
  }
}

function appendPath(directory: string, name: string): string {
  const terminated = directory.endsWith(sep) || (sep === "\\" && directory.endsWith("/"));
  return `${directory}${terminated ? "" : sep}${name}`;
}

/** Anchor without normalizing: symlink/.. must be interpreted by the filesystem. */
export function sessionPath(cwd: string, operand: string): string {
  return isAbsolute(operand) ? operand : appendPath(cwd, operand);
}

/** Replace the filename without changing how its parent directory is reached. */
export function siblingPath(input: string, name: string): string {
  const parent = dirname(input);
  return parent === "." ? name : appendPath(parent, name);
}

function checkXmlFile(info: Stats, path: string, maxBytes: number): void {
  if (!info.isFile()) throw new Error(`diagram is not a regular file: ${path}`);
  if (info.size > maxBytes) throw new DiagramLimitError(maxBytes);
}

/** Check the path before opening it, then read at most maxBytes + 1 from the checked descriptor. */
export async function readDiagramXml(path: string, maxBytes = DEFAULT_XML_BYTES): Promise<string> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0 || maxBytes === Number.MAX_SAFE_INTEGER) {
    throw new RangeError("invalid diagram XML byte limit");
  }
  checkXmlFile(await stat(path), path, maxBytes);
  // Nonblocking open covers a FIFO swapped in between the path check and open.
  const handle = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  try {
    checkXmlFile(await handle.stat(), path, maxBytes);
    const buffer = Buffer.allocUnsafe(Math.min(64 * 1024, maxBytes + 1));
    const decoder = new StringDecoder("utf8");
    let xml = "";
    let total = 0;
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, maxBytes + 1 - total), null);
      if (bytesRead === 0) return xml + decoder.end();
      total += bytesRead;
      if (total > maxBytes) throw new DiagramLimitError(maxBytes);
      xml += decoder.write(buffer.subarray(0, bytesRead));
    }
  } finally {
    await handle.close();
  }
}

async function fileKeys(path: string): Promise<string[]> {
  const seen = new Set<string>();
  for (;;) {
    const parent = await realpath(dirname(path));
    const entry = join(parent, basename(path));
    // Use the physical directory entry even when it does not yet have an inode.
    const entryKey = `entry:${sep === "\\" ? entry.toLowerCase() : entry}`;
    let file;
    try {
      file = await lstat(entry, { bigint: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [entryKey];
      throw error;
    }
    if (!file.isSymbolicLink()) {
      return file.ino === 0n ? [entryKey] : [entryKey, `inode:${file.dev}:${file.ino}`];
    }
    // A dangling destination link still reserves its target entry.
    if (seen.has(entryKey)) throw new Error(`diagram path has a symlink loop: ${path}`);
    seen.add(entryKey);
    path = sessionPath(parent, await readlink(entry));
  }
}

interface Waiter {
  keys: ReadonlySet<string>;
  enter: () => void;
}

const held = new Set<string>();
const waiting = new Set<Waiter>();

function admitWaiters(): void {
  const claimed = new Set(held);
  for (const waiter of waiting) {
    if ([...waiter.keys].every((key) => !claimed.has(key))) {
      for (const key of waiter.keys) held.add(key);
      waiting.delete(waiter);
      waiter.enter();
    }
    // An earlier waiter keeps its place for overlapping requests, but doesn't block disjoint ones.
    for (const key of waiter.keys) claimed.add(key);
  }
}

function reserve(keys: ReadonlySet<string>, signal: AbortSignal | undefined): Promise<void> {
  signal?.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    let abort: Disposable | undefined;
    const waiter: Waiter = {
      keys,
      enter: () => {
        abort?.[Symbol.dispose]();
        resolve();
      },
    };
    waiting.add(waiter);
    admitWaiters();
    if (signal && waiting.has(waiter)) {
      abort = addAbortListener(signal, () => {
        waiting.delete(waiter);
        reject(signal.reason);
        admitWaiters();
      });
    }
  });
}

async function keysFor(paths: readonly string[]): Promise<Set<string>> {
  return new Set((await Promise.all(paths.map(fileKeys))).flat());
}

/** Process-local transaction. Actions must not re-enter for any of the files they reserve. */
export async function withDiagramFiles<T>(
  paths: readonly string[], signal: AbortSignal | undefined, action: () => Promise<T>,
): Promise<T> {
  signal?.throwIfAborted();
  const uniquePaths = [...new Set(paths)];
  let keys = await keysFor(uniquePaths);
  for (;;) {
    await reserve(keys, signal);
    let current: Set<string>;
    try {
      signal?.throwIfAborted();
      // Waiting behind a replacement can invalidate an inode or a symlink target snapshot.
      current = await keysFor(uniquePaths);
      signal?.throwIfAborted();
      if (current.size === keys.size && [...current].every((key) => keys.has(key))) return await action();
    } finally {
      for (const key of keys) held.delete(key);
      admitWaiters();
    }
    keys = current;
  }
}
