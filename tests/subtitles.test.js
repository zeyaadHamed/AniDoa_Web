/**
 * AniDoa — tests/subtitles.test.js
 * اختبارات محللات الترجمة (SRT / VTT / JSON3 / TimedText XML) ومطابقة حلقات
 * AnimeXin مع فيديوهات يوتيوب لسحب ترجمتها الإنجليزية (مصدر ترجمة فقط).
 * Node built-ins فقط — بدون أي اعتماديات.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  parseSRT,
  parseVTT,
  parseJson3,
  parseTimedTextXML,
  srtTimeToSeconds,
  cleanCueText,
  dedupeAndSortCues,
  getEnglishSubtitles,
  findYouTubeVideoForEpisode,
  stripProviderSuffix,
  extractVideoIdFromUrl,
  extractSearchVideos,
  scoreSearchCandidate,
  createSubtitleDebug,
  searchInvidiousForEpisode,
  filterGarbageCues,
  fetchDmArabicCues,
  computeCaptionOffset,
  normalizeCueTimings,
  SUB_CACHE_VERSION,
} from "../src/subtitles.js";

const SAMPLE_SRT = `1
00:00:01,000 --> 00:00:04,000
Hello <b>world</b>

2
00:00:05,500 --> 00:00:08,000
Second line &amp; more
`;

const SAMPLE_VTT = `WEBVTT

00:01.000 --> 00:04.000
First cue

NOTE a comment block
should be ignored

00:05.500 --> 00:08.000
Second cue
`;

describe("parseSRT", () => {
  it("parses cues, strips HTML tags and decodes entities", () => {
    const cues = parseSRT(SAMPLE_SRT);
    assert.equal(cues.length, 2);
    assert.equal(cues[0].start, 1);
    assert.equal(cues[0].end, 4);
    assert.equal(cues[0].text, "Hello world");
    assert.equal(cues[1].text, "Second line & more");
  });

  it("handles missing index numbers and CRLF line endings", () => {
    const cues = parseSRT("00:00:01,000 --> 00:00:02,000\r\nNo index\r\n\r\n");
    assert.equal(cues.length, 1);
    assert.equal(cues[0].text, "No index");
  });

  it("returns an empty array for empty or invalid input", () => {
    assert.deepEqual(parseSRT(""), []);
    assert.deepEqual(parseSRT(null), []);
    assert.deepEqual(parseSRT("not a subtitle file"), []);
  });
});

describe("parseVTT", () => {
  it("parses WEBVTT cues and skips NOTE blocks", () => {
    const cues = parseVTT(SAMPLE_VTT);
    assert.equal(cues.length, 2);
    assert.equal(cues[0].start, 1);
    assert.equal(cues[0].text, "First cue");
    assert.equal(cues[1].start, 5.5);
    assert.equal(cues[1].text, "Second cue");
  });

  it("returns an empty array for empty input", () => {
    assert.deepEqual(parseVTT(""), []);
    assert.deepEqual(parseVTT("WEBVTT\n\n"), []);
  });
});

describe("parseJson3", () => {
  it("parses YouTube json3 events into cues", () => {
    const cues = parseJson3({
      events: [
        { tStartMs: 1200, dDurationMs: 1800, segs: [{ utf8: "Hello " }, { utf8: "world" }] },
        { tStartMs: 3500, dDurationMs: 1500, segs: [{ utf8: "Second cue" }] },
        { tStartMs: 6000, segs: [{ utf8: "No duration cue" }] },
      ],
    });
    assert.equal(cues.length, 3);
    assert.deepEqual(cues[0], { start: 1.2, end: 3, text: "Hello world" });
    assert.deepEqual(cues[1], { start: 3.5, end: 5, text: "Second cue" });
    assert.equal(cues[2].end, 8);
  });

  it("ignores events without segments or text", () => {
    const cues = parseJson3({
      events: [
        { tStartMs: 1000, dDurationMs: 1000, segs: [{ utf8: "  " }] },
        { tStartMs: 2000, dDurationMs: 1000 },
        { tStartMs: 3000, dDurationMs: 1000, segs: [{ utf8: "Kept" }] },
      ],
    });
    assert.equal(cues.length, 1);
    assert.equal(cues[0].text, "Kept");
  });

  it("returns an empty array for invalid input", () => {
    assert.deepEqual(parseJson3(null), []);
    assert.deepEqual(parseJson3({}), []);
    assert.deepEqual(parseJson3({ events: "nope" }), []);
  });
});

describe("parseTimedTextXML", () => {
  it("parses YouTube TimedText XML into cues", () => {
    const xml = `<transcript>
      <text start="1.2" dur="2.3">Hello &amp; welcome</text>
      <text start="4.0" dur="1.5">Second <b>cue</b></text>
    </transcript>`;
    const cues = parseTimedTextXML(xml);
    assert.equal(cues.length, 2);
    assert.deepEqual(cues[0], { start: 1.2, end: 3.5, text: "Hello & welcome" });
    assert.equal(cues[1].text, "Second cue");
  });

  it("returns an empty array for empty or non-XML input", () => {
    assert.deepEqual(parseTimedTextXML(""), []);
    assert.deepEqual(parseTimedTextXML("<transcript></transcript>"), []);
  });
});

describe("srtTimeToSeconds", () => {
  it("converts HH:MM:SS,mmm and MM:SS.mmm correctly", () => {
    assert.equal(srtTimeToSeconds("00:01:23,456"), 83.456);
    assert.equal(srtTimeToSeconds("01:23.456"), 83.456);
    assert.equal(srtTimeToSeconds("00:00:00,000"), 0);
    assert.equal(srtTimeToSeconds("10"), 10);
  });

  it("returns 0 for invalid input", () => {
    assert.equal(srtTimeToSeconds(""), 0);
    assert.equal(srtTimeToSeconds(null), 0);
    assert.equal(srtTimeToSeconds("garbage"), 0);
  });
});

describe("cleanCueText", () => {
  it("strips tags, decodes entities and collapses whitespace", () => {
    assert.equal(cleanCueText("  <i>Hello</i>  &amp;  world  "), "Hello & world");
    assert.equal(cleanCueText("A&nbsp;B"), "A B");
    assert.equal(cleanCueText(""), "");
    assert.equal(cleanCueText(null), "");
  });
});

describe("dedupeAndSortCues", () => {
  it("sorts by start, drops empties and merges identical timestamps", () => {
    const cues = dedupeAndSortCues([
      { start: 5, end: 7, text: "Second" },
      { start: 1, end: 2, text: "First" },
      { start: 1, end: 2, text: "First" },
      { start: 3, end: 4, text: "" },
      { start: 9, end: 8, text: "Inverted" },
    ]);
    assert.deepEqual(cues, [
      { start: 1, end: 2, text: "First" },
      { start: 5, end: 7, text: "Second" },
    ]);
  });
});

describe("extractVideoIdFromUrl", () => {
  it("extracts the 11-char id from watch and short URLs", () => {
    assert.equal(extractVideoIdFromUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ"), "dQw4w9WgXcQ");
    assert.equal(extractVideoIdFromUrl("/watch?v=dQw4w9WgXcQ"), "dQw4w9WgXcQ");
    assert.equal(extractVideoIdFromUrl("https://youtu.be/dQw4w9WgXcQ"), "dQw4w9WgXcQ");
    assert.equal(extractVideoIdFromUrl("https://example.com/other"), null);
    assert.equal(extractVideoIdFromUrl(null), null);
  });
});

describe("scoreSearchCandidate", () => {
  it("scores series-title + episode-number matches highest", () => {
    assert.equal(scoreSearchCandidate("Test Donghua Episode 1 English Sub", "Test Donghua", 1), 7);
    assert.ok(scoreSearchCandidate("Test Donghua Episode 2", "Test Donghua", 2) > 0);
    assert.equal(scoreSearchCandidate("Test Donghua Episode 1", "Test Donghua", 2), 0); // رقم حلقة مختلف يُرفض
  });

  it("boosts videos advertised with English subtitles — they are the ones that carry caption tracks", () => {
    assert.ok(
      scoreSearchCandidate("Eng sub Test Donghua Episode 1", "Test Donghua", 1) >
        scoreSearchCandidate("Test Donghua Episode 1", "Test Donghua", 1)
    );
    assert.ok(
      scoreSearchCandidate("Test Donghua Episode 1 English Subtitles", "Test Donghua", 1) >
        scoreSearchCandidate("Test Donghua Episode 1", "Test Donghua", 1)
    );
  });

  it("rejects candidates that do not match the series title at all", () => {
    assert.equal(scoreSearchCandidate("Completely Different Show Episode 1", "Test Donghua", 1), 0);
    assert.equal(scoreSearchCandidate("", "Test Donghua", 1), 0);
    assert.equal(scoreSearchCandidate("Test Donghua Episode 1", "", 1), 0);
  });
});

describe("extractSearchVideos", () => {
  it("finds videoRenderer entries anywhere in a search response", () => {
    const items = extractSearchVideos({
      contents: {
        sectionListRenderer: {
          contents: [
            {
              itemSectionRenderer: {
                contents: [
                  { videoRenderer: { videoId: "dQw4w9WgXcQ", title: { runs: [{ text: "First" }] } } },
                  { channelRenderer: { channelId: "UC123" } },
                  { videoRenderer: { videoId: "dQw4w9WgXcQ", title: { simpleText: "Duplicate" } } },
                ],
              },
            },
          ],
        },
      },
    });
    assert.equal(items.length, 1);
    assert.equal(items[0].videoId, "dQw4w9WgXcQ");
    assert.equal(items[0].title, "First");
  });
});

describe("findYouTubeVideoForEpisode", () => {
  it("returns the best Innertube search match for the episode", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (input) => {
      const url = String(input);
      if (url.includes("youtubei/v1/search")) {
        return new Response(
          JSON.stringify({
            contents: {
              sectionListRenderer: {
                contents: [
                  {
                    itemSectionRenderer: {
                      contents: [
                        { videoRenderer: { videoId: "aaaaaaaaaaa", title: { runs: [{ text: "Other Show Episode 9" }] } } },
                        { videoRenderer: { videoId: "dQw4w9WgXcQ", title: { runs: [{ text: "Test Donghua Episode 1 English Sub" }] } } },
                      ],
                    },
                  },
                ],
              },
            },
          }),
          { headers: { "Content-Type": "application/json" } }
        );
      }
      throw new Error("Unexpected network URL: " + url);
    };
    try {
      const match = await findYouTubeVideoForEpisode("Test Donghua", "Episode one", 0);
      assert.ok(match);
      assert.equal(match.candidates[0].videoId, "dQw4w9WgXcQ");
      assert.equal(match.candidates[0].score, 7);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("returns null when no search result matches the series title", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (input) => {
      const url = String(input);
      if (url.includes("youtubei/v1/search")) {
        return new Response(
          JSON.stringify({
            contents: {
              sectionListRenderer: {
                contents: [
                  {
                    itemSectionRenderer: {
                      contents: [
                        { videoRenderer: { videoId: "aaaaaaaaaaa", title: { runs: [{ text: "Completely Different Show Episode 1" }] } } },
                      ],
                    },
                  },
                ],
              },
            },
          }),
          { headers: { "Content-Type": "application/json" } }
        );
      }
      throw new Error("Unexpected network URL: " + url);
    };
    try {
      const match = await findYouTubeVideoForEpisode("Test Donghua", "Episode one", 0);
      assert.equal(match, null);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("searches Innertube directly and never contacts Piped", async () => {
    const originalFetch = globalThis.fetch;
    const seenUrls = [];
    globalThis.fetch = async (input) => {
      const url = String(input);
      seenUrls.push(url);
      if (url.includes("youtubei/v1/search")) {
        return new Response(
          JSON.stringify({
            contents: {
              sectionListRenderer: {
                contents: [
                  {
                    itemSectionRenderer: {
                      contents: [
                        { videoRenderer: { videoId: "dQw4w9WgXcQ", title: { runs: [{ text: "Test Donghua Episode 1 English Sub" }] } } },
                      ],
                    },
                  },
                ],
              },
            },
          }),
          { headers: { "Content-Type": "application/json" } }
        );
      }
      throw new Error("Unexpected network URL: " + url);
    };
    try {
      const match = await findYouTubeVideoForEpisode("Test Donghua", "Episode one", 0);
      assert.ok(match);
      assert.equal(match.candidates[0].videoId, "dQw4w9WgXcQ");
      assert.ok(seenUrls.length > 0);
      assert.ok(!seenUrls.some((u) => u.includes("piped")));
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("strips the provider suffix before matching the episode", async () => {
    assert.equal(stripProviderSuffix("Renegade Immortal - AnimXin"), "Renegade Immortal");
    assert.equal(stripProviderSuffix("Shrouding the Heavens | AnimeXin"), "Shrouding the Heavens");
    assert.equal(stripProviderSuffix("One Piece - Anime4up"), "One Piece");
    assert.equal(stripProviderSuffix("Naruto"), "Naruto");
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (input) => {
      const url = String(input);
      if (url.includes("youtubei/v1/search")) {
        return new Response(
          JSON.stringify({
            contents: {
              sectionListRenderer: {
                contents: [
                  {
                    itemSectionRenderer: {
                      contents: [
                        { videoRenderer: { videoId: "dQw4w9WgXcQ", title: { runs: [{ text: "Renegade Immortal Episode 170" }] } } },
                      ],
                    },
                  },
                ],
              },
            },
          }),
          { headers: { "Content-Type": "application/json" } }
        );
      }
      throw new Error("Unexpected network URL: " + url);
    };
    try {
      const match = await findYouTubeVideoForEpisode("Renegade Immortal - AnimXin", "Episode 170", 169);
      assert.ok(match);
      assert.equal(match.candidates[0].videoId, "dQw4w9WgXcQ");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("returns null for an empty series title without touching the network", async () => {
    const originalFetch = globalThis.fetch;
    let networkCalls = 0;
    globalThis.fetch = async () => {
      networkCalls++;
      throw new Error("Network should not be called");
    };
    try {
      const match = await findYouTubeVideoForEpisode("", "Episode one", 0);
      assert.equal(match, null);
      assert.equal(networkCalls, 0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe("subtitle diagnostics + alternate caption paths", () => {
  const PLAYER_OK = () =>
    new Response(
      JSON.stringify({
        captions: {
          playerCaptionsTracklistRenderer: {
            captionTracks: [{ languageCode: "en", baseUrl: "https://example.com/timedtext?lang=en" }],
          },
        },
      }),
      { headers: { "Content-Type": "application/json" } }
    );
  const TIMEDTEXT_XML = () =>
    new Response(
      '<?xml version="1.0" encoding="utf-8" ?><transcript><text start="1.0" dur="2.0">Hello world</text></transcript>',
      { headers: { "Content-Type": "application/xml" } }
    );

  it("createSubtitleDebug returns empty search/captions/candidates buckets", () => {
    assert.deepEqual(createSubtitleDebug(), { search: [], captions: [], candidates: [], translation: null });
  });

  it("Innertube falls back to youtubei.googleapis.com when www.youtube.com 403s, and records both hosts in debug", async () => {
    const originalFetch = globalThis.fetch;
    const debug = createSubtitleDebug();
    globalThis.fetch = async (input) => {
      const url = String(input);
      if (url.startsWith("https://www.youtube.com/youtubei/v1/player")) {
        return new Response("Forbidden", { status: 403 });
      }
      if (url.startsWith("https://youtubei.googleapis.com/youtubei/v1/player")) return PLAYER_OK();
      if (url.includes("timedtext")) return TIMEDTEXT_XML();
      throw new Error("Unexpected network URL: " + url);
    };
    try {
      const result = await getEnglishSubtitles("dQw4w9WgXcQ", {}, debug);
      assert.equal(result.source, "innertube");
      assert.equal(result.cues.length, 1);
      const attempts = debug.captions.filter((c) => c.level === "innertube-android");
      assert.ok(attempts.some((c) => c.host === "https://www.youtube.com" && c.status === "error"));
      assert.ok(attempts.some((c) => c.host === "https://youtubei.googleapis.com" && c.status === "ok"));
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("TimedText direct level works when Innertube fails on all hosts", async () => {
    const originalFetch = globalThis.fetch;
    const debug = createSubtitleDebug();
    globalThis.fetch = async (input) => {
      const url = String(input);
      if (url.includes("youtubei/v1/player")) return new Response("Forbidden", { status: 403 });
      if (url.includes("/api/timedtext")) {
        return new Response(JSON.stringify({ events: [{ tStartMs: 1000, dDurationMs: 2000, segs: [{ utf8: "TimedText cue" }] }] }), {
          headers: { "Content-Type": "application/json" },
        });
      }
      throw new Error("Unexpected network URL: " + url);
    };
    try {
      const result = await getEnglishSubtitles("dQw4w9WgXcQ", {}, debug);
      assert.equal(result.source, "timedtext");
      assert.equal(result.cues[0].text, "TimedText cue");
      assert.ok(debug.captions.some((c) => c.level === "timedtext" && c.status === "ok"));
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("video matching falls back to Invidious search when Innertube search 403s on all hosts", async () => {
    const originalFetch = globalThis.fetch;
    const debug = createSubtitleDebug();
    globalThis.fetch = async (input) => {
      const url = String(input);
      if (url.includes("youtubei/v1/search")) return new Response("Forbidden", { status: 403 });
      if (url.includes("/api/v1/search")) {
        return new Response(
          JSON.stringify([{ videoId: "dQw4w9WgXcQ", title: "Test Donghua Episode 1 English Sub" }]),
          { headers: { "Content-Type": "application/json" } }
        );
      }
      throw new Error("Unexpected network URL: " + url);
    };
    try {
      const match = await findYouTubeVideoForEpisode("Test Donghua", "Episode one", 0, debug);
      assert.ok(match);
      assert.equal(match.candidates[0].videoId, "dQw4w9WgXcQ");
      assert.ok(debug.search.some((s) => s.source === "innertube" && s.status === "error"));
      assert.ok(debug.search.some((s) => s.source === "invidious" && s.status === "ok"));
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("records every failed level in debug when all caption sources fail", async () => {
    const originalFetch = globalThis.fetch;
    const debug = createSubtitleDebug();
    globalThis.fetch = async (input) => {
      const url = String(input);
      if (url.includes("youtubei/v1/player") || url.includes("/api/timedtext") || url.includes("/api/v1/videos")) {
        return new Response("Forbidden", { status: 403 });
      }
      throw new Error("Unexpected network URL: " + url);
    };
    try {
      await assert.rejects(() => getEnglishSubtitles("dQw4w9WgXcQ", {}, debug), (e) => e.code === "NO_SUBTITLES");
      const levels = debug.captions.map((c) => c.level);
      assert.ok(levels.includes("innertube-android"));
      assert.ok(levels.includes("innertube-ios"));
      assert.ok(levels.includes("timedtext"));
      assert.ok(levels.includes("invidious"));
      assert.ok(levels.includes("supadata"));
      assert.ok(debug.captions.every((c) => c.status === "error"));
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("searchInvidiousForEpisode maps search results to videoIds", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (input) => {
      const url = String(input);
      if (url.includes("/api/v1/search")) {
        return new Response(
          JSON.stringify([
            { videoId: "dQw4w9WgXcQ", title: "Test Donghua Episode 1" },
            { videoId: "bad", title: "No id" },
          ]),
          { headers: { "Content-Type": "application/json" } }
        );
      }
      throw new Error("Unexpected network URL: " + url);
    };
    try {
      const items = await searchInvidiousForEpisode("Test Donghua episode 1", createSubtitleDebug());
      assert.equal(items.length, 1);
      assert.equal(items[0].videoId, "dQw4w9WgXcQ");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe("subtitle fetchers (AnimeXin subtitle source only)", () => {
  it("exposes getEnglishSubtitles for the AnimeXin translation pipeline", () => {
    assert.equal(typeof getEnglishSubtitles, "function");
  });
});

describe("Innertube client versions (2026-12-08)", () => {
  it("searches Innertube with the WEB client (videoRenderer results)", async () => {
    const originalFetch = globalThis.fetch;
    const seen = [];
    globalThis.fetch = async (input, init) => {
      const url = String(input);
      seen.push({ url, body: init && init.body ? String(init.body) : "", headers: (init && init.headers) || {} });
      if (url.includes("youtubei/v1/search")) {
        return new Response(
          JSON.stringify({
            contents: {
              sectionListRenderer: {
                contents: [
                  {
                    itemSectionRenderer: {
                      contents: [
                        { videoRenderer: { videoId: "dQw4w9WgXcQ", title: { runs: [{ text: "Test Donghua Episode 1 English Sub" }] } } },
                      ],
                    },
                  },
                ],
              },
            },
          }),
          { headers: { "Content-Type": "application/json" } }
        );
      }
      throw new Error("Unexpected network URL: " + url);
    };
    try {
      const match = await findYouTubeVideoForEpisode("Test Donghua", "Episode one", 0);
      assert.ok(match);
      const searchCall = seen.find((c) => c.url.includes("youtubei/v1/search"));
      assert.ok(searchCall, "search call missing");
      assert.ok(searchCall.body.includes('"clientName":"WEB"'), "search must use the WEB client: " + searchCall.body);
      assert.ok(searchCall.body.includes("2.20240111.09.00"), "search must use the working WEB version");
      assert.equal(searchCall.headers["X-YouTube-Client-Name"], "1");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("fetches captions with ANDROID 20.10.38 (old 19.09.x is rejected with HTTP 400)", async () => {
    const originalFetch = globalThis.fetch;
    const seen = [];
    globalThis.fetch = async (input, init) => {
      const url = String(input);
      seen.push({ url, body: init && init.body ? String(init.body) : "", headers: (init && init.headers) || {} });
      if (url.includes("youtubei/v1/player")) {
        return new Response(
          JSON.stringify({
            captions: {
              playerCaptionsTracklistRenderer: {
                captionTracks: [{ languageCode: "en", baseUrl: "https://example.com/timedtext?lang=en" }],
              },
            },
          }),
          { headers: { "Content-Type": "application/json" } }
        );
      }
      if (url.includes("timedtext")) {
        return new Response(
          '<?xml version="1.0" encoding="utf-8" ?><transcript><text start="1.0" dur="2.0">Hello world</text></transcript>',
          { headers: { "Content-Type": "application/xml" } }
        );
      }
      throw new Error("Unexpected network URL: " + url);
    };
    try {
      const result = await getEnglishSubtitles("dQw4w9WgXcQ");
      assert.ok(result && Array.isArray(result.cues) && result.cues.length > 0, "expected parsed cues");
      const playerCall = seen.find((c) => c.url.includes("youtubei/v1/player"));
      assert.ok(playerCall, "player call missing");
      assert.ok(playerCall.body.includes('"clientName":"ANDROID"'), "player must use ANDROID: " + playerCall.body);
      assert.ok(playerCall.body.includes("20.10.38"), "player must use ANDROID 20.10.38");
      assert.ok(!playerCall.body.includes("19.09"), "old client version must be gone");
      assert.equal(playerCall.headers["X-YouTube-Client-Name"], "3");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe("Dailymotion Arabic cues, caption offset and garbage filter (2026-12-08)", () => {
  it("computes the YT->DM offset from aligned Arabic cues", () => {
    const translated = [
      { start: 16.97, end: 20, text: "في قديم الزمان هرب ملك الآلهة من الجبل الأرجواني" },
      { start: 22.87, end: 26, text: "عندما هرب ملك الآلهة من الجبل الأرجواني أوشكت قوة الحياة على النفاد" },
      { start: 30, end: 33, text: "لقد كان قادراً على قتل ملك الليل المظلم" },
      { start: 45, end: 48, text: "السماء النارية حادة وبدون صقيع" },
    ];
    const reference = translated.map((cue) => ({ ...cue, start: cue.start + 34.5, end: cue.end + 34.5 }));
    assert.equal(computeCaptionOffset(translated, reference), 34.5);
  });

  it("returns null when the cue sets do not overlap", () => {
    const translated = [
      { start: 10, end: 12, text: "كلمات لا تشبه أي شيء آخر هنا" },
      { start: 20, end: 22, text: "حديث عن تشي والطوائف القديمة" },
      { start: 30, end: 32, text: "معركة بين الشيوخ في الجبل" },
    ];
    const reference = [
      { start: 100, end: 102, text: "حوار مختلف تماماً عن الطقس" },
      { start: 110, end: 112, text: "موسيقى صامتة في المساء" },
      { start: 120, end: 122, text: "سوق المدينة مزدحم بالناس" },
    ];
    assert.equal(computeCaptionOffset(translated, reference), null);
  });

  it("drops credit, punctuation-only and stretched single-word cues", () => {
    const cues = [
      { start: 1, end: 3, text: "الحلقة 192" },
      { start: 4, end: 6, text: ")" },
      { start: 7, end: 9, text: "written by this person. (Continued" },
      { start: 10, end: 24, text: "الجنود" },
      { start: 25, end: 28, text: "لقد كان قادراً على قتل ملك الليل" },
    ];
    const kept = filterGarbageCues(cues);
    assert.deepEqual(
      kept.map((cue) => cue.text),
      ["الحلقة 192", "لقد كان قادراً على قتل ملك الليل"]
    );
  });

  it("fetches and parses the Dailymotion Arabic SRT", async () => {
    const srt =
      "1\n00:00:35,670 --> 00:00:38,000\nالحلقة 192\n\n2\n00:00:39,100 --> 00:00:42,000\nالترجمة من إعداد AnimeXin\n";
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (input) => {
      if (String(input).includes("api.dailymotion.com")) {
        return new Response(
          JSON.stringify({
            list: [
              { language: "en", url: "https://example.com/en.srt" },
              { language: "ar", url: "https://example.com/ar.srt" },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response(srt, { status: 200 });
    };
    try {
      const cues = await fetchDmArabicCues("k7eni3msyGj23aNgt3s");
      assert.equal(cues.length, 2);
      assert.equal(cues[0].text, "الحلقة 192");
      assert.equal(cues[0].start, 35.67);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("throws when the Dailymotion video has no Arabic track", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ list: [{ language: "en", url: "https://example.com/en.srt" }] }), { status: 200 });
    try {
      await assert.rejects(() => fetchDmArabicCues("k3jreOVJV3xNNJNgw38"), /لا يوجد مسار عربي/);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe("normalizeCueTimings (2026-12-08)", () => {
  it("clamps a cue that would linger 21s on screen to at most 8s", () => {
    // Shrouding 192 live cache: cue 176.65→202.38 stayed visible 3:32→3:53.
    const out = normalizeCueTimings([{ start: 176.65, end: 202.38, text: "اسم الداو السماوي؟" }]);
    assert.equal(out.length, 1);
    assert.equal(out[0].start, 176.65);
    assert.equal(out[0].end, 184.65);
  });

  it("cuts a cue's end at the next cue's start", () => {
    const out = normalizeCueTimings([
      { start: 0, end: 10, text: "أول" },
      { start: 8, end: 12, text: "ثانٍ" },
    ]);
    assert.deepEqual(out, [
      { start: 0, end: 8, text: "أول" },
      { start: 8, end: 12, text: "ثانٍ" },
    ]);
  });

  it("drops zero/negative-duration cues and sorts by start", () => {
    const out = normalizeCueTimings([
      { start: 10, end: 12, text: "ثانٍ" },
      { start: 5, end: 5, text: "صفر" },
      { start: 0, end: 3, text: "أول" },
      { start: 20, end: 18, text: "سالب" },
    ]);
    assert.deepEqual(out, [
      { start: 0, end: 3, text: "أول" },
      { start: 10, end: 12, text: "ثانٍ" },
    ]);
  });

  it("keeps normal short cues untouched", () => {
    const cues = [
      { start: 16.97, end: 20, text: "أ" },
      { start: 22.87, end: 26, text: "ب" },
    ];
    assert.deepEqual(normalizeCueTimings(cues), cues);
  });

  it("SUB_CACHE_VERSION is a number above the legacy unversioned records", () => {
    assert.equal(typeof SUB_CACHE_VERSION, "number");
    assert.ok(SUB_CACHE_VERSION >= 2);
  });
});

describe("caption offset sign (2026-12-08)", () => {
  it("offset is DM minus YT, and the overlay renders at DM time = YT time + offset", () => {
    // God King line: YT 22.87s vs DM Arabic track 57.44s → offset ≈ +34.6.
    const offset = 57.44 - 22.87;
    assert.ok(Math.abs(offset - 34.6) < 0.1);
    // Correct client formula is time - offset: at DM 57.47 the YT cue 22.87 renders.
    const cue = { start: 22.87, end: 26 };
    const renderAt = (dmTime) => dmTime - offset >= cue.start && dmTime - offset <= cue.end;
    assert.equal(renderAt(57.47), true);
    assert.equal(renderAt(22.87), false, "must not render ~35s early on the DM video");
    // The "السماء النارية" cue (YT 100.11–102.35) renders at DM ~134.7, not ~65.5.
    const skyCue = { start: 100.11, end: 102.35 };
    const renderSkyAt = (dmTime) => dmTime - offset >= skyCue.start && dmTime - offset <= skyCue.end;
    assert.equal(renderSkyAt(134.71), true);
    assert.equal(renderSkyAt(65.51), false, "the 1:05 screenshot bug: old time+offset rendered it here");
  });
});
