/**
 * AniDoa — tests/translator.test.js
 * اختبارات محرك الترجمة في src/translator.js (بدون استدعاءات شبكة).
 * Node built-ins فقط — بدون أي اعتماديات.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  cleanGeminiJson,
  chunkCues,
  buildPrompt,
  computeRetryDelay,
  getGenerationConfig,
  getActiveModel,
  translateSubtitles,
  groupCuesIntoSentences,
  distributeTranslation,
  DEFAULT_GEMINI_MODEL,
} from "../src/translator.js";

describe("cleanGeminiJson", () => {
  it("parses a plain JSON array of strings", () => {
    const parsed = cleanGeminiJson('["مرحبا", "أهلاً"]');
    assert.deepEqual(parsed, ["مرحبا", "أهلاً"]);
  });

  it("strips ```json fences", () => {
    const raw = '```json\n["مرحبا"]\n```';
    const parsed = cleanGeminiJson(raw);
    assert.deepEqual(parsed, ["مرحبا"]);
  });

  it("extracts the array from surrounding prose", () => {
    const raw = 'Here is the translation:\n["x"]\nHope this helps.';
    const parsed = cleanGeminiJson(raw);
    assert.deepEqual(parsed, ["x"]);
  });

  it("extracts text from legacy object arrays", () => {
    const parsed = cleanGeminiJson('[{"start":1,"end":2,"text":"مرحبا"}]');
    assert.deepEqual(parsed, ["مرحبا"]);
  });

  it("repairs unquoted Arabic text values (the malformed JSON seen live)", () => {
    const raw = '[{"start":1,"end":2,"text":يعلمون أنه},{"start":3,"end":4,"text":لا يعلمون}]';
    const parsed = cleanGeminiJson(raw);
    assert.deepEqual(parsed, ["يعلمون أنه", "لا يعلمون"]);
  });

  it("throws when no JSON array is present", () => {
    assert.throws(() => cleanGeminiJson("no json here"), /مصفوفة JSON/);
    assert.throws(() => cleanGeminiJson(""), /فارغ/);
  });
});

describe("chunkCues", () => {
  function makeCues(n) {
    const cues = [];
    for (let i = 0; i < n; i++) {
      cues.push({ start: i, end: i + 1, text: "line " + i });
    }
    return cues;
  }

  it("splits 120 cues into 3 chunks of 50/50/20", () => {
    const chunks = chunkCues(makeCues(120), 50, 2);
    assert.equal(chunks.length, 3);
    assert.equal(chunks[0].chunk.length, 50);
    assert.equal(chunks[1].chunk.length, 50);
    assert.equal(chunks[2].chunk.length, 20);
  });

  it("attaches the last 2 lines of the previous chunk as context only", () => {
    const cues = makeCues(120);
    const chunks = chunkCues(cues, 50, 2);
    assert.deepEqual(chunks[0].context, []);
    assert.deepEqual(chunks[1].context, [cues[48], cues[49]]);
    assert.deepEqual(chunks[2].context, [cues[98], cues[99]]);
  });

  it("excludes context lines from the chunk payload", () => {
    const cues = makeCues(120);
    const chunks = chunkCues(cues, 50, 2);
    assert.deepEqual(chunks[1].chunk[0], cues[50]);
    assert.deepEqual(chunks[1].chunk[49], cues[99]);
    assert.deepEqual(chunks[2].chunk[0], cues[100]);
  });

  it("handles a single small chunk with no context", () => {
    const chunks = chunkCues(makeCues(5), 50, 2);
    assert.equal(chunks.length, 1);
    assert.equal(chunks[0].chunk.length, 5);
    assert.deepEqual(chunks[0].context, []);
  });
});

describe("buildPrompt", () => {
  it("contains the Donghua glossary and the string-array format instruction", () => {
    const prompt = buildPrompt(
      [{ start: 1, end: 2, text: "Qi flows through the sect." }],
      []
    );
    assert.ok(prompt.includes("تشي"));
    assert.ok(prompt.includes("صقل"));
    assert.ok(prompt.includes("طائفة"));
    assert.ok(prompt.includes("تكوين النواة"));
    assert.ok(prompt.includes("الروح الوليدة"));
    assert.ok(prompt.includes('["الترجمة الأولى"'));
    assert.ok(prompt.includes("لا تضع أرقام التوقيتات"));
  });

  it("marks context as context-only", () => {
    const prompt = buildPrompt(
      [{ start: 10, end: 11, text: "New line." }],
      [{ start: 8, end: 9, text: "Previous line." }]
    );
    assert.ok(prompt.includes("سياق فقط"));
    assert.ok(prompt.includes("Previous line."));
    assert.ok(prompt.includes("New line."));
  });
});

describe("computeRetryDelay", () => {
  it("grows with the attempt number (base 2000/5000/10000ms × jitter 0.5–1.5)", () => {
    for (let i = 0; i < 20; i++) {
      const first = computeRetryDelay(0, null);
      assert.ok(first >= 1000 && first <= 3000, "attempt 0 delay out of range: " + first);
      const third = computeRetryDelay(2, null);
      assert.ok(third >= 5000 && third <= 15000, "attempt 2 delay out of range: " + third);
    }
    const second = computeRetryDelay(1, null);
    assert.ok(second >= 2500 && second <= 7500, "attempt 1 delay out of range: " + second);
  });

  it("honors the Retry-After header in seconds", () => {
    assert.equal(computeRetryDelay(0, "5"), 5000);
    assert.equal(computeRetryDelay(1, "2"), 2000);
    assert.equal(computeRetryDelay(0, 3), 3000);
  });

  it("caps Retry-After at 30000ms", () => {
    assert.equal(computeRetryDelay(0, "120"), 30000);
    assert.equal(computeRetryDelay(0, "45"), 30000);
    assert.equal(computeRetryDelay(0, "30"), 30000);
  });

  it("falls back to backoff for invalid Retry-After values", () => {
    const delay = computeRetryDelay(0, "not-a-number");
    assert.ok(delay >= 1000 && delay <= 3000);
    const zeroDelay = computeRetryDelay(0, "0");
    assert.ok(zeroDelay >= 1000 && zeroDelay <= 3000);
  });
});

describe("getGenerationConfig", () => {
  it("contains NO deprecated sampling params (temperature / top_p / top_k)", () => {
    const config = getGenerationConfig();
    assert.ok(!("temperature" in config), "temperature must not be sent to Gemini 3.5 models");
    assert.ok(!("top_p" in config), "top_p must not be sent to Gemini 3.5 models");
    assert.ok(!("top_k" in config), "top_k must not be sent to Gemini 3.5 models");
    assert.ok(!("topP" in config), "topP must not be sent to Gemini 3.5 models");
    assert.ok(!("topK" in config), "topK must not be sent to Gemini 3.5 models");
  });

  it("keeps maxOutputTokens and JSON response mode with a string-array schema", () => {
    const config = getGenerationConfig();
    assert.equal(config.maxOutputTokens, 8192);
    assert.equal(config.responseMimeType, "application/json");
    assert.equal(config.responseSchema.type, "ARRAY");
    assert.equal(config.responseSchema.items.type, "STRING");
  });
});

describe("translateSubtitles fallback", () => {
  it("never fails the whole episode: stubborn batches fall back to single lines", async () => {
    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = async (url, options) => {
        const body = JSON.parse(String(options.body || "{}"));
        const prompt = String((body.contents && body.contents[0] && body.contents[0].parts && body.contents[0].parts[0] && body.contents[0].parts[0].text) || "");
        const sizeMatch = prompt.match(/(\d+) سطراً/);
        const size = sizeMatch ? Number(sizeMatch[1]) : 0;
        // الدفعات الكبيرة والصغيرة ترجع عدداً ناقصاً دائماً؛ السطر الواحد ينجح.
        const count = size === 1 ? 1 : Math.max(0, size - 1);
        const items = Array.from({ length: count }, () => "ترجمة");
        return {
          ok: true,
          status: 200,
          headers: { get: () => null },
          json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(items) }] } }] }),
        };
      };
      const cues = Array.from({ length: 12 }, (_, i) => ({ start: i, end: i + 1, text: "line " + i }));
      const translated = await translateSubtitles(cues, { GEMINI_API_KEY: "test-key" });
      assert.equal(translated.length, 12);
      assert.ok(translated.every((c) => c.text === "ترجمة"));
      assert.equal(translated[0].start, 0);
      assert.equal(translated[11].end, 12);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe("getActiveModel", () => {
  it("defaults to gemini-3.5-flash-lite", () => {
    assert.equal(DEFAULT_GEMINI_MODEL, "gemini-3.5-flash-lite");
    assert.equal(getActiveModel({}), "gemini-3.5-flash-lite");
    assert.equal(getActiveModel(undefined), "gemini-3.5-flash-lite");
    assert.equal(getActiveModel({ GEMINI_MODEL: "" }), "gemini-3.5-flash-lite");
  });

  it("honors the GEMINI_MODEL override", () => {
    assert.equal(getActiveModel({ GEMINI_MODEL: "custom-model" }), "custom-model");
    assert.equal(getActiveModel({ GEMINI_MODEL: "  spaced-model  " }), "spaced-model");
  });
});

describe("groupCuesIntoSentences (2026-12-08)", () => {
  it("groups mid-sentence fragments until a sentence ends", () => {
    const cues = [
      { start: 0, end: 2, text: "The king fled" },
      { start: 2, end: 4, text: "the mountain" },
      { start: 4, end: 6, text: "when his life was" },
      { start: 6, end: 8, text: "almost gone." },
      { start: 8, end: 10, text: "He rose again." },
    ];
    const groups = groupCuesIntoSentences(cues);
    assert.equal(groups.length, 2);
    assert.equal(groups[0].length, 4);
    assert.equal(groups[1].length, 1);
    assert.equal(groups[0][3].text, "almost gone.");
  });

  it("caps a group at 6 cues even without a sentence end", () => {
    const cues = Array.from({ length: 8 }, (_, i) => ({ start: i, end: i + 1, text: "word " + i }));
    const groups = groupCuesIntoSentences(cues);
    assert.equal(groups.length, 2);
    assert.equal(groups[0].length, 6);
    assert.equal(groups[1].length, 2);
  });

  it("returns [] for empty input", () => {
    assert.deepEqual(groupCuesIntoSentences([]), []);
    assert.deepEqual(groupCuesIntoSentences(null), []);
  });
});

describe("distributeTranslation (2026-12-08)", () => {
  it("splits a full-sentence translation across its cues without empty parts", () => {
    const cues = [
      { start: 0, end: 2, text: "The king fled" },
      { start: 2, end: 4, text: "the mountain." },
    ];
    const parts = distributeTranslation("ترجمة الجملة الأولى كاملة", cues);
    assert.equal(parts.length, 2);
    assert.ok(parts.every((p) => p.length > 0), "no cue may come out empty");
    assert.equal(parts.join(" "), "ترجمة الجملة الأولى كاملة");
  });

  it("repeats the whole text on every cue when words are fewer than cues", () => {
    const cues = [
      { start: 0, end: 1, text: "a" },
      { start: 1, end: 2, text: "b" },
      { start: 2, end: 3, text: "c" },
    ];
    assert.deepEqual(distributeTranslation("كلمة واحدة", cues), ["كلمة واحدة", "كلمة واحدة", "كلمة واحدة"]);
  });

  it("returns empty strings for an empty translation", () => {
    const cues = [{ start: 0, end: 1, text: "a" }];
    assert.deepEqual(distributeTranslation("", cues), [""]);
  });
});

describe("translateSubtitles sentence grouping (2026-12-08)", () => {
  it("translates whole sentences, then distributes them back to the original timings", async () => {
    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = async (url, options) => {
        const body = JSON.parse(String(options.body || "{}"));
        const prompt = String(
          (body.contents && body.contents[0] && body.contents[0].parts && body.contents[0].parts[0] && body.contents[0].parts[0].text) || ""
        );
        const sizeMatch = prompt.match(/(\d+) سطراً/);
        const size = sizeMatch ? Number(sizeMatch[1]) : 0;
        const items =
          size === 2
            ? ["ترجمة الجملة الأولى كاملة", "ترجمة الجملة الثانية كاملة"]
            : Array.from({ length: size }, () => "ترجمة");
        return {
          ok: true,
          status: 200,
          headers: { get: () => null },
          json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(items) }] } }] }),
        };
      };
      const cues = [
        { start: 0, end: 2, text: "The king fled" },
        { start: 2, end: 4, text: "the mountain." },
        { start: 4, end: 6, text: "He rose" },
        { start: 6, end: 8, text: "again." },
      ];
      const translated = await translateSubtitles(cues, { GEMINI_API_KEY: "test-key" });
      assert.equal(translated.length, 4, "same number of cues, same timings");
      assert.equal(translated[0].start, 0);
      assert.equal(translated[1].end, 4);
      assert.equal(translated[2].start, 4);
      assert.equal(translated[3].end, 8);
      assert.ok(translated.every((c) => c.text.length > 0), "no empty cue");
      assert.equal(translated[0].text, "ترجمة الجملة");
      assert.equal(translated[1].text, "الأولى كاملة");
      assert.equal(translated[2].text, "ترجمة الجملة");
      assert.equal(translated[3].text, "الثانية كاملة");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
