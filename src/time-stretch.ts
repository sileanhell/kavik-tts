import { shouldYield, yieldTurn } from "./runtime.ts";

/** The recording up to sample `end` is played at `speed`. */
export interface Tempo {
  end: number;
  speed: number;
}

/** Change tempo independently of F0. WSOLA aligns each new frame to the
 * waveform already in the overlap, so fricatives don't repeat at the pitch rate. */
export async function stretch(audio: Float32Array, tempo: Tempo[], rate: number): Promise<Float32Array> {
  if (tempo.every(({ speed }) => speed === 1)) return audio;
  let total = 0, from = 0;
  const parts = tempo.map(({ end, speed }) => {
    const part = { source: from, start: total, speed };
    total += (end - from) / speed;
    from = end;
    return part;
  });
  const out = new Float32Array(Math.round(total));
  const hop = Math.min(Math.round(rate * 0.015), audio.length >> 1);
  const search = Math.round(rate * 0.012);
  if (!hop) return out;
  const fade = Float32Array.from({ length: hop }, (_, i) => 0.5 - 0.5 * Math.cos(Math.PI * i / hop));
  out.set(audio.subarray(0, Math.min(2 * hop, out.length)));
  let current = 0;
  for (let dest = hop; dest < out.length; dest += hop) {
    if (shouldYield()) await yieldTurn();
    const count = Math.min(2 * hop, out.length - dest);
    const overlap = Math.min(count, hop);
    while (current + 1 < parts.length && parts[current + 1].start <= dest) current++;
    const { source, start, speed } = parts[current];
    const target = Math.min(audio.length - count, Math.round(source + (dest - start) * speed));
    let at = target, best = -Infinity, energy = 1;
    for (let j = 0; j < overlap; j += 2) energy += out[dest + j] ** 2;
    const hi = Math.min(audio.length - count, target + search);
    for (let k = Math.max(0, target - search); k <= hi; k++) {
      let dot = 0, norm = 1;
      for (let j = 0; j < overlap; j += 2) {
        const x = audio[k + j];
        dot += out[dest + j] * x;
        norm += x * x;
      }
      const score = dot / Math.sqrt(energy * norm) - 0.16 * Math.abs(k - target) / search;
      if (score > best) { best = score; at = k; }
    }
    for (let j = 0; j < overlap; j++) {
      out[dest + j] += fade[j] * (audio[at + j] - out[dest + j]);
    }
    out.set(audio.subarray(at + overlap, at + count), dest + overlap);
  }
  const edge = Math.min(hop, out.length >> 1);
  for (let i = 0; i < edge; i++) out[out.length - 1 - i] *= i / edge;
  return out;
}
