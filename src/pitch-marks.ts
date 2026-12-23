import { recordedDuration, type VoiceData } from "./voice-data.ts";
import type { Selection } from "./unit-selection.ts";
import { shouldYield, yieldTurn } from "./runtime.ts";

/** Block6, first period of each unit, and complete pulse boundaries at pauses. */
export class CorpusContext {
  readonly labels: Buffer;
  readonly heads: Uint16Array;
  readonly edges = new Map<number, Uint16Array>();

  constructor(data: Buffer, count: number) {
    const end = 4 + data.readUInt32LE(0);
    this.labels = data.subarray(4, end);
    this.heads = new Uint16Array(data.buffer, data.byteOffset + end, count);
    for (let at = end + 2 * count; at < data.length;) {
      const unit = data.readUInt32LE(at), size = data.readUInt16LE(at + 4);
      this.edges.set(unit, new Uint16Array(data.buffer, data.byteOffset + at + 6, size));
      at += 6 + 2 * size;
    }
  }
}

// Piecewise-linear half-cosine window with the voice's single-precision coefficients.
const window = Float32Array.of(1, .99039, .96194, .91573, .85355, .77779, .69134, .59755,
  .5, .40245, .30866, .22221, .14645, .08427, .03806, .00961, 0);
const slope = Float32Array.of(-.00961, -.02845, -.04621, -.06218, -.07576, -.08645, -.09379, -.09755,
  -.09755, -.09379, -.08645, -.07576, -.06218, -.04621, -.02845, -.00961, 0);
const f = Math.fround;

function fade(i: number, length: number): number {
  const pos = f(16 * i / length), j = Math.trunc(pos);
  return f(window[j] + f((pos - j) * slope[j]));
}

/** Align the start of the outgoing period with the end of the incoming one. */
function overlap(left: Int16Array, right: Int16Array) {
  const n = Math.min(left.length, right.length), skip = right.length - n;
  for (let i = 0; i < n; i++) {
    const x = right[i + skip];
    left[i] = x + Math.trunc(f(fade(i, n) * (left[i] - x)));
  }
  return n === left.length ? left : left.subarray(0, n);
}

/** Extend a pause with 10 ms frames of silence, fading the recording out before them and in after them. */
function lengthen(periods: Int16Array[], middle: number, missing: number, rate: number) {
  const frame = Math.trunc(rate / 100), count = Math.trunc(missing / frame);
  const before = periods[middle - 1], after = periods[middle];
  if (before) for (let i = 0; i < before.length; i++) before[i] = Math.trunc(f(fade(i, before.length) * before[i]));
  if (after) for (let i = 0; i < after.length; i++) after[i] = Math.trunc(f(fade(after.length - i, after.length) * after[i]));
  periods.splice(middle, 0, ...Array.from({ length: count }, () => new Int16Array(frame)));
}

/**
 * Reduce a recorded pause by merging adjacent pitch periods, never by gating speech.
 * The last period of the range may absorb the one after it, as in the engine.
 */
function shorten(periods: Int16Array[], start: number, end: number, size: number, target: number) {
  const ratio = f(target / size);
  let factor = 1;
  while (factor > ratio) {
    const step = Math.max(0.5, f(ratio / factor));
    const count = periods.length;
    let src = 0, dst = 0, write = start, i = start;
    for (; i < end; i++) {
      let pulse = periods[i];
      src += pulse.length;
      if (i + 1 < count) {
        const next = periods[i + 1];
        const single = f((dst + pulse.length) / src);
        const merged = f((dst + Math.min(pulse.length, next.length)) / (src + next.length));
        if (Math.abs(f(step - single)) > Math.abs(f(step - merged))) {
          pulse = overlap(pulse, next);
          src += next.length;
          i++;
        }
      }
      periods[write++] = pulse;
      dst += pulse.length;
    }
    periods.splice(write, i - write);
    end += periods.length - count;
    factor = f(factor * step);
  }
}

function boundaryPeriods(v: VoiceData, u: number, audio: Int16Array, marks: Uint16Array, target: number) {
  const half = f(f(recordedDuration(v, u) / 1000) * 0.5);
  const periods: Int16Array[] = [];
  let start = 0;
  for (const stop of marks) {
    periods.push(audio.subarray(start, stop));
    start = stop;
  }
  // Middle of the pause. The engine leaves the recording alone when it lies past the last mark.
  let split = marks.findIndex(mark => mark > Math.trunc(f(half * v.rate)));
  if (split <= 0) return periods;
  if (f(f(f(marks[split] / v.rate) + f(marks[split - 1] / v.rate)) * 0.5) >= half) split--;
  const leading = v.phoneNames[v.records[u * 36 + 4]] === "pau";
  const from = leading ? 0 : Math.min(split + 1, periods.length - 1), to = leading ? split + 1 : periods.length;
  let size = 0;
  for (let i = from; i < to; i++) size += periods[i].length;
  if (target <= size) shorten(periods, from, to, size, target);
  else lengthen(periods, (from + to - 1) >> 1, target - size, v.rate);
  return periods;
}

/** The joined recordings and the sample at which every word starts. */
export async function renderUtterance(v: VoiceData, { units, pauses, onsets }: Selection) {
  const starts: number[] = [];
  const chunks: Int16Array[] = [];
  let tail: Int16Array | undefined, size = 0, pause = 0;
  for (const u of units) {
    if (shouldYield()) await yieldTurn();
    starts.push(size);
    const length = v.length[u], audio = await v.corpus(v.start[u], length + v.tail[u]);
    const marks = v.context.edges.get(u);
    if (marks) {
      const periods = boundaryPeriods(v, u, audio, marks, pauses[pause++]);
      if (tail) periods[0] = overlap(tail, periods[0]);
      tail = periods.pop();
      for (const pulse of periods) {
        chunks.push(pulse);
        size += pulse.length;
      }
    } else {
      const head = Math.min(length, v.context.heads[u]);
      if (tail) {
        const joined = overlap(tail, audio.subarray(0, head));
        chunks.push(joined);
        size += joined.length;
      }
      const body = audio.subarray(tail ? head : 0, length);
      chunks.push(body);
      size += body.length;
      tail = audio.subarray(length);
    }
  }
  const out = new Float32Array(size);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  const words = onsets.map(i => {
    const u = units[i], pause = v.phoneNames[v.records[u * 36 + 4]] === "pau";
    return Math.min(size, starts[i] + (pause ? 0 : Math.min(v.length[u], Math.round(recordedDuration(v, u) * v.rate / 2000))));
  });
  return { audio: out, words };
}
