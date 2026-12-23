import { describe, expect, test } from "#test";
import { pronouncePhrase, Vocabulary } from "../src/pronunciation.ts";
import { loadVoice } from "../src/voice-data.ts";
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

  test("homographs follow the governing word", async () => {
    const { vocabulary } = await loadVoice();
    const read = async (phrase: string) => (await pronouncePhrase(phrase.split(" "), vocabulary)).at(-1)!.phones.join(" ");
    expect(await read("воды")).toBe("v o d y");
    expect(await read("без воды")).toBe("v a d y");
    expect(await read("два часа")).toBe("ch i s a");
    expect(await read("около часа")).toBe("ch a s ax");
    expect(await read("гоните")).toBe("g a nj i tj i");
    expect(await read("вы гоните")).toBe("g o nj i tj i");
  });

  test("forms of numerals and units keep the stress of their stem", async () => {
    const { vocabulary } = await loadVoice();
    const stressed = async (word: string) => (await vocabulary.pronounce(word)).phones.slice(0, (await vocabulary.pronounce(word)).stress + 1).join(" ");
    expect(await stressed("девяностого")).toBe("dj i vj i n o");
    expect(await stressed("двенадцатые")).toBe("d vj i n a");
    expect(await stressed("трёхсотый")).toBe("t rj o h s o");
    expect(await stressed("мегагерцом")).toBe("mj i g a gj e");
  });

  test("unknown words are read by the voice's rules, Latin ones included", async () => {
    const { vocabulary } = await loadVoice();
    expect((await vocabulary.pronounce("нейросеть")).phones.join(" ")).toBe("nj i j r a sj e tj");
    expect((await vocabulary.pronounce("amazon")).phones.join(" ")).toBe("a m a z o n");
  });
});

describe("phrase assimilation", () => {
  test("voices across words without changing the cached isolated pronunciation", async () => {
    const vocab = new Vocabulary();
    expect((await pronouncePhrase(["кот", "был"], vocab))[0].phones).toEqual(["k", "o", "d"]);
    expect((await pronouncePhrase(["кот", "выл"], vocab))[0].phones).toEqual(["k", "o", "t"]);
    expect((await vocab.pronounce("кот")).phones).toEqual(["k", "o", "t"]);
  });

  test("prepositions assimilate to the next word", async () => {
    const vocab = new Vocabulary();
    expect((await pronouncePhrase(["в", "их"], vocab))[0].phones).toEqual(["v"]);
    expect((await pronouncePhrase(["в", "пол"], vocab))[0].phones).toEqual(["f"]);
    expect((await pronouncePhrase(["под", "окном"], vocab))[0].phones.at(-1)).toBe("d");
    expect((await pronouncePhrase(["под", "столом"], vocab))[0].phones.at(-1)).toBe("t");
  });

  test("clitics give up their stress, except in set phrases", async () => {
    const { vocabulary } = await loadVoice();
    const stresses = async (...words: string[]) => (await pronouncePhrase(words, vocabulary)).map(p => p.stress >= 0);
    expect(await stresses("до", "завтра")).toEqual([false, true]);
    expect(await stresses("за", "город")).toEqual([true, false]);
    expect(await stresses("ни", "за", "что")).toEqual([true, false, true]);
  });
});
