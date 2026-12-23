import { access, open, readFile } from "node:fs/promises";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { setImmediate } from "node:timers/promises";

export const DEFAULT_DATA_DIR = fileURLToPath(new URL("../data", import.meta.url));

// Share one CPU budget across concurrent calls. Microtasks alone starve timers and I/O.
let deadline = 0;
let turn: Promise<void> | undefined;
export const shouldYield = () => performance.now() >= deadline;
export function yieldTurn() {
  return turn ??= setImmediate().then(() => {
    deadline = performance.now() + 3;
    turn = undefined;
  });
}

// Keep Bun's global type overrides out of the Node build and public declarations.
declare const Bun: {
  file(path: string): Blob & { exists(): Promise<boolean> };
};

const isBun = !!process.versions.bun;

export async function exists(path: string): Promise<boolean> {
  if (isBun) return Bun.file(path).exists();
  try {
    await access(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

export async function readBytes(path: string): Promise<Buffer> {
  return isBun ? Buffer.from(await Bun.file(path).arrayBuffer()) : readFile(path);
}

/** Concurrent reads must not share a decoder scratch buffer across awaits. */
export async function readPackets(path: string, offset: number, size: number): Promise<Buffer> {
  if (isBun) {
    const bytes = await Bun.file(path).slice(offset, offset + size).arrayBuffer();
    if (bytes.byteLength !== size) throw Error(`Truncated voice data: ${path}`);
    return Buffer.from(bytes);
  }
  const packets = Buffer.allocUnsafe(size);
  const file = await open(path, "r");
  try {
    for (let at = 0; at < size;) {
      const { bytesRead } = await file.read(packets, at, size - at, offset + at);
      if (!bytesRead) throw Error(`Truncated voice data: ${path}`);
      at += bytesRead;
    }
    return packets;
  } finally {
    await file.close();
  }
}

function readable<T>(source: AsyncGenerator<T, void>) {
  if (isBun) {
    return new ReadableStream<T>({
      async pull(controller) {
        const item = await source.next();
        if (item.done) controller.close();
        else controller.enqueue(item.value);
      },
      async cancel() {
        await source.return();
      },
    }, { highWaterMark: 0 });
  }
  return Readable.from(source, { objectMode: true, highWaterMark: 0 });
}

/** Keep direct iterator calls lazy: acquiring a Web reader locks the stream. */
export function nativeStream<T>(source: AsyncGenerator<T, void>): (ReadableStream<T> | Readable) & AsyncIterableIterator<T> {
  const stream = readable(source);
  const iterate = stream[Symbol.asyncIterator].bind(stream);
  let cursor: AsyncIterator<T> | undefined;
  const iterator = () => cursor ??= iterate();
  return Object.assign(stream, {
    [Symbol.asyncIterator]() { return this; },
    next(): Promise<IteratorResult<T>> { return iterator().next(); },
    async return(): Promise<IteratorResult<T>> {
      const result = await iterator().return!();
      // Node destroys the Readable before its generator's async cleanup finishes.
      if (!isBun) await source.return();
      return result;
    },
    async throw(error: unknown): Promise<IteratorResult<T>> {
      await this.return();
      throw error;
    },
  });
}
