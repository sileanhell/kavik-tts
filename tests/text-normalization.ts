import { describe, expect, test } from "#test";
import { normalizeText, STRESS } from "../src/text-normalization.ts";

describe("normalizeText", () => {
  test.each([
    ["1 книга и 22 страницы на 1 окно", "одна книга и двадцать две страницы на одно окно"],
    ["03.05.2024 г.", "третьего мая две тысячи двадцать четвёртого года"],
    ["в 2000 году", "в двухтысячном году"],
    ["в 21 веке", "в двадцать первом веке"],
    ["Пётр I и Николай II", "пётр первый и николай второй"],
    ["3-я глава 2-го тома", "третья глава второго тома"],
    ["с 09:05 до 12:00", "с девять ноль пять до двенадцать ноль ноль"],
    ["−2 + 3 = 1", "минус два плюс три равно один"],
    ["1,02%", "одна целая две сотых процента"],
    ["$11 и 21 ₽", "одиннадцать долларов и двадцать один рубль"],
    ["2 тыс. RUB", "две тысячи рублей"],
    ["№ 005", "номер ноль ноль пять"],
    ["З+амок и замо\u0301к", `з${STRESS}амок и зам${STRESS}ок`],
    ["Е\u0308лка\u00a0в ле\u00adсу", "ёлка в лесу"],
    ["РФ и IT", `эр${STRESS}эф и айт${STRESS}и`],
    ["Shura и Zhenya", "шура и женя"],
  ])("reads %s", async (input, expected) => {
    expect(await normalizeText(input, [])).toEqual([{ words: expected.split(" "), end: "period" }]);
  });

  test("collapses adjacent breaks and distinguishes pauses from sentence endings", async () => {
    expect(await normalizeText("Да, — правда?! (Нет). Ура!\nРаз\r\nДва,", [])).toEqual([
      { words: ["да"], end: "pause" },
      { words: ["правда"], end: "question" },
      { words: ["нет"], end: "period" },
      { words: ["ура"], end: "exclamation" },
      { words: ["раз"], end: "period" },
      { words: ["два"], end: "period" },
    ]);
    expect(await normalizeText("...?! — ", [])).toEqual([]);
  });
});
