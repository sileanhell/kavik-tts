import { expect, test } from "#test";
import { stretch } from "../src/time-stretch.ts";

const rate = 8000;
const frequency = 200;
const tone = Float32Array.from({ length: rate / 2 }, (_, i) =>
  1000 * Math.sin(2 * Math.PI * frequency * i / rate));

test.each([0.5, 1, 1.25, 2])("speed %f changes duration without transposing the tone", async speed => {
  const audio = await stretch(tone, [{ end: tone.length, speed }], rate);
  expect(audio.length).toBe(Math.round(tone.length / speed));
  let cycles = 0;
  for (let i = 1; i < audio.length; i++) {
    if (audio[i - 1] <= 0 && audio[i] > 0) cycles++;
  }
  expect(Math.abs(cycles - frequency * audio.length / rate)).toBeLessThanOrEqual(1);
  if (speed === 1) expect(audio).toEqual(tone);
});

test("short silent clips stay silent even below one analysis window", async () => {
  expect(await stretch(new Float32Array(17), [{ end: 17, speed: 0.5 }], rate)).toEqual(new Float32Array(34));
  expect(await stretch(new Float32Array(), [{ end: 0, speed: 2 }], rate)).toHaveLength(0);
});

test("only the marked part changes its tempo", async () => {
  const audio = await stretch(tone, [{ end: 1600, speed: 1 }, { end: 2400, speed: 0.5 }, { end: tone.length, speed: 1 }], rate);
  expect(audio.length).toBe(tone.length + 800);
  expect(audio.subarray(0, 1500)).toEqual(tone.subarray(0, 1500));
});
