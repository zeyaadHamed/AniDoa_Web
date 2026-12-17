import test from "node:test";
import assert from "node:assert/strict";

import {
  parseSitemapLocs,
  seriesEntryFromUrl,
  seriesEntriesFromEpisodeSitemap,
  searchCatalogIndex,
  isDonghuaTitle,
  stepCatalogIndex,
  loadCatalogIndex,
  loadDonghuaTitleSet,
  healIndexTitles,
  recordCatalogSeries,
  recordCatalogLatest,
  INDEX_KEY,
  INDEX_META_KEY,
  sanitizeWitIngest,
  ingestWitCatalog,
} from "../src/indexer.js";

function makeKv(seed) {
  const store = new Map(Object.entries(seed || {}));
  return {
    async get(key) {
      return store.has(key) ? store.get(key) : null;
    },
    async put(key, value) {
      store.set(key, String(value));
    },
    async delete(key) {
      store.delete(key);
    },
    store,
  };
}

function mockFetch(routes) {
  return async (url) => {
    const body = routes[String(url)];
    if (body === undefined) return { ok: false, status: 404, url: String(url), text: async () => "" };
    return { ok: true, status: 200, url: String(url), text: async () => body };
  };
}

test("parseSitemapLocs extracts loc URLs", () => {
  const xml =
    '<?xml version="1.0"?><urlset><url><loc>https://witanime.site/anime/one-piece/</loc><lastmod>2026-01-01</lastmod></url>' +
    '<url><loc>https://witanime.site/anime/shinseiki-evangelion/</loc></url></urlset>';
  assert.deepEqual(parseSitemapLocs(xml), [
    "https://witanime.site/anime/one-piece/",
    "https://witanime.site/anime/shinseiki-evangelion/",
  ]);
  assert.deepEqual(parseSitemapLocs(""), []);
  assert.deepEqual(parseSitemapLocs(null), []);
});

test("seriesEntryFromUrl humanizes slugs and rejects generic segments", () => {
  const entry = seriesEntryFromUrl("witanime", "https://witanime.site/anime/shinseiki-evangelion/");
  assert.equal(entry.title, "Shinseiki Evangelion");
  assert.equal(entry.url, "https://witanime.site/anime/shinseiki-evangelion/");
  assert.equal(entry.kind, "series");
  assert.equal(entry.fromIndex, true);
  const star = seriesEntryFromUrl("witanime", "https://witanime.site/anime/yuu%e2%98%86yuu%e2%98%86hakusho/");
  assert.equal(star.title, "Yuu Yuu Hakusho");
  // حالة المسار تُطبَّع حتى لا ينشئ /Anime/ و/anime/ إدخالين.
  const capital = seriesEntryFromUrl("witanime", "https://witanime.site/Anime/one-piece/");
  assert.equal(capital.url, "https://witanime.site/anime/one-piece/");
  assert.equal(seriesEntryFromUrl("witanime", "https://witanime.site/anime/"), null);
  assert.equal(seriesEntryFromUrl("witanime", "https://witanime.site/anime/"), null);
});

test("seriesEntriesFromEpisodeSitemap derives WIT series from episode URLs", () => {
  const xml =
    "<urlset><url><loc>https://witanime.site/episode/shinseiki-evangelion-%d8%a7%d9%84%d8%ad%d9%84%d9%82%d8%a9-17-%d9%85%d8%aa%d8%b1%d8%ac%d9%85%d8%a9/</loc></url>" +
    "<url><loc>https://witanime.site/episode/shinseiki-evangelion-%d8%a7%d9%84%d8%ad%d9%84%d9%82%d8%a9-18-%d9%85%d8%aa%d8%b1%d8%ac%d9%85%d8%a9/</loc></url>" +
    "<url><loc>https://witanime.site/episode/dragon-ball-z-%d8%a7%d9%84%d8%ad%d9%84%d9%82%d8%a9-1-%d9%85%d8%aa%d8%b1%d8%ac%d9%85%d8%a9/</loc></url>" +
    "<url><loc>https://witanime.site/anime/naruto/</loc></url></urlset>";
  const entries = seriesEntriesFromEpisodeSitemap("witanime", xml, "https://witanime.site");
  assert.equal(entries.length, 2);
  const eva = entries.find((e) => e.title === "Shinseiki Evangelion");
  assert.equal(eva.url, "https://witanime.site/anime/shinseiki-evangelion/");
  const dbz = entries.find((e) => e.title === "Dragon Ball Z");
  assert.equal(dbz.url, "https://witanime.site/anime/dragon-ball-z/");
});

test("searchCatalogIndex matches by token prefix both ways", () => {
  const entries = {
    "yuu yuu hakusho": { providerId: "witanime", title: "Yuu Yuu Hakusho", url: "https://witanime.site/anime/yuu-hakusho/", thumbnail: "", kind: "series" },
    "shinseiki evangelion": { providerId: "witanime", title: "Shinseiki Evangelion", url: "https://witanime.site/anime/shinseiki-evangelion/", thumbnail: "", kind: "series" },
    "dragon ball z": { providerId: "witanime", title: "Dragon Ball Z", url: "https://witanime.site/anime/dragon-ball-z/", thumbnail: "", kind: "series" },
  };
  // "yu" بادئة من "yuu" — بحث WIT الحي يفشل هنا والفهرس ينجح.
  const hakusho = searchCatalogIndex(entries, "yu yu hakusho", 10);
  assert.equal(hakusho.length, 1);
  assert.equal(hakusho[0].title, "Yuu Yuu Hakusho");
  assert.equal(hakusho[0].fromIndex, true);
  assert.deepEqual(searchCatalogIndex(entries, "sailor moon", 10), []);
  const eva = searchCatalogIndex(entries, "evangelion", 10);
  assert.equal(eva.length, 1);
  assert.equal(eva[0].title, "Shinseiki Evangelion");
  const exact = searchCatalogIndex(entries, "dragon ball z", 10);
  assert.equal(exact[0].title, "Dragon Ball Z");
});

test("searchCatalogIndex tolerates doubled letters and rejects single-letter token matches", () => {
  const entries = {
    "naruto shippuuden": { providerId: "witanime", title: "Naruto Shippuuden", url: "https://witanime.site/anime/naruto-shippuuden-sgtfr/", thumbnail: "", kind: "series" },
    "t p bon": { providerId: "witanime", title: "T P Bon", url: "https://witanime.site/anime/t-p-bon/", thumbnail: "", kind: "series" },
  };
  // "shippuden" (حرف u واحد) تطابق "shippuuden" (حرفان) بعد طيّ المكرر.
  const shippuuden = searchCatalogIndex(entries, "naruto shippuden", 10);
  assert.equal(shippuuden.length, 1);
  assert.equal(shippuuden[0].title, "Naruto Shippuuden");
  // حرف واحد "t" كان يطابق "naruto" فتُرجع خردة مثل "T P Bon".
  assert.deepEqual(shippuuden.filter((e) => e.title === "T P Bon"), []);
});

test("searchCatalogIndex rejects short-token junk matches (2026-12-13)", () => {
  const entries = {
    "futsutsuka na akujo dewa gozaimasu ga suuguu chouso torikae den": {
      providerId: "witanime",
      title: "Futsutsuka na Akujo dewa Gozaimasu ga: Suuguu Chouso Torikae Den مترجم",
      url: "https://witanime.site/anime/futsutsuka-na-akujo/",
      thumbnail: "",
      kind: "series",
    },
    "naruto shippuuden": { providerId: "witanime", title: "Naruto: Shippuuden مترجم", url: "https://witanime.site/anime/naruto-shippuuden/", thumbnail: "", kind: "series" },
  };
  // "na" بادئة "naruto" و"den" داخل "shipuden" — لا يجوز أن يطابقا.
  const found = searchCatalogIndex(entries, "naruto shippuden", 10);
  assert.deepEqual(found.map((e) => e.title), ["Naruto: Shippuuden مترجم"]);
});

test("searchCatalogIndex returns the same URL once even under two titles", () => {
  const entries = {
    "naruto shippuuden": { providerId: "witanime", title: "Naruto Shippuuden", url: "https://witanime.site/anime/naruto-shippuuden-sgtfr/", thumbnail: "", kind: "series" },
    "naruto shippuuden sgtfr": { providerId: "witanime", title: "Naruto Shippuuden Sgtfr", url: "https://witanime.site/anime/naruto-shippuuden-sgtfr/", thumbnail: "", kind: "series" },
  };
  const found = searchCatalogIndex(entries, "naruto shippuden", 10);
  assert.equal(found.length, 1);
});

test("isDonghuaTitle matches the AnimXin set and the alias fallback list", () => {
  const set = new Set(["the daily life of the immortal king", "renegade immortal"]);
  assert.equal(isDonghuaTitle("Xian Wang de Richang Shenghuo", set), true);
  assert.equal(isDonghuaTitle("The Daily Life of the Immortal King", set), true);
  assert.equal(isDonghuaTitle("Shiguang Dailiren", set), true);
  assert.equal(isDonghuaTitle("Link Click", set), true);
  assert.equal(isDonghuaTitle("Tu Bian Yingxiong Baba", set), true);
  assert.equal(isDonghuaTitle("Renegade Immortal", set), true);
  assert.equal(isDonghuaTitle("One Piece", set), false);
  assert.equal(isDonghuaTitle("Slam Dunk", set), false);
  assert.equal(isDonghuaTitle("", set), false);
});

test("stepCatalogIndex walks the AnimXin sitemap file into KV", async () => {
  const env = { ANIDOA_KV: makeKv() };
  const xml =
    "<urlset><url><loc>https://animxin.asia/shinseiki-evangelion/</loc></url>" +
    "<url><loc>https://animxin.asia/yuu%e2%98%86yuu%e2%98%86hakusho/</loc></url></urlset>";
  const fetchImpl = mockFetch({ "https://animxin.asia/anime-sitemap.xml": xml });
  const step = await stepCatalogIndex(env, "animxin", fetchImpl);
  assert.equal(step.added, 2);
  assert.equal(step.done, true);
  assert.equal(step.next, 1);
  const entries = await loadCatalogIndex(env, "animxin");
  assert.equal(Object.keys(entries).length, 2);
  assert.equal(entries["yuu yuu hakusho"].title, "Yuu Yuu Hakusho");
  const meta = JSON.parse(env.ANIDOA_KV.store.get(INDEX_META_KEY("animxin")));
  assert.equal(meta.next, 1);
});

test("stepCatalogIndex for WIT is client-only and fetches nothing", async () => {
  const env = { ANIDOA_KV: makeKv() };
  let calls = 0;
  const step = await stepCatalogIndex(env, "witanime", async () => { calls++; return new Response("", { status: 200 }); });
  assert.equal(calls, 0);
  assert.equal(step.skipped, "client-only");
  assert.equal(step.done, true);
});

test("stepCatalogIndex builds the donghua title set from the AnimXin sitemap", async () => {
  const env = { ANIDOA_KV: makeKv() };
  const xml =
    "<urlset><url><loc>https://animxin.asia/the-daily-life-of-the-immortal-king/</loc></url>" +
    "<url><loc>https://animxin.asia/renegade-immortal/</loc></url></urlset>";
  const fetchImpl = mockFetch({ "https://animxin.asia/anime-sitemap.xml": xml });
  const step = await stepCatalogIndex(env, "animxin", fetchImpl);
  assert.equal(step.added, 2);
  assert.equal(step.done, true);
  const set = await loadDonghuaTitleSet(env);
  assert.equal(set.has("the daily life of the immortal king"), true);
  assert.equal(set.has("renegade immortal"), true);
  // فهرس مسلسلات كامل أيضاً (2026-12-13): مكتبة الدونغهوا كانت 44
  // عملاً من التصفح وحده — الإدخالات بروابطها تُحفظ للدمج في المكتبة.
  const entries = await loadCatalogIndex(env, "animxin");
  assert.equal(entries["renegade immortal"].url, "https://animxin.asia/renegade-immortal/");
  assert.equal(entries["the daily life of the immortal king"].providerId, "animxin");
});

test("stepCatalogIndex walks AnimXin once when the walk is done but the series index is empty (audit 2026-12-13)", async () => {
  const env = {
    ANIDOA_KV: makeKv({
      [INDEX_META_KEY("animxin")]: JSON.stringify({
        next: 1,
        done: true,
        total: 307,
        completedAt: new Date().toISOString(),
      }),
    }),
  };
  const xml = "<urlset><url><loc>https://animxin.asia/renegade-immortal/</loc></url></urlset>";
  const fetchImpl = mockFetch({ "https://animxin.asia/anime-sitemap.xml": xml });
  const step = await stepCatalogIndex(env, "animxin", fetchImpl);
  assert.equal(step.done, true);
  const entries = await loadCatalogIndex(env, "animxin");
  assert.equal(entries["renegade immortal"].url, "https://animxin.asia/renegade-immortal/");
  // وبعد امتلاء الفهرس لا يُمشى ثانية قبل إعادة المشي الأسبوعية.
  const again = await stepCatalogIndex(env, "animxin", mockFetch({}));
  assert.equal(again.done, true);
  assert.equal(again.added, 0);
});

test("healIndexTitles corrects garbled slug titles and thumbnails from live search (2026-12-13)", async () => {
  const env = {
    ANIDOA_KV: makeKv({
      [INDEX_KEY("witanime")]: JSON.stringify({
        version: 1,
        entries: {
          "drdfagon bqsall fdz": {
            providerId: "witanime",
            title: "Drdfagon Bqsall Fdz",
            url: "https://witanime.site/anime/drdfagon-bqsall-fdz/",
            thumbnail: "",
            kind: "series",
            fromIndex: true,
          },
        },
      }),
    }),
  };
  const healed = await healIndexTitles(env, "witanime", [
    {
      providerId: "witanime",
      title: "Dragon Ball Z",
      url: "https://witanime.site/anime/drdfagon-bqsall-fdz/",
      thumbnail: "https://witanime.site/wp-content/uploads/dbz.jpg",
      kind: "series",
    },
  ]);
  assert.equal(healed, 1);
  const entries = await loadCatalogIndex(env, "witanime");
  assert.equal(entries["dragon ball z"].title, "Dragon Ball Z");
  assert.equal(entries["dragon ball z"].thumbnail, "https://witanime.site/wp-content/uploads/dbz.jpg");
  assert.equal(entries["drdfagon bqsall fdz"], undefined, "the garbled key is replaced, not duplicated");
});

test("healIndexTitles never replaces a clean Latin title with an Arabic-wrapped one", async () => {
  const env = {
    ANIDOA_KV: makeKv({
      [INDEX_KEY("witanime")]: JSON.stringify({
        version: 1,
        entries: {
          "dragon ball z": {
            providerId: "witanime",
            title: "Dragon Ball Z",
            url: "https://witanime.site/anime/dragon-ball-z/",
            thumbnail: "https://witanime.site/dbz.jpg",
            kind: "series",
            fromIndex: true,
          },
        },
      }),
    }),
  };
  const healed = await healIndexTitles(env, "witanime", [
    {
      providerId: "witanime",
      title: "انمي Dragon Ball Z مترجم اون لاين",
      url: "https://witanime.site/anime/dragon-ball-z/",
      thumbnail: "",
      kind: "series",
    },
  ]);
  assert.equal(healed, 0);
  const entries = await loadCatalogIndex(env, "witanime");
  assert.equal(entries["dragon ball z"].title, "Dragon Ball Z");
});

test("stepCatalogIndex does not advance the cursor on fetch failure", async () => {
  const env = { ANIDOA_KV: makeKv() };
  const fetchImpl = mockFetch({});
  const step = await stepCatalogIndex(env, "animxin", fetchImpl);
  assert.equal(step.added, 0);
  assert.equal(step.done, false);
  assert.equal(step.next, 0);
  assert.match(step.error || "", /anime-sitemap\.xml/);
});

test("stepCatalogIndex rejects unknown providers", async () => {
  const env = { ANIDOA_KV: makeKv() };
  await assert.rejects(() => stepCatalogIndex(env, "nope", mockFetch({})), /غير معروف/);
  await assert.rejects(() => stepCatalogIndex(env, "anime4up", mockFetch({})), /غير معروف/);
  await assert.rejects(() => stepCatalogIndex(env, "shahiid", mockFetch({})), /غير معروف/);
});

test("searchCatalogIndex strips a gibberish slug suffix from index titles (Batch C Push 3, 2026-12-08)", () => {
  const entries = {
    "naruto shippuuden sgtfr": { providerId: "witanime", title: "Naruto Shippuuden Sgtfr", url: "https://witanime.site/anime/naruto-shippuuden-sgtfr/", thumbnail: "", kind: "series" },
  };
  const found = searchCatalogIndex(entries, "naruto shippuden", 10);
  assert.equal(found.length, 1);
  assert.equal(found[0].title, "Naruto Shippuuden");
});

test("catalog database records WIT count/status and writes only on change", async () => {
  const kv = makeKv();
  let puts = 0;
  const originalPut = kv.put.bind(kv);
  kv.put = async (key, value) => { puts++; return originalPut(key, value); };
  const env = { ANIDOA_KV: kv };
  const found = {
    title: "Dragon Ball Z",
    sourceUrl: "https://witanime.site/anime/dragon-ball-z/",
    thumbnail: "https://witanime.site/dbz.jpg",
    status: "completed",
    year: 1989,
    type: "مسلسل",
    episodes: [
      { title: "الحلقة 1", url: "https://witanime.site/episode/dragon-ball-z-1/", episodeNumber: 1 },
      { title: "الحلقة 2", url: "https://witanime.site/episode/dragon-ball-z-2/", episodeNumber: 2 },
    ],
  };
  assert.equal(await recordCatalogSeries(env, "witanime", found), true);
  const entries = await loadCatalogIndex(env, "witanime");
  assert.equal(entries["dragon ball z"].episodeCount, 2);
  assert.equal(entries["dragon ball z"].latestEpisode, 2);
  assert.equal(entries["dragon ball z"].status, "completed");
  assert.equal(entries["dragon ball z"].year, 1989);
  assert.equal(entries["dragon ball z"].type, "مسلسل");
  assert.ok(entries["dragon ball z"].signature);
  const putsAfterFirst = puts;
  assert.equal(await recordCatalogSeries(env, "witanime", found), false);
  assert.equal(puts, putsAfterFirst, "unchanged series must not rewrite the catalog database");
  assert.equal(await recordCatalogSeries(env, "anime4up", found), false);
});

test("catalog database latest comparison only updates genuinely newer episodes", async () => {
  const env = { ANIDOA_KV: makeKv() };
  await recordCatalogSeries(env, "witanime", {
    title: "One Piece",
    sourceUrl: "https://witanime.site/anime/one-piece/",
    status: "airing",
    year: 1999,
    type: "مسلسل",
    episodes: [{ title: "الحلقة 10", url: "https://witanime.site/episode/one-piece-10/", episodeNumber: 10 }],
  });
  assert.deepEqual(await recordCatalogLatest(env, "witanime", [
    { title: "One Piece الحلقة 10", seriesTitle: "One Piece", episodeNumber: 10, url: "https://witanime.site/episode/one-piece-10/" },
  ]), []);
  const changed = await recordCatalogLatest(env, "witanime", [
    { title: "One Piece الحلقة 11", seriesTitle: "One Piece", episodeNumber: 11, url: "https://witanime.site/episode/one-piece-11/" },
  ]);
  assert.deepEqual(changed, ["https://witanime.site/anime/one-piece/"]);
  const entries = await loadCatalogIndex(env, "witanime");
  assert.equal(entries["one piece"].latestEpisode, 11);
  assert.equal(entries["one piece"].episodeCount, 11);
  assert.deepEqual(await recordCatalogLatest(env, "shahiid", [
    { title: "One Piece الحلقة 12", seriesTitle: "One Piece", episodeNumber: 12 },
  ]), []);
});

test("recordCatalogSeries does not let a truncated page lower known count/latest/status", async () => {
  const env = {
    ANIDOA_KV: makeKv({
      [INDEX_KEY("witanime")]: JSON.stringify({
        version: 1,
        entries: {
          "one piece": {
            providerId: "witanime", slug: "one-piece", title: "One Piece",
            url: "https://witanime.site/anime/one-piece/", thumbnail: "", kind: "series",
            episodeCount: 355, latestEpisode: 1175, status: "airing", year: 1999, type: "مسلسل",
            signature: "known", fromIndex: true,
          },
        },
      }),
    }),
  };
  await recordCatalogSeries(env, "witanime", {
    title: "One Piece",
    sourceUrl: "https://witanime.site/anime/one-piece/",
    thumbnail: "",
    status: null,
    year: null,
    type: null,
    episodeCount: 50,
    episodes: Array.from({ length: 50 }, (_, i) => ({
      url: "https://witanime.site/episode/one-piece-" + (i + 1) + "/",
      episodeNumber: i + 1,
    })),
  });
  const entries = await loadCatalogIndex(env, "witanime");
  assert.equal(entries["one piece"].episodeCount, 355);
  assert.equal(entries["one piece"].latestEpisode, 1175);
  assert.equal(entries["one piece"].status, "airing");
  assert.equal(entries["one piece"].year, 1999);
  assert.equal(entries["one piece"].signature, "known");
});

test("sanitizeWitIngest accepts only original witanime.site and rejects mirror/foreign", () => {
  const mirror = "https://witanime." + "onl/anime/one-piece/";
  const clean = sanitizeWitIngest({
    series: [
      { title: "One Piece", url: "https://witanime.site/anime/one-piece", thumbnail: "https://images.witanime.site/posters/x.jpg", episodeCount: 1201, latestEpisode: 1180, status: "airing", year: 1999 },
      { title: "Mirror", url: mirror },
      { title: "Foreign", url: "https://example.com/anime/x" },
    ],
    latest: [
      { title: "One Piece", url: "https://witanime.site/watch/one-piece/1180", episodeNumber: 1180 },
      { title: "Bad", url: "https://witanime." + "onl/watch/bad/1", episodeNumber: 1 },
    ],
  });
  assert.equal(clean.series.length, 1);
  assert.equal(clean.series[0].url, "https://witanime.site/anime/one-piece/");
  assert.equal(clean.latest.length, 1);
});

test("ingestWitCatalog writes only on actual change", async () => {
  const env = { ANIDOA_KV: makeKv() };
  const payload = { series: [{ title: "One Piece", url: "https://witanime.site/anime/one-piece", episodeCount: 1201, latestEpisode: 1180, status: "airing", year: 1999 }], latest: [] };
  const first = await ingestWitCatalog(env, payload);
  assert.equal(first.changed, true);
  const sizeAfterFirst = env.ANIDOA_KV.store.size;
  const second = await ingestWitCatalog(env, payload);
  assert.equal(second.changed, false);
  assert.equal(env.ANIDOA_KV.store.size, sizeAfterFirst);
  const entries = await loadCatalogIndex(env, "witanime");
  assert.equal(entries["one piece"].latestEpisode, 1180);
});
