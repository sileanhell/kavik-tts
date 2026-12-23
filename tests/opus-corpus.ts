import { describe, expect, test } from "#test";
import { openCorpus } from "../src/opus-corpus.ts";
import { loadVoice } from "../src/voice-data.ts";

const voice = await loadVoice();

describe("Opus corpus", () => {
  test("seeking across shards matches independent reads in reverse order", async () => {
    const seam = 196608 * 441; // 20 ms packets at 22050 Hz
    const size = 6000; // more than one decode block
    const both = await voice.corpus(seam - size, size * 2);
    const seek = openCorpus(voice.dir, seam + size);
    const [right, left] = await Promise.all([seek(seam, size), seek(seam - size, size)]);
    expect(left.some(Boolean)).toBe(true);
    expect(right.some(Boolean)).toBe(true);
    expect(both.subarray(size)).toEqual(right);
    expect(both.subarray(0, size)).toEqual(left);
  });

  test("partial reads pad both ends with silence without exposing cached samples", async () => {
    const size = 7501;
    const read = openCorpus(voice.dir, size);
    const audio = await voice.corpus(0, size);
    expect(audio.some(Boolean)).toBe(true);
    const padded = await read(-7, size + 20);
    expect(padded.subarray(0, 7)).toEqual(new Int16Array(7));
    expect(audio).toEqual(padded.subarray(7, 7 + size));
    expect(padded.subarray(7 + size)).toEqual(new Int16Array(13));
    padded.fill(0);
    expect(audio).toEqual(await read(0, size));
  });
});
