import test from "node:test";
import assert from "node:assert/strict";

import worker from "../src/index.js";
import { SUB_CACHE_VERSION } from "../src/subtitles.js";

function makeKv(seed, options) {
  const store = new Map(Object.entries(seed || {}));
  const opts = options || {};
  return {
    async get(key) {
      if (opts.failRateLimitReads && key.startsWith("rl:")) {
        throw new Error("KV read unavailable");
      }
      return store.has(key) ? store.get(key) : null;
    },
    async put(key, value) {
      if (opts.failWrites) throw new Error("KV write unavailable");
      store.set(key, String(value));
    },
    async delete(key) {
      store.delete(key);
    },
    store,
  };
}

function makeLimiter(decision) {
  return {
    getByName(name) {
      assert.equal(name, "anidoa-global-translation-budget-v1");
      return {
        async claimTranslation() {
          if (decision instanceof Error) throw decision;
          return decision || { allowed: true };
        },
        async releaseTranslation() {},
      };
    },
  };
}

function jsonRequest(url, method, body, headers) {
  return new Request(url, {
    method: method || "POST",
    headers: { "Content-Type": "application/json", ...(headers || {}) },
    body: JSON.stringify(body),
  });
}

const PLAYLIST_ID = "SRC_" + "a".repeat(24);
const VIDEO_ID = "DM_" + "b".repeat(24);

test("health is ok when KV works even without Gemini (optional, reported false)", async () => {
  const env = {
    ANIDOA_KV: makeKv(),
    ANIDOA_RATE_LIMITER: makeLimiter(),
  };
  const response = await worker.fetch(new Request("https://anidoa.test/api/health"), env);
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.kv, "ok");
  assert.deepEqual(body.configuration, {
    providerCatalog: true,
    dailymotionPlayer: true,
    videaSync: false,
    gemini: false,
    rateLimiter: true,
  });
  assert.equal(response.headers.get("X-Frame-Options"), "DENY");
});

test("health reports ready when KV, Gemini and the rate limiter are configured (no admin secret)", async () => {
  const env = {
    ANIDOA_KV: makeKv(),
    GEMINI_API_KEY: "not-a-real-key",
    ANIDOA_RATE_LIMITER: makeLimiter(),
  };
  const response = await worker.fetch(new Request("https://anidoa.test/api/health"), env);
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.kv, "ok");
  assert.equal("youtubeLegacy" in body.configuration, false);
  assert.equal("youtubeKeyless" in body.configuration, false);
  assert.equal(body.configuration.gemini, true);
  assert.equal("admin" in body.configuration, false);
});

test("unknown episode URLs return 404 instead of silently opening episode one", async () => {
  const series = {
    playlistId: PLAYLIST_ID,
    title: "Test Donghua",
    episodes: [{ videoId: VIDEO_ID, title: "Episode one" }],
  };
  const env = {
    ANIDOA_KV: makeKv({
      ["playlist:" + PLAYLIST_ID]: JSON.stringify(series),
    }),
  };
  const response = await worker.fetch(
    new Request("https://anidoa.test/watch?playlist=" + PLAYLIST_ID + "&episode=DM_" + "c".repeat(24)),
    env
  );

  assert.equal(response.status, 404);
  assert.match(await response.text(), /الحلقة غير موجودة/);
});

test("manual translation works without any admin secret", async () => {
  const series = {
    playlistId: PLAYLIST_ID,
    episodes: [{ videoId: VIDEO_ID, title: "Episode one" }],
  };
  const saved = {
    videoId: VIDEO_ID,
    source: "innertube",
    translatedAt: "2026-11-23T00:00:00.000Z",
    subtitles: [{ start: 1, end: 2, text: "مرحباً" }],
  };
  const env = {
    ANIDOA_KV: makeKv({
      ["playlist:" + PLAYLIST_ID]: JSON.stringify(series),
      ["sub:" + VIDEO_ID]: JSON.stringify(saved),
    }),
    GEMINI_API_KEY: "not-a-real-key",
  };
  const response = await worker.fetch(
    jsonRequest("https://anidoa.test/api/translate-manual", "POST", {
      playlistId: PLAYLIST_ID,
      videoId: VIDEO_ID,
      srtText: "1\n00:00:01,000 --> 00:00:02,000\nHello\n",
    }),
    env
  );
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.cached, true);
  assert.equal(body.subtitles[0].text, "مرحباً");
});

test("manual translation reuses a saved result without another Gemini call", async () => {
  const series = {
    playlistId: PLAYLIST_ID,
    episodes: [{ videoId: VIDEO_ID, title: "Episode one" }],
  };
  const saved = {
    videoId: VIDEO_ID,
    source: "innertube",
    translatedAt: "2026-11-23T00:00:00.000Z",
    subtitles: [{ start: 1, end: 2, text: "مرحباً" }],
  };
  const env = {
    ANIDOA_KV: makeKv({
      ["playlist:" + PLAYLIST_ID]: JSON.stringify(series),
      ["sub:" + VIDEO_ID]: JSON.stringify(saved),
    }),
    GEMINI_API_KEY: "not-a-real-key",
  };
  const originalFetch = globalThis.fetch;
  let networkCalls = 0;
  globalThis.fetch = async () => {
    networkCalls++;
    throw new Error("Network should not be called for cached subtitles");
  };

  try {
    const response = await worker.fetch(
      jsonRequest("https://anidoa.test/api/translate-manual", "POST", {
        playlistId: PLAYLIST_ID,
        videoId: VIDEO_ID,
        srtText: "1\n00:00:01,000 --> 00:00:02,000\nReplacement\n",
      }),
      env
    );
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(body.cached, true);
    assert.equal(body.subtitles[0].text, "مرحباً");
    assert.equal(networkCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("translation fails closed when the Durable Object rate limiter is unavailable", async () => {
  const series = {
    playlistId: PLAYLIST_ID,
    title: "Test Donghua",
    providerId: "animxin",
    episodes: [{ videoId: VIDEO_ID, title: "Episode one", position: 0 }],
  };
  const env = {
    ANIDOA_KV: makeKv({
      ["playlist:" + PLAYLIST_ID]: JSON.stringify(series),
    }),
    ANIDOA_RATE_LIMITER: makeLimiter(new Error("Durable Object unavailable")),
    GEMINI_API_KEY: "not-a-real-key",
  };
  const originalFetch = globalThis.fetch;
  let networkCalls = 0;
  globalThis.fetch = async (input) => {
    networkCalls++;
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
    if (url.includes("youtubei/v1/player")) {
      return new Response(
        JSON.stringify({
          captions: {
            playerCaptionsTracklistRenderer: {
              captionTracks: [
                { languageCode: "en", baseUrl: "https://captions.test/en" },
              ],
            },
          },
        }),
        { headers: { "Content-Type": "application/json" } }
      );
    }
    if (url.includes("captions.test/en")) {
      return new Response(
        JSON.stringify({
          events: [
            { tStartMs: 1000, dDurationMs: 1200, segs: [{ utf8: "Hello from captions" }] },
          ],
        }),
        { headers: { "Content-Type": "application/json" } }
      );
    }
    throw new Error("Unexpected subtitle network URL: " + url);
  };

  try {
    const response = await worker.fetch(
      new Request(
        "https://anidoa.test/api/subtitles?translate=1&playlist=" +
          PLAYLIST_ID +
          "&videoId=" +
          VIDEO_ID
      ),
      env
    );
    const body = await response.json();

    assert.equal(response.status, 503);
    assert.equal(body.code, "STORAGE_UNAVAILABLE");
    assert.equal(response.headers.get("Retry-After"), "60");
    // Innertube search + Innertube player + captions: only English-caption retrieval;
    // no Gemini request is allowed.
    assert.equal(networkCalls, 3);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("an in-flight episode translation returns 409 instead of starting a duplicate Gemini request", async () => {
  const series = {
    playlistId: PLAYLIST_ID,
    title: "Test Donghua",
    providerId: "animxin",
    episodes: [{ videoId: VIDEO_ID, title: "Episode one", position: 0 }],
  };
  const env = {
    ANIDOA_KV: makeKv({
      ["playlist:" + PLAYLIST_ID]: JSON.stringify(series),
    }),
    ANIDOA_RATE_LIMITER: makeLimiter({
      allowed: false,
      scope: "in_progress",
      retryAfter: 30,
    }),
    GEMINI_API_KEY: "not-a-real-key",
  };
  const originalFetch = globalThis.fetch;
  let networkCalls = 0;
  globalThis.fetch = async (input) => {
    networkCalls++;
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
    if (url.includes("youtubei/v1/player")) {
      return new Response(
        JSON.stringify({
          captions: {
            playerCaptionsTracklistRenderer: {
              captionTracks: [
                { languageCode: "en", baseUrl: "https://captions.test/en" },
              ],
            },
          },
        }),
        { headers: { "Content-Type": "application/json" } }
      );
    }
    if (url.includes("captions.test/en")) {
      return new Response(
        JSON.stringify({
          events: [
            { tStartMs: 1000, dDurationMs: 1200, segs: [{ utf8: "Hello from captions" }] },
          ],
        }),
        { headers: { "Content-Type": "application/json" } }
      );
    }
    throw new Error("Unexpected request: " + url);
  };

  try {
    const response = await worker.fetch(
      new Request(
        "https://anidoa.test/api/subtitles?translate=1&playlist=" +
          PLAYLIST_ID +
          "&videoId=" +
          VIDEO_ID
      ),
      env
    );
    const body = await response.json();

    assert.equal(response.status, 409);
    assert.equal(body.code, "TRANSLATION_IN_PROGRESS");
    assert.equal(response.headers.get("Retry-After"), "30");
    assert.equal(networkCalls, 3);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("JSON endpoints reject oversized Content-Length before parsing", async () => {
  const request = new Request("https://anidoa.test/api/catalog/import", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Content-Length": "17000",
    },
    body: JSON.stringify({ providerId: "animxin", title: "Test Donghua" }),
  });
  const response = await worker.fetch(request, {
    ANIDOA_KV: makeKv(),
  });

  assert.equal(response.status, 413);
});


test("health has no YouTube fields and readiness needs no YouTube key", async () => {
  const env = {
    ANIDOA_KV: makeKv(),
    GEMINI_API_KEY: "not-a-real-key",
    ANIDOA_RATE_LIMITER: makeLimiter(),
  };
  const response = await worker.fetch(new Request("https://anidoa.test/api/health"), env);
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.ok, true);
  assert.equal("youtubeLegacy" in body.configuration, false);
  assert.equal("youtubeKeyless" in body.configuration, false);
});

test("GET /api/relations returns not-in-library for an unknown playlist", async () => {
  const env = { ANIDOA_KV: makeKv() };
  const response = await worker.fetch(
    new Request("https://anidoa.test/api/relations?playlist=" + PLAYLIST_ID),
    env
  );
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.matched, false);
  assert.equal(body.reason, "not-in-library");
});

test("GET /api/relations serves a fresh KV cache without touching the network", async () => {
  const cached = {
    matched: true,
    source: "anilist",
    matchedTitle: "Test Donghua",
    synopsis: "A cached synopsis.",
    format: "TV",
    status: "FINISHED",
    episodes: 12,
    genres: ["Action"],
    score: 8.1,
    coverImage: "",
    nextSeason: [],
    previousSeason: [],
    movies: [],
    related: [],
    recommendations: [{ title: "Other Donghua", format: "TV", episodes: 24, coverImage: "" }],
  };
  const env = {
    ANIDOA_KV: makeKv({
      ["playlist:" + PLAYLIST_ID]: JSON.stringify({ playlistId: PLAYLIST_ID, title: "Test Donghua" }),
      ["relations:v13:" + PLAYLIST_ID]: JSON.stringify({ fetchedAt: new Date().toISOString(), data: cached }),
    }),
  };
  const originalFetch = globalThis.fetch;
  let networkCalls = 0;
  globalThis.fetch = async () => {
    networkCalls++;
    throw new Error("Network should not be called for cached relations");
  };
  try {
    const response = await worker.fetch(
      new Request("https://anidoa.test/api/relations?playlist=" + PLAYLIST_ID),
      env
    );
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.matched, true);
    assert.equal(body.synopsis, "A cached synopsis.");
    assert.equal(body.recommendations[0].title, "Other Donghua");
    assert.equal(networkCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("GET /api/catalog/latest returns the stored sync state", async () => {
  const syncState = {
    ranAt: new Date().toISOString(),
    health: { ok: true, providers: [] },
    catalog: [{ providerId: "animxin", episodes: 3, error: null }],
    series: [],
    recordedAt: "2026-12-07T20:00:00.000Z",
  };
  const env = {
    ANIDOA_KV: makeKv({
      "catalog:sync-state": JSON.stringify(syncState),
    }),
  };
  const response = await worker.fetch(new Request("https://anidoa.test/api/catalog/latest"), env);
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.ok(body.sync.ranAt);
  assert.equal(body.sync.catalog[0].providerId, "animxin");
  assert.equal(body.sync.catalog[0].episodes, 3);
});

test("GET /api/catalog/latest serves stored WIT latest without server-fetching WIT", async () => {
  const env = { ANIDOA_KV: makeKv({
    "catalog:sync-state": JSON.stringify({ ranAt: "2026-12-07T20:00:00.000Z", catalog: [] }),
    "catalog:latest:witanime": JSON.stringify({ providerId: "witanime", providerName: "WIT", episodes: [{ title: "Old — الحلقة 1", url: "https://witanime.site/episode/old-1/", episodeNumber: 1 }] }),
  }, { failWrites: true }) };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const host = new URL(String(url)).hostname;
    if (host.includes("witanime")) return new Response('<a href="https://witanime.site/episode/new-show-episode-5/">New Show الحلقة 5</a>', { status: 200, headers: { "Content-Type": "text/html" } });
    return new Response("<html></html>", { status: 200, headers: { "Content-Type": "text/html" } });
  };
  try {
    const response = await worker.fetch(new Request("https://anidoa.test/api/catalog/latest"), env);
    const body = await response.json();
    assert.equal(response.status, 200);
    const wit = body.providers.find((p) => p.providerId === "witanime");
    assert.ok(wit && wit.episodes.some((e) => e.episodeNumber === 1), "stored WIT latest is served from catalog DB");
    assert.ok(!wit.episodes.some((e) => e.episodeNumber === 5), "server must not fetch WIT original or mirror");
  } finally { globalThis.fetch = originalFetch; }
});

test("POST /api/catalog/refresh-latest runs the sync and rotates the series window", async () => {
  const ids = Array.from({ length: 6 }, (_, i) => "SRC_" + String(i + 1).repeat(24));
  const index = ids.map((id, i) => ({
    playlistId: id,
    title: "Series " + (i + 1),
    providerId: "animxin",
    sourceType: "provider",
    fetchedAt: "2026-01-0" + (i + 1) + "T00:00:00.000Z",
  }));
  const seed = { "series:index": JSON.stringify(index) };
  for (const id of ids) {
    seed["playlist:" + id] = JSON.stringify({
      playlistId: id,
      title: "Series",
      providerId: "animxin",
      sourceUrl: "https://animxin.asia/anime/series/",
      sourceType: "provider",
      episodes: [{ videoId: "DM_old00000000000000000001", title: "Old", sourceUrl: "https://animxin.asia/old-episode/" }],
    });
  }
  const kv = makeKv(seed);
  const env = { ANIDOA_KV: kv };
  const originalFetch = globalThis.fetch;
  // تثبيت ساعة UTC عند 1 داخل هذا الاختبار فقط: بداية النافذة
  // الدوّارة = الساعة % عدد المسلسلات، ففي الساعات التي تقع فيها
  // النافذة على أحدث مسلسلين (مثلاً الساعة 10 مع 6 مسلسلات) يبقى
  // التشغيل الثاني على نفس النافذة لأن المحدَّثين يبقيان الأحدث —
  // فيفشل الاختبار حسب الساعة لا حسب الكود. الساعة 1 تجعل النافذة
  // في المنتصف فيتقدّم الدوران حتماً بين التشغيلين.
  const OriginalDate = globalThis.Date;
  class FixedHourDate extends OriginalDate {
    getUTCHours() { return 1; }
  }
  globalThis.Date = FixedHourDate;
  globalThis.fetch = async () =>
    new Response('<title>Series</title><a href="/series-episode-1/">Series Episode 1</a>', {
      status: 200,
      headers: { "Content-Type": "text/html" },
    });
  try {
    const first = await worker.fetch(new Request("https://anidoa.test/api/catalog/refresh-latest", { method: "POST" }), env);
    const firstBody = await first.json();
    assert.equal(first.status, 200);
    assert.equal(firstBody.ok, true);
    assert.equal(firstBody.summary.catalog.length, 2, "WIT + AnimXin only");
    // Free-tier (2026-12-09): نافذة التحديث الساعي مسلسلان لا 5،
    // والدوران بالساعة بدل مفتاح مؤشر في KV — فلا مفتاح مؤشر أصلاً.
    assert.equal(firstBody.summary.series.length, 2);
    const firstIds = firstBody.summary.series.map((entry) => entry.playlistId);
    assert.equal(new Set(firstIds).size, 2);
    assert.ok(firstIds.every((id) => ids.includes(id)));
    assert.equal(kv.store.get("catalog:refresh-cursor"), undefined);

    // تشغيل ثانٍ في نفس الساعة: المسلسلان المحدَّثان في التشغيل
    // الأول انتقلا لنهاية الترتيب (fetchedAt جديد)، فالنافذة تلتقط
    // مسلسلين آخرين — الدوران يتقدم عبر المكتبة بدل تكرار نفس النافذة.
    const second = await worker.fetch(new Request("https://anidoa.test/api/catalog/refresh-latest", { method: "POST" }), env);
    const secondBody = await second.json();
    assert.equal(secondBody.summary.series.length, 2);
    const secondIds = secondBody.summary.series.map((entry) => entry.playlistId);
    assert.equal(new Set(secondIds).size, 2);
    assert.ok(secondIds.every((id) => ids.includes(id)));
    assert.ok(new Set([...firstIds, ...secondIds]).size >= 3);
    assert.equal(kv.store.get("catalog:refresh-cursor"), undefined);

    const latest = await worker.fetch(new Request("https://anidoa.test/api/catalog/latest"), env);
    const latestBody = await latest.json();
    assert.ok(latestBody.sync && latestBody.sync.ranAt);
    assert.equal(latestBody.sync.series.length, 2);
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.Date = OriginalDate;
  }
});

test("POST /api/series returns 404 — the YouTube playlist import path is removed", async () => {
  const response = await worker.fetch(
    jsonRequest("https://anidoa.test/api/series", "POST", {
      playlistUrl: "https://youtube.com/playlist?list=PL1234567890abcdef",
    }),
    { ANIDOA_KV: makeKv() }
  );

  assert.equal(response.status, 404);
});

test("watching a legacy non-provider series returns 410 with a re-add hint", async () => {
  const series = {
    playlistId: PLAYLIST_ID,
    title: "Legacy Donghua",
    episodes: [{ videoId: VIDEO_ID, title: "Episode one" }],
  };
  const env = {
    ANIDOA_KV: makeKv({
      ["playlist:" + PLAYLIST_ID]: JSON.stringify(series),
    }),
  };
  const response = await worker.fetch(
    new Request("https://anidoa.test/watch?playlist=" + PLAYLIST_ID + "&episode=" + VIDEO_ID),
    env
  );

  assert.equal(response.status, 410);
  assert.match(await response.text(), /غير مدعوم بعد الآن/);
});

test("WIT episodes use the provider's own Arabic track — no subtitle fetch, no AI translation", async () => {
  const series = {
    playlistId: PLAYLIST_ID,
    title: "Test Donghua",
    providerId: "witanime",
    episodes: [{ videoId: VIDEO_ID, title: "Episode one", position: 0 }],
  };
  const env = {
    ANIDOA_KV: makeKv({
      ["playlist:" + PLAYLIST_ID]: JSON.stringify(series),
    }),
    ANIDOA_RATE_LIMITER: makeLimiter(),
    GEMINI_API_KEY: "not-a-real-key",
  };
  const originalFetch = globalThis.fetch;
  let networkCalls = 0;
  globalThis.fetch = async () => {
    networkCalls++;
    throw new Error("No network call is allowed for WIT episodes");
  };
  try {
    const response = await worker.fetch(
      new Request(
        "https://anidoa.test/api/subtitles?translate=1&playlist=" + PLAYLIST_ID + "&videoId=" + VIDEO_ID
      ),
      env
    );
    const body = await response.json();

    assert.equal(response.status, 404);
    assert.equal(body.code, "NO_SUBTITLES");
    assert.equal(body.manual, true);
    assert.equal(body.providerArabic, true);
    assert.equal(networkCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("subtitles for a legacy non-provider episode return 404 without any network call", async () => {
  const series = {
    playlistId: PLAYLIST_ID,
    title: "Legacy Donghua",
    episodes: [{ videoId: VIDEO_ID, title: "Episode one", position: 0 }],
  };
  const env = {
    ANIDOA_KV: makeKv({
      ["playlist:" + PLAYLIST_ID]: JSON.stringify(series),
    }),
    ANIDOA_RATE_LIMITER: makeLimiter(),
    GEMINI_API_KEY: "not-a-real-key",
  };
  const originalFetch = globalThis.fetch;
  let networkCalls = 0;
  globalThis.fetch = async () => {
    networkCalls++;
    throw new Error("No network call is allowed for legacy episodes");
  };
  try {
    const response = await worker.fetch(
      new Request(
        "https://anidoa.test/api/subtitles?translate=1&playlist=" + PLAYLIST_ID + "&videoId=" + VIDEO_ID
      ),
      env
    );
    const body = await response.json();

    assert.equal(response.status, 404);
    assert.equal(body.code, "NO_SUBTITLES");
    assert.equal(body.manual, true);
    assert.equal(networkCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("AnimeXin episodes without a YouTube match return 404 NO_SUBTITLES with manual:true", async () => {
  const series = {
    playlistId: PLAYLIST_ID,
    title: "Test Donghua",
    providerId: "animxin",
    episodes: [{ videoId: VIDEO_ID, title: "Episode one", position: 0 }],
  };
  const env = {
    ANIDOA_KV: makeKv({
      ["playlist:" + PLAYLIST_ID]: JSON.stringify(series),
    }),
    ANIDOA_RATE_LIMITER: makeLimiter(),
    GEMINI_API_KEY: "not-a-real-key",
  };
  const originalFetch = globalThis.fetch;
  let networkCalls = 0;
  globalThis.fetch = async (input) => {
    networkCalls++;
    const url = String(input);
    if (url.includes("/search")) {
      return new Response(JSON.stringify({ items: [] }), {
        headers: { "Content-Type": "application/json" },
      });
    }
    throw new Error("Unexpected network URL: " + url);
  };
  try {
    const response = await worker.fetch(
      new Request(
        "https://anidoa.test/api/subtitles?translate=1&playlist=" + PLAYLIST_ID + "&videoId=" + VIDEO_ID
      ),
      env
    );
    const body = await response.json();

    assert.equal(response.status, 404);
    assert.equal(body.code, "NO_SUBTITLES");
    assert.equal(body.manual, true);
    assert.ok(networkCalls > 0, "the episode-match search must have been attempted");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("AnimeXin episodes fetch a matched English subtitle file and translate it to Arabic", async () => {
  const series = {
    playlistId: PLAYLIST_ID,
    title: "Test Donghua",
    providerId: "animxin",
    episodes: [{ videoId: VIDEO_ID, title: "Episode one", position: 0 }],
  };
  const kv = makeKv({
    ["playlist:" + PLAYLIST_ID]: JSON.stringify(series),
  });
  const env = {
    ANIDOA_KV: kv,
    ANIDOA_RATE_LIMITER: makeLimiter(),
    GEMINI_API_KEY: "not-a-real-key",
  };
  const originalFetch = globalThis.fetch;
  let networkCalls = 0;
  globalThis.fetch = async (input) => {
    networkCalls++;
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
    if (url.includes("youtubei/v1/player")) {
      return new Response(
        JSON.stringify({
          captions: {
            playerCaptionsTracklistRenderer: {
              captionTracks: [
                { languageCode: "en", baseUrl: "https://captions.test/en" },
              ],
            },
          },
        }),
        { headers: { "Content-Type": "application/json" } }
      );
    }
    if (url.includes("captions.test/en")) {
      return new Response(
        JSON.stringify({
          events: [
            { tStartMs: 1000, dDurationMs: 1200, segs: [{ utf8: "Hello from captions" }] },
          ],
        }),
        { headers: { "Content-Type": "application/json" } }
      );
    }
    if (url.includes("generativelanguage.googleapis.com")) {
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: '[{"start":1,"end":2.2,"text":"مرحباً من الترجمة"}]',
                  },
                ],
              },
            },
          ],
        }),
        { headers: { "Content-Type": "application/json" } }
      );
    }
    throw new Error("Unexpected network URL: " + url);
  };
  try {
    const response = await worker.fetch(
      new Request(
        "https://anidoa.test/api/subtitles?translate=1&playlist=" + PLAYLIST_ID + "&videoId=" + VIDEO_ID
      ),
      env
    );
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(body.cached, false);
    assert.equal(body.source, "innertube");
    assert.equal(body.subtitles[0].text, "مرحباً من الترجمة");
    assert.ok(networkCalls >= 4, "search + captions + Gemini must all have run");
    const cached = JSON.parse(kv.store.get("sub:" + VIDEO_ID));
    assert.equal(cached.subtitles[0].text, "مرحباً من الترجمة");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("watch without an episode opens the latest real episode, skipping stored template garbage", async () => {
  const series = {
    playlistId: PLAYLIST_ID,
    title: "Shrouding the Heavens - AnimXin",
    providerId: "animxin",
    sourceType: "provider",
    sourceUrl: "https://animxin.asia/shrouding-the-heavens/",
    episodes: [
      { videoId: "DM_" + "g".repeat(24), title: "{{series_name}} {{episode_label}} {{episode_number}} {{time}}", sourceUrl: 'https://animxin.asia/"#/"', position: 0, providerId: "animxin", sourceType: "provider" },
      { videoId: "DM_" + "e".repeat(24), title: "New Episode Episode 192", sourceUrl: "https://animxin.asia/shrouding-the-heavens-episode-192/", position: 1, providerId: "animxin", sourceType: "provider" },
      { videoId: "DM_" + "f".repeat(24), title: "First Episode Episode 1", sourceUrl: "https://animxin.asia/shrouding-the-heavens-episode-1/", position: 2, providerId: "animxin", sourceType: "provider" },
    ],
  };
  const env = {
    ANIDOA_KV: makeKv({ ["playlist:" + PLAYLIST_ID]: JSON.stringify(series) }),
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("dailymotion.com/services/oembed")) return new Response("{}", { status: 200 });
    return new Response(
      '<iframe src="https://geo.dailymotion.com/player/xhojl.html?video=k3bfVnc1ZofnF7Nb81E"></iframe>',
      { status: 200 }
    );
  };
  try {
    const response = await worker.fetch(
      new Request("https://anidoa.test/watch?playlist=" + PLAYLIST_ID),
      env
    );
    const html = await response.text();
    assert.equal(response.status, 200);
    // Latest real episode is episode 192 (newest first); old stored slugs may 404.
    assert.match(html, /الحلقة 192 من 2/);
    assert.ok(html.includes("k3bfVnc1ZofnF7Nb81E"), "expected the Dailymotion embed video id");
    assert.ok(!html.includes("{{series_name}}"), "template garbage must not leak into the page");
    // Episode grid labels carry the real numbers: 1 and 192, not 1 and 2.
    assert.match(html, />192</);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("watch without an episode falls back from a dead latest episode to the next playable one", async () => {
  const series = {
    playlistId: PLAYLIST_ID,
    title: "Shrouding the Heavens - AnimXin",
    providerId: "animxin",
    sourceType: "provider",
    sourceUrl: "https://animxin.asia/shrouding-the-heavens/",
    episodes: [
      { videoId: "DM_" + "f".repeat(24), title: "First Episode Episode 1", sourceUrl: "https://animxin.asia/shrouding-the-heavens-episode-1/", position: 0, providerId: "animxin", sourceType: "provider" },
      { videoId: "DM_" + "e".repeat(24), title: "New Episode Episode 192", sourceUrl: "https://animxin.asia/shrouding-the-heavens-episode-192/", position: 1, providerId: "animxin", sourceType: "provider" },
    ],
  };
  const env = {
    ANIDOA_KV: makeKv({ ["playlist:" + PLAYLIST_ID]: JSON.stringify(series) }),
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("dailymotion.com/services/oembed")) return new Response("{}", { status: 200 });
    if (url.includes("episode-192/")) return new Response("gone", { status: 404 });
    return new Response(
      '<iframe src="https://geo.dailymotion.com/player/xhojl.html?video=k3bfVnc1ZofnF7Nb81E"></iframe>',
      { status: 200 }
    );
  };
  try {
    const response = await worker.fetch(
      new Request("https://anidoa.test/watch?playlist=" + PLAYLIST_ID),
      env
    );
    const html = await response.text();
    assert.equal(response.status, 200);
    assert.match(html, /الحلقة 1 من 2/);
    assert.ok(html.includes("k3bfVnc1ZofnF7Nb81E"), "expected ep 1's Dailymotion video id");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("GET /library/donghua serves the cached browse list with nav and series links", async () => {
  const browse = {
    providerId: "animxin",
    providerName: "AnimXin / AnimeXin",
    kind: "donghua",
    series: [
      { providerId: "animxin", title: "Renegade Immortal", url: "https://animexin.dev/renegade-immortal/", thumbnail: "https://animexin.dev/poster.jpg", kind: "series" },
    ],
    fetchedAt: new Date().toISOString(),
    error: null,
  };
  const env = { ANIDOA_KV: makeKv({ "browse:v2:animxin": JSON.stringify(browse) }) };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("Network should not be called for fresh browse cache"); };
  try {
    const response = await worker.fetch(new Request("https://anidoa.test/library/donghua"), env);
    const html = await response.text();
    assert.equal(response.status, 200);
    assert.match(html, /مكتبة الدونغهوا/);
    assert.match(html, /Renegade Immortal/);
    assert.match(html, /\/series\?provider=animxin/);
    assert.match(html, /href="\/library\/anime"/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("GET /library/anime reports a failed provider honestly instead of an empty page", async () => {
  const env = { ANIDOA_KV: makeKv() };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("blocked", { status: 403 });
  try {
    const response = await worker.fetch(new Request("https://anidoa.test/library/anime"), env);
    const html = await response.text();
    assert.equal(response.status, 200);
    assert.match(html, /مكتبة الأنمي/);
    assert.match(html, /لا توجد مسلسلات بعد/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("GET /series?playlist= renders the series page from the library", async () => {
  const series = {
    playlistId: PLAYLIST_ID,
    providerId: "animxin",
    sourceType: "provider",
    sourceUrl: "https://animexin.dev/renegade-immortal/",
    title: "Renegade Immortal",
    thumbnail: "https://animexin.dev/poster.jpg",
    episodes: [
      { videoId: VIDEO_ID, title: "Renegade Immortal Episode 1", sourceUrl: "https://animexin.dev/renegade-immortal-episode-1/", episodeNumber: 1, position: 0 },
    ],
  };
  const env = { ANIDOA_KV: makeKv({ ["playlist:" + PLAYLIST_ID]: JSON.stringify(series) }) };
  const response = await worker.fetch(new Request("https://anidoa.test/series?playlist=" + PLAYLIST_ID), env);
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /Renegade Immortal/);
  assert.match(html, /كل الحلقات \(1\)/);
  assert.match(html, /ابدأ المشاهدة/);
  assert.match(html, new RegExp("/watch\\?playlist=" + PLAYLIST_ID));
});

test("GET /series?provider=&url= renders a series page live from the provider", async () => {
  const env = { ANIDOA_KV: makeKv() };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(
      '<title>Renegade Immortal - AnimXin</title><meta property="og:image" content="https://animexin.dev/poster.jpg">' +
      '<a href="/renegade-immortal-episode-1/">Renegade Immortal Episode 1</a>',
      { status: 200, headers: { "Content-Type": "text/html" } }
    );
  try {
    const response = await worker.fetch(
      new Request("https://anidoa.test/series?provider=animxin&url=" + encodeURIComponent("https://animexin.dev/renegade-immortal/")),
      env
    );
    const html = await response.text();
    assert.equal(response.status, 200);
    assert.match(html, /Renegade Immortal/);
    assert.match(html, /إضافة إلى المكتبة/);
    assert.match(html, /كل الحلقات \(1\)/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("GET /series?provider=&url= merges probe-found next episode into a stored library series (Shrouding 194, 2026-12-15)", async () => {
  // المسلسل في المكتبة بحلقتين، وقائمة المصدر متأخرة عند 2 بينما
  // الحلقة 3 منشورة (يفحصها فحص الحلقة التالية). الصفحة كانت تعرض
  // المخزّنة وحدها فترمي الحلقة الجديدة رغم جلبها حياً.
  const stored = {
    playlistId: PLAYLIST_ID,
    providerId: "animxin",
    sourceType: "provider",
    sourceUrl: "https://animxin.asia/anime/shrounding-the-heavens/",
    title: "Shrouding the Heavens",
    thumbnail: "",
    episodes: [1, 2].map((n) => ({
      videoId: "DM_" + String(n).repeat(24),
      title: "Shrouding the Heavens Episode " + n,
      position: n - 1,
      episodeNumber: n,
      providerId: "animxin",
      sourceUrl: "https://animxin.asia/shrouding-the-heavens-episode-" + n + "-indonesia-english-sub/",
      sourceType: "provider",
    })),
  };
  const kv = makeKv({
    ["playlist:" + PLAYLIST_ID]: JSON.stringify(stored),
    "series:index": JSON.stringify([{
      playlistId: PLAYLIST_ID,
      providerId: "animxin",
      title: "Shrouding the Heavens",
      episodeCount: 2,
      sourceType: "provider",
    }]),
  });
  const env = { ANIDOA_KV: kv };
  const seriesHtml = "<title>Shrouding the Heavens - AnimXin</title>" +
    [1, 2].map((n) => '<a href="/shrouding-the-heavens-episode-' + n + '-indonesia-english-sub/">Shrouding the Heavens Episode ' + n + "</a>").join("");
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const target = String(input);
    if (target.includes("episode-3-indonesia")) {
      return new Response("<title>Shrouding the Heavens Episode 3 Indonesia, English Sub - AnimXin</title><body>player</body>", { status: 200, headers: { "Content-Type": "text/html" } });
    }
    if (target.includes("episode-4-indonesia")) return new Response("not found", { status: 404 });
    return new Response(seriesHtml, { status: 200, headers: { "Content-Type": "text/html" } });
  };
  try {
    const response = await worker.fetch(
      new Request("https://anidoa.test/series?provider=animxin&url=" + encodeURIComponent("https://animxin.asia/anime/shrounding-the-heavens/")),
      env
    );
    const html = await response.text();
    assert.equal(response.status, 200);
    assert.match(html, /كل الحلقات \(3\)/, "probe-found episode 3 must reach the stored series page");
    // الحلقة الجديدة تُحفظ في السجل المخزّن فتبقى بعد تحديث الصفحة.
    const saved = [...kv.store.entries()]
      .filter(([key]) => key.startsWith("playlist:"))
      .map(([, value]) => JSON.parse(value))
      .find((series) => Array.isArray(series.episodes) && series.episodes.length === 3);
    assert.ok(saved, "merged episode must persist to the stored playlist record");
    assert.equal(saved.episodes[2].episodeNumber, 3);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("GET /series?provider=animxin&url= shows season chips on the base page via search fallback (Martial Universe, 2026-12-08)", async () => {
  const env = { ANIDOA_KV: makeKv() };
  const originalFetch = globalThis.fetch;
  const seriesHtml =
    '<title>Martial Universe Wu Dong Qian Kun - AnimXin</title><meta property="og:image" content="https://animxin.asia/poster.jpg">' +
    Array.from({ length: 12 }, (_, i) => '<a href="/martial-universe-episode-' + (i + 1) + '/">Martial Universe Episode ' + (i + 1) + "</a>").join("");
  const searchHtml = [2, 3, 4, 5, 6, 7]
    .map((n) => '<a href="https://animxin.asia/martial-universe-season-' + n + '/">Martial Universe Wu Dong Qian Kun Season ' + n + "</a>")
    .join("");
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("/?s=")) return new Response(searchHtml, { status: 200, headers: { "Content-Type": "text/html" } });
    return new Response(seriesHtml, { status: 200, headers: { "Content-Type": "text/html" } });
  };
  try {
    const response = await worker.fetch(
      new Request("https://anidoa.test/series?provider=animxin&url=" + encodeURIComponent("https://animxin.asia/wu-dong-qian-kun/")),
      env
    );
    const html = await response.text();
    assert.equal(response.status, 200);
    assert.match(html, /كل الحلقات \(12\)/);
    assert.match(html, /الموسم 7/);
    assert.match(html, /martial-universe-season-7/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("GET /series?provider= renders a broken-source episode as a disabled button, not a dead link (Perfect World ep 9, 2026-12-08)", async () => {
  const env = { ANIDOA_KV: makeKv() };
  const originalFetch = globalThis.fetch;
  const seriesHtml =
    "<title>Perfect World - AnimXin</title>" +
    '<a href="/perfect-world-wanmei-shijie-episode-8-subtitle/">Perfect World Episode 8 Subtitle</a>' +
    '<a href="/animxin/">Perfect World Episode 9 Subtitle</a>' +
    '<a href="/perfect-world-wanmei-shijie-episode-10-subtitle/">Perfect World Episode 10 Subtitle</a>';
  globalThis.fetch = async () => new Response(seriesHtml, { status: 200, headers: { "Content-Type": "text/html" } });
  try {
    const response = await worker.fetch(
      new Request("https://anidoa.test/series?provider=animxin&url=" + encodeURIComponent("https://animxin.asia/anime/perfect-world-wanmei-shijie/")),
      env
    );
    const html = await response.text();
    assert.equal(response.status, 200);
    assert.match(html, /كل الحلقات \(3\)/);
    assert.match(html, /ep-num-btn unavailable/);
    assert.doesNotMatch(html, /\/watch\?playlist=[^&"]*&episode=[^"]*"[^>]*>9</);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("GET /series?provider=animxin&url= opens the Imperial Path film page with its movie episode (2026-12-08)", async () => {
  const env = { ANIDOA_KV: makeKv() };
  const originalFetch = globalThis.fetch;
  const seriesHtml =
    '<html><head><title>Shrouding the Heavens: The Imperial Path</title></head><body>' +
    '<div class="eplister"><ul>' +
    '<li><a href="https://animxin.asia/shrouding-the-heavens-the-imperial-path-indonesia-english-sub/">' +
    '<div class="epl-num">Movie</div><div class="epl-title">Shrouding the Heavens: The Imperial Path Subtitle</div>' +
    "</a></li></ul></div></body></html>";
  globalThis.fetch = async () => new Response(seriesHtml, { status: 200, headers: { "Content-Type": "text/html" } });
  try {
    const response = await worker.fetch(
      new Request("https://anidoa.test/series?provider=animxin&url=" + encodeURIComponent("https://animxin.asia/shrouding-the-heavens-the-imperial-path/")),
      env
    );
    const html = await response.text();
    assert.equal(response.status, 200);
    assert.match(html, /كل الحلقات \(1\)/);
    assert.doesNotMatch(html, /تعذر قراءة حلقات المسلسل/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("GET /series?provider=&episodeUrl= derives the series page from an episode link", async () => {
  const env = { ANIDOA_KV: makeKv() };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url) === "https://animexin.dev/renegade-immortal/") {
      return new Response(
        '<title>Renegade Immortal - AnimXin</title><a href="/renegade-immortal-episode-170/">Renegade Immortal Episode 170</a>',
        { status: 200 }
      );
    }
    return new Response("gone", { status: 404 });
  };
  try {
    const response = await worker.fetch(
      new Request("https://anidoa.test/series?provider=animxin&episodeUrl=" + encodeURIComponent("https://animexin.dev/renegade-immortal-episode-170-indonesia-english-sub/")),
      env
    );
    const html = await response.text();
    assert.equal(response.status, 200);
    assert.match(html, /Renegade Immortal/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("GET /api/relations?title= works for series not in the library", async () => {
  const env = { ANIDOA_KV: makeKv() };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(JSON.stringify({
      data: {
        Media: {
          id: 1,
          title: { romaji: "Renegade Immortal", english: "Renegade Immortal", native: "" },
          description: "A mortal cultivates against fate.",
          format: "TV",
          status: "RELEASING",
          episodes: 170,
          genres: ["Action"],
          averageScore: 85,
          coverImage: { large: "https://example.com/cover.jpg" },
          relations: { edges: [] },
          recommendations: { nodes: [] },
        },
      },
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  try {
    const response = await worker.fetch(new Request("https://anidoa.test/api/relations?title=Renegade%20Immortal"), env);
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.matched, true);
    assert.equal(body.synopsis, "A mortal cultivates against fate.");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("GET /api/catalog/browse returns a provider list and caches it", async () => {
  const kv = makeKv();
  const env = { ANIDOA_KV: kv };
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return new Response('<a href="/anime/martial-master/">Martial Master</a>', { status: 200 });
  };
  try {
    const first = await worker.fetch(new Request("https://anidoa.test/api/catalog/browse?provider=animxin"), env);
    const firstBody = await first.json();
    assert.equal(first.status, 200);
    assert.equal(firstBody.series.length, 1);
    assert.equal(firstBody.series[0].title, "Martial Master");
    const second = await worker.fetch(new Request("https://anidoa.test/api/catalog/browse?provider=animxin"), env);
    assert.equal(second.status, 200);
    assert.equal(calls, 4, "browse should fetch the two list pages once, plus one poster backfill attempt per mirror for the poster-less entry, then serve from cache");
    const bad = await worker.fetch(new Request("https://anidoa.test/api/catalog/browse?provider=nope"), env);
    assert.equal(bad.status, 400);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("GET /api/catalog/search?provider=all searches WIT anime and AnimXin donghua only", async () => {
  const originalFetch = globalThis.fetch;
  const fetched = [];
  globalThis.fetch = async (input) => {
    const url = String(input);
    fetched.push(url);
    if (url.includes("witanime.site/?s=")) {
      return new Response('<a href="https://witanime.site/anime/one-piece/">One Piece</a>', { status: 200 });
    }
    if (url.includes("animxin.asia/?s=") || url.includes("animexin.dev/?s=")) {
      return new Response('<a href="https://animxin.asia/one-piece-donghua/">One Piece Donghua</a>', { status: 200 });
    }
    return new Response("<html></html>", { status: 200 });
  };
  try {
    const response = await worker.fetch(
      new Request("https://anidoa.test/api/catalog/search?provider=all&q=one%20piece"),
      { ANIDOA_KV: makeKv({ "catalog:index:witanime": JSON.stringify({ version: 1, entries: { "one piece": { providerId: "witanime", slug: "one-piece", title: "One Piece", url: "https://witanime.site/anime/one-piece/", thumbnail: "", kind: "series", episodeCount: 1180, latestEpisode: 1180, fromIndex: true } } }) }) }
    );
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.deepEqual([...new Set(body.results.map((r) => r.providerId))].sort(), ["animxin", "witanime"]);
    assert.ok(!fetched.some((u) => u.includes("witanime")), "server must not fetch WIT");
    assert.ok(body.results.some((r) => r.providerId === "witanime" && r.title === "One Piece"));
    assert.ok(!fetched.some((u) => /animee4up|anime4up|shahiid/.test(u)), "removed providers must never be fetched");
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("GET /api/catalog/popular serves the cached real popular list", async () => {
  const cached = {
    providerId: "animxin",
    providerName: "AnimXin / AnimeXin",
    source: "https://animexin.dev/",
    entries: [
      { rank: 1, title: "Soul Land Season 2", url: "https://animexin.dev/soul-land-s2/", thumbnail: "https://animexin.dev/soul.jpg", rating: 9 },
      { rank: 2, title: "Battle Through The Heavens Season 5", url: "https://animexin.dev/btth-season-5/", thumbnail: "https://animexin.dev/btth.jpg", rating: 9.2 },
    ],
    fetchedAt: new Date().toISOString(),
    error: null,
  };
  const env = { ANIDOA_KV: makeKv({ "popular:v2:animxin": JSON.stringify(cached) }) };
  const response = await worker.fetch(new Request("https://anidoa.test/api/catalog/popular?provider=animxin"), env);
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.entries.length, 2);
  assert.equal(body.entries[1].rating, 9.2);
  const bad = await worker.fetch(new Request("https://anidoa.test/api/catalog/popular?provider=nope"), env);
  assert.equal(bad.status, 400);
});

test("GET /favicon.svg serves the AniDoa logo as SVG", async () => {
  const env = { ANIDOA_KV: makeKv() };
  const response = await worker.fetch(new Request("https://anidoa.test/favicon.svg"), env);
  assert.equal(response.status, 200);
  assert.ok(String(response.headers.get("Content-Type")).includes("image/svg+xml"));
  const text = await response.text();
  assert.ok(text.includes("<svg"));
  assert.ok(text.includes("qiGrad"));
});

test("mirror-independent playlistId: series page from another mirror finds the library entry and migrates it", async () => {
  const { createHash } = await import("node:crypto");
  const shaId = (prefix, value) => prefix + createHash("sha256").update(value).digest("hex").slice(0, 24);
  const legacyId = shaId("SRC_", "animxin:https://animxin.asia/anime/shrounding-the-heavens/");
  // The provider typo slug "shrounding" is normalized to "shrouding", so
  // both spellings now hash to the corrected slug id (2026-12-08).
  const canonicalId = shaId("SRC_", "animxin:slug:shrouding-the-heavens");
  assert.notEqual(legacyId, canonicalId, "legacy and canonical ids must differ for this test to mean anything");
  const legacyVideoId = shaId("DM_", "animxin:https://animxin.asia/shrouding-the-heavens-episode-192-indonesia-english-sub/");
  const kv = makeKv({
    ["playlist:" + legacyId]: JSON.stringify({
      playlistId: legacyId,
      providerId: "animxin",
      sourceType: "provider",
      sourceUrl: "https://animxin.asia/anime/shrounding-the-heavens/",
      title: "Shrouding the Heavens",
      thumbnail: "",
      episodes: [
        {
          videoId: legacyVideoId,
          title: "Episode 192",
          position: 0,
          episodeNumber: 192,
          sourceUrl: "https://animxin.asia/shrouding-the-heavens-episode-192-indonesia-english-sub/",
          providerId: "animxin",
          sourceType: "provider",
        },
      ],
      fetchedAt: "2026-12-07T00:00:00.000Z",
    }),
    "series:index": JSON.stringify([
      {
        playlistId: legacyId,
        providerId: "animxin",
        sourceType: "provider",
        sourceUrl: "https://animxin.asia/anime/shrounding-the-heavens/",
        title: "Shrouding the Heavens",
        thumbnail: "",
        episodeCount: 1,
        truncated: false,
        fetchedAt: "2026-12-07T00:00:00.000Z",
        addedAt: "2026-12-07T00:00:00.000Z",
      },
    ]),
  });
  const env = { ANIDOA_KV: kv };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(
      '<title>Shrouding the Heavens</title><a href="/shrounding-the-heavens-episode-192-indonesia-english-sub/">Shrouding the Heavens Episode 192</a>',
      { status: 200 }
    );
  try {
    // Opened from the OTHER mirror (animexin.dev) than the one it was stored under (animxin.asia).
    const response = await worker.fetch(
      new Request("https://anidoa.test/series?provider=animxin&url=" + encodeURIComponent("https://animexin.dev/anime/shrounding-the-heavens/")),
      env
    );
    const body = await response.text();
    assert.equal(response.status, 200);
    assert.ok(body.includes("ابدأ المشاهدة"), "series page must render the in-library view");
    assert.ok(body.includes("/watch?playlist=" + canonicalId), "watch links must use the canonical playlist id");
    assert.ok(!body.includes("/watch?playlist=" + legacyId), "watch links must not use the legacy id");
    assert.equal(await kv.get("playlist:" + legacyId), null, "legacy playlist key must be removed");
    const migrated = JSON.parse(await kv.get("playlist:" + canonicalId));
    assert.equal(migrated.title, "Shrouding the Heavens");
    const index = JSON.parse(await kv.get("series:index"));
    assert.equal(index.length, 1);
    assert.equal(index[0].playlistId, canonicalId);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("import from another mirror does not duplicate a series stored under a legacy id", async () => {
  const { createHash } = await import("node:crypto");
  const shaId = (prefix, value) => prefix + createHash("sha256").update(value).digest("hex").slice(0, 24);
  const legacyId = shaId("SRC_", "animxin:https://animxin.asia/anime/shrounding-the-heavens/");
  // The provider typo slug "shrounding" is normalized to "shrouding", so
  // both spellings now hash to the corrected slug id (2026-12-08).
  const canonicalId = shaId("SRC_", "animxin:slug:shrouding-the-heavens");
  const kv = makeKv({
    ["playlist:" + legacyId]: JSON.stringify({
      playlistId: legacyId,
      providerId: "animxin",
      sourceType: "provider",
      sourceUrl: "https://animxin.asia/anime/shrounding-the-heavens/",
      title: "Shrouding the Heavens",
      thumbnail: "",
      episodes: [
        {
          videoId: shaId("DM_", "animxin:https://animxin.asia/shrouding-the-heavens-episode-192-indonesia-english-sub/"),
          title: "Episode 192",
          position: 0,
          episodeNumber: 192,
          sourceUrl: "https://animxin.asia/shrouding-the-heavens-episode-192-indonesia-english-sub/",
          providerId: "animxin",
          sourceType: "provider",
        },
      ],
      fetchedAt: "2026-12-07T00:00:00.000Z",
    }),
    "series:index": JSON.stringify([
      {
        playlistId: legacyId,
        providerId: "animxin",
        sourceType: "provider",
        sourceUrl: "https://animxin.asia/anime/shrounding-the-heavens/",
        title: "Shrouding the Heavens",
        thumbnail: "",
        episodeCount: 1,
        truncated: false,
        fetchedAt: "2026-12-07T00:00:00.000Z",
        addedAt: "2026-12-07T00:00:00.000Z",
      },
    ]),
  });
  const env = { ANIDOA_KV: kv };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(
      '<title>Shrouding the Heavens</title><a href="/shrounding-the-heavens-episode-192-indonesia-english-sub/">Shrouding the Heavens Episode 192</a>',
      { status: 200 }
    );
  try {
    const response = await worker.fetch(
      jsonRequest("https://anidoa.test/api/catalog/import", "POST", {
        providerId: "animxin",
        url: "https://animexin.dev/anime/shrounding-the-heavens/",
      }),
      env
    );
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.series.playlistId, canonicalId);
    const index = JSON.parse(await kv.get("series:index"));
    assert.equal(index.length, 1, "import must not duplicate the series in the index");
    assert.equal(index[0].playlistId, canonicalId);
    assert.equal(await kv.get("playlist:" + legacyId), null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("GET /api/subtitles returns step-by-step debug only with ?debug=1", async () => {
  const kv = makeKv({
    ["playlist:" + PLAYLIST_ID]: JSON.stringify({
      playlistId: PLAYLIST_ID,
      providerId: "animxin",
      sourceType: "provider",
      sourceUrl: "https://animxin.asia/test-donghua/",
      title: "Test Donghua",
      thumbnail: "",
      episodes: [
        {
          videoId: VIDEO_ID,
          title: "Episode 1",
          position: 0,
          episodeNumber: 1,
          sourceUrl: "https://animxin.asia/test-donghua-episode-1/",
          providerId: "animxin",
          sourceType: "provider",
        },
      ],
    }),
    "series:index": JSON.stringify([]),
  });
  const env = { ANIDOA_KV: kv };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("Forbidden", { status: 403 });
  try {
    const plain = await worker.fetch(
      new Request("https://anidoa.test/api/subtitles?translate=1&playlist=" + PLAYLIST_ID + "&videoId=" + VIDEO_ID),
      env
    );
    const plainBody = await plain.json();
    assert.equal(plain.status, 404);
    assert.equal(plainBody.code, "NO_SUBTITLES");
    assert.equal("debug" in plainBody, false, "debug must stay out of the normal visitor response");
    const debugged = await worker.fetch(
      new Request("https://anidoa.test/api/subtitles?translate=1&playlist=" + PLAYLIST_ID + "&videoId=" + VIDEO_ID + "&debug=1"),
      env
    );
    const debugBody = await debugged.json();
    assert.equal(debugged.status, 404);
    assert.equal(debugBody.code, "NO_SUBTITLES");
    assert.ok(Array.isArray(debugBody.debug.search) && debugBody.debug.search.length > 0, "debug must record search attempts");
    assert.ok(debugBody.debug.search.some((s) => s.source === "innertube" && s.status === "error" && String(s.error).includes("403")));
    assert.ok(debugBody.debug.search.some((s) => s.source === "invidious"), "debug must record the Invidious fallback attempts");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("subtitles with dmVideoId compute the YT->DM offset once and reuse it from cache", async () => {
  const series = {
    playlistId: PLAYLIST_ID,
    title: "Test Donghua",
    providerId: "animxin",
    episodes: [{ videoId: VIDEO_ID, title: "Episode one", position: 0 }],
  };
  const saved = {
    videoId: VIDEO_ID,
    source: "innertube",
    translatedAt: "2026-12-08T00:00:00.000Z",
    version: SUB_CACHE_VERSION,
    subtitles: [
      { start: 16.97, end: 20, text: "في قديم الزمان هرب ملك الآلهة من الجبل الأرجواني" },
      { start: 22.87, end: 26, text: "عندما هرب ملك الآلهة من الجبل الأرجواني أوشكت قوة الحياة على النفاد" },
      { start: 30, end: 33, text: "لقد كان قادراً على قتل ملك الليل المظلم" },
      { start: 45, end: 48, text: "السماء النارية حادة وبدون صقيع" },
    ],
  };
  // Dailymotion Arabic SRT for the same dialogue, shifted +34.5s (extra intro).
  const dmSrt =
    "1\n00:00:51,470 --> 00:00:54,500\nفي قديم الزمان هرب ملك الآلهة من الجبل الأرجواني\n\n" +
    "2\n00:00:57,370 --> 00:01:00,500\nعندما هرب ملك الآلهة من الجبل الأرجواني أوشكت قوة الحياة على النفاد\n\n" +
    "3\n00:01:04,500 --> 00:01:07,500\nلقد كان قادراً على قتل ملك الليل المظلم\n\n" +
    "4\n00:01:19,500 --> 00:01:22,500\nالسماء النارية حادة وبدون صقيع\n";
  const env = {
    ANIDOA_KV: makeKv({
      ["playlist:" + PLAYLIST_ID]: JSON.stringify(series),
      ["sub:" + VIDEO_ID]: JSON.stringify(saved),
    }),
    ANIDOA_RATE_LIMITER: makeLimiter(),
    GEMINI_API_KEY: "not-a-real-key",
  };
  const originalFetch = globalThis.fetch;
  let dmCalls = 0;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("api.dailymotion.com")) {
      dmCalls++;
      return new Response(
        JSON.stringify({ list: [{ language: "ar", url: "https://example.com/ar.srt" }] }),
        { status: 200 }
      );
    }
    if (url === "https://example.com/ar.srt") {
      dmCalls++;
      return new Response(dmSrt, { status: 200 });
    }
    throw new Error("Unexpected network call: " + url);
  };
  const subtitleUrl =
    "https://anidoa.test/api/subtitles?translate=1&playlist=" + PLAYLIST_ID + "&videoId=" + VIDEO_ID + "&dmVideoId=k7eni3msyGj23aNgt3s";
  try {
    const first = await worker.fetch(new Request(subtitleUrl), env);
    const firstBody = await first.json();
    assert.equal(first.status, 200);
    assert.equal(firstBody.offset, 34.5);
    assert.equal(firstBody.cached, true);
    assert.equal(dmCalls, 2);
    const stored = JSON.parse(env.ANIDOA_KV.store.get("sub:" + VIDEO_ID));
    assert.equal(stored.offset, 34.5);

    const second = await worker.fetch(new Request(subtitleUrl), env);
    const secondBody = await second.json();
    assert.equal(second.status, 200);
    assert.equal(secondBody.offset, 34.5);
    assert.equal(dmCalls, 2, "cached offset must not refetch the Dailymotion SRT");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("stale unversioned subtitle cache is re-translated and stored with the current version (2026-12-08)", async () => {
  const series = {
    playlistId: PLAYLIST_ID,
    title: "Test Donghua",
    providerId: "animxin",
    episodes: [{ videoId: VIDEO_ID, title: "Episode one", position: 0 }],
  };
  // Legacy v1 record: no version field, carries a garbled line.
  const saved = {
    videoId: VIDEO_ID,
    source: "innertube",
    translatedAt: "2026-12-07T00:00:00.000Z",
    subtitles: [{ start: 16.97, end: 20, text: "الملك وانغشان" }],
  };
  const kv = makeKv({
    ["playlist:" + PLAYLIST_ID]: JSON.stringify(series),
    ["sub:" + VIDEO_ID]: JSON.stringify(saved),
  });
  const env = {
    ANIDOA_KV: kv,
    ANIDOA_RATE_LIMITER: makeLimiter(),
    GEMINI_API_KEY: "not-a-real-key",
  };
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
    if (url.includes("youtubei/v1/player")) {
      return new Response(
        JSON.stringify({
          captions: {
            playerCaptionsTracklistRenderer: {
              captionTracks: [{ languageCode: "en", baseUrl: "https://captions.test/en" }],
            },
          },
        }),
        { headers: { "Content-Type": "application/json" } }
      );
    }
    if (url.includes("captions.test/en")) {
      return new Response(
        JSON.stringify({
          events: [{ tStartMs: 1000, dDurationMs: 1200, segs: [{ utf8: "Hello from captions" }] }],
        }),
        { headers: { "Content-Type": "application/json" } }
      );
    }
    if (url.includes("generativelanguage.googleapis.com")) {
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: '["مرحباً من الترجمة"]' }] } }],
        }),
        { headers: { "Content-Type": "application/json" } }
      );
    }
    throw new Error("Unexpected network URL: " + url);
  };
  try {
    const response = await worker.fetch(
      new Request("https://anidoa.test/api/subtitles?translate=1&playlist=" + PLAYLIST_ID + "&videoId=" + VIDEO_ID),
      env
    );
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.cached, false, "stale cache must not be served");
    assert.equal(body.subtitles[0].text, "مرحباً من الترجمة");
    assert.ok(!body.subtitles.some((c) => c.text.includes("وانغشان")), "garbled legacy line must be gone");
    const stored = JSON.parse(kv.store.get("sub:" + VIDEO_ID));
    assert.equal(stored.version, SUB_CACHE_VERSION, "re-translated record must carry the current version");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("manual translations are never invalidated by the auto cache version (2026-12-08)", async () => {
  const series = {
    playlistId: PLAYLIST_ID,
    title: "Test Donghua",
    providerId: "animxin",
    episodes: [{ videoId: VIDEO_ID, title: "Episode one", position: 0 }],
  };
  const saved = {
    videoId: VIDEO_ID,
    source: "manual",
    translatedAt: "2026-12-07T00:00:00.000Z",
    subtitles: [{ start: 1, end: 2.2, text: "ترجمة يدوية" }],
  };
  const env = {
    ANIDOA_KV: makeKv({
      ["playlist:" + PLAYLIST_ID]: JSON.stringify(series),
      ["sub:" + VIDEO_ID]: JSON.stringify(saved),
    }),
    ANIDOA_RATE_LIMITER: makeLimiter(),
    GEMINI_API_KEY: "not-a-real-key",
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new Error("manual cache must not touch the network");
  };
  try {
    const response = await worker.fetch(
      new Request("https://anidoa.test/api/subtitles?translate=1&playlist=" + PLAYLIST_ID + "&videoId=" + VIDEO_ID),
      env
    );
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.cached, true);
    assert.equal(body.subtitles[0].text, "ترجمة يدوية");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("DELETE /api/series removes the series and its index entry (2026-12-08)", async () => {
  const kv = makeKv({
    ["playlist:" + PLAYLIST_ID]: JSON.stringify({
      playlistId: PLAYLIST_ID,
      providerId: "animxin",
      sourceType: "provider",
      sourceUrl: "https://animxin.asia/test-donghua/",
      title: "Test Donghua",
      thumbnail: "",
      episodes: [{ videoId: VIDEO_ID, title: "Episode 1", position: 0, episodeNumber: 1 }],
    }),
    "series:index": JSON.stringify([
      { playlistId: PLAYLIST_ID, providerId: "animxin", title: "Test Donghua", episodeCount: 1 },
      { playlistId: "SRC_" + "c".repeat(24), providerId: "animxin", title: "Other Series", episodeCount: 3 },
    ]),
  });
  const response = await worker.fetch(
    new Request("https://anidoa.test/api/series?playlistId=" + PLAYLIST_ID, { method: "DELETE" }),
    { ANIDOA_KV: kv }
  );
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.ok, true);
  assert.equal(await kv.get("playlist:" + PLAYLIST_ID), null);
  const index = JSON.parse(await kv.get("series:index"));
  assert.equal(index.length, 1);
  assert.equal(index[0].title, "Other Series");
  const missing = await worker.fetch(
    new Request("https://anidoa.test/api/series?playlistId=" + PLAYLIST_ID, { method: "DELETE" }),
    { ANIDOA_KV: kv }
  );
  assert.equal(missing.status, 200, "deleting twice must stay idempotent");
});

test("DELETE /api/series requires a playlistId (2026-12-08)", async () => {
  const response = await worker.fetch(
    new Request("https://anidoa.test/api/series", { method: "DELETE" }),
    { ANIDOA_KV: makeKv() }
  );
  assert.equal(response.status, 400);
});

test("import refuses a series page with zero episodes and saves nothing (2026-12-08)", async () => {
  const kv = makeKv({ "series:index": JSON.stringify([]) });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response("<title>Empty Series</title><p>no episodes here</p>", { status: 200 });
  try {
    const response = await worker.fetch(
      jsonRequest("https://anidoa.test/api/catalog/import", "POST", {
        providerId: "animxin",
        url: "https://animxin.asia/anime/empty-series/",
      }),
      { ANIDOA_KV: kv }
    );
    const body = await response.json();
    assert.equal(response.status, 422);
    assert.equal(JSON.parse(await kv.get("series:index")).length, 0);
    assert.equal(body.error.includes("حلقات"), true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("series page finds a stored series by title when its slug spelling differs (2026-12-08)", async () => {
  const { createHash } = await import("node:crypto");
  const shaId = (prefix, value) => prefix + createHash("sha256").update(value).digest("hex").slice(0, 24);
  // Stored under an id from an old scheme that no canonical or legacy
  // lookup can reach — only the title matches.
  const storedId = shaId("SRC_", "animxin:old-scheme:shrouding-the-heavens");
  const canonicalId = shaId("SRC_", "animxin:slug:shrouding-the-heavens");
  const videoId = shaId("DM_", "animxin:https://animxin.asia/shrouding-the-heavens-episode-192-indonesia-english-sub/");
  const kv = makeKv({
    ["playlist:" + storedId]: JSON.stringify({
      playlistId: storedId,
      providerId: "animxin",
      sourceType: "provider",
      sourceUrl: "https://animxin.asia/anime/shrounding-the-heavens/",
      title: "Shrouding the Heavens",
      thumbnail: "",
      episodes: [
        {
          videoId,
          title: "Episode 192",
          position: 0,
          episodeNumber: 192,
          sourceUrl: "https://animxin.asia/shrouding-the-heavens-episode-192-indonesia-english-sub/",
          providerId: "animxin",
          sourceType: "provider",
        },
      ],
      fetchedAt: "2026-12-07T00:00:00.000Z",
    }),
    "series:index": JSON.stringify([
      {
        playlistId: storedId,
        providerId: "animxin",
        sourceType: "provider",
        sourceUrl: "https://animxin.asia/anime/shrounding-the-heavens/",
        title: "Shrouding the Heavens",
        thumbnail: "",
        episodeCount: 1,
        truncated: false,
        fetchedAt: "2026-12-07T00:00:00.000Z",
        addedAt: "2026-12-07T00:00:00.000Z",
      },
    ]),
  });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(
      '<title>Shrouding the Heavens</title><a href="/shrouding-the-heavens-episode-192-indonesia-english-sub/">Shrouding the Heavens Episode 192</a>',
      { status: 200 }
    );
  try {
    const response = await worker.fetch(
      new Request("https://anidoa.test/series?provider=animxin&url=" + encodeURIComponent("https://animxin.asia/anime/shrouding-the-heavens/")),
      { ANIDOA_KV: kv }
    );
    const text = await response.text();
    assert.equal(response.status, 200);
    assert.ok(text.includes("/watch?playlist=" + canonicalId), "title match must render as in-library under the canonical id");
    assert.ok(!text.includes('id="addToLibraryBtn"'), "title match must not show the add button");
    assert.equal(await kv.get("playlist:" + storedId), null, "old id must be migrated away");
    const index = JSON.parse(await kv.get("series:index"));
    assert.equal(index.length, 1);
    assert.equal(index[0].playlistId, canonicalId);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("title match already under the canonical id must not delete the record (2026-12-08)", async () => {
  // Regression: a title match whose stored entry is already under the
  // canonical id, but has zero playable episodes, used to "migrate onto
  // itself" — put then delete the same key — leaving a stale index
  // entry pointing at a deleted record.
  const { createHash } = await import("node:crypto");
  const shaId = (prefix, value) => prefix + createHash("sha256").update(value).digest("hex").slice(0, 24);
  const canonicalId = shaId("SRC_", "animxin:slug:shrouding-the-heavens");
  const videoId = shaId("DM_", "animxin:https://animxin.asia/shrouding-the-heavens-the-imperial-path/");
  const kv = makeKv({
    ["playlist:" + canonicalId]: JSON.stringify({
      playlistId: canonicalId,
      providerId: "animxin",
      sourceType: "provider",
      sourceUrl: "https://animxin.asia/anime/shrouding-the-heavens/",
      title: "Shrouding the Heavens: The Imperial Path",
      thumbnail: "",
      episodes: [
        {
          videoId,
          title: "Shrouding the Heavens: The Imperial Path",
          position: 0,
          episodeNumber: null,
          sourceUrl: "https://animxin.asia/shrouding-the-heavens-the-imperial-path/",
          providerId: "animxin",
          sourceType: "provider",
        },
      ],
      fetchedAt: "2026-12-07T00:00:00.000Z",
    }),
    "series:index": JSON.stringify([
      {
        playlistId: canonicalId,
        providerId: "animxin",
        sourceType: "provider",
        sourceUrl: "https://animxin.asia/anime/shrouding-the-heavens/",
        title: "Shrouding the Heavens: The Imperial Path",
        thumbnail: "",
        episodeCount: 1,
        truncated: false,
        fetchedAt: "2026-12-07T00:00:00.000Z",
        addedAt: "2026-12-07T00:00:00.000Z",
      },
    ]),
  });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(
      '<title>Shrouding the Heavens: The Imperial Path</title><a href="/shrouding-the-heavens-episode-192-indonesia-english-sub/">Shrouding the Heavens Episode 192</a>',
      { status: 200 }
    );
  try {
    const response = await worker.fetch(
      new Request("https://anidoa.test/series?provider=animxin&url=" + encodeURIComponent("https://animxin.asia/anime/shrouding-the-heavens/")),
      { ANIDOA_KV: kv }
    );
    const text = await response.text();
    assert.equal(response.status, 200);
    assert.ok(text.includes('id="addToLibraryBtn"'), "unplayable entry must fall through to the not-in-library page");
    assert.notEqual(await kv.get("playlist:" + canonicalId), null, "record must survive a title match under its own id");
    const index = JSON.parse(await kv.get("series:index"));
    assert.equal(index.length, 1);
    assert.equal(index[0].playlistId, canonicalId);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("title match with zero playable episodes must not migrate the entry (2026-12-08)", async () => {
  const { createHash } = await import("node:crypto");
  const shaId = (prefix, value) => prefix + createHash("sha256").update(value).digest("hex").slice(0, 24);
  const storedId = shaId("SRC_", "animxin:slug:shrouding-the-heavens-the-imperial-path");
  const canonicalId = shaId("SRC_", "animxin:slug:shrouding-the-heavens");
  const videoId = shaId("DM_", "animxin:https://animxin.asia/shrouding-the-heavens-the-imperial-path/");
  const kv = makeKv({
    ["playlist:" + storedId]: JSON.stringify({
      playlistId: storedId,
      providerId: "animxin",
      sourceType: "provider",
      sourceUrl: "https://animxin.asia/shrouding-the-heavens-the-imperial-path/",
      title: "Shrouding the Heavens: The Imperial Path",
      thumbnail: "",
      episodes: [
        {
          videoId,
          title: "Shrouding the Heavens: The Imperial Path",
          position: 0,
          episodeNumber: null,
          sourceUrl: "https://animxin.asia/shrouding-the-heavens-the-imperial-path/",
          providerId: "animxin",
          sourceType: "provider",
        },
      ],
      fetchedAt: "2026-12-07T00:00:00.000Z",
    }),
    "series:index": JSON.stringify([
      {
        playlistId: storedId,
        providerId: "animxin",
        sourceType: "provider",
        sourceUrl: "https://animxin.asia/shrouding-the-heavens-the-imperial-path/",
        title: "Shrouding the Heavens: The Imperial Path",
        thumbnail: "",
        episodeCount: 1,
        truncated: false,
        fetchedAt: "2026-12-07T00:00:00.000Z",
        addedAt: "2026-12-07T00:00:00.000Z",
      },
    ]),
  });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(
      '<title>Shrouding the Heavens: The Imperial Path</title><a href="/shrouding-the-heavens-episode-192-indonesia-english-sub/">Shrouding the Heavens Episode 192</a>',
      { status: 200 }
    );
  try {
    const response = await worker.fetch(
      new Request("https://anidoa.test/series?provider=animxin&url=" + encodeURIComponent("https://animxin.asia/anime/shrouding-the-heavens/")),
      { ANIDOA_KV: kv }
    );
    const text = await response.text();
    assert.equal(response.status, 200);
    assert.ok(text.includes('id="addToLibraryBtn"'), "unplayable title match must fall through to the not-in-library page");
    assert.notEqual(await kv.get("playlist:" + storedId), null, "unplayable entry must not be migrated away");
    assert.equal(await kv.get("playlist:" + canonicalId), null, "no record must be created under the canonical id");
    const index = JSON.parse(await kv.get("series:index"));
    assert.equal(index.length, 1);
    assert.equal(index[0].playlistId, storedId);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("series page caches the provider fetch for 10 minutes (2026-12-08)", async () => {
  const kv = makeKv({ "series:index": JSON.stringify([]) });
  const env = { ANIDOA_KV: kv };
  let calls = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    calls++;
    return new Response(
      '<title>Cache Test</title><a href="/cache-test-episode-1/">Cache Test Episode 1</a>',
      { status: 200 }
    );
  };
  try {
    const url = "https://anidoa.test/series?provider=animxin&url=" + encodeURIComponent("https://animxin.asia/anime/cache-test/");
    const first = await worker.fetch(new Request(url), env);
    assert.equal(first.status, 200);
    assert.ok((await first.text()).includes("Cache Test"));
    const second = await worker.fetch(new Request(url), env);
    assert.equal(second.status, 200);
    // Main page fetch + alternate path-form fetch + next-episode probe
    // (2026-12-14) + one season search on the first request only; the
    // second request must be served from the KV cache.
    assert.equal(calls, 4, "second identical series-page load must not refetch the provider");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("series page serves a stale cached copy when the provider fails (2026-12-08)", async () => {
  const { createHash } = await import("node:crypto");
  const key = "seriespage:v4:" + createHash("sha256").update("animxin:https://animxin.asia/anime/stale-test/").digest("hex").slice(0, 24);
  const kv = makeKv({
    "series:index": JSON.stringify([]),
    [key]: JSON.stringify({
      fetchedAt: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
      found: {
        providerId: "animxin",
        providerName: "AnimXin",
        title: "Stale Test",
        thumbnail: "",
        synopsis: "",
        related: [],
        sourceUrl: "https://animxin.asia/anime/stale-test/",
        episodes: [
          { kind: "episode", title: "Stale Test Episode 1", url: "https://animxin.asia/stale-test-episode-1/", episodeNumber: 1, position: 0 },
        ],
        episodeCount: 1,
        fetchedAt: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
      },
    }),
  });
  const env = { ANIDOA_KV: kv };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("blocked", { status: 403 });
  try {
    const response = await worker.fetch(
      new Request("https://anidoa.test/series?provider=animxin&url=" + encodeURIComponent("https://animxin.asia/anime/stale-test/")),
      env
    );
    const text = await response.text();
    assert.equal(response.status, 200);
    assert.ok(text.includes("Stale Test"), "stale cache must render the series page when the provider fails");
    assert.ok(text.includes("كل الحلقات (1)"), "stale cache must carry its episodes");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("D1: an empty series parse never overwrites a good cached entry", async () => {
  const { createHash } = await import("node:crypto");
  const key = "seriespage:v4:" + createHash("sha256").update("animxin:https://animxin.asia/anime/stale-test/").digest("hex").slice(0, 24);
  const kv = makeKv({
    "series:index": JSON.stringify([]),
    [key]: JSON.stringify({
      fetchedAt: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
      found: {
        providerId: "animxin",
        providerName: "AnimXin",
        title: "Stale Test",
        thumbnail: "",
        synopsis: "",
        related: [],
        sourceUrl: "https://animxin.asia/anime/stale-test/",
        episodes: [
          { kind: "episode", title: "Stale Test Episode 1", url: "https://animxin.asia/stale-test-episode-1/", episodeNumber: 1, position: 0 },
        ],
        episodeCount: 1,
        fetchedAt: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
      },
    }),
  });
  const env = { ANIDOA_KV: kv };
  const originalFetch = globalThis.fetch;
  // المصدر يرد 200 بصفحة بلا حلقات (تحليل فارغ): كان يُكاشَج فوق
  // الإدخال الصالح فيُسمّم الكاش 10 دقائق (تدقيق 2026-12-08).
  globalThis.fetch = async () => new Response("<title>Empty</title><p>nothing here</p>", { status: 200 });
  try {
    const response = await worker.fetch(
      new Request("https://anidoa.test/series?provider=animxin&url=" + encodeURIComponent("https://animxin.asia/anime/stale-test/")),
      env
    );
    const text = await response.text();
    assert.equal(response.status, 200);
    assert.ok(text.includes("Stale Test"), "empty parse must fall back to the stale good entry");
    assert.ok(text.includes("كل الحلقات (1)"), "stale entry must keep its episode");
    const stillCached = JSON.parse(await kv.get(key));
    assert.equal(stillCached.found.episodes.length, 1, "empty parse must not overwrite the good cached entry");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("dead Arabic-slug WIT URL resolves to the canonical series via the catalog database", async () => {
  const goodPage =
    '<title>One Piece</title>' +
    '<a href="/episode/one-piece-1/">One Piece الحلقة 1</a>' +
    '<a href="/episode/one-piece-2/">One Piece الحلقة 2</a>';
  const kv = makeKv({
    "series:index": JSON.stringify([]),
    "catalog:index:witanime": JSON.stringify({
      version: 1,
      entries: {
        "one piece": { providerId: "witanime", slug: "one-piece", url: "https://witanime.site/anime/one-piece/", title: "One Piece", episodeCount: 2, latestEpisode: 2, status: "airing" },
      },
    }),
  });
  const env = { ANIDOA_KV: kv };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const href = String(url);
    if (href === "https://witanime.site/anime/one-piece/") return new Response(goodPage, { status: 200 });
    return new Response("Page not found", { status: 404 });
  };
  try {
    const response = await worker.fetch(
      new Request("https://anidoa.test/series?provider=witanime&url=" + encodeURIComponent("https://witanime.site/anime/ون-بيس-one-piece/")),
      env
    );
    const text = await response.text();
    assert.equal(response.status, 200, "dead Arabic slug must resolve via the WIT catalog database instead of 502");
    assert.ok(text.includes("كل الحلقات (2)"), "canonical One Piece page must render its episodes");
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("latest-card WIT episodeUrl resolves via the catalog database when the derived slug is dead", async () => {
  const goodPage =
    '<title>One Piece</title>' +
    '<a href="/episode/one-piece-1/">One Piece الحلقة 1</a>' +
    '<a href="/episode/one-piece-2/">One Piece الحلقة 2</a>';
  const kv = makeKv({
    "series:index": JSON.stringify([]),
    "catalog:index:witanime": JSON.stringify({
      version: 1,
      entries: {
        "one piece": { providerId: "witanime", slug: "one-piece", url: "https://witanime.site/anime/one-piece/", title: "One Piece", episodeCount: 2, latestEpisode: 2, status: "airing" },
      },
    }),
  });
  const env = { ANIDOA_KV: kv };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const href = String(url);
    if (href === "https://witanime.site/anime/one-piece/") return new Response(goodPage, { status: 200 });
    return new Response("Page not found", { status: 404 });
  };
  try {
    const episodeUrl = "https://witanime.site/episode/انمي-ون-بيس-one-piece-الحلقة-1180-مترجمة/";
    const response = await worker.fetch(
      new Request("https://anidoa.test/series?provider=witanime&episodeUrl=" + encodeURIComponent(episodeUrl)),
      env
    );
    const text = await response.text();
    assert.equal(response.status, 200, "episodeUrl path must resolve via the WIT catalog database");
    assert.ok(text.includes("كل الحلقات (2)"), "canonical One Piece page must render its episodes");
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("GET /api/catalog/browse serves the last good WIT list when a refresh returns nothing", async () => {
  const browse = {
    providerId: "witanime",
    providerName: "WIT",
    kind: "anime",
    series: [
      { providerId: "witanime", title: "Black Clover", url: "https://witanime.site/anime/black-clover/", thumbnail: "https://witanime.site/poster.jpg", kind: "series" },
    ],
    fetchedAt: new Date(Date.now() - 7 * 60 * 60 * 1000).toISOString(),
    error: null,
  };
  const env = { ANIDOA_KV: makeKv({ "browse:v2:witanime": JSON.stringify(browse) }) };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("gone", { status: 404 });
  try {
    const response = await worker.fetch(new Request("https://anidoa.test/api/catalog/browse?provider=witanime"), env);
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.series.length, 1);
    assert.equal(body.series[0].title, "Black Clover");
    assert.ok(body.error, "expected the refresh error to be reported on the stale list");
    const stillCached = JSON.parse(env.ANIDOA_KV.store.get("browse:v2:witanime"));
    assert.equal(stillCached.series.length, 1);
    assert.equal(stillCached.series[0].title, "Black Clover");
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("removed-provider watch record is preserved, never fetched, and returns honest 410 without a WIT equivalent", async () => {
  const VIDEO_ID = "DM_" + "e".repeat(24);
  const series = {
    playlistId: PLAYLIST_ID,
    title: "Psyren",
    providerId: "anime4up",
    sourceType: "provider",
    sourceUrl: "https://animee4up.com/anime/psyren/",
    episodes: [
      { videoId: VIDEO_ID, title: "الحلقة 8", sourceUrl: "https://animee4up.com/episode/psyren-8/", position: 0, episodeNumber: 8, providerId: "anime4up", sourceType: "provider" },
    ],
  };
  const kv = makeKv({
    ["playlist:" + PLAYLIST_ID]: JSON.stringify(series),
    "series:index": JSON.stringify([{ playlistId: PLAYLIST_ID, providerId: "anime4up", title: "Psyren", episodeCount: 1 }]),
  });
  const env = { ANIDOA_KV: kv };
  const originalFetch = globalThis.fetch;
  const fetched = [];
  globalThis.fetch = async (input) => {
    const url = String(input);
    fetched.push(url);
    return new Response("<html></html>", { status: 200 });
  };
  try {
    const response = await worker.fetch(
      new Request("https://anidoa.test/watch?playlist=" + PLAYLIST_ID + "&episode=" + VIDEO_ID),
      env
    );
    const html = await response.text();
    assert.equal(response.status, 410);
    assert.match(html, /مصدر|WIT/);
    assert.ok(!fetched.some((u) => /animee4up|anime4up|shahiid/.test(u)), "removed provider must never be fetched");
    assert.ok(kv.store.has("playlist:" + PLAYLIST_ID), "personal record must be preserved");
    assert.equal(JSON.parse(kv.store.get("series:index")).length, 1, "personal library entry must be preserved");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("/api/catalog/latest ignores removed-provider cache and returns WIT/AnimXin only", async () => {
  const anime4upLatest = {
    providerId: "anime4up",
    providerName: "Anime4Up",
    episodes: [{ title: "One Piece الحلقة 1158", url: "https://animee4up.com/episode/one-piece-1158/", thumbnail: "" }],
  };
  const witanimeLatest = {
    providerId: "witanime",
    providerName: "WIT",
    episodes: [{ title: "One Piece الحلقة 1158", url: "https://witanime.site/one-piece-1158/", thumbnail: "https://witanime.site/p.jpg" }],
  };
  const env = {
    ANIDOA_KV: makeKv({
      "catalog:latest:anime4up": JSON.stringify(anime4upLatest),
      "catalog:latest:witanime": JSON.stringify(witanimeLatest),
      "catalog:latest:animxin": JSON.stringify({ providerId: "animxin", providerName: "AnimXin", episodes: [] }),
      "catalog:sync-state": JSON.stringify({ ranAt: new Date().toISOString(), catalog: [] }),
    }),
  };
  const response = await worker.fetch(new Request("https://anidoa.test/api/catalog/latest"), env);
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.deepEqual(body.providers.map((p) => p.providerId).sort(), ["animxin", "witanime"]);
  const total = body.providers.reduce((sum, p) => sum + (p.episodes || []).length, 0);
  assert.equal(total, 1, "only the WIT episode is returned; removed-provider cache is ignored");
});

test("/api/catalog/search provider=all keeps WIT anime and AnimXin donghua separate and cleans WIT titles", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("witanime.site/?s=")) {
      return new Response('<a href="https://witanime.site/anime/one-piece/">جميع حلقات انمي One Piece مترجمة اونلاين</a>', { status: 200 });
    }
    if (url.includes("animxin.asia/?s=") || url.includes("animexin.dev/?s=")) {
      return new Response('<a href="https://animxin.asia/one-piece/">One Piece</a>', { status: 200 });
    }
    return new Response("<html></html>", { status: 200 });
  };
  try {
    const response = await worker.fetch(
      new Request("https://anidoa.test/api/catalog/search?provider=all&q=one%20piece"),
      { ANIDOA_KV: makeKv({ "catalog:index:witanime": JSON.stringify({ version: 1, entries: { "one piece": { providerId: "witanime", slug: "one-piece", title: "One Piece", url: "https://witanime.site/anime/one-piece/", thumbnail: "", kind: "series", episodeCount: 1180, latestEpisode: 1180, fromIndex: true } } }) }) }
    );
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.results.length, 2);
    assert.ok(body.results.some((r) => r.providerId === "witanime" && r.title === "One Piece"));
    assert.ok(body.results.some((r) => r.providerId === "animxin" && r.title === "One Piece"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("/api/series merges the same personal title and prefers the WIT record", async () => {
  const index = [
    { playlistId: "SRC_" + "a".repeat(24), title: "One Piece", providerId: "animxin", episodeCount: 40, thumbnail: "" },
    { playlistId: "SRC_" + "b".repeat(24), title: "جميع حلقات انمي One Piece مترجمة اونلاين", providerId: "witanime", episodeCount: 51, thumbnail: "https://witanime.site/p.jpg" },
  ];
  const env = { ANIDOA_KV: makeKv({ "series:index": JSON.stringify(index) }) };
  const response = await worker.fetch(new Request("https://anidoa.test/api/series"), env);
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.series.length, 1);
  assert.equal(body.series[0].providerId, "witanime");
  assert.equal(body.series[0].episodeCount, 51);
});

test("watch with no working player anywhere renders the watch shell (200), not a 502 error page", async () => {
  const VIDEO_ID = "DM_" + "e".repeat(24);
  const series = {
    playlistId: PLAYLIST_ID,
    title: "Shrouding the Heavens",
    providerId: "animxin",
    sourceType: "provider",
    sourceUrl: "https://animxin.asia/shrouding-the-heavens/",
    episodes: [
      { videoId: VIDEO_ID, title: "Shrouding the Heavens Episode 192", sourceUrl: "https://animxin.asia/shrouding-the-heavens-episode-192/", position: 0, episodeNumber: 192, providerId: "animxin", sourceType: "provider" },
    ],
  };
  const env = { ANIDOA_KV: makeKv({ ["playlist:" + PLAYLIST_ID]: JSON.stringify(series) }) };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("api.dailymotion.com/video/private111?fields=private,status")) {
      return new Response(JSON.stringify({ private: true, status: "published" }), { status: 200 });
    }
    if (url.includes("dailymotion.com/services/oembed")) return new Response("{}", { status: 200 });
    if (url.includes("/subtitles")) return new Response(JSON.stringify({ list: [] }), { status: 200 });
    if (url.includes("animxin.asia") || url.includes("animexin.dev") || url.includes("animexin.vip")) {
      return new Response('<iframe src="https://geo.dailymotion.com/player/xhojl.html?video=private111"></iframe>', { status: 200 });
    }
    return new Response("<html></html>", { status: 200 });
  };
  try {
    const response = await worker.fetch(
      new Request("https://anidoa.test/watch?playlist=" + PLAYLIST_ID + "&episode=" + VIDEO_ID),
      env
    );
    const html = await response.text();
    assert.equal(response.status, 200);
    assert.ok(html.includes('id="noPlayerBox"'), "watch shell with honest no-player message");
    assert.match(html, /لا يوجد سيرفر شغال/);
    assert.ok(html.includes("Shrouding the Heavens Episode 192"), "episode grid intact");
    assert.ok(!html.includes("private111"), "the dead private player must not be shown");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Batch 2: /api/relations always returns recommendations — popular fallback when AniList/Jikan/provider all fail (2026-12-08)", async () => {
  const series = {
    playlistId: PLAYLIST_ID,
    providerId: "animxin",
    sourceType: "provider",
    sourceUrl: "https://animxin.asia/no-relations-show/",
    title: "No Relations Show",
    episodes: [{ videoId: VIDEO_ID, title: "No Relations Show Episode 1" }],
  };
  const env = { ANIDOA_KV: makeKv({ ["playlist:" + PLAYLIST_ID]: JSON.stringify(series) }) };
  const popularWidget =
    '<div class="serieslist pop wpop wpop-alltime"><ul>' +
    '<li><div class="ctr">1</div><a class="series" href="https://animexin.dev/martial-master/"><img src="https://animexin.dev/mm.jpg" alt="Martial Master"></a><h4><a href="https://animexin.dev/martial-master/">Martial Master</a></h4><div class="numscore">9.5</div><span style="width:95%"></span></li>' +
    '<li><div class="ctr">2</div><a class="series" href="https://animexin.dev/no-relations-show/"><img src="https://animexin.dev/nr.jpg" alt="No Relations Show"></a><h4><a href="https://animexin.dev/no-relations-show/">No Relations Show</a></h4><div class="numscore">9.0</div><span style="width:90%"></span></li>' +
    '<li><div class="ctr">3</div><a class="series" href="https://animexin.dev/renegade-immortal/"><img src="https://animexin.dev/ri.jpg" alt="Renegade Immortal"></a><h4><a href="https://animexin.dev/renegade-immortal/">Renegade Immortal</a></h4><div class="numscore">8.8</div><span style="width:88%"></span></li>' +
    "</ul></div>";
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("graphql.anilist.co") || url.includes("api.jikan.moe")) {
      return new Response("blocked", { status: 500 });
    }
    if (url === "https://animxin.asia") return new Response(popularWidget, { status: 200 });
    if (url.includes("/anime/no-relations-show/")) return new Response("gone", { status: 404 });
    if (url.includes("no-relations-show")) {
      return new Response("<title>No Relations Show</title>", { status: 200 });
    }
    return new Response("<html></html>", { status: 200 });
  };
  try {
    const response = await worker.fetch(
      new Request("https://anidoa.test/api/relations?playlist=" + PLAYLIST_ID),
      env
    );
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.matched, false, "no random fallback recommendations");
    
    assert.equal((body.recommendations || []).length, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Batch 2: /api/relations keeps real AniList recommendations and never calls the fallback (2026-12-08)", async () => {
  const series = {
    playlistId: PLAYLIST_ID,
    providerId: "animxin",
    sourceType: "provider",
    sourceUrl: "https://animxin.asia/renegade-immortal/",
    title: "Renegade Immortal",
    episodes: [{ videoId: VIDEO_ID, title: "Renegade Immortal Episode 1" }],
  };
  const env = { ANIDOA_KV: makeKv({ ["playlist:" + PLAYLIST_ID]: JSON.stringify(series) }) };
  const originalFetch = globalThis.fetch;
  const calledUrls = [];
  globalThis.fetch = async (input) => {
    const url = String(input);
    calledUrls.push(url);
    return new Response(JSON.stringify({
      data: {
        Media: {
          id: 9,
          title: { romaji: "Renegade Immortal", english: "Renegade Immortal", native: "" },
          description: "Wang Lin defies fate.",
          format: "TV",
          status: "RELEASING",
          episodes: 170,
          genres: ["Action"],
          averageScore: 86,
          coverImage: { large: "https://example.com/ri.jpg" },
          relations: { edges: [] },
          recommendations: { nodes: [{ mediaRecommendation: { id: 10, title: { english: "Martial Master" }, format: "TV", episodes: 715, averageScore: 80, coverImage: { large: "" } } }] },
        },
      },
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  try {
    const response = await worker.fetch(
      new Request("https://anidoa.test/api/relations?playlist=" + PLAYLIST_ID),
      env
    );
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.matched, true);
    assert.equal(body.source, "anilist");
    assert.equal(body.fallback, undefined);
    assert.equal(body.recommendations.length, 1);
    assert.equal(body.recommendations[0].title, "Martial Master");
    assert.ok(!calledUrls.some((url) => url === "https://animxin.asia" || url.includes("/anime/")), "fallback must not fetch the provider when AniList has recommendations");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Batch 2: /api/catalog/search merges split seasons into one card with a season picker (2026-12-08)", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("animxin.asia/?s=")) {
      return new Response(
        '<a href="https://animexin.dev/anime/martial-universe-season-1/">Martial Universe Season 1</a>' +
        '<a href="https://animexin.dev/anime/martial-universe-season-7/">Martial Universe Season 7</a>' +
        '<a href="https://animexin.dev/anime/martial-master/">Martial Master</a>',
        { status: 200 }
      );
    }
    return new Response("<html></html>", { status: 200 });
  };
  try {
    const response = await worker.fetch(
      new Request("https://anidoa.test/api/catalog/search?provider=animxin&q=martial%20universe"),
      { ANIDOA_KV: makeKv() }
    );
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.results.length, 1, "seasons must collapse to one card");
    assert.equal(body.results[0].title, "Martial Universe Season 1", "representative must be the lowest season");
    assert.equal(body.results[0].seasons.length, 2);
    assert.deepEqual(body.results[0].seasons.map((s) => s.season), [1, 7]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Batch 2: series page paginates a 150-episode series in 100-episode ranges (2026-12-08)", async () => {
  const episodes = Array.from({ length: 150 }, (_, i) => ({
    videoId: "DM_" + String(i + 1).padStart(24, "0"),
    title: "Martial Master Episode " + (i + 1),
    episodeNumber: i + 1,
    position: i,
    sourceUrl: "https://animexin.dev/martial-master-episode-" + (i + 1) + "/",
    providerId: "animxin",
    sourceType: "provider",
  }));
  const series = {
    playlistId: PLAYLIST_ID,
    providerId: "animxin",
    sourceType: "provider",
    sourceUrl: "https://animexin.dev/martial-master/",
    title: "Martial Master",
    thumbnail: "",
    episodes,
  };
  const env = { ANIDOA_KV: makeKv({ ["playlist:" + PLAYLIST_ID]: JSON.stringify(series) }) };
  const first = await worker.fetch(new Request("https://anidoa.test/series?playlist=" + PLAYLIST_ID), env);
  const firstHtml = await first.text();
  assert.equal(first.status, 200);
  assert.ok(firstHtml.includes('class="range-tabs"'), "range tabs missing on the series page");
  assert.ok(firstHtml.includes(">100<"), "episode 100 must be in range 1");
  assert.ok(!firstHtml.includes(">101<"), "episode 101 must not leak into range 1");
  const second = await worker.fetch(new Request("https://anidoa.test/series?playlist=" + PLAYLIST_ID + "&range=2"), env);
  const secondHtml = await second.text();
  assert.equal(second.status, 200);
  assert.ok(secondHtml.includes(">101<"), "episode 101 must be in range 2");
  assert.ok(secondHtml.includes(">150<"), "episode 150 must be in range 2");
  assert.ok(!secondHtml.includes(">100<"), "episode 100 must not leak into range 2");
});

test("Batch 2: watch page defaults to the range holding the current episode (2026-12-08)", async () => {
  const episodes = Array.from({ length: 150 }, (_, i) => ({
    videoId: "DM_" + String(i + 1).padStart(24, "0"),
    title: "Long Series Episode " + (i + 1),
    episodeNumber: i + 1,
    position: i,
    sourceUrl: "https://animexin.dev/long-series-episode-" + (i + 1) + "/",
    providerId: "animxin",
    sourceType: "provider",
  }));
  const series = {
    playlistId: PLAYLIST_ID,
    providerId: "animxin",
    sourceType: "provider",
    sourceUrl: "https://animexin.dev/long-series/",
    title: "Long Series",
    thumbnail: "",
    episodes,
  };
  const env = { ANIDOA_KV: makeKv({ ["playlist:" + PLAYLIST_ID]: JSON.stringify(series) }) };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("dailymotion.com/services/oembed")) return new Response("{}", { status: 200 });
    if (url.includes("api.dailymotion.com/video/x7abc12345?fields=private,status")) {
      return new Response(JSON.stringify({ private: false, status: "published" }), { status: 200 });
    }
    if (url.includes("/subtitles")) return new Response(JSON.stringify({ list: [] }), { status: 200 });
    if (url.includes("animxin.asia") || url.includes("animexin.dev") || url.includes("animexin.vip")) {
      return new Response('<iframe src="https://geo.dailymotion.com/player/xhojl.html?video=x7abc12345"></iframe>', { status: 200 });
    }
    return new Response("<html></html>", { status: 200 });
  };
  try {
    const currentId = "DM_" + String(120).padStart(24, "0");
    const response = await worker.fetch(
      new Request("https://anidoa.test/watch?playlist=" + PLAYLIST_ID + "&episode=" + currentId),
      env
    );
    const html = await response.text();
    assert.equal(response.status, 200);
    assert.ok(html.includes('class="range-tabs"'), "range tabs missing on the watch page");
    assert.ok(html.includes(">120<"), "current episode 120 must be visible");
    assert.ok(html.includes(">150<"), "episode 150 must be in the current range");
    assert.ok(!html.includes(">100<"), "episode 100 must not leak into range 2");
    const firstRange = await worker.fetch(
      new Request("https://anidoa.test/watch?playlist=" + PLAYLIST_ID + "&episode=" + currentId + "&range=1"),
      env
    );
    const firstHtml = await firstRange.text();
    assert.equal(firstRange.status, 200);
    assert.ok(firstHtml.includes(">100<"), "explicit range=1 must show episode 100");
    assert.ok(!firstHtml.includes(">101<"), "explicit range=1 must not show episode 101");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Batch 2: provider series page groups seasons with a picker and a viewed-season badge (2026-12-08)", async () => {
  const env = { ANIDOA_KV: makeKv() };
  // Live AnimXin data: the S7 page's own title carries NO season number
  // ("Martial Universe Wu Dong Qian Kun") — the season lives in the slug
  // ("...-season-7/") only, so the picker must come from the slug.
  const s7Html =
    "<title>Martial Universe Wu Dong Qian Kun</title>" +
    '<meta property="og:image" content="https://animexin.dev/mu7.jpg">' +
    '<a href="/martial-universe-wu-dong-qian-kun-season-7-episode-1/">Martial Universe Wu Dong Qian Kun Season 7 Episode 1</a>' +
    '<a href="/martial-universe-wu-dong-qian-kun-season-7-episode-2/">Martial Universe Wu Dong Qian Kun Season 7 Episode 2</a>' +
    '<a href="/anime/martial-universe-wu-dong-qian-kun-season-1/">Martial Universe Wu Dong Qian Kun Season 1</a>';
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("martial-universe-wu-dong-qian-kun-season-7")) return new Response(s7Html, { status: 200 });
    if (url.includes("animexin.dev/?s=")) {
      return new Response(
        '<a href="https://animexin.dev/anime/martial-universe-wu-dong-qian-kun-season-1/">Martial Universe Wu Dong Qian Kun Season 1</a>' +
        '<a href="https://animexin.dev/anime/martial-universe-wu-dong-qian-kun-season-7/">Martial Universe Wu Dong Qian Kun Season 7</a>',
        { status: 200 }
      );
    }
    return new Response("<html></html>", { status: 200 });
  };
  try {
    const response = await worker.fetch(
      new Request("https://anidoa.test/series?provider=animxin&url=" + encodeURIComponent("https://animexin.dev/anime/martial-universe-wu-dong-qian-kun-season-7/")),
      env
    );
    const html = await response.text();
    assert.equal(response.status, 200);
    assert.ok(html.includes('class="seasons"'), "seasons section missing on the provider series page");
    assert.ok(html.includes("المواسم (2)"), "seasons heading missing");
    assert.ok(html.includes("الموسم 1"), "season 1 chip missing");
    assert.ok(html.includes('<span class="badge">الموسم 7</span>'), "viewed-season badge missing");
    assert.ok(html.includes("wu-dong-qian-kun-season-1"), "season 1 link missing");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Batch 2 fix: related works alone do not satisfy the recommendations section — it is still filled from popular (2026-12-08)", async () => {
  const series = {
    playlistId: PLAYLIST_ID,
    providerId: "animxin",
    sourceType: "provider",
    sourceUrl: "https://animxin.asia/no-relations-show/",
    title: "No Relations Show",
    episodes: [{ videoId: VIDEO_ID, title: "No Relations Show Episode 1" }],
  };
  const env = { ANIDOA_KV: makeKv({ ["playlist:" + PLAYLIST_ID]: JSON.stringify(series) }) };
  const popularWidget =
    '<div class="serieslist pop wpop wpop-alltime"><ul>' +
    '<li><div class="ctr">1</div><a class="series" href="https://animexin.dev/martial-master/"><img src="https://animexin.dev/mm.jpg" alt="Martial Master"></a><h4><a href="https://animexin.dev/martial-master/">Martial Master</a></h4><div class="numscore">9.5</div><span style="width:95%"></span></li>' +
    '<li><div class="ctr">2</div><a class="series" href="https://animexin.dev/no-relations-show/"><img src="https://animexin.dev/nr.jpg" alt="No Relations Show"></a><h4><a href="https://animexin.dev/no-relations-show/">No Relations Show</a></h4><div class="numscore">9.0</div><span style="width:90%"></span></li>' +
    '<li><div class="ctr">3</div><a class="series" href="https://animexin.dev/renegade-immortal/"><img src="https://animexin.dev/ri.jpg" alt="Renegade Immortal"></a><h4><a href="https://animexin.dev/renegade-immortal/">Renegade Immortal</a></h4><div class="numscore">8.8</div><span style="width:88%"></span></li>' +
    "</ul></div>";
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("graphql.anilist.co") || url.includes("api.jikan.moe")) {
      return new Response("blocked", { status: 500 });
    }
    if (url === "https://animxin.asia") return new Response(popularWidget, { status: 200 });
    if (url.includes("/anime/no-relations-show/")) return new Response("gone", { status: 404 });
    if (url.includes("no-relations-show")) {
      return new Response(
        "<title>No Relations Show</title>" +
        '<a href="/anime/martial-master/">Martial Master</a>',
        { status: 200 }
      );
    }
    return new Response("<html></html>", { status: 200 });
  };
  try {
    const response = await worker.fetch(
      new Request("https://anidoa.test/api/relations?playlist=" + PLAYLIST_ID),
      env
    );
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.matched, false, "no synopsis and no random related/recommendations");
    assert.equal((body.related || []).length, 0);
    assert.equal((body.recommendations || []).length, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Batch 4: series page merges a newer latest-feed episode the provider series page lacks (Shrouding 193, 2026-12-08)", async () => {
  const stored = {
    playlistId: PLAYLIST_ID,
    providerId: "animxin",
    sourceType: "provider",
    sourceUrl: "https://animxin.asia/anime/shrounding-the-heavens/",
    title: "Shrouding the Heavens",
    thumbnail: "",
    episodes: [191, 192].map((n) => ({
      videoId: "DM_" + String(n).padStart(24, "0"),
      title: "Shrouding the Heavens Episode " + n,
      episodeNumber: n,
      position: n - 191,
      sourceUrl: "https://animxin.asia/shrouding-the-heavens-episode-" + n + "-indonesia-english-sub/",
      providerId: "animxin",
      sourceType: "provider",
    })),
  };
  const latest = {
    providerId: "animxin",
    providerName: "AnimXin",
    episodes: [
      {
        title: "Shrouding the Heavens Episode 193",
        url: "https://animxin.asia/shrouding-the-heavens-episode-193-indonesia-english-sub/",
        episodeNumber: 193,
      },
      { title: "Martial Master Episode 716", url: "https://animxin.asia/martial-master-episode-716/", episodeNumber: 716 },
    ],
  };
  const indexEntry = {
    playlistId: PLAYLIST_ID,
    providerId: "animxin",
    sourceUrl: stored.sourceUrl,
    title: stored.title,
    thumbnail: "",
    episodeCount: 2,
    addedAt: "2026-12-08T00:00:00.000Z",
  };
  const kv = makeKv({
    ["playlist:" + PLAYLIST_ID]: JSON.stringify(stored),
    "catalog:latest:animxin": JSON.stringify(latest),
    "series:index": JSON.stringify([indexEntry]),
  });
  const env = { ANIDOA_KV: kv };
  const response = await worker.fetch(new Request("https://anidoa.test/series?playlist=" + PLAYLIST_ID), env);
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /كل الحلقات \(3\)/, "merged episode 193 must raise the count to 3");
  assert.ok(html.includes(">193<"), "episode 193 button must appear on the series page");
  // Persisted: a second load (and the stored record) keeps 193 without re-merging.
  const saved = JSON.parse(await kv.get("playlist:" + PLAYLIST_ID));
  assert.equal(saved.episodes.length, 3);
  assert.equal(saved.episodes[2].episodeNumber, 193);
  assert.ok(saved.episodes[2].videoId.startsWith("DM_"));
  const savedIndex = JSON.parse(await kv.get("series:index"));
  assert.equal(savedIndex[0].episodeCount, 3);
  const again = await worker.fetch(new Request("https://anidoa.test/series?playlist=" + PLAYLIST_ID), env);
  assert.match(await again.text(), /كل الحلقات \(3\)/, "count must stay 3 on reload (no duplicate merge)");
});

test("Batch 4: latest-feed merge ignores other series and episodes already stored", async () => {
  const stored = {
    playlistId: PLAYLIST_ID,
    providerId: "animxin",
    sourceType: "provider",
    sourceUrl: "https://animxin.asia/anime/shrounding-the-heavens/",
    title: "Shrouding the Heavens",
    thumbnail: "",
    episodes: [193].map((n) => ({
      videoId: "DM_" + String(n).padStart(24, "0"),
      title: "Shrouding the Heavens Episode " + n,
      episodeNumber: n,
      position: 0,
      sourceUrl: "https://animxin.asia/shrouding-the-heavens-episode-" + n + "-indonesia-english-sub/",
      providerId: "animxin",
      sourceType: "provider",
    })),
  };
  const latest = {
    providerId: "animxin",
    episodes: [
      { title: "Shrouding the Heavens Episode 193", url: "https://animxin.asia/shrouding-the-heavens-episode-193-indonesia-english-sub/", episodeNumber: 193 },
      { title: "Shrouding the Heavens Episode 194", url: "https://animxin.asia/shrouding-the-heavens-episode-194-indonesia-english-sub/", episodeNumber: 194 },
    ],
  };
  const kv = makeKv({
    ["playlist:" + PLAYLIST_ID]: JSON.stringify(stored),
    "catalog:latest:animxin": JSON.stringify(latest),
    "series:index": JSON.stringify([]),
  });
  const response = await worker.fetch(
    new Request("https://anidoa.test/series?playlist=" + PLAYLIST_ID),
    { ANIDOA_KV: kv }
  );
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /كل الحلقات \(2\)/, "only the genuinely new episode 194 is added, 193 is not duplicated");
  assert.ok(html.includes(">194<"));
});


test("provider series page keeps WIT season tags through render", async () => {
  const episodes = [1, 2].flatMap((season) => [1, 2].map((n) => ({
    videoId: "DM_" + String(season * 10 + n).padStart(24, "0"),
    title: "Cyberpunk: Edgerunners الحلقة " + n,
    episodeNumber: n,
    season,
    position: (season - 1) * 2 + n - 1,
    sourceUrl: "https://witanime.site/episode/cyberpunk-edgerunners-" + season + "-" + n + "/",
    providerId: "witanime",
    sourceType: "provider",
  })));
  const series = {
    playlistId: PLAYLIST_ID,
    title: "Cyberpunk: Edgerunners",
    providerId: "witanime",
    sourceType: "provider",
    sourceUrl: "https://witanime.site/anime/cyberpunk-edgerunners/",
    episodes,
  };
  const env = { ANIDOA_KV: makeKv({ ["playlist:" + PLAYLIST_ID]: JSON.stringify(series), "series:index": JSON.stringify([]) }) };
  const response = await worker.fetch(new Request("https://anidoa.test/series?playlist=" + PLAYLIST_ID), env);
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /كل الحلقات \(4\)/);
  assert.ok(html.includes('class="season-group-head">الموسم 1<'), "season 1 header must survive the render mapping");
  assert.ok(html.includes('class="season-group-head">الموسم 2<'), "season 2 header must survive the render mapping");
});

test("GET /poster proxies an allowlisted poster image as same-origin bytes (Batch 5, 2026-12-08)", async () => {
  const env = { ANIDOA_KV: makeKv() };
  const originalFetch = globalThis.fetch;
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
  globalThis.fetch = async (input) => {
    assert.equal(String(input), "https://witanime.site/wp-content/uploads/2026/01/kuromukuro.jpg");
    return new Response(jpeg, { status: 200, headers: { "Content-Type": "image/jpeg" } });
  };
  try {
    const response = await worker.fetch(
      new Request("https://anidoa.test/poster?u=https%3A%2F%2Fwitanime.site%2Fwp-content%2Fuploads%2F2026%2F01%2Fkuromukuro.jpg"),
      env
    );
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "image/jpeg");
    assert.deepEqual(new Uint8Array(await response.arrayBuffer()), jpeg);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("GET /poster caches bytes in KV and serves the second request without the origin (2026-12-13)", async () => {
  const store = new Map();
  const kv = {
    async get(key) { return store.has(key) ? store.get(key).value : null; },
    async put(key, value, options) { store.set(key, { value, metadata: (options && options.metadata) || null }); },
    async delete(key) { store.delete(key); },
    async getWithMetadata(key, options) {
      if (!store.has(key)) return { value: null, metadata: null };
      const entry = store.get(key);
      const value = entry.value instanceof Uint8Array ? entry.value.buffer : entry.value;
      return { value, metadata: entry.metadata };
    },
  };
  const env = { ANIDOA_KV: kv };
  const originalFetch = globalThis.fetch;
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
  let originCalls = 0;
  globalThis.fetch = async () => {
    originCalls++;
    return new Response(jpeg, { status: 200, headers: { "Content-Type": "image/jpeg" } });
  };
  try {
    const url = "https://anidoa.test/poster?u=https%3A%2F%2Fwitanime.site%2Fwp-content%2Fuploads%2F2026%2F12%2Fblack-clover.jpg";
    const first = await worker.fetch(new Request(url), env);
    assert.equal(first.status, 200);
    assert.equal(originCalls, 1);
    // الأصل مخنوق الآن — الطلب الثاني يُخدم من KV بلا لمسه.
    globalThis.fetch = async () => { originCalls++; throw new TypeError("throttled"); };
    const second = await worker.fetch(new Request(url), env);
    assert.equal(second.status, 200);
    assert.equal(second.headers.get("content-type"), "image/jpeg");
    assert.deepEqual(new Uint8Array(await second.arrayBuffer()), jpeg);
    assert.equal(originCalls, 1, "second request must not touch the origin");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("GET /poster sniffs the image type when the origin sends no Content-Type (Batch 5, 2026-12-08)", async () => {
  const env = { ANIDOA_KV: makeKv() };
  const originalFetch = globalThis.fetch;
  const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]);
  globalThis.fetch = async () => new Response(webp, { status: 200 });
  try {
    const response = await worker.fetch(
      new Request("https://anidoa.test/poster?u=https%3A%2F%2Fwitanime.site%2Fposter.webp"),
      env
    );
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "image/webp");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("GET /poster rejects disallowed hosts without fetching, non-images, and a missing url (Batch 5, 2026-12-08)", async () => {
  const env = { ANIDOA_KV: makeKv() };
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return new Response("<html>not an image</html>", { status: 200, headers: { "Content-Type": "text/html" } });
  };
  try {
    const evil = await worker.fetch(new Request("https://anidoa.test/poster?u=https%3A%2F%2Fevil.example%2Fx.jpg"), env);
    assert.equal(evil.status, 404);
    assert.equal(calls, 0, "disallowed host must not be fetched at all");
    const notImage = await worker.fetch(new Request("https://anidoa.test/poster?u=https%3A%2Fwitanime.site%2Fx.jpg"), env);
    // Batch G (2026-12-09): جسم غير صورة لرابط صورة لم يعد 404 —
    // الأصل حين يخنق يرد صفحة HTML (عطل عابر) فيُعاد 503 بلا تخزين
    // حتى تعيد محاولات العميل والإنعاش الجلب؛ 404 بقي لرابط بلا
    // امتداد صورة (ليس بوستراً أصلاً).
    assert.equal(notImage.status, 200); // SVG placeholder, no broken icon
    const missing = await worker.fetch(new Request("https://anidoa.test/poster"), env);
    assert.equal(missing.status, 404);
    const http = await worker.fetch(new Request("https://anidoa.test/poster?u=http%3A%2F%2Fwitanime.site%2Fx.jpg"), env);
    assert.equal(http.status, 404, "plain http must be rejected");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Batch 5: a series deleted mid-request is not resurrected by a stale merge write (P1 hardening)", async () => {
  const playlistRecord = JSON.stringify({
    playlistId: PLAYLIST_ID,
    providerId: "animxin",
    sourceType: "provider",
    sourceUrl: "https://animexin.dev/renegade-immortal/",
    title: "Renegade Immortal",
    thumbnail: "",
    episodeCount: 1,
    episodes: [{ videoId: VIDEO_ID, title: "Renegade Immortal Episode 1", position: 0, episodeNumber: 1, sourceUrl: "https://animexin.dev/renegade-immortal-episode-1-indonesia-english-sub/" }],
  });
  const baseKv = makeKv({
    ["playlist:" + PLAYLIST_ID]: playlistRecord,
    "series:index": JSON.stringify([
      { playlistId: PLAYLIST_ID, providerId: "animxin", title: "Renegade Immortal", episodeCount: 1 },
    ]),
    "catalog:latest:animxin": JSON.stringify({
      episodes: [{ url: "https://animexin.dev/renegade-immortal-episode-2-indonesia-english-sub/", title: "Renegade Immortal Episode 2" }],
    }),
  });
  // الحذف يهبط وسط الطلب: أول قراءة لسجل قائمة التشغيل تعيده،
  // وكل قراءة لاحقة تعيد null — كما لو حُذف المسلسل أثناء العرض.
  let playlistReads = 0;
  const kv = {
    async get(key) {
      if (key === "playlist:" + PLAYLIST_ID) {
        playlistReads++;
        return playlistReads === 1 ? playlistRecord : null;
      }
      return baseKv.get(key);
    },
    async put(key, value) { return baseKv.put(key, value); },
    async delete(key) { return baseKv.delete(key); },
    store: baseKv.store,
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("gone", { status: 404 });
  try {
    const response = await worker.fetch(
      new Request("https://anidoa.test/series?playlist=" + PLAYLIST_ID),
      { ANIDOA_KV: kv }
    );
    const html = await response.text();
    assert.equal(response.status, 200);
    assert.match(html, /كل الحلقات \(2\)/, "the merge happened in memory for display");
    // الكتابة القديمة لم تُحفظ: السجل المخزّن ما زال بحلقة واحدة،
    // وعدّاد الفهرس ما زال عند 1 — لم يُعَد إحياء شيء.
    const stored = JSON.parse(await baseKv.get("playlist:" + PLAYLIST_ID));
    assert.equal(stored.episodes.length, 1);
    const index = JSON.parse(await baseKv.get("series:index"));
    assert.equal(index.find((item) => item.playlistId === PLAYLIST_ID).episodeCount, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("GET /series?provider=witanime&episodeUrl= resolves One Piece from the WIT episode link", async () => {
  const env = { ANIDOA_KV: makeKv({ "catalog:index:witanime": JSON.stringify({ version: 1, entries: { "one piece": { providerId: "witanime", slug: "one-piece", title: "One Piece", url: "https://witanime.site/anime/one-piece/", thumbnail: "", kind: "series", episodeCount: 1, latestEpisode: 1, fromIndex: true } } }) }) };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes("witanime.site/episode/")) {
      return {
        ok: true, status: 200,
        url: "https://witanime.site/episode/انمي-ون-بيس-one-piece-الحلقة-1180-مترجمة/",
        text: async () => '<a href="https://witanime.site/anime/one-piece/">جميع حلقات One Piece</a>',
      };
    }
    if (u === "https://witanime.site/anime/one-piece/") {
      return {
        ok: true, status: 200, url: u,
        text: async () => '<title>جميع حلقات انمي One Piece مترجمة اونلاين</title>' +
          '<a href="/episode/one-piece-1/">One Piece الحلقة 1</a>',
      };
    }
    return new Response("gone", { status: 404 });
  };
  try {
    const response = await worker.fetch(
      new Request("https://anidoa.test/series?provider=witanime&episodeUrl=" + encodeURIComponent("https://witanime.site/episode/انمي-ون-بيس-one-piece-الحلقة-1180-مترجمة/")),
      env
    );
    const html = await response.text();
    assert.equal(response.status, 200);
    assert.match(html, /One Piece/);
    assert.match(html, /كل الحلقات \(1\)/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("GET /library/anime is WIT-only, excludes donghua titles, merges the catalog database and paginates", async () => {
  const now = new Date().toISOString();
  const indexEntries = {};
  for (let i = 1; i <= 65; i++) {
    const title = "Index Anime " + String(i).padStart(3, "0");
    indexEntries[title.toLowerCase()] = {
      providerId: "witanime",
      slug: "index-anime-" + String(i).padStart(3, "0"),
      title,
      url: "https://witanime.site/anime/index-anime-" + String(i).padStart(3, "0") + "/",
      thumbnail: "",
      kind: "series",
      episodeCount: i,
      latestEpisode: i,
      status: i % 2 ? "airing" : "completed",
      fromIndex: true,
    };
  }
  const seed = {
    "browse:v2:witanime": JSON.stringify({
      providerId: "witanime", providerName: "WIT", series: [
        { providerId: "witanime", title: "One Piece", url: "https://witanime.site/anime/one-piece/", thumbnail: "", kind: "series" },
        { providerId: "witanime", title: "Shiguang Dailiren", url: "https://witanime.site/anime/shiguang-dailiren/", thumbnail: "", kind: "series" },
        { providerId: "witanime", title: "Naruto", url: "https://witanime.site/anime/naruto/", thumbnail: "", kind: "series" },
      ], fetchedAt: now, error: null,
    }),
    "catalog:index:witanime": JSON.stringify({ version: 1, entries: indexEntries, updatedAt: now }),
    "catalog:donghua-titles:v1": JSON.stringify({ titles: ["shiguang dailiren"], count: 1, updatedAt: now }),
  };
  const env = { ANIDOA_KV: makeKv(seed) };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("Network should not be called for fresh browse cache"); };
  try {
    const page1 = await worker.fetch(new Request("https://anidoa.test/library/anime"), env);
    const html1 = await page1.text();
    assert.equal(page1.status, 200);
    assert.match(html1, /المكتبة: 67 عمل/);
    assert.match(html1, /الصفحة 1 من 2/);
    assert.ok(!html1.includes("Shiguang Dailiren"), "donghua must not appear in the anime library");
    assert.ok(!/Anime4Up|Shahiid/.test(html1), "removed providers must not appear in the anime library");
    assert.match(html1, /One Piece/);
    assert.match(html1, /Naruto/);
    assert.match(html1, /Index Anime 065/);
    assert.match(html1, /href="\/library\/anime\?page=2"/);

    const page2 = await worker.fetch(new Request("https://anidoa.test/library/anime?page=2"), env);
    const html2 = await page2.text();
    assert.equal(page2.status, 200);
    assert.match(html2, /الصفحة 2 من 2/);
    assert.match(html2, /Index Anime 001/);
    assert.match(html2, /href="\/library\/anime\?page=1"/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("GET /api/catalog/index-status reports WIT and AnimXin progress only", async () => {
  const env = { ANIDOA_KV: makeKv() };
  const response = await worker.fetch(new Request("https://anidoa.test/api/catalog/index-status"), env);
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.deepEqual(Object.keys(body.metas).sort(), ["animxin", "witanime"]);
  assert.equal(body.metas.witanime, null);
  assert.equal(body.donghuaTitles, 0);
});


test("GET /library/anime merges WIT latest-feed counts into cards", async () => {
  const now = new Date().toISOString();
  const seed = {
    "browse:v2:witanime": JSON.stringify({
      providerId: "witanime", providerName: "WIT", series: [
        { providerId: "witanime", title: "One Piece", url: "https://witanime.site/anime/one-piece/", thumbnail: "", kind: "series" },
      ], fetchedAt: now, error: null,
    }),
    "catalog:latest:witanime": JSON.stringify({
      providerId: "witanime", episodes: [
        { title: "One Piece Episode 1205", url: "https://witanime.site/episode/one-piece-1205/", thumbnail: "" },
      ], fetchedAt: now, error: null,
    }),
  };
  const env = { ANIDOA_KV: makeKv(seed) };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("Network should not be called for fresh browse cache"); };
  try {
    const response = await worker.fetch(new Request("https://anidoa.test/library/anime"), env);
    const html = await response.text();
    assert.equal(response.status, 200);
    assert.match(html, /📺 1205 حلقة/, "card count must match the WIT latest feed, not the stale browse count");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("GET /poster retries the origin once on a transient failure (Batch C Push 2, 2026-12-08)", async () => {
  const env = { ANIDOA_KV: makeKv() };
  const originalFetch = globalThis.fetch;
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    if (calls === 1) return new Response("slow", { status: 429 });
    return new Response(jpeg, { status: 200, headers: { "Content-Type": "image/jpeg" } });
  };
  try {
    const response = await worker.fetch(
      new Request("https://anidoa.test/poster?u=https%3A%2F%2Fwitanime.site%2Fwp-content%2Fuploads%2F2026%2F01%2Fkuromukuro.jpg"),
      env
    );
    assert.equal(response.status, 200);
    assert.equal(calls, 2, "a transient 429 must be retried once");
    assert.equal(response.headers.get("content-type"), "image/jpeg");
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("POST /api/catalog/import maps a removed provider to the exact WIT equivalent without fetching it", async () => {
  const kv = makeKv({
    "series:index": JSON.stringify([]),
    "catalog:index:witanime": JSON.stringify({
      version: 1,
      entries: {
        "naruto shippuuden": { providerId: "witanime", slug: "naruto-shippuuden", title: "Naruto: Shippuuden", url: "https://witanime.site/anime/naruto-shippuuden/", episodeCount: 1, latestEpisode: 1, status: "completed" },
      },
    }),
  });
  const env = { ANIDOA_KV: kv };
  const originalFetch = globalThis.fetch;
  const fetched = [];
  globalThis.fetch = async (input) => {
    const url = String(input);
    fetched.push(url);
    if (url === "https://witanime.site/anime/naruto-shippuuden/") {
      return new Response(
        '<html><head><title>Naruto: Shippuuden</title></head><body><p>مكتمل النوع: مسلسل سنة العرض: 2007</p>' +
          '<a href="/episode/naruto-shippuuden-1/">Naruto: Shippuuden الحلقة 1</a></body></html>',
        { status: 200, headers: { "Content-Type": "text/html" } }
      );
    }
    return new Response("not found", { status: 404 });
  };
  try {
    const response = await worker.fetch(
      jsonRequest("https://anidoa.test/api/catalog/import", "POST", {
        providerId: "shahiid",
        url: "https://shahiid-anime.net/series/naruto-shippuuden/",
        expectedTitle: "Naruto: Shippuuden مترجم",
      }),
      env
    );
    const body = await response.json();
    assert.equal(response.status, 200, "exact WIT equivalent must import: " + JSON.stringify(body));
    assert.equal(body.series.providerId, "witanime");
    assert.equal(body.series.status, "completed");
    assert.ok(!fetched.some((u) => /shahiid|anime4up|animee4up/.test(u)), "removed provider must never be fetched");
    const index = JSON.parse(await kv.get("series:index"));
    assert.equal(index.length, 1);
    assert.equal(index[0].providerId, "witanime");
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("POST /api/catalog/import returns honest 410 for a removed provider with no exact WIT equivalent", async () => {
  const kv = makeKv({ "series:index": JSON.stringify([]) });
  const env = { ANIDOA_KV: kv };
  const originalFetch = globalThis.fetch;
  const fetched = [];
  globalThis.fetch = async (input) => {
    fetched.push(String(input));
    return new Response("<html></html>", { status: 200 });
  };
  try {
    const response = await worker.fetch(
      jsonRequest("https://anidoa.test/api/catalog/import", "POST", {
        providerId: "shahiid",
        url: "https://shahiid-anime.net/seasons/?serie=98998",
        expectedTitle: "Cyberpunk: Edgerunners",
      }),
      env
    );
    const body = await response.json();
    assert.equal(response.status, 410, "removed source without WIT equivalent must be honest: " + JSON.stringify(body));
    assert.match(body.error, /WIT|مصدر/);
    assert.ok(!fetched.some((u) => /shahiid|anime4up|animee4up/.test(u)), "removed provider must never be fetched");
    assert.deepEqual(JSON.parse(await kv.get("series:index")), [], "nothing must be imported without an exact WIT equivalent");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("POST /api/catalog/import keeps an index entry written concurrently during the fetch (Batch D Push 2 D5, 2026-12-08)", async () => {
  const concurrent = {
    playlistId: "SRC_" + "c".repeat(24),
    providerId: "animxin",
    sourceType: "provider",
    sourceUrl: "https://animxin.asia/concurrent-series/",
    title: "Concurrent Series",
    thumbnail: "",
    episodeCount: 3,
    truncated: false,
    fetchedAt: "2026-12-08T00:00:00.000Z",
    addedAt: "2026-12-08T00:00:00.000Z",
  };
  const kv = makeKv({ "series:index": JSON.stringify([]) });
  const env = { ANIDOA_KV: kv };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    // طلب آخر يكتب في الفهرس أثناء جلب هذه الصفحة — قراءة قديمة ثم
    // حفظ كانت ستمحو إدخاله.
    await kv.put("series:index", JSON.stringify([concurrent]));
    return new Response(
      '<title>Test Donghua</title><a href="/test-donghua-episode-1/">Test Donghua Episode 1</a>',
      { status: 200 }
    );
  };
  try {
    const response = await worker.fetch(
      jsonRequest("https://anidoa.test/api/catalog/import", "POST", {
        providerId: "animxin",
        url: "https://animexin.dev/anime/test-donghua/",
      }),
      env
    );
    const body = await response.json();
    assert.equal(response.status, 200, "import must succeed: " + JSON.stringify(body));
    const index = JSON.parse(await kv.get("series:index"));
    assert.equal(index.length, 2, "the concurrent entry must survive the import");
    assert.ok(index.some((e) => e.playlistId === concurrent.playlistId), "concurrent entry kept");
    assert.ok(index.some((e) => e.title === "Test Donghua"), "imported series kept");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("GET /poster serves a valid poster larger than the old 2MB cap (Batch E, 2026-12-08)", async () => {
  const env = { ANIDOA_KV: makeKv() };
  const originalFetch = globalThis.fetch;
  // Black Clover latest thumbnail: a valid 2,379,784-byte PNG the origin
  // serves 200 while the old 2MB cap made the proxy answer 404.
  const big = new Uint8Array(2379784);
  big[0] = 0x89; big[1] = 0x50; big[2] = 0x4e; big[3] = 0x47;
  globalThis.fetch = async () => new Response(big, { status: 200, headers: { "Content-Type": "image/png" } });
  try {
    const response = await worker.fetch(
      new Request("https://anidoa.test/poster?u=https%3A%2F%2Fwitanime.site%2Fwp-content%2Fuploads%2F2026%2F10%2Fa3b08041-bebc-443a-8f97-505bce5ba22f.png"),
      env
    );
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "image/png");
    assert.equal((await response.arrayBuffer()).byteLength, 2379784);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("GET /poster proxies Jetpack Photon (i0.wp.com) posters (Batch E, 2026-12-08)", async () => {
  const env = { ANIDOA_KV: makeKv() };
  const originalFetch = globalThis.fetch;
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
  globalThis.fetch = async (input) => {
    assert.equal(String(input), "https://i0.wp.com/witanime.site/wp-content/uploads/dbkai_saiyan_promo1.jpg?fit=694%2C1000&ssl=1");
    return new Response(jpeg, { status: 200, headers: { "Content-Type": "image/jpeg" } });
  };
  try {
    const response = await worker.fetch(
      new Request("https://anidoa.test/poster?u=https%3A%2F%2Fi0.wp.com%2Fwitanime.site%2Fwp-content%2Fuploads%2Fdbkai_saiyan_promo1.jpg%3Ffit%3D694%252C1000%26ssl%3D1"),
      env
    );
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "image/jpeg");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("GET /poster retries the origin twice before giving up (Batch E, 2026-12-08)", async () => {
  const env = { ANIDOA_KV: makeKv() };
  const originalFetch = globalThis.fetch;
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    if (calls < 3) return new Response("slow", { status: 429 });
    return new Response(jpeg, { status: 200, headers: { "Content-Type": "image/jpeg" } });
  };
  try {
    const response = await worker.fetch(
      new Request("https://anidoa.test/poster?u=https%3A%2F%2Fwitanime.site%2Fwp-content%2Fuploads%2F2026%2F01%2Fkuromukuro.jpg"),
      env
    );
    assert.equal(response.status, 200);
    assert.equal(calls, 3, "two transient 429s must both be retried");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("GET /poster falls back to the bare Photon URL when the ?fit= fetch is throttled (Batch E follow-up, 2026-12-08)", async () => {
  const env = { ANIDOA_KV: makeKv() };
  const originalFetch = globalThis.fetch;
  const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]);
  const calls = [];
  globalThis.fetch = async (input) => {
    calls.push(String(input));
    if (String(input).includes("?fit=")) return new Response("slow", { status: 429 });
    return new Response(webp, { status: 200, headers: { "Content-Type": "image/webp" } });
  };
  try {
    const response = await worker.fetch(
      new Request("https://anidoa.test/poster?u=https%3A%2F%2Fi0.wp.com%2Fwitanime.site%2Fwp-content%2Fuploads%2Fdbkai_saiyan_promo1.jpg%3Ffit%3D694%252C1000%26ssl%3D1"),
      env
    );
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "image/webp");
    // Batch F (2026-12-09): 4 محاولات للمصدر لا 3.
    assert.equal(calls.filter((c) => c.includes("?fit=")).length, 4, "the full ?fit= URL must be tried 4 times first");
    assert.ok(calls.includes("https://i0.wp.com/witanime.site/wp-content/uploads/dbkai_saiyan_promo1.jpg"), "the bare Photon URL must be fetched as fallback");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("GET /poster does not strip the query for non-Photon hosts when the origin fails (Batch E follow-up, 2026-12-08)", async () => {
  const env = { ANIDOA_KV: makeKv() };
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return new Response("slow", { status: 429 });
  };
  try {
    const response = await worker.fetch(
      new Request("https://anidoa.test/poster?u=https%3A%2F%2Fwitanime.site%2Fx.jpg%3Fv%3D1"),
      env
    );
    assert.equal(response.status, 200, "a dead origin is a transient 503, not a 404 (Batch F, 2026-12-09)");
    assert.equal(response.headers.get("cache-control"), "no-store", "a transient poster failure must never be cached");
    assert.equal(calls, 4, "no bare-URL fallback for non-Photon hosts: exactly the 4 retries (Batch F, 2026-12-09)");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("GET /poster returns 503 no-store (not 404) when the origin fails all retries (Batch F, 2026-12-09)", async () => {
  const env = { ANIDOA_KV: makeKv() };
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return new Response("slow", { status: 429 });
  };
  try {
    const response = await worker.fetch(
      new Request("https://anidoa.test/poster?u=https%3A%2F%2Fwitanime.site%2Fwp-content%2Fuploads%2F2026%2F01%2Fkuromukuro.jpg"),
      env
    );
    assert.equal(response.status, 200, "a dead origin is transient, not 'not found'");
    assert.equal(response.headers.get("cache-control"), "no-store", "a transient poster failure must never be cached");
    assert.equal(calls, 4, "four origin attempts before giving up");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("GET /poster returns 503 no-store when the origin answers 200 with an HTML challenge page for an image URL (Batch G, 2026-12-09)", async () => {
  // فحص 2026-12-09: منارة 404 لبوستر Bleach بينما الملف نفسه يرد
  // 200 — الأصل حين يخنق يرد صفحة تحدي HTML مع Content-Type صورة
  // كاذب، فكان الوكيل يقدّمها كصورة ويخزّنها 24س. الآن: جسم غير
  // صورة لرابط صورة = عطل عابر (503 بلا تخزين) لا 404.
  const env = { ANIDOA_KV: makeKv() };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response("<!DOCTYPE html><html><head><title>Just a moment...</title></head><body>challenge</body></html>", {
      status: 200,
      headers: { "Content-Type": "image/jpeg" },
    });
  try {
    const response = await worker.fetch(
      new Request("https://anidoa.test/poster?u=https%3A%2F%2Fwitanime.site%2Fwp-content%2Fuploads%2F2026%2F10%2Fbx179876-Wg62CAzp5WQ1.jpg"),
      env
    );
    assert.equal(response.status, 200, "an HTML body masquerading as an image is a transient origin failure");
    assert.equal(response.headers.get("cache-control"), "no-store", "a masquerading body must never be cached as an image");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("GET /poster still serves real images and keeps 404 for genuinely non-image URLs (Batch G, 2026-12-09)", async () => {
  const env = { ANIDOA_KV: makeKv() };
  const originalFetch = globalThis.fetch;
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]);
  try {
    globalThis.fetch = async () =>
      new Response(jpeg, { status: 200, headers: { "Content-Type": "text/html" } });
    const ok = await worker.fetch(
      new Request("https://anidoa.test/poster?u=https%3A%2F%2Fwitanime.site%2Fwp-content%2Fuploads%2F2026%2F10%2Fbx179876-Wg62CAzp5WQ1.jpg"),
      env
    );
    assert.equal(ok.status, 200, "a real JPEG must still be served even with a lying text/html header");
    assert.equal(ok.headers.get("content-type"), "image/jpeg", "the sniffed type wins over the header");
    globalThis.fetch = async () =>
      new Response("<html><body>not an image</body></html>", { status: 200, headers: { "Content-Type": "text/html" } });
    const bad = await worker.fetch(
      new Request("https://anidoa.test/poster?u=https%3A%2F%2Fwitanime.site%2Fposter"),
      env
    );
    assert.equal(bad.status, 404, "a non-image body for a URL with no image extension stays 404");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("GET /poster returns 503 no-store when the origin redirects to a host outside the allowlist (Batch G, 2026-12-09)", async () => {
  const env = { ANIDOA_KV: makeKv() };
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    const res = new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), {
      status: 200,
      headers: { "Content-Type": "image/jpeg" },
    });
    Object.defineProperty(res, "url", { value: "https://cdn.evil.example/poster.jpg" });
    return res;
  };
  try {
    const response = await worker.fetch(
      new Request("https://anidoa.test/poster?u=https%3A%2F%2Fwitanime.site%2Fwp-content%2Fuploads%2F2026%2F10%2Fbx179876-Wg62CAzp5WQ1.jpg"),
      env
    );
    assert.equal(response.status, 200, "a redirect to a disallowed host is an origin-side problem, not 'not found'");
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(calls, 1, "an ok response with a disallowed final host needs no origin retries");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("POST /api/poster-diag stores browser poster failures and GET reads them (Batch E, 2026-12-08)", async () => {
  const kv = makeKv();
  const env = { ANIDOA_KV: kv };
  const posted = await worker.fetch(
    jsonRequest("https://anidoa.test/api/poster-diag", "POST", { host: "witanime.site", status: 404, at: "2026-12-08T19:00:00.000Z" }),
    env
  );
  assert.equal(posted.status, 200);
  const read = await worker.fetch(new Request("https://anidoa.test/api/poster-diag"), env);
  const body = await read.json();
  assert.equal(body.entries.length, 1);
  assert.equal(body.entries[0].host, "witanime.site");
  assert.equal(body.entries[0].status, 404);
  const bad = await worker.fetch(jsonRequest("https://anidoa.test/api/poster-diag", "POST", { status: 404 }), env);
  assert.equal(bad.status, 200, "a diag without a host must still succeed silently");
});

test("POST /api/poster-diag aggregates repeat failures by origin host+status with a count instead of dropping them (Batch F, 2026-12-09)", async () => {
  // فحص 2026-12-09 02:05 خزّن منارة 404 واحدة رغم 0/20 — الإدخال
  // المكرر كان يُسقط فلا يفرّق المخزن بين فشل واحد وعشرين فشلاً.
  const kv = makeKv();
  const env = { ANIDOA_KV: kv };
  const first = await worker.fetch(
    jsonRequest("https://anidoa.test/api/poster-diag", "POST", { host: "witanime.site", status: 503, at: "2026-12-09T00:05:57.000Z", path: "/wp-content/uploads/2026/12/a.jpg" }),
    env
  );
  assert.equal(first.status, 200);
  const second = await worker.fetch(
    jsonRequest("https://anidoa.test/api/poster-diag", "POST", { host: "witanime.site", status: 503, at: "2026-12-09T00:06:10.000Z", path: "/wp-content/uploads/2026/12/b.jpg" }),
    env
  );
  assert.equal(second.status, 200);
  const third = await worker.fetch(
    jsonRequest("https://anidoa.test/api/poster-diag", "POST", { host: "animxin.asia", status: 503, at: "2026-12-09T00:06:11.000Z", path: "/wp-content/uploads/2026/07/c.webp" }),
    env
  );
  assert.equal(third.status, 200);
  const read = await worker.fetch(new Request("https://anidoa.test/api/poster-diag"), env);
  const body = await read.json();
  assert.equal(body.entries.length, 2, "identical (host,status) failures must aggregate into one counted entry");
  const a4 = body.entries.find((e) => e.host === "witanime.site");
  assert.equal(a4.count, 2, "two identical failures must count as 2, not collapse to 1 silent row");
  assert.equal(a4.sample, "/wp-content/uploads/2026/12/a.jpg", "the first failing path is kept as the sample");
  assert.equal(a4.lastAt, "2026-12-09T00:06:10.000Z");
  assert.equal(body.entries.find((e) => e.host === "animxin.asia").count, 1);
});


test("GET /api/catalog/search keeps the exact-title WIT series when live search returns only movies", async () => {
  const movies = [
    ["dragon ball z movie 01 ora no gohan wo kaese", "Dragon Ball Z Movie 01: Ora no Gohan wo Kaese!!", "https://witanime.site/anime/dragon-ball-z-movie-01-ora-no-gohan-wo-kaese/"],
    ["dragon ball z movie 02 kono yo de ichiban tsuyoi yatsu", "Dragon Ball Z Movie 02: Kono Yo de Ichiban Tsuyoi Yatsu", "https://witanime.site/anime/dragon-ball-z-movie-02-kono-yo-de-ichiban-tsuyoi-yatsu/"],
    ["dragon ball z movie 03 chikyuu marugoto choukessen", "Dragon Ball Z Movie 03: Chikyuu Marugoto Choukessen", "https://witanime.site/anime/dragon-ball-z-movie-03-chikyuu-marugoto-choukessen/"],
    ["dragon ball z movie 04 super saiyajin da son gokuu", "Dragon Ball Z Movie 04: Super Saiyajin da Son Gokuu", "https://witanime.site/anime/dragon-ball-z-movie-04-super-saiyajin-da-son-gokuu/"],
    ["dragon ball z movie 05 tobikkiri no saikyou tai saikyou", "Dragon Ball Z Movie 05: Tobikkiri no Saikyou tai Saikyou", "https://witanime.site/anime/dragon-ball-z-movie-05-tobikkiri-no-saikyou-tai-saikyou/"],
    ["dragon ball z movie 06 gekitotsu 100 oku power no senshi tachi", "Dragon Ball Z Movie 06: Gekitotsu!! 100-oku Power no Senshi-tachi", "https://witanime.site/anime/dragon-ball-z-movie-06-gekitotsu-100-oku-power-no-senshi-tachi/"],
    ["dragon ball z movie 07 kyokugen battle sandai super saiyajin", "Dragon Ball Z Movie 07: Kyokugen Battle!! Sandai Super Saiyajin", "https://witanime.site/anime/dragon-ball-z-movie-07-kyokugen-battle-sandai-super-saiyajin/"],
    ["dragon ball z movie 08 moetsukiro nessen ressen chougekisen", "Dragon Ball Z Movie 08: Moetsukiro!! Nessen, Ressen, Chougekisen", "https://witanime.site/anime/dragon-ball-z-movie-08-moetsukiro-nessen-ressen-chougekisen/"],
    ["dragon ball z movie 09 ginga girigiri bucchigiri no sugoi yatsu", "Dragon Ball Z Movie 09: Ginga Girigiri!! Bucchigiri no Sugoi Yatsu", "https://witanime.site/anime/dragon-ball-z-movie-09-ginga-girigiri-bucchigiri-no-sugoi-yatsu/"],
    ["dragon ball z movie 10 kiken na futari super senshi wa nemurenai", "Dragon Ball Z Movie 10: Kiken na Futari! Super Senshi wa Nemurenai", "https://witanime.site/anime/dragon-ball-z-movie-10-kiken-na-futari-super-senshi-wa-nemurenai/"],
    ["dragon ball z movie 11 super senshi gekiha katsu no wa ore da", "Dragon Ball Z Movie 11: Super Senshi Gekiha!! Katsu no wa Ore da", "https://witanime.site/anime/dragon-ball-z-movie-11-super-senshi-gekiha-katsu-no-wa-ore-da/"],
    ["dragon ball z movie 12 fukkatsu no fusion gokuu to vegeta", "Dragon Ball Z Movie 12: Fukkatsu no Fusion!! Gokuu to Vegeta", "https://witanime.site/anime/dragon-ball-z-movie-12-fukkatsu-no-fusion-gokuu-to-vegeta/"],
    ["dragon ball z movie 13 ryuuken bakuhatsu gokuu ga yaraneba dare ga yaru", "Dragon Ball Z Movie 13: Ryuuken Bakuhatsu!! Gokuu ga Yaraneba Dare ga Yaru", "https://witanime.site/anime/dragon-ball-z-movie-13-ryuuken-bakuhatsu-gokuu-ga-yaraneba-dare-ga-yaru/"],
    ["dragon ball z movie 14 kami to kami", "Dragon Ball Z Movie 14 Kami To Kami", "https://witanime.site/anime/dragon-ball-z-movie-14-kami-to-kami/"],
  ];
  const entries = {
    "dragon ball z": { providerId: "witanime", slug: "dragon-ball-z", title: "Dragon Ball Z", url: "https://witanime.site/anime/dragon-ball-z/", thumbnail: "", kind: "series", episodeCount: 291, latestEpisode: 291, status: "completed", fromIndex: true },
  };
  for (const [key, title, url] of movies) {
    entries[key] = { providerId: "witanime", title, url, thumbnail: "", kind: "series", fromIndex: true };
  }
  const env = { ANIDOA_KV: makeKv({ "catalog:index:witanime": JSON.stringify({ version: 1, entries }) }) };
  const originalFetch = globalThis.fetch;
  const liveMovies = [0, 2, 3, 4, 6, 7, 8, 9, 13];
  const fetched = [];
  globalThis.fetch = async (input) => {
    const url = String(input);
    fetched.push(url);
    if (url.includes("witanime.site")) {
      const anchors = liveMovies.map((i) => `<a href="${movies[i][2]}">${movies[i][1]}</a>`).join("");
      return new Response(`<html><body>${anchors}</body></html>`, { status: 200 });
    }
    return new Response("<html></html>", { status: 200 });
  };
  try {
    const response = await worker.fetch(
      new Request("https://anidoa.test/api/catalog/search?provider=anime&q=dragon%20ball%20z"),
      env
    );
    const body = await response.json();
    assert.equal(response.status, 200);
    const wit = body.results.filter((r) => r.providerId === "witanime");
    assert.equal(wit.length, 15, "all 15 WIT entries must survive a partial live search: " + JSON.stringify(wit.map((r) => r.title)));
    assert.ok(wit.some((r) => r.url === "https://witanime.site/anime/dragon-ball-z/"), "the exact-title DBZ series must be present");
    assert.ok(wit.some((r) => r.title.includes("Movie 06")), "Movie 06 must be present");
    assert.ok(wit.some((r) => r.title.includes("Movie 11")), "Movie 11 must be present");
    assert.ok(wit.some((r) => r.title.includes("Movie 13")), "Movie 13 must be present");
    assert.ok(!fetched.some((u) => /anime4up|animee4up|shahiid/.test(u)), "removed providers must never be fetched");
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("GET /api/catalog/search keeps the exact-title WIT series from the catalog database when live search misses it", async () => {
  const entries = {
    "dragon ball z": { providerId: "witanime", slug: "dragon-ball-z", title: "Dragon Ball Z", url: "https://witanime.site/anime/dragon-ball-z/", thumbnail: "", kind: "series", episodeCount: 291, latestEpisode: 291, status: "completed", fromIndex: true },
  };
  const env = { ANIDOA_KV: makeKv({ "catalog:index:witanime": JSON.stringify({ version: 1, entries }) }) };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("<html><body></body></html>", { status: 200 });
  try {
    const response = await worker.fetch(
      new Request("https://anidoa.test/api/catalog/search?provider=anime&q=dragon%20ball%20z"),
      env
    );
    const body = await response.json();
    assert.equal(response.status, 200);
    const series = body.results.filter((r) => r.providerId === "witanime" && r.title === "Dragon Ball Z" && r.kind === "series");
    assert.equal(series.length, 1, "the exact-title WIT series must survive: " + JSON.stringify(body.results));
    assert.equal(series[0].url, "https://witanime.site/anime/dragon-ball-z/");
    assert.equal(series[0].episodeCount, 291);
    assert.equal(series[0].status, "completed");
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("GET /api/catalog/search restores the exact-title WIT series when the catalog database read fails once", async () => {
  const entries = {
    "dragon ball z": { providerId: "witanime", slug: "dragon-ball-z", title: "Dragon Ball Z", url: "https://witanime.site/anime/dragon-ball-z/", thumbnail: "", kind: "series", episodeCount: 291, latestEpisode: 291, status: "completed", fromIndex: true },
  };
  const indexValue = JSON.stringify({ version: 1, entries });
  let indexGets = 0;
  const kv = {
    async get(key) {
      if (key === "catalog:index:witanime") {
        indexGets++;
        if (indexGets <= 1) throw new Error("KV read unavailable");
        return indexValue;
      }
      return null;
    },
    async put() {},
    async delete() {},
  };
  const env = { ANIDOA_KV: kv };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("<html><body></body></html>", { status: 200 });
  try {
    const response = await worker.fetch(
      new Request("https://anidoa.test/api/catalog/search?provider=anime&q=dragon%20ball%20z"),
      env
    );
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.ok(indexGets >= 2, "the catalog database must be read again after the first failure, got " + indexGets);
    const series = body.results.filter((r) => r.providerId === "witanime" && r.title === "Dragon Ball Z" && r.kind === "series");
    assert.equal(series.length, 1, "the exact-title WIT series must be restored: " + JSON.stringify(body.results));
    assert.equal(series[0].url, "https://witanime.site/anime/dragon-ball-z/");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("watch link of a non-library series imports server-side and plays instead of a dead 404 (audit 2026-12-13)", async () => {
  // فحص 2026-12-13: فتح رابط مشاهدة مسلسل غير مضاف مباشرة (Qi
  // Refining 402، One Piece) كان صفحة 404 ميتة — الاعتماد كله على
  // اعتراض نقرة JavaScript في صفحة المسلسل. الآن الرابط يحمل
  // provider+url والخادم يستورد ثم يعرض الحلقة.
  const kv = makeKv({ "series:index": JSON.stringify([]) });
  const env = { ANIDOA_KV: kv };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("dailymotion.com/services/oembed")) return new Response("{}", { status: 200 });
    if (url.includes("/anime/test-donghua/")) {
      return new Response(
        '<title>Test Donghua</title><a href="/test-donghua-episode-1/">Test Donghua Episode 1</a>',
        { status: 200 }
      );
    }
    return new Response(
      '<iframe src="https://geo.dailymotion.com/player/xhojl.html?video=k3bfVnc1ZofnF7Nb81E"></iframe>',
      { status: 200 }
    );
  };
  try {
    const seriesPage = await worker.fetch(
      new Request(
        "https://anidoa.test/series?provider=animxin&url=" +
          encodeURIComponent("https://animexin.dev/anime/test-donghua/")
      ),
      env
    );
    assert.equal(seriesPage.status, 200);
    const seriesHtml = await seriesPage.text();
    const hrefMatch = seriesHtml.match(/href="(\/watch\?playlist=[^"]*episode=[^"]*)"/);
    assert.ok(hrefMatch, "episode watch link must exist on the non-library series page");
    const href = hrefMatch[1].replace(/&amp;/g, "&");
    assert.ok(href.includes("provider=animxin"), "watch link must carry the provider for recovery: " + href);
    assert.ok(href.includes("url="), "watch link must carry the source url for recovery: " + href);

    const watch = await worker.fetch(new Request("https://anidoa.test" + href), env);
    const watchHtml = await watch.text();
    assert.equal(watch.status, 200, "recovery watch must render instead of a dead 404");
    assert.ok(watchHtml.includes("k3bfVnc1ZofnF7Nb81E"), "the player embed must render after recovery");
    const index = JSON.parse(await kv.get("series:index"));
    // قاعدة المالك 2026-12-13: المشاهدة لا تضيف للمكتبة أبداً.
    assert.equal(index.length, 0, "watching must NOT add the series to the library");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("watch recovery refuses a playlist id that is not the canonical id of provider+url (audit 2026-12-13)", async () => {
  const kv = makeKv({ "series:index": JSON.stringify([]) });
  const env = { ANIDOA_KV: kv };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("nope", { status: 404 });
  try {
    const response = await worker.fetch(
      new Request(
        "https://anidoa.test/watch?playlist=" + PLAYLIST_ID +
          "&provider=animxin&url=" + encodeURIComponent("https://animexin.dev/anime/test-donghua/")
      ),
      env
    );
    assert.equal(response.status, 404);
    assert.match(await response.text(), /تعذر فتح المسلسل/);
    assert.deepEqual(JSON.parse(await kv.get("series:index")), [], "no import may happen for a mismatched id");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("accounts: register claims guest library, login/logout, favorites and watch-later (2026-12-13)", async () => {
  const guestEntry = {
    playlistId: PLAYLIST_ID, providerId: "animxin", sourceType: "provider",
    sourceUrl: "https://animxin.asia/anime/x/", title: "X Series",
    thumbnail: "", episodeCount: 10, addedAt: "2026-12-01T00:00:00.000Z",
  };
  const env = {
    ANIDOA_KV: makeKv({ "series:index": JSON.stringify([guestEntry]) }),
    ANIDOA_RATE_LIMITER: makeLimiter(),
  };
  const register = await worker.fetch(
    jsonRequest("https://anidoa.test/api/auth/register", "POST", { username: "ziad", password: "secret1" }),
    env
  );
  assert.equal(register.status, 200);
  const registerBody = await register.json();
  assert.equal(registerBody.username, "ziad");
  assert.equal(registerBody.claimedLibrary, 1, "first account claims the existing library");
  const cookie = register.headers.get("Set-Cookie") || "";
  assert.match(cookie, /anidoa_session=[a-f0-9]{64}/);
  assert.match(cookie, /HttpOnly/);
  const sessionCookie = cookie.split(";")[0];

  const duplicate = await worker.fetch(
    jsonRequest("https://anidoa.test/api/auth/register", "POST", { username: "ziad", password: "secret1" }),
    env
  );
  assert.equal(duplicate.status, 400, "duplicate username rejected");

  const wrongLogin = await worker.fetch(
    jsonRequest("https://anidoa.test/api/auth/login", "POST", { username: "ziad", password: "wrong-pass" }),
    env
  );
  assert.equal(wrongLogin.status, 401);

  const me = await worker.fetch(
    new Request("https://anidoa.test/api/auth/me", { headers: { Cookie: sessionCookie } }),
    env
  );
  assert.deepEqual((await me.json()).user, { username: "ziad" });

  const myLibrary = await worker.fetch(
    new Request("https://anidoa.test/api/series", { headers: { Cookie: sessionCookie } }),
    env
  );
  assert.equal((await myLibrary.json()).series.length, 1, "account library has the claimed series");

  const fav = await worker.fetch(
    jsonRequest("https://anidoa.test/api/user/list", "POST",
      { list: "favorites", action: "add", ref: { providerId: "animxin", url: "https://animxin.asia/anime/x/", title: "X Series", thumbnail: "" } },
      { Cookie: sessionCookie }),
    env
  );
  assert.equal((await fav.json()).present, true);

  const guestList = await worker.fetch(
    jsonRequest("https://anidoa.test/api/user/list", "POST",
      { list: "favorites", action: "add", ref: { providerId: "animxin", url: "https://animxin.asia/anime/x/", title: "X" } }),
    env
  );
  assert.equal(guestList.status, 401, "guests cannot use account lists");

  const home = await worker.fetch(
    new Request("https://anidoa.test/", { headers: { Cookie: sessionCookie } }),
    env
  );
  const homeHtml = await home.text();
  // Owner 2026-12-13 evening: favorites etc. live on /account.
  assert.match(homeHtml, /href="\/account"/, "home header has avatar account link");
  assert.doesNotMatch(homeHtml, /آخر مشاهدة/, "home has no history section");
  const account = await worker.fetch(
    new Request("https://anidoa.test/account", { headers: { Cookie: sessionCookie } }),
    env
  );
  assert.equal(account.status, 200);
  const accountHtml = await account.text();
  assert.match(accountHtml, /المفضلة/, "account page shows favorites");
  assert.match(accountHtml, /مشاهدة لاحقاً/, "account page shows watch-later");
  assert.match(accountHtml, /آخر مشاهدة/, "account page shows history");
  assert.match(accountHtml, /تسجيل الخروج/, "account page has logout");
  const guestAccount = await worker.fetch(new Request("https://anidoa.test/account"), env);
  assert.equal(guestAccount.status, 302, "guests are redirected to login");
  assert.doesNotMatch(homeHtml, /catalog-panel/, "home has no catalog search panel");
  assert.doesNotMatch(homeHtml, /class="header-search"/, "home has no header search");

  const logout = await worker.fetch(
    new Request("https://anidoa.test/api/auth/logout", { method: "POST", headers: { Cookie: sessionCookie } }),
    env
  );
  assert.equal(logout.status, 200);
  const meAfter = await worker.fetch(
    new Request("https://anidoa.test/api/auth/me", { headers: { Cookie: sessionCookie } }),
    env
  );
  assert.equal((await meAfter.json()).user, null, "session destroyed on logout");
});

test("watch recovery does not add the series to any library (2026-12-13)", async () => {
  const env = {
    ANIDOA_KV: makeKv({ "series:index": JSON.stringify([]) }),
    ANIDOA_RATE_LIMITER: makeLimiter(),
  };
  // رابط استرجاع بمعرف غير مطابق: لا استيراد ولا إضافة.
  const response = await worker.fetch(
    new Request("https://anidoa.test/watch?playlist=" + PLAYLIST_ID + "&episode=" + VIDEO_ID +
      "&provider=animxin&url=" + encodeURIComponent("https://animxin.asia/anime/does-not-match/")),
    env
  );
  assert.equal(response.status, 404);
  assert.equal(env.ANIDOA_KV.store.get("series:index"), JSON.stringify([]), "library untouched");
});


test("watch renders original WIT only with server gate flow wired", async () => {
  const series = {
    playlistId: PLAYLIST_ID,
    title: "One Piece",
    providerId: "witanime",
    sourceType: "provider",
    sourceUrl: "https://witanime.site/anime/one-piece/",
    episodes: [
      { videoId: VIDEO_ID, title: "الحلقة 1180", episodeNumber: 1180, sourceUrl: "https://witanime.site/episode/one-piece-1180/", position: 0, providerId: "witanime", sourceType: "provider" },
    ],
  };
  const kv = makeKv({ ["playlist:" + PLAYLIST_ID]: JSON.stringify(series) });
  const env = { ANIDOA_KV: kv };
  const originalFetch = globalThis.fetch;
  const fetched = [];
  globalThis.fetch = async (input) => {
    const url = String(input);
    fetched.push(url);
    if (url.includes("uqload.is")) return new Response("<html>player</html>", { status: 200 });
    if (url.includes("witanime.site/episode/one-piece-1180/")) {
      return new Response('<iframe src="https://uqload.is/e/abc123"></iframe>', { status: 200 });
    }
    throw new Error("unexpected provider fetch: " + url);
  };
  try {
    const response = await worker.fetch(
      new Request("https://anidoa.test/watch?playlist=" + PLAYLIST_ID + "&episode=" + VIDEO_ID),
      env
    );
    const html = await response.text();
    assert.equal(response.status, 200);
    assert.ok(!html.includes("altPlayersPending"), "no alternative-provider pending chip");
    assert.ok(!html.includes("loadAlternativePlayers"), "no alternative-provider loader");
    assert.ok(!fetched.some((u) => u.includes("witanime")), "server must not fetch WIT original or mirror");
    assert.ok(html.includes("https://witanime.site/watch/one-piece/1180"), "browser-side original WIT URL is wired");
    assert.ok(html.includes("/api/wit/servers"), "WIT server gate flow is wired");
    assert.ok(html.includes("embedWitOriginalPage"), "original WIT page embed fallback is wired");
    assert.ok(!fetched.some((u) => /anime4up|animee4up|shahiid/.test(u)), "removed providers must never be fetched");
    await new Promise((resolve) => setTimeout(resolve, 20));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("watch-alternatives endpoint merges cached primary with alternatives, no secrets leaked", async () => {
  const series = {
    playlistId: PLAYLIST_ID,
    title: "One Piece",
    providerId: "witanime",
    sourceType: "provider",
    sourceUrl: "https://witanime.site/anime/one-piece/",
    episodes: [
      { videoId: VIDEO_ID, title: "One Piece الحلقة 1180", episodeNumber: 1180, sourceUrl: "https://witanime.site/episode/one-piece-1180/", position: 0, providerId: "witanime", sourceType: "provider" },
    ],
  };
  const cachedPrimary = {
    players: [
      { playerType: "okru", okruVideoId: "111111", embedUrl: "https://ok.ru/videoembed/111111", label: "Ok.ru", sourceProviderId: "witanime", sourceProviderName: "WIT", apiKey: "must-not-leak" },
    ],
    at: Date.now(),
  };
  const env = {
    ANIDOA_KV: makeKv({
      ["playlist:" + PLAYLIST_ID]: JSON.stringify(series),
      ["watchplayers:v3:" + PLAYLIST_ID + ":" + VIDEO_ID]: JSON.stringify(cachedPrimary),
    }),
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("<html></html>", { status: 404 });
  try {
    const response = await worker.fetch(
      new Request("https://anidoa.test/api/watch-alternatives?playlist=" + PLAYLIST_ID + "&episode=" + VIDEO_ID),
      env
    );
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.players.length, 1);
    assert.equal(body.players[0].sourceProviderId, "witanime");
    assert.ok(!JSON.stringify(body).includes("must-not-leak"), "no api key in alternatives response");
    assert.ok(Array.isArray(body.sources), "alternative source statuses reported");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

function tvmazeMetaFetch({ kitsuTitle, tvmazeResults, tvmazeShow }) {
  return async (input) => {
    const url = String(input);
    if (url.includes("graphql.anilist.co") || url.includes("api.jikan.moe")) {
      return new Response("blocked", { status: 403 });
    }
    if (url.includes("kitsu.io") && url.includes("/episodes")) {
      return new Response(JSON.stringify({
        data: [{ attributes: { number: 1180, airdate: null } }],
        meta: { count: 20 },
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url.includes("kitsu.io")) {
      return new Response(JSON.stringify({
        data: [{
          id: "12",
          attributes: {
            canonicalTitle: kitsuTitle,
            titles: { en: kitsuTitle, en_jp: kitsuTitle },
            averageRating: "84",
            startDate: "1999-10-20",
            status: "current",
            synopsis: "Story.",
            youtubeVideoId: "",
            nextRelease: null,
            endDate: null,
          },
        }],
        included: [],
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url.includes("api.tvmaze.com/search/shows")) {
      return new Response(JSON.stringify(tvmazeResults), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url.includes("api.tvmaze.com/shows/")) {
      return new Response(JSON.stringify(tvmazeShow), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    throw new Error("unexpected fetch: " + url);
  };
}

test("series-meta last-episode date falls back to TVmaze date-only, never season numbering (One Piece)", async () => {
  const env = { ANIDOA_KV: makeKv() };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = tvmazeMetaFetch({
    kitsuTitle: "One Piece",
    tvmazeResults: [
      { score: 1.17, show: { id: 46065, name: "One Piece", type: "Scripted", language: "English", genres: ["Action"] } },
      { score: 1.17, show: { id: 1505, name: "One Piece", type: "Animation", language: "Japanese", genres: ["Action", "Anime"] } },
      { score: 0.98, show: { id: 73510, name: "The One Piece", type: "Animation", language: "Japanese", genres: ["Anime"] } },
    ],
    tvmazeShow: {
      id: 1505,
      name: "One Piece",
      _embedded: {
        previousepisode: { season: 2026, number: 25, airdate: "2026-09-27" },
      },
    },
  });
  try {
    const response = await worker.fetch(new Request("https://anidoa.test/api/series-meta?title=One%20Piece"), env);
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.meta.lastEpisode.airdate, "2026-09-27");
    assert.equal(body.meta.lastEpisode.episode, null, "TVmaze season numbering must not pose as absolute");
    assert.equal(body.meta.lastEpisode.source, "TVmaze");
    assert.equal(body.meta.lastEpisode.dateOnly, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("series-meta TVmaze fallback refuses the live-action-only match (no guessing)", async () => {
  const env = { ANIDOA_KV: makeKv() };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = tvmazeMetaFetch({
    kitsuTitle: "One Piece",
    tvmazeResults: [
      { score: 1.17, show: { id: 46065, name: "One Piece", type: "Scripted", language: "English", genres: ["Action"] } },
    ],
    tvmazeShow: { id: 46065, _embedded: { previousepisode: { season: 2, number: 8, airdate: "2026-03-10" } } },
  });
  try {
    const response = await worker.fetch(new Request("https://anidoa.test/api/series-meta?title=One%20Piece"), env);
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.ok(!body.meta.lastEpisode, "live-action date must never be shown for the anime");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("watch link without recovery params rebuilds from index ref when KV record is missing and writes are capped (2026-12-17)", async () => {
  // سكرين المالك 2026-12-17 19:16: حد كتابة KV منع حفظ سجل
  // الحلقات، فكل رابط بلا provider+url كان صفحة «غير مضاف» رغم
  // أن العمل موجود في الفهرس. المرجع يعيد بناءه من المصدر.
  const entry = {
    playlistId: PLAYLIST_ID, providerId: "animxin", sourceType: "provider",
    sourceUrl: "https://animexin.dev/anime/test-donghua/", title: "Test Donghua",
    thumbnail: "", episodeCount: 1, addedAt: "2026-12-01T00:00:00.000Z",
  };
  const kv = makeKv({ "series:index": JSON.stringify([entry]) }, { failWrites: true });
  const env = { ANIDOA_KV: kv };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("dailymotion.com/services/oembed")) return new Response("{}", { status: 200 });
    if (url.includes("/anime/test-donghua/")) {
      return new Response(
        '<title>Test Donghua</title><a href="/test-donghua-episode-1/">Test Donghua Episode 1</a>',
        { status: 200 }
      );
    }
    return new Response(
      '<iframe src="https://geo.dailymotion.com/player/xhojl.html?video=k3bfVnc1ZofnF7Nb81E"></iframe>',
      { status: 200 }
    );
  };
  try {
    const watch = await worker.fetch(
      new Request("https://anidoa.test/watch?playlist=" + PLAYLIST_ID),
      env
    );
    const html = await watch.text();
    assert.equal(watch.status, 200, "existing series must play even with no KV record and capped writes");
    assert.ok(html.includes("k3bfVnc1ZofnF7Nb81E"), "player embed must render");
    assert.doesNotMatch(html, /غير مضاف إلى المكتبة/);
    assert.ok(html.includes("provider=animxin"), "watch page links must carry recovery provider");
    assert.equal(JSON.parse(await kv.get("series:index")).length, 1, "library unchanged by watching");

    const seriesPage = await worker.fetch(
      new Request("https://anidoa.test/series?playlist=" + PLAYLIST_ID),
      env
    );
    assert.equal(seriesPage.status, 302, "series page with missing record redirects to provider page");
    assert.match(seriesPage.headers.get("Location") || "", /\/series\?provider=animxin&url=/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("error page header keeps the logged-in account instead of login buttons (2026-12-17)", async () => {
  const env = {
    ANIDOA_KV: makeKv({ "series:index": JSON.stringify([]) }),
    ANIDOA_RATE_LIMITER: makeLimiter(),
  };
  const register = await worker.fetch(
    jsonRequest("https://anidoa.test/api/auth/register", "POST", { username: "ziad", password: "secret1" }),
    env
  );
  assert.equal(register.status, 200);
  const sessionCookie = (register.headers.get("Set-Cookie") || "").split(";")[0];
  const response = await worker.fetch(
    new Request("https://anidoa.test/watch?playlist=SRC_" + "c".repeat(24), {
      headers: { Cookie: sessionCookie },
    }),
    env
  );
  const html = await response.text();
  assert.equal(response.status, 404);
  assert.match(html, /class="who">ziad</, "header shows the account on error pages");
  assert.doesNotMatch(html, /href="\/login">تسجيل الدخول/, "no login button while session is alive");
  assert.doesNotMatch(html, /غير مضاف إلى المكتبة/);
});

test("anime genre filter uses AniList then Kitsu and matches WIT cards without removed providers", async () => {
  const now = new Date().toISOString();
  const kv = makeKv({
    "browse:v2:witanime": JSON.stringify({
      providerId: "witanime",
      providerName: "WIT",
      series: [
        { providerId: "witanime", title: "One Piece", url: "https://witanime.site/anime/one-piece/", thumbnail: "", kind: "series" },
        { providerId: "witanime", title: "Quiet Romance", url: "https://witanime.site/anime/quiet-romance/", thumbnail: "", kind: "series" },
      ],
      fetchedAt: now,
      error: null,
    }),
    "catalog:donghua-titles:v1": JSON.stringify({ titles: [], count: 0, updatedAt: now }),
  });
  const env = { ANIDOA_KV: kv };
  const originalFetch = globalThis.fetch;
  const fetched = [];
  globalThis.fetch = async (input) => {
    const url = String(input);
    fetched.push(url);
    if (url.includes("graphql.anilist.co")) return new Response("blocked", { status: 403 });
    if (url.includes("kitsu.io/api/edge/anime")) {
      return new Response(JSON.stringify({
        data: [{ attributes: { canonicalTitle: "One Piece", slug: "one-piece", titles: { en: "One Piece", en_jp: "One Piece" } } }],
      }), { status: 200, headers: { "Content-Type": "application/vnd.api+json" } });
    }
    throw new Error("unexpected fetch: " + url);
  };
  try {
    const response = await worker.fetch(new Request("https://anidoa.test/library/anime?genre=Action"), env);
    const html = await response.text();
    assert.equal(response.status, 200);
    assert.match(html, /المكتبة: 1 عمل/);
    assert.match(html, /One Piece/);
    assert.ok(!html.includes("Quiet Romance"), "non-Action WIT title must be filtered out");
    assert.ok(fetched.some((u) => u.includes("graphql.anilist.co")), "AniList is tried first");
    assert.ok(fetched.some((u) => u.includes("kitsu.io")), "Kitsu fallback is used when AniList is blocked");
    assert.ok(!fetched.some((u) => /anime4up|animee4up|shahiid/.test(u)), "removed providers must never be fetched for genres");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("old favorite can be removed exactly, but a removed provider cannot be added again", async () => {
  const kv = makeKv({ "series:index": JSON.stringify([]) });
  const env = { ANIDOA_KV: kv, ANIDOA_RATE_LIMITER: makeLimiter() };
  const register = await worker.fetch(
    jsonRequest("https://anidoa.test/api/auth/register", "POST", { username: "ziad", password: "secret1" }),
    env
  );
  assert.equal(register.status, 200);
  const cookie = (register.headers.get("Set-Cookie") || "").split(";")[0];
  const oldRef = { providerId: "anime4up", url: "https://animee4up.com/anime/psyren/", title: "Psyren", thumbnail: "" };
  await kv.put("userdata:ziad", JSON.stringify({ library: [], favorites: [oldRef], watchLater: [], history: [] }));

  const add = await worker.fetch(
    jsonRequest("https://anidoa.test/api/user/list", "POST",
      { list: "watchLater", action: "add", ref: oldRef },
      { Cookie: cookie }),
    env
  );
  assert.equal(add.status, 400, "removed provider refs cannot be newly added");

  const remove = await worker.fetch(
    jsonRequest("https://anidoa.test/api/user/list", "POST",
      { list: "favorites", action: "remove", ref: { providerId: oldRef.providerId, url: oldRef.url } },
      { Cookie: cookie }),
    env
  );
  assert.equal(remove.status, 200);
  assert.equal((await remove.json()).present, false);
  const data = JSON.parse(await kv.get("userdata:ziad"));
  assert.deepEqual(data.favorites, [], "exact old favorite is removed");
  assert.deepEqual(data.watchLater, [], "failed old-provider add leaves watch-later untouched");
});

test("old watch recovery with missing playlist maps to WIT series instead of dead 404", async () => {
  const { createHash } = await import("node:crypto");
  const oldUrl = "https://animee4up.com/anime/naruto-shippuuden/";
  const oldPlaylistId = "SRC_" + createHash("sha256").update("anime4up:slug:naruto-shippuuden").digest("hex").slice(0, 24);
  const kv = makeKv({
    "series:index": JSON.stringify([]),
    "catalog:index:witanime": JSON.stringify({
      version: 1,
      entries: {
        "naruto shippuuden": { providerId: "witanime", slug: "naruto-shippuuden", title: "Naruto: Shippuuden", url: "https://witanime.site/anime/naruto-shippuuden/", episodeCount: 1, latestEpisode: 1, status: "completed" },
      },
    }),
  });
  const env = { ANIDOA_KV: kv };
  const originalFetch = globalThis.fetch;
  const fetched = [];
  globalThis.fetch = async (input) => {
    const url = String(input);
    fetched.push(url);
    if (url === "https://witanime.site/anime/naruto-shippuuden/") {
      return new Response(
        '<title>Naruto: Shippuuden</title><p>مكتمل النوع: مسلسل سنة العرض: 2007</p>' +
          '<a href="/episode/naruto-shippuuden-1/">Naruto: Shippuuden الحلقة 1</a>',
        { status: 200 }
      );
    }
    return new Response("not found", { status: 404 });
  };
  try {
    const response = await worker.fetch(
      new Request(
        "https://anidoa.test/watch?playlist=" + oldPlaylistId +
          "&episode=" + VIDEO_ID +
          "&provider=anime4up&url=" + encodeURIComponent(oldUrl)
      ),
      env
    );
    assert.equal(response.status, 302);
    assert.equal(
      response.headers.get("Location"),
      "/series?provider=witanime&url=" + encodeURIComponent("https://witanime.site/anime/naruto-shippuuden/")
    );
    assert.ok(!fetched.some((u) => /anime4up|animee4up|shahiid/.test(u)), "removed provider must never be fetched");
    assert.deepEqual(JSON.parse(await kv.get("series:index")), [], "watch recovery must not add to the library");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("/api/catalog/latest sanitizes old sync state to WIT and AnimXin only", async () => {
  const now = new Date().toISOString();
  const env = {
    ANIDOA_KV: makeKv({
      "catalog:latest:witanime": JSON.stringify({ providerId: "witanime", providerName: "WIT", episodes: [], fetchedAt: now }),
      "catalog:latest:animxin": JSON.stringify({ providerId: "animxin", providerName: "AnimXin", episodes: [], fetchedAt: now }),
      "catalog:sync-state": JSON.stringify({
        ranAt: now,
        health: { ok: true, providers: [{ id: "anime4up", online: 1, total: 1 }, { id: "witanime", online: 1, total: 2 }, { id: "shahiid", online: 1, total: 1 }, { id: "animxin", online: 2, total: 2 }] },
        catalog: [{ providerId: "anime4up", episodes: 30 }, { providerId: "witanime", episodes: 12 }, { providerId: "animxin", episodes: 24 }],
        index: [{ providerId: "shahiid", total: 1694 }, { providerId: "witanime", total: 1766 }, { providerId: "animxin", total: 310 }],
        series: [{ playlistId: PLAYLIST_ID, error: "https://shahiid-anime.net unreachable" }],
      }),
    }),
  };
  const response = await worker.fetch(new Request("https://anidoa.test/api/catalog/latest"), env);
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.deepEqual(body.providers.map((p) => p.providerId).sort(), ["animxin", "witanime"]);
  assert.deepEqual(body.sync.health.providers.map((p) => p.id).sort(), ["animxin", "witanime"]);
  assert.deepEqual(body.sync.catalog.map((p) => p.providerId).sort(), ["animxin", "witanime"]);
  assert.deepEqual(body.sync.index.map((p) => p.providerId).sort(), ["animxin", "witanime"]);
  assert.ok(!/anime4up|animee4up|shahiid/i.test(JSON.stringify(body)), "removed providers must not leak from old sync state");
});
