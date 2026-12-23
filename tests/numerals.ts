import { describe, expect, test } from "#test";
import { cardinal, ordinal, parseRoman, plural, readDigits } from "../src/numerals.ts";

describe("Russian numerals", () => {
  test("the last two digits govern agreement even above one hundred", () => {
    const forms = ["рубль", "рубля", "рублей"] as const;
    expect([0, 111, 114, 121, 124, 125].map(n => plural(n, forms))).toEqual([
      "рублей", "рублей", "рублей", "рубль", "рубля", "рублей",
    ]);
  });

  test("each scale has its own gender and skips empty groups", () => {
    expect(cardinal(1_000_022_001, "n")).toBe("миллиард двадцать две тысячи одно");
    expect(cardinal(112_001_342, "f")).toBe("сто двенадцать миллионов одна тысяча триста сорок две");
    expect(cardinal(0)).toBe("ноль");
  });

  test("every component of a cardinal is declined", () => {
    expect(cardinal(2_341, "f", "gen")).toBe("двух тысяч трёхсот сорока одной");
    expect(cardinal(1_582, "m", "ins")).toBe("тысячей пятьюстами восемьюдесятью двумя");
    expect(cardinal(21_000, "m", "acc")).toBe("двадцать одну тысячу");
    expect(cardinal(190, "m", "dat")).toBe("ста девяноста");
    expect(cardinal(300, "m", "pre")).toBe("трёхстах");
  });

  test("codes preserve leading zeros and digits beyond safe integer precision", () => {
    expect(readDigits("007")).toBe("ноль ноль семь");
    expect(readDigits("98765432109876543")).toBe(
      "девять восемь семь шесть пять четыре три два один ноль девять восемь семь шесть пять четыре три",
    );
  });

  test("ordinals inflect the last component and fuse exact multiples of a scale", () => {
    expect(ordinal(123, "ому")).toBe("сто двадцать третьему");
    expect(ordinal(240, "ый")).toBe("двести сороковой");
    expect(ordinal(300, "ая")).toBe("трёхсотая");
    expect(ordinal(22_000, "ого")).toBe("двадцатидвухтысячного");
    expect(parseRoman("MCMXCIV")).toBe(1994);
  });
});
