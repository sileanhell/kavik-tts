import { describe, expect, test } from "#test";
import { applyLexiconRules, parseLexicon } from "../src/lexicon.ts";
import { normalizeText } from "../src/text-normalization.ts";

describe("lexicon", () => {
  test("matches whole Cyrillic words and applies quoted replacements in order", async () => {
    const rules = await parseLexicon(`# сокращения
\\bгл\\.[[:space:]]+(\\d+) "глава \\1"
\\bглава\\b "первая \\0"`);
    expect(await applyLexiconRules("Гл. 7, угл. 2", rules)).toBe("первая глава 7, угл. 2");
  });

  test("protects generated speech directives from later markup cleanup", async () => {
    const rules = await parseLexicon(`(\\d+)км/ч "<say-as interpret-as='unit'>\\1км/ч</say-as>"
[<>] ""`);
    expect(await normalizeText("<Скорость> 22км/ч", rules)).toEqual([
      { words: ["скорость", "двадцать", "два", "километра", "в", "час"], end: "period" },
    ]);
  });

  test("reports the malformed rule", async () => {
    await expect(parseLexicon("кот пёс\r\nбез_замены")).rejects.toThrow(/без_замены/);
  });
});
