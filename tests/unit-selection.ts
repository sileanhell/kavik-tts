import { describe, expect, test } from "#test";
import { normalizeText, pronouncePhrase } from "../src/index.ts";
import { selectUnits, type SpokenPhrase } from "../src/unit-selection.ts";
import { loadVoice } from "../src/voice-data.ts";

const voice = await loadVoice();

function expectPath(path: number[], diphones: string[]) {
  expect(path).toHaveLength(diphones.length);
  diphones.forEach((name, i) => {
    expect(voice.diphones.get(name)?.includes(path[i])).toBe(true);
    expect(voice.valid[path[i]]).toBe(1);
    expect(voice.length[path[i]]).toBeGreaterThan(0);
  });
}

async function speak(text: string): Promise<SpokenPhrase[]> {
  const phrases = await normalizeText(text, voice.lexicon);
  return Promise.all(phrases.map(async ({ words, end }) => ({ words: await pronouncePhrase(words, voice.vocabulary), spelled: words, end })));
}

describe("unit selection", () => {
  // Recordings heard in the original engine: rendered from its own data they match its output sample by sample.
  test.each([
    ["Пися в попе.", [231502, 231503, 549984, 459371, 459372, 40623, 213208, 213209, 213530, 213531]],
    ["Как дела?", [451491, 451492, 451493, 28970, 59753, 59754, 59755, 59756]],
    ["Мама, мама.", [230792, 249504, 249505, 249506, 249507, 230792, 105957, 105958, 105959, 105960]],
    ["Ты идёшь или остаёшься?", [305243, 305244, 305245, 305246, 305247, 305248, 305249, 305250, 56649, 56650, 512520, 229428, 229429, 229430, 229431, 229432, 229433, 105928, 105929]],
  ] as [string, number[]][])("picks the original recordings for %s", async (text, units) => {
    expect((await selectUnits(voice, await speak(text))).units).toEqual(units);
  });

  test("a yes/no question ends higher than the same statement, a question word does not", async () => {
    const lastPitch = async (text: string) => {
      const { units } = await selectUnits(voice, await speak(text));
      return voice.f0[units.findLast(u => voice.f0[u] > 0)!];
    };
    expect(await lastPitch("Да?")).toBeGreaterThan(await lastPitch("Да."));
    expect((await selectUnits(voice, await speak("Кто там?"))).units).toEqual((await selectUnits(voice, await speak("Кто там."))).units);
  });

  test("every pause has a length on both sides", async () => {
    expect((await selectUnits(voice, await speak("Мама, мама."))).pauses).toHaveLength(4);
  });

  test("an unavailable voiced ending falls back to its voiceless counterpart", async () => {
    const { units } = await selectUnits(voice, [{ words: [{ phones: ["a", "zh"], stress: 0 }], spelled: ["аж"], end: "period" }]);
    expectPath(units, ["pau-a", "a-zh", "sh-pau"]);
  });
});
