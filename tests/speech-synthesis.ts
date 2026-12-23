import { expect, test } from "#test";
import { synthesize, synthesizeStream, textToDiphones } from "../src/index.ts";

function peak(samples: Int16Array) {
  let max = 0;
  for (const value of samples) max = Math.max(max, Math.abs(value));
  return max;
}

test("blank input produces neither phonemes nor PCM blocks", async () => {
  expect(await textToDiphones(" \n")).toEqual([]);
  expect((await synthesize(" \n")).samples).toHaveLength(0);
  expect((await synthesizeStream(" \n").next()).done).toBe(true);
});

test("diphones form a connected chain bounded by pauses for each phrase", async () => {
  const chain = await textToDiphones("Мама.");
  expect(chain[0]).toMatch(/^pau-m/);
  expect(chain.at(-1)).toMatch(/-pau$/);
  for (let i = 1; i < chain.length; i++) {
    expect(chain[i].split("-")[0]).toBe(chain[i - 1].split("-")[1]);
  }
  expect(await textToDiphones('<speak>Мама.<break/>Мама.</speak>')).toEqual([...chain, ...chain]);
});

test("dictionary pronunciation precedes guessing but not explicit stress", async () => {
  expect(await textToDiphones("пися в попе")).toEqual([
    "pau-pj", "pj-i", "i-s", "s-ax", "ax-f", "f-p", "p-a", "a-pj", "pj-e", "e-pau",
  ]);
  expect(await textToDiphones("пися́")).toContain("sj-a");
  expect(await textToDiphones("шоссе")).toContain("s-eh");
});

test("period and exclamation share the falling contour", async () => {
  expect((await synthesize("Привет!")).samples).toEqual((await synthesize("Привет.")).samples);
});

test.each(["Привет!", "Как дела?"])("retains a quiet tail after the final phone in %s", async text => {
  const { samples, rate } = await synthesize(text);
  const tail = samples.subarray(-Math.round(0.025 * rate));
  let energy = 0;
  for (const x of tail) energy += x * x;
  expect(Math.sqrt(energy / tail.length)).toBeLessThan(20);
});

test("peak and SSML volume scale speech without wrapping signed PCM", async () => {
  const { samples } = await synthesize("Мама.", { peak: 12000 });
  expect(samples).toBeInstanceOf(Int16Array);
  expect(peak(samples)).toBe(12000);
  expect(Math.abs(samples[0])).toBeLessThan(20);
  expect(Math.abs(samples.at(-1)!)).toBeLessThan(20);
  const quiet = await synthesize('<speak><prosody volume="50%">Мама.</prosody></speak>', { peak: 12000 });
  expect(peak(quiet.samples)).toBe(6000);
  expect(peak((await synthesize("Мама.", { peak: 50000 })).samples)).toBe(32767);
  const muted = await synthesize("Мама.", { peak: -1 });
  expect(muted.samples).toEqual(new Int16Array(samples.length));
});

test("explicit breaks replace punctuation silence and retain their duration at double speed", async () => {
  const options = { speed: 2 };
  const { samples, rate } = await synthesize("Мама.", options);
  const plain = (await synthesize("Мама. Мама.", options)).samples;
  expect(plain.length).toBe(2 * samples.length + 6614);
  const gap = Math.round(0.1 * rate);
  const expected = new Int16Array(2 * samples.length + 3 * gap);
  expected.set(samples, gap);
  expected.set(samples, samples.length + 2 * gap);
  const text = '<speak><break time="100ms"/>Мама.<break time="100ms"/>Мама.<break time="100ms"/></speak>';
  expect((await synthesize(text, options)).samples).toEqual(expected);
});

test("fragmented SSML streams a single phrase and edge breaks in blocks of at most 20 ms", async () => {
  const pieces = ["<spe", 'ak><break time="35ms"/>При', "вет!", '<break time="5ms"/>', "</speak>"];
  async function* input() {
    yield* pieces;
  }
  const options = { peak: 7500 };
  const pcm = await synthesize(pieces.join(""), options);
  let offset = 0;
  for await (const { rate, samples } of synthesizeStream(input(), options)) {
    expect(rate).toBe(pcm.rate);
    expect(samples.length).toBeGreaterThan(0);
    expect(samples.length).toBeLessThanOrEqual(Math.round(rate * 0.02));
    expect(samples).toEqual(pcm.samples.subarray(offset, offset + samples.length));
    offset += samples.length;
  }
  expect(offset).toBe(pcm.samples.length);
});

test("stopping playback closes the input before requesting another phrase", async () => {
  let closed = false;
  async function* input() {
    try {
      yield "Привет!";
      throw new Error("read past the first phrase");
    } finally {
      closed = true;
    }
  }
  for await (const block of synthesizeStream(input())) {
    expect(block.samples.length).toBeGreaterThan(0);
    break;
  }
  expect(closed).toBe(true);
});

test("concurrent synthesis keeps different requests independent", async () => {
  const texts = ["Привет, мир!", "Мама."];
  const results = await Promise.all(texts.map(text => synthesize(text)));
  for (const [i, result] of results.entries()) {
    expect(result.samples).toEqual((await synthesize(texts[i])).samples);
  }
});

test("inline markup neither splits the sentence nor hides its context from numbers", async () => {
  const words = (text: string) => textToDiphones(text);
  expect(await words("<speak>Приходи к <emphasis>8</emphasis> <prosody rate='slow'>марта</prosody>.</speak>")).toEqual(await words("Приходи к 8 марта."));
  expect(await words("<speak>Это <emphasis>важно</emphasis>?</speak>")).toEqual(await words("Это важно?"));
  const plain = await synthesize("Это очень важно?");
  expect((await synthesize('<speak>Это <emphasis level="none">очень</emphasis> важно?</speak>')).samples).toEqual(plain.samples);
});

test("volume and rate change only the marked words", async () => {
  const plain = (await synthesize("Мама мыла раму.")).samples;
  const quiet = (await synthesize('<speak>Мама мыла <prosody volume="0%">раму</prosody>.</speak>')).samples;
  expect(quiet.length).toBe(plain.length);
  expect(quiet.subarray(0, 10000)).toEqual(plain.subarray(0, 10000));
  expect(peak(quiet.subarray(-5000))).toBe(0);
  const slow = (await synthesize('<speak>Мама мыла <prosody rate="50%">раму</prosody>.</speak>')).samples;
  expect(slow.length).toBeGreaterThan(plain.length * 1.2);
  expect(slow.length).toBeLessThan(plain.length * 1.7);
  expect(slow.subarray(0, 10000)).toEqual(plain.subarray(0, 10000));
});
