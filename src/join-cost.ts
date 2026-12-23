import type { VoiceData } from "./voice-data.ts";

export type JoinClass = "vowel" | "glide" | "trill" | "voiced" | "unvoiced";

export function joinClass(phone: string, vowel: boolean): JoinClass {
  if (vowel) return "vowel";
  if (phone === "r" || phone === "rj") return "trill";
  if (phone === "j" || phone === "l") return "glide";
  return /^(?:p|t|k|f|s|h)j?$|^(?:ts|ch|sh|sch)$/.test(phone) ? "unvoiced" : "voiced";
}

function bandDistance(bytes: Uint8Array, a: number, b: number, start: number, end: number) {
  let sum = 0;
  for (let i = start; i < end; i++) sum += Math.abs(bytes[a + i] - bytes[b + i]);
  return sum;
}

const HOPELESS = 1000000;

/**
 * Compare the two recordings of the shared phone at a cut, in block5 units.
 * Costs that cannot stay below `limit` are not worked out, which the engine's ordering relies on.
 */
export function joinCost(voice: VoiceData, previous: number, unit: number, kind: JoinClass, limit: number): number {
  const a = (previous + 1) * 36, b = unit * 36, r = voice.records;
  const x = r[a] | r[a + 1] << 8, y = r[b] | r[b + 1] << 8;
  const ratio = x + y ? Math.trunc(50 * Math.abs(x - y) / (x + y)) : 0;
  const duration = !x && !y ? 100 : ratio <= 5 ? ratio : ratio <= 8 ? 3 * ratio - 10 : 5 * ratio - 32;
  const p = r[a + 8], q = r[b + 8];
  const pitch = Math.min(p, q) < 3 && Math.max(p, q) >= 20 ? 1000000
    : Math.trunc(Math.abs(p - q) / 5) + (!p && q > 1 || !q && p > 1 ? 200 : 0);
  const hz = Math.abs((r[a + 10] | r[a + 11] << 8) - (r[b + 10] | r[b + 11] << 8));
  const f0 = hz < 3 ? 0 : 40 * hz - 50;
  const delta = Math.abs(((r[a + 12] | r[a + 13] << 8) << 16 >> 16) - ((r[b + 12] | r[b + 13] << 8) << 16 >> 16));
  const energy = delta < 10 ? 0 : delta < 16 ? Math.trunc(delta / 3) : delta < 24 ? delta : delta < 48 ? 2 * delta : 4 * delta;
  const diff = Math.abs(r[a + 14] - r[b + 14]);
  const level = diff < 2 ? 3 * diff : diff < 8 ? 20 * diff - 9 : 40 * diff;
  const base = pitch + energy;
  let known: number;
  switch (kind) {
    case "unvoiced": known = base + Math.trunc((f0 + 12 * duration) / 20); break;
    case "trill": known = base + duration + (level >> 1); break;
    default: known = base + duration + level + f0;
  }
  const over = kind === "vowel" ? 2 * known >= limit : kind === "glide" ? 4 * known >= limit
    : kind === "trill" ? 96 * known >= 10 * limit : 4 * known >= 5 * limit;
  if (over) return HOPELESS;
  const spectrum = (3 * (bandDistance(r, a, b, 16, 19) + ((3 * bandDistance(r, a, b, 19, 22)) >> 2)
    + (bandDistance(r, a, b, 22, 25) >> 1) + (bandDistance(r, a, b, 25, 32) >> 2))) >> 1;
  switch (kind) {
    case "unvoiced": return Math.trunc(4 * (known + Math.trunc(3 * (spectrum + 4 * Math.max(0, spectrum - 90)) / 10)) / 5);
    case "trill": return Math.trunc(96 * (known + spectrum + 2 * Math.max(0, spectrum - 60)) / 10);
    case "glide": return 4 * (known + spectrum + 6 * Math.max(0, spectrum - 40));
    case "voiced": return Math.trunc(4 * (known + spectrum + 4 * Math.max(0, spectrum - 40)) / 5);
    case "vowel": return 2 * (known + spectrum + 9 * Math.max(0, spectrum - 35));
  }
}
