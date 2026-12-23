import { describe, expect, test } from "#test";
import { selectUnits } from "../src/unit-selection.ts";
import { contextL, contextR, loadVoice, spectralDistance } from "../src/voice-data.ts";

const voice = await loadVoice();

function expectPath(path: number[], diphones: string[]) {
  expect(path).toHaveLength(diphones.length);
  diphones.forEach((name, i) => {
    expect(voice.diphones.get(name)?.includes(path[i])).toBe(true);
    expect(voice.valid[path[i]]).toBe(1);
    expect(voice.length[path[i]]).toBeGreaterThan(0);
  });
}

describe("unit selection", () => {
  test("да uses uninterrupted takes with a higher vowel for a yes/no question", async () => {
    const words = [{ phones: ["d", "a"], stress: 1 }];
    const statement = await selectUnits(voice, words, ["да"], "period");
    const question = await selectUnits(voice, words, ["да"], "question");
    for (const path of [statement, question]) {
      expectPath(path, ["pau-d", "d-a", "a-pau"]);
      const [first, middle, last] = path;
      expect(path).toEqual([first, first + 1, first + 2]);
      // Adjacent pitch marks can differ by one sample at the join.
      for (const unit of [first, middle]) {
        const end = voice.start[unit] + voice.length[unit];
        expect(Math.abs(voice.start[unit + 1] - end)).toBeLessThanOrEqual(1);
      }
      expect(voice.phoneNames[contextL(voice, middle)]).toBe("pau");
      expect(voice.phoneNames[contextR(voice, middle)]).toBe("pau");
      expect(voice.stressL[last]).toBe(1);
      expect(voice.f0[last]).toBeGreaterThan(0);
    }
    expect(voice.f0[question[2]]).toBeGreaterThan(voice.f0[statement[2]]);
  });

  test("a new phrase preserves the diphone across the word boundary", async () => {
    const words = [{ phones: ["m", "a", "m", "ax"], stress: 1 }, { phones: ["d", "a"], stress: 1 }];
    const path = await selectUnits(voice, words, ["мама", "да"], "exclamation");
    expectPath(path, ["pau-m", "m-a", "a-m", "m-ax", "ax-d", "d-a", "a-pau"]);
    const [a, b] = path;
    expect(spectralDistance(voice, a, a)).toBe(0);
    expect(spectralDistance(voice, a, b)).toBeGreaterThan(0);
    expect(spectralDistance(voice, a, b)).toBe(spectralDistance(voice, b, a));
  });

  test("an unavailable voiced ending falls back to its voiceless counterpart", async () => {
    const path = await selectUnits(voice, [{ phones: ["a", "zh"], stress: 0 }], ["аж"], "period");
    expectPath(path, ["pau-a", "a-zh", "sh-pau"]);
  });
});
