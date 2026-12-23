import { expect, test } from "#test";
import { SpeechReader, type SpeechOptions } from "../src/ssml.ts";

const normal = { pitch: 1, speed: 1, intonation: 1, volume: 1 };
const speech = (text: string, settings = normal, cut = false) => ({ spans: [{ text, settings }], cut });
const parse = (text: string, options: SpeechOptions = {}) => [...new SpeechReader(options).feed(text, true)];

test("only a leading speak tag enables automatic markup parsing", () => {
  const literal = "<speak>А &amp; Б</speak>";
  expect(parse(literal, { ssml: false })).toEqual([speech(literal)]);
  expect(parse(`Пример: ${literal}`)).toEqual([speech(`Пример: ${literal}`)]);
  expect(parse("<break/>", { ssml: true })).toEqual([{ silence: 250 }]);
});

test("XML entities decode once and escaped tags stay literal", () => {
  expect(parse(`<speak>&quot;А&amp;Б&quot; &lt;break/&gt; &apos;&amp;lt;</speak>`)).toEqual([
    speech(`"А&Б" <break/> '&lt;`),
  ]);
});

test("character-sized chunks preserve markup detection, quoted attributes, entities and scope", () => {
  const reader = new SpeechReader({});
  const input = `  <speak xml:lang="ru-RU"><prosody rate='slow'>А&amp;</prosody><break time="0.35s"/>Конец</speak>`;
  const sections = [];
  for (const char of input) sections.push(...reader.feed(char, false, true));
  expect(sections).toEqual([
    speech("А&", { ...normal, speed: 0.8 }),
    { silence: 350 },
    speech("Конец"),
  ]);
  expect([...reader.feed("", true, true)]).toEqual([]);
});

test("nested prosody and emphasis compose with caller settings and restore each parent", () => {
  const base = { ...normal, speed: 0.8, intonation: 1.5 };
  const outer = { pitch: Math.SQRT2, speed: 1, intonation: 0.75, volume: 0.1 };
  const input = `<speak><prosody pitch="+6st" rate="+25%" range="50%" volume="-20dB"><emphasis level="strong">Важно</emphasis>Дальше</prosody>Конец</speak>`;
  expect(parse(input, { speed: base.speed, intonation: base.intonation })).toEqual([{ cut: false, spans: [
    { text: "Важно", settings: { ...outer, pitch: outer.pitch * 1.08 ** 2, speed: 0.93 ** 2, volume: outer.volume * 1.15 ** 2 } },
    { text: "\nДальше", settings: outer },
    { text: "\nКонец", settings: base },
  ] }]);
});

test("explicit break duration overrides strength and is independent of speech rate", () => {
  const input = `<break strength="none"/><break strength="strong"/><break strength="weak" time="125ms"/><break time="60s"/>`;
  expect(parse(input, { ssml: true, speed: 2 })).toEqual([
    { silence: 0 }, { silence: 420 }, { silence: 125 }, { silence: 60000 },
  ]);
});

test("streaming keeps initials, abbreviations, decimals and times together, flushing only complete sentences", () => {
  const reader = new SpeechReader({});
  const push = (piece: string, final = false) => [...reader.feed(piece, final, true)];
  expect(push("А. Иванов, ул. Ленина, 3,")).toEqual([]);
  expect(push("5 в 12:")).toEqual([]);
  expect(push("30! Потом\nещё")).toEqual([speech("А. Иванов, ул. Ленина, 3,5 в 12:30!")]);
  expect(push("", true)).toEqual([speech("Потом\nещё")]);
});

test("a streamed line break waits only while the sentence may go on", () => {
  const reader = new SpeechReader({});
  const push = (piece: string) => [...reader.feed(piece, false, true)];
  expect(push("Мама мыла\n")).toEqual([]);
  expect(push("Папа спал\n")).toEqual([speech("Мама мыла\n")]);
  expect(push("\n")).toEqual([speech("Папа спал\n")]);
  expect(push("молоко\n")).toEqual([speech("молоко\n")]);
});

test("long streamed text cuts at whitespace rather than inside a word", () => {
  const reader = new SpeechReader({});
  const word = "а".repeat(1005);
  expect([...reader.feed(word, false, true)]).toEqual([]);
  expect([...reader.feed(" конец", true, true)]).toEqual([speech(`${word} `, normal, true), speech("конец")]);
});

test("incomplete markup is buffered until final input or the tag size limit", () => {
  const reader = new SpeechReader({ ssml: true });
  expect([...reader.feed("Текст<break")]).toEqual([]);
  expect(() => [...reader.feed("", true)]).toThrow(SyntaxError);
  expect(() => [...new SpeechReader({ ssml: true }).feed("<" + "a".repeat(4096))]).toThrow(SyntaxError);
});

test.each([
  "<speak><speak/></speak>", "<speak>текст", "<speak/> </prosody>", "<speak></speak>лишнее",
  "<prosody></emphasis>", "<audio/>", "<break>", '<break time="1s" time="2s"/>',
  '<break time="5min"/>', '<prosody rate="2st"/>', '<prosody speed="fast"/>', '<emphasis level="loud"/>',
])("rejects invalid markup: %s", input => {
  expect(() => parse(input, { ssml: true })).toThrow(SyntaxError);
});

test("rejects out-of-range options, cumulative prosody and excessive pauses", () => {
  for (const options of [{ pitch: NaN }, { speed: 0.49 }, { intonation: 2.1 }]) {
    expect(() => new SpeechReader(options)).toThrow(RangeError);
  }
  expect(() => parse('<prosody pitch="high"/>', { ssml: true, pitch: 1.8 })).toThrow(RangeError);
  expect(() => parse('<break time="60001ms"/>', { ssml: true })).toThrow(RangeError);
});

test("inline tags keep a sentence together with the punctuation after them", () => {
  const text = (input: string) => parse(input).map(section => "silence" in section ? section.silence : section.spans.map(span => span.text).join("|"));
  expect(text("<speak>Это <emphasis>очень</emphasis> важно? Да.</speak>")).toEqual(["Это |очень| важно?", "Да."]);
  expect(text("<speak>Это <emphasis>важно</emphasis>? <prosody rate='slow'>Да.</prosody> Нет.</speak>")).toEqual(["Это |важно|?", "Да.", "Нет."]);
});

test("a break leaves the sentence open only when it goes on with a small letter", () => {
  const cut = (input: string) => parse(input).flatMap(section => "cut" in section ? [section.cut] : []);
  expect(cut('<speak>Мама <break/>мыла раму</speak>')).toEqual([true, false]);
  expect(cut('<speak>Заголовок<break/><emphasis>Текст</emphasis></speak>')).toEqual([false, false]);
  expect(cut('<speak>Конец<break/></speak>')).toEqual([false]);
});
