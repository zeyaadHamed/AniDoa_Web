import test from "node:test";
import assert from "node:assert/strict";

import {
  parseSitemapLocs,
  seriesEntryFromUrl,
  seriesEntriesFromEpisodeSitemap,
  seriesEntriesFromArchiveHtml,
  searchCatalogIndex,
  isDonghuaTitle,
  stepCatalogIndex,
  loadCatalogIndex,
  loadDonghuaTitleSet,
  healIndexTitles,
  INDEX_KEY,
  INDEX_META_KEY,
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
    '<?xml version="1.0"?><urlset><url><loc>https://animee4up.com/anime/one-piece-gfjgfh/</loc><lastmod>2026-01-01</lastmod></url>' +
    '<url><loc>https://animee4up.com/anime/shinseiki-evangelion/</loc></url></urlset>';
  assert.deepEqual(parseSitemapLocs(xml), [
    "https://animee4up.com/anime/one-piece-gfjgfh/",
    "https://animee4up.com/anime/shinseiki-evangelion/",
  ]);
  assert.deepEqual(parseSitemapLocs(""), []);
  assert.deepEqual(parseSitemapLocs(null), []);
});

test("seriesEntryFromUrl humanizes slugs and rejects generic segments", () => {
  const entry = seriesEntryFromUrl("anime4up", "https://animee4up.com/anime/shinseiki-evangelion/");
  assert.equal(entry.title, "Shinseiki Evangelion");
  assert.equal(entry.url, "https://animee4up.com/anime/shinseiki-evangelion/");
  assert.equal(entry.kind, "series");
  assert.equal(entry.fromIndex, true);
  const star = seriesEntryFromUrl("anime4up", "https://animee4up.com/anime/yuu%e2%98%86yuu%e2%98%86hakusho/");
  assert.equal(star.title, "Yuu Yuu Hakusho");
  // حالة المسار تُطبَّع حتى لا ينشئ /Anime/ و/anime/ إدخالين.
  const capital = seriesEntryFromUrl("anime4up", "https://animee4up.com/Anime/one-piece-gfjgfh/");
  assert.equal(capital.url, "https://animee4up.com/anime/one-piece-gfjgfh/");
  assert.equal(seriesEntryFromUrl("shahiid", "https://shahiid-anime.net/series/"), null);
  assert.equal(seriesEntryFromUrl("anime4up", "https://animee4up.com/anime/"), null);
});

test("seriesEntriesFromEpisodeSitemap derives WIT series from episode URLs", () => {
  const xml =
    "<urlset><url><loc>https://witanime.onl/episode/shinseiki-evangelion-%d8%a7%d9%84%d8%ad%d9%84%d9%82%d8%a9-17-%d9%85%d8%aa%d8%b1%d8%ac%d9%85%d8%a9/</loc></url>" +
    "<url><loc>https://witanime.onl/episode/shinseiki-evangelion-%d8%a7%d9%84%d8%ad%d9%84%d9%82%d8%a9-18-%d9%85%d8%aa%d8%b1%d8%ac%d9%85%d8%a9/</loc></url>" +
    "<url><loc>https://witanime.onl/episode/dragon-ball-z-%d8%a7%d9%84%d8%ad%d9%84%d9%82%d8%a9-1-%d9%85%d8%aa%d8%b1%d8%ac%d9%85%d8%a9/</loc></url>" +
    "<url><loc>https://witanime.onl/anime/naruto/</loc></url></urlset>";
  const entries = seriesEntriesFromEpisodeSitemap("witanime", xml, "https://witanime.onl");
  assert.equal(entries.length, 2);
  const eva = entries.find((e) => e.title === "Shinseiki Evangelion");
  assert.equal(eva.url, "https://witanime.onl/anime/shinseiki-evangelion/");
  const dbz = entries.find((e) => e.title === "Dragon Ball Z");
  assert.equal(dbz.url, "https://witanime.onl/anime/dragon-ball-z/");
});

test("seriesEntriesFromArchiveHtml keeps series cards with posters only", () => {
  const html =
    '<div><a href="https://shahiid-anime.net/series/slam-dunk/"><img src="https://shahiid-anime.net/poster.jpg">انمي Slam Dunk مترجم</a>' +
    '<a href="https://shahiid-anime.net/series/fool-night/"><img src="https://shahiid-anime.net/fool.jpg">Fool Night مترجم</a>' +
    '<a href="https://shahiid-anime.net/episodes/slam-dunk-ep-1/">الحلقة 1</a>' +
    '<a href="https://shahiid-anime.net/series/page/2/">2</a></div>';
  const entries = seriesEntriesFromArchiveHtml("shahiid", html, "https://shahiid-anime.net/series/");
  assert.equal(entries.length, 2);
  assert.equal(entries[0].title, "انمي Slam Dunk مترجم");
  assert.equal(entries[0].thumbnail, "https://shahiid-anime.net/poster.jpg");
});

test("searchCatalogIndex matches by token prefix both ways", () => {
  const entries = {
    "yuu yuu hakusho": { providerId: "anime4up", title: "Yuu Yuu Hakusho", url: "https://animee4up.com/anime/yuu-hakusho/", thumbnail: "", kind: "series" },
    "shinseiki evangelion": { providerId: "anime4up", title: "Shinseiki Evangelion", url: "https://animee4up.com/anime/shinseiki-evangelion/", thumbnail: "", kind: "series" },
    "dragon ball z": { providerId: "witanime", title: "Dragon Ball Z", url: "https://witanime.onl/anime/dragon-ball-z/", thumbnail: "", kind: "series" },
  };
  // "yu" بادئة من "yuu" — بحث Anime4Up الحي يفشل هنا والفهرس ينجح.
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
    "naruto shippuuden": { providerId: "anime4up", title: "Naruto Shippuuden", url: "https://animee4up.com/anime/naruto-shippuuden-sgtfr/", thumbnail: "", kind: "series" },
    "t p bon": { providerId: "anime4up", title: "T P Bon", url: "https://animee4up.com/anime/t-p-bon/", thumbnail: "", kind: "series" },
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
      providerId: "shahiid",
      title: "Futsutsuka na Akujo dewa Gozaimasu ga: Suuguu Chouso Torikae Den مترجم",
      url: "https://shahiid-anime.net/series/futsutsuka-na-akujo/",
      thumbnail: "",
      kind: "series",
    },
    "naruto shippuuden": { providerId: "shahiid", title: "Naruto: Shippuuden مترجم", url: "https://shahiid-anime.net/series/naruto-shippuuden/", thumbnail: "", kind: "series" },
  };
  // "na" بادئة "naruto" و"den" داخل "shipuden" — لا يجوز أن يطابقا.
  const found = searchCatalogIndex(entries, "naruto shippuden", 10);
  assert.deepEqual(found.map((e) => e.title), ["Naruto: Shippuuden مترجم"]);
});

test("searchCatalogIndex returns the same URL once even under two titles", () => {
  const entries = {
    "naruto shippuuden": { providerId: "anime4up", title: "Naruto Shippuuden", url: "https://animee4up.com/anime/naruto-shippuuden-sgtfr/", thumbnail: "", kind: "series" },
    "naruto shippuuden sgtfr": { providerId: "anime4up", title: "Naruto Shippuuden Sgtfr", url: "https://animee4up.com/anime/naruto-shippuuden-sgtfr/", thumbnail: "", kind: "series" },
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

test("stepCatalogIndex walks an Anime4Up sitemap file into KV", async () => {
  const env = { ANIDOA_KV: makeKv() };
  const xml =
    "<urlset><url><loc>https://animee4up.com/anime/shinseiki-evangelion/</loc></url>" +
    "<url><loc>https://animee4up.com/anime/yuu%e2%98%86yuu%e2%98%86hakusho/</loc></url></urlset>";
  const fetchImpl = mockFetch({ "https://animee4up.com/anime-sitemap.xml": xml });
  const step = await stepCatalogIndex(env, "anime4up", fetchImpl);
  assert.equal(step.added, 2);
  assert.equal(step.done, false);
  assert.equal(step.next, 1);
  const entries = await loadCatalogIndex(env, "anime4up");
  assert.equal(Object.keys(entries).length, 2);
  assert.equal(entries["yuu yuu hakusho"].title, "Yuu Yuu Hakusho");
  const meta = JSON.parse(env.ANIDOA_KV.store.get(INDEX_META_KEY("anime4up")));
  assert.equal(meta.next, 1);
});

test("stepCatalogIndex walks Shahiid archive pages and discovers total pages", async () => {
  const env = { ANIDOA_KV: makeKv() };
  const page1 =
    '<div><a href="https://shahiid-anime.net/series/slam-dunk/">انمي Slam Dunk مترجم</a>' +
    '<a href="https://shahiid-anime.net/series/page/2/">2</a>' +
    '<a href="https://shahiid-anime.net/series/page/3/">3</a></div>';
  const page2 = '<div><a href="https://shahiid-anime.net/series/fool-night/">Fool Night مترجم</a></div>';
  const page3 = '<div><a href="https://shahiid-anime.net/series/naruto/">Naruto مترجم</a></div>';
  const fetchImpl = mockFetch({
    "https://shahiid-anime.net/series/": page1,
    "https://shahiid-anime.net/series/page/2/": page2,
    "https://shahiid-anime.net/series/page/3/": page3,
  });
  const step = await stepCatalogIndex(env, "shahiid", fetchImpl);
  assert.equal(step.added, 3);
  assert.equal(step.done, true);
  assert.equal(step.next, 3);
  const entries = await loadCatalogIndex(env, "shahiid");
  assert.equal(Object.keys(entries).length, 3);
  assert.equal(entries["slam dunk"].url, "https://shahiid-anime.net/series/slam-dunk/");
});

test("stepCatalogIndex derives WIT series from episode sitemaps", async () => {
  const env = { ANIDOA_KV: makeKv() };
  const xml =
    "<urlset><url><loc>https://witanime.onl/episode/dragon-ball-z-%d8%a7%d9%84%d8%ad%d9%84%d9%82%d8%a9-1-%d9%85%d8%aa%d8%b1%d8%ac%d9%85%d8%a9/</loc></url></urlset>";
  const fetchImpl = mockFetch({ "https://witanime.onl/episode-sitemap1.xml": xml });
  const step = await stepCatalogIndex(env, "witanime", fetchImpl);
  assert.equal(step.added, 1);
  assert.equal(step.done, false);
  assert.equal(step.next, 1);
  const entries = await loadCatalogIndex(env, "witanime");
  assert.equal(entries["dragon ball z"].url, "https://witanime.onl/anime/dragon-ball-z/");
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
      [INDEX_KEY("anime4up")]: JSON.stringify({
        version: 1,
        entries: {
          "drdfagon bqsall fdz": {
            providerId: "anime4up",
            title: "Drdfagon Bqsall Fdz",
            url: "https://animee4up.com/anime/drdfagon-bqsall-fdz/",
            thumbnail: "",
            kind: "series",
            fromIndex: true,
          },
        },
      }),
    }),
  };
  const healed = await healIndexTitles(env, "anime4up", [
    {
      providerId: "anime4up",
      title: "Dragon Ball Z",
      url: "https://animee4up.com/anime/drdfagon-bqsall-fdz/",
      thumbnail: "https://animee4up.com/wp-content/uploads/dbz.jpg",
      kind: "series",
    },
  ]);
  assert.equal(healed, 1);
  const entries = await loadCatalogIndex(env, "anime4up");
  assert.equal(entries["dragon ball z"].title, "Dragon Ball Z");
  assert.equal(entries["dragon ball z"].thumbnail, "https://animee4up.com/wp-content/uploads/dbz.jpg");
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
            url: "https://witanime.onl/anime/dragon-ball-z/",
            thumbnail: "https://witanime.onl/dbz.jpg",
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
      url: "https://witanime.onl/anime/dragon-ball-z/",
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
  const step = await stepCatalogIndex(env, "anime4up", fetchImpl);
  assert.equal(step.added, 0);
  assert.equal(step.done, false);
  assert.equal(step.next, 0);
  assert.match(step.error || "", /anime-sitemap\.xml/);
});

test("stepCatalogIndex rejects unknown providers", async () => {
  const env = { ANIDOA_KV: makeKv() };
  await assert.rejects(() => stepCatalogIndex(env, "nope", mockFetch({})), /غير معروف/);
});

test("searchCatalogIndex strips a gibberish slug suffix from index titles (Batch C Push 3, 2026-12-08)", () => {
  const entries = {
    "naruto shippuuden sgtfr": { providerId: "anime4up", title: "Naruto Shippuuden Sgtfr", url: "https://animee4up.com/anime/naruto-shippuuden-sgtfr/", thumbnail: "", kind: "series" },
  };
  const found = searchCatalogIndex(entries, "naruto shippuden", 10);
  assert.equal(found.length, 1);
  assert.equal(found[0].title, "Naruto Shippuuden");
});
