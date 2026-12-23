import { readPackets, shouldYield, yieldTurn } from "./runtime.ts";
import { join } from "node:path";
import OpusScript from "opusscript";
import { BLOCK, HEADER_BYTES, MAGIC, OPUS_FRAME, OPUS_RATE, PRE_SKIP, PREROLL, SHARD_FRAMES, SOURCE_FRAME } from "./opus-format.ts";

const TAPS = 32;
const CACHE_SIZE = 64;
// The stored preroll alone leaves audible clicks: long-term prediction needs about 16 packets to settle after a reset.
const WARMUP = PREROLL + BLOCK;
const MAX_READ_BYTES = (WARMUP + BLOCK + 1) * (2 + 1275); // length + maximum single Opus frame
const OPUS_RESET_STATE = 4028;

type DecodeBlock = (packets: Buffer, skip: number, count: number) => Int16Array;

async function readHeader(path: string) {
  const header = await readPackets(path, 0, HEADER_BYTES);
  if (header.toString("ascii", 0, 4) !== MAGIC) throw Error(`Unknown Opus shard format: ${path}`);
  return header;
}

function makeDecoder(): DecodeBlock {
  const decoder = new OpusScript(OPUS_RATE, 1, OpusScript.Application.AUDIO);
  const pcm = new Int16Array((BLOCK + 1) * OPUS_FRAME + TAPS);
  const pcmBytes = new Uint8Array(pcm.buffer);

  // Windowed sinc keeps the upper speech band that linear interpolation attenuates.
  // Both sample grids repeat every packet, so compute the filter just once.
  const cutoff = SOURCE_FRAME / OPUS_FRAME;
  const weights = new Float32Array(SOURCE_FRAME * TAPS);
  const offsets = new Uint16Array(SOURCE_FRAME);
  for (let i = 0; i < SOURCE_FRAME; i++) {
    const pos = PRE_SKIP + i * OPUS_FRAME / SOURCE_FRAME;
    offsets[i] = Math.floor(pos) - TAPS / 2 + 1;
    let sum = 0;
    for (let k = 0; k < TAPS; k++) {
      const distance = Math.PI * (offsets[i] + k - pos);
      const phase = 2 * distance / TAPS;
      const window = 0.42 + 0.5 * Math.cos(phase) + 0.08 * Math.cos(2 * phase);
      const sinc = distance === 0 ? cutoff : Math.sin(distance * cutoff) / distance;
      weights[i * TAPS + k] = sinc * window;
      sum += sinc * window;
    }
    for (let k = 0; k < TAPS; k++) weights[i * TAPS + k] /= sum;
  }

  return (packets, skip, count) => {
    const frames = Math.ceil(count / SOURCE_FRAME + PRE_SKIP / OPUS_FRAME);
    // Keep decoder reset through resampling synchronous: concurrent requests share it.
    let pos = 0;
    decoder.decoderCTL(OPUS_RESET_STATE, 0);
    for (let i = 0; i < skip + frames; i++) {
      const size = packets.readUInt16LE(pos);
      pos += 2;
      if (!size || pos + size > packets.length) throw Error("Invalid Opus packet length");
      const bytes = decoder.decode(packets.subarray(pos, pos + size));
      pos += size;
      if (bytes.length !== OPUS_FRAME * 2) throw Error("Invalid Opus frame duration");
      if (i < skip) continue;
      const base = (i - skip) * OPUS_FRAME;
      pcmBytes.set(bytes, base * 2);
    }
    // The final partial packet may not contain the right half of the filter.
    if (count < BLOCK * SOURCE_FRAME) pcm.fill(0, frames * OPUS_FRAME, frames * OPUS_FRAME + TAPS);
    const result = new Int16Array(count);
    for (let base = 0, src = 0; base < count; base += SOURCE_FRAME, src += OPUS_FRAME) {
      const n = Math.min(SOURCE_FRAME, count - base);
      for (let i = 0; i < n; i++) {
        let sample = 0;
        const at = src + offsets[i];
        for (let k = 0; k < TAPS; k++) sample += pcm[at + k] * weights[i * TAPS + k];
        result[base + i] = Math.max(-32768, Math.min(32767, Math.round(sample)));
      }
    }
    return result;
  };
}

let decode: DecodeBlock | undefined;

export function openCorpus(dir: string, samples: number) {
  const cache = new Map<number, Promise<Int16Array>>();
  const headers = new Map<number, Promise<Buffer>>();

  async function readBlock(shard: number, frame: number, count: number) {
    const path = join(dir, `${shard}.opusraw`);
    let pending = headers.get(shard);
    if (!pending) {
      pending = readHeader(path);
      headers.set(shard, pending);
      pending.catch(() => headers.delete(shard));
    }
    const header = await pending;
    const entry = 4 + frame / BLOCK * 8;
    // Shards are encoded separately, so only a block inside one needs the packets before it.
    const start = header.readUInt32LE(frame ? entry - 8 : entry);
    const end = header.readUInt32LE(entry + 4);
    if (start < HEADER_BYTES || end <= start || end - start > MAX_READ_BYTES) {
      throw Error(`Invalid Opus block offset: ${path}`);
    }
    const packets = await readPackets(path, start, end - start);
    decode ??= makeDecoder();
    return decode(packets, Math.min(frame, WARMUP), count);
  }

  return async (start: number, count: number) => {
    const out = new Int16Array(count);
    const end = Math.min(samples, start + count);
    for (let at = Math.max(0, start); at < end;) {
      if (shouldYield()) await yieldTurn();
      const frame = Math.floor(at / (SOURCE_FRAME * BLOCK)) * BLOCK;
      const base = frame * SOURCE_FRAME;
      let pending = cache.get(frame);
      if (pending) cache.delete(frame);
      else {
        const shard = Math.floor(frame / SHARD_FRAMES);
        pending = readBlock(shard, frame % SHARD_FRAMES, Math.min(BLOCK * SOURCE_FRAME, samples - base));
        pending.catch(() => {
          if (cache.get(frame) === pending) cache.delete(frame);
        });
        if (cache.size === CACHE_SIZE) cache.delete(cache.keys().next().value!);
      }
      cache.set(frame, pending);
      const block = await pending;
      const stop = Math.min(end, base + block.length);
      out.set(block.subarray(at - base, stop - base), at - start);
      at = stop;
    }
    return out;
  };
}
