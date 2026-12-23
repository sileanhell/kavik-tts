import { describe, expect, test } from "#test";
import { pronouncePhrase, Vocabulary } from "../src/pronunciation.ts";
import { STRESS } from "../src/text-normalization.ts";

describe("Russian pronunciation", () => {
  test.each([
    ["молок+о", "m ax l a k o", 5],
    ["семь+я", "sj i mj j a", 4],
    ["съём", "s j o m", 2],
    ["шить", "sh y tj", 1],
    ["дуб", "d u p", 1],
    ["сдать", "z d a tj", 2],
    ["л+одка", "l o t k ax", 1],
    ["что", "sh t o", 2],
    ["с+олнце", "s o n ts y", 1],
    ["ег+о", "j i v o", 3],
    ["мн+ого", "m n o g ax", 2],
    ["касс+ир", "k a sj i r", 3],
    ["уч+иться", "u ch i ts ax", 2],
  ] as [string, string, number][])("transcribes %s", async (word, phones, stress) => {
    expect(await new Vocabulary().pronounce(word.replace("+", STRESS))).toEqual({ phones: phones.split(" "), stress });
  });

  test("corpus frequency resolves homographs unless the speaker marks stress", async () => {
    const vocab = new Vocabulary();
    const castle = { phones: ["z", "a", "m", "ax", "k"], stress: 1 };
    const lock = { phones: ["z", "a", "m", "o", "k"], stress: 3 };
    vocab.add(castle.phones, castle.stress);
    vocab.add(lock.phones, lock.stress);
    vocab.add(lock.phones, lock.stress);
    expect(await vocab.pronounce("замок")).toEqual(lock);
    expect(await vocab.pronounce(`з${STRESS}амок`)).toEqual(castle);
  });

  test("stress distinguishes otherwise identical corpus entries", async () => {
    const vocab = new Vocabulary();
    vocab.add(["i"], -1);
    expect(vocab.count({ phones: ["i"], stress: 0 })).toBe(0);
    expect(await vocab.pronounce("и")).toEqual({ phones: ["i"], stress: -1 });
  });

  test("a missing ё can be recovered from the corpus but not forced over marked е", async () => {
    const vocab = new Vocabulary();
    vocab.add(["mj", "o", "t"], 1);
    expect(await vocab.pronounce("мед")).toEqual({ phones: ["mj", "o", "t"], stress: 1 });
    expect(await vocab.pronounce(`м${STRESS}ед`)).toEqual({ phones: ["mj", "e", "t"], stress: 1 });
  });

  test("a familiar stressed ending guides an unseen word", async () => {
    const vocab = new Vocabulary();
    vocab.add(["r", "a", "b", "o", "t", "ax"], 3);
    expect(await vocab.pronounce("забота")).toEqual({ phones: ["z", "a", "b", "o", "t", "ax"], stress: 3 });
  });
});

describe("phrase assimilation", () => {
  test("voices across words without changing the cached isolated pronunciation", async () => {
    const vocab = new Vocabulary();
    expect((await pronouncePhrase(["кот", "был"], vocab))[0].phones).toEqual(["k", "o", "d"]);
    expect((await pronouncePhrase(["кот", "выл"], vocab))[0].phones).toEqual(["k", "o", "t"]);
    expect((await vocab.pronounce("кот")).phones).toEqual(["k", "o", "t"]);
  });

  test("a preposition joins the next word and changes initial и except after к", async () => {
    const vocab = new Vocabulary();
    expect(await pronouncePhrase(["в", "их"], vocab)).toEqual([
      { phones: ["v"], stress: -1 },
      { phones: ["y", "h"], stress: 0 },
    ]);
    expect((await pronouncePhrase(["к", "их"], vocab))[1].phones).toEqual(["i", "h"]);
    expect((await pronouncePhrase(["в", "пол"], vocab))[0].phones).toEqual(["f"]);
  });
});
