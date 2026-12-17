import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { cleanCatalogTitle, parseCatalogLinks, searchProviderCatalog, fetchProviderSeries, fetchProviderLatest, fetchProviderEpisode, isAllowedProviderHost, validatePlayers, validatePlayersDetailed, playerVideoKey, isGenericIframePlayerType, parseEpisodeNumber, sanitizeStoredEpisodes, fetchProviderBrowse, deriveSeriesUrlCandidates, fetchProviderSeriesFromCandidates, isBrowseSeriesLink, seriesSlugFromEpisodeUrl, seriesSlugFromUrl, extractMirrorSelectPlayers, extractServerListPlayers, resolveSeriesUrlFromEpisodePage, parsePopularWidget, fetchProviderPopular, extractAnchorThumbnail, normalizeSeriesName, normalizeProviderSeriesUrl, fetchSeriesPoster, alternateSeriesPathForm, extractSeriesEpisodes, parseEplisterEpisodes, seriesEpisodePageCount, extractProviderSynopsis, isSynopsisBoilerplate, isPreviewLink, isArchiveOrNavLink, fetchSeriesMeta, baseSeriesTitle, parseSeasonFromTitle, parseSeasonFromSeries, seasonGroupKey, groupSeasonEntries, collectSiblingSeasons, resolveCanonicalSeries, dedupeCatalogItems, dedupeSeriesIndexEntries, mergePlayerLists, isBadDefaultPlayer, isBannedPlayer, seriesSearchQuery, isBadgeOnlyTitle, compareSeasonedEpisodes, stripSlugGibberishSuffix, humanizeSlug, fixBareEpisodeTitles, ensureExactTitleSeries, isGenericPlaceholderImage, extractSeriesBodyPoster, extractProviderSeriesMeta, ensureExactTitleFromIndex, cleanLatestEpisodeTitle, filterIrrelevantLiveResults, deriveSeriesUrlFromEpisode } from "../src/catalog.js";
import { PROVIDERS } from "../src/providers.js";

describe("provider catalog parsing", () => {
  it("extracts same-site matching series and episode links", () => {
    const html = '<a href="/anime/renegade-immortal/">Renegade Immortal</a>' +
      '<a href="/renegade-immortal-episode-169/">Renegade Immortal Episode 169</a>' +
      '<a href="https://evil.example/renegade-immortal">Renegade Immortal</a>';
    const results = parseCatalogLinks(html, "https://animxin.asia/?s=Renegade", "animxin", "Renegade");
    assert.equal(results.length, 2);
    assert.equal(results[0].kind, "series");
    assert.equal(results[1].kind, "episode");
    assert.equal(results[1].url, "https://animxin.asia/renegade-immortal-episode-169/");
  });


  it("finds the poster when it is a sibling before the link (WIT search cards, 2026-12-08)", () => {
    const html =
      '<div class="anime-card-themex"><div class="anime-card-container">' +
      '<div class="anime-card-poster"><div class="hover ehover6">' +
      '<img class="img-responsive imgInit" src="https://witanime.onl/wp-content/uploads/2026/04/one-piece.jpg" alt="One Piece" />' +
      '<a href="https://witanime.onl/anime/one-piece/" class="overlay" aria-label="One Piece"></a>' +
      "</div></div></div>";
    const results = parseCatalogLinks(html, "https://witanime.onl/?s=one+piece", "witanime", "one piece");
    assert.equal(results.length, 1);
    assert.equal(results[0].title, "One Piece");
    assert.equal(results[0].thumbnail, "https://witanime.onl/wp-content/uploads/2026/04/one-piece.jpg");
  });

  it("backfills a thumb-less duplicate from the same-title result with a poster (AnimXin schedule links, 2026-12-08)", () => {
    const html =
      '<div class="listSchh"><a href="https://animxin.asia/anime/shrounding-the-heavens/">Shrouding the Heavens</a></div>' +
      '<div class="result-card"><a href="https://animxin.asia/shrounding-the-heavens/"><img src="https://animxin.asia/wp-content/uploads/2023/05/Shrouding-the-Heavens-Arc.jpg" alt="">Shrouding the Heavens</a></div>';
    const results = parseCatalogLinks(html, "https://animxin.asia/?s=shrouding", "animxin", "shrouding");
    assert.equal(results.length, 2);
    assert.equal(
      results[0].thumbnail,
      "https://animxin.asia/wp-content/uploads/2023/05/Shrouding-the-Heavens-Arc.jpg"
    );
    assert.equal(
      results[1].thumbnail,
      "https://animxin.asia/wp-content/uploads/2023/05/Shrouding-the-Heavens-Arc.jpg"
    );
  });



  it("reads the WIT WordPress poster anchor: title attr + background-image (2026-12-08)", () => {
    const html =
      '<div class="anime-card"><a href="https://witanime.onl/anime/shiguang-dailiren-iii/" class="image" style="background-image:url(\'https://witanime.onl/wp-content/uploads/2026/08/shiguang-dailiren-iii-2-215x300.webp\');" title="Shiguang Dailiren III"></a>' +
      '<div class="info"><a href="https://witanime.onl/anime/shiguang-dailiren-iii/"><h3>Shiguang Dailiren III</h3></a></div></div>';
    const results = parseCatalogLinks(html, "https://witanime.onl/", "witanime", "");
    assert.equal(results.length, 1);
    assert.equal(results[0].title, "Shiguang Dailiren III");
    assert.equal(results[0].thumbnail, "https://witanime.onl/wp-content/uploads/2026/08/shiguang-dailiren-iii-2-215x300.webp");
  });

  it("keeps a WIT poster whose badge cleans to empty via the title anchor (Dreamland, 2026-12-08)", () => {
    const html =
      '<div class="one-poster"><div class="wrap-poster">' +
      '<a href="https://witanime.onl/anime/dreamland/">' +
      '<img width="200" height="283" src="https://witanime.onl/wp-content/uploads/lZ88hdOO2J7EX40fctU1leGgZFu-200x283.jpg" alt="Dreamland" />' +
      '<span class="poster-type type-ona">ONA</span></a>' +
      '<h2><a href="https://witanime.onl/anime/dreamland/">أونا Dreamland مترجمة</a></h2>' +
      "</div></div>";
    const results = parseCatalogLinks(html, "https://witanime.onl/anime/", "witanime", "");
    assert.equal(results.length, 1);
    assert.equal(results[0].title, "أونا Dreamland مترجمة");
    assert.equal(results[0].thumbnail, "https://witanime.onl/wp-content/uploads/lZ88hdOO2J7EX40fctU1leGgZFu-200x283.jpg");
  });

  it("does not take a verb-phrase title attribute as a series title", () => {
    const html = '<a href="https://witanime.onl/anime/touch/" class="image" style="background-image:url(\'https://witanime.onl/wp-content/uploads/touch.webp\');" title="عرض المسلسل"></a>';
    const results = parseCatalogLinks(html, "https://witanime.onl/", "witanime", "");
    assert.equal(results.length, 0);
  });

  it("accepts the currently indexed WIT mirror after a redirect", async () => {
    const result = await searchProviderCatalog("witanime", "Digimon", async (url) => {
      if (url.includes("anime4up.moe")) return new Response("blocked", { status: 403 });
      return {
        ok: true,
        status: 200,
        url: "https://witanime.onl/?s=Digimon",
        text: async () => '<a href="/anime/digimon/">Digimon</a>',
      };
    });
    assert.equal(result.results.length, 1);
    assert.equal(result.results[0].url, "https://witanime.onl/anime/digimon/");
  });
  it("rejects unknown providers and short searches", async () => {
    await assert.rejects(() => searchProviderCatalog("unknown", "test"), /غير معروف/);
    await assert.rejects(() => searchProviderCatalog("animxin", "a"), /حرفين/);
  });

  it("tries another mirror when the first returns an error", async () => {
    const calls = [];
    const result = await searchProviderCatalog("animxin", "Renegade", async (url) => {
      calls.push(url);
      if (url.includes("animxin.asia")) return new Response("blocked", { status: 403 });
      return new Response('<a href="/renegade-immortal/">Renegade Immortal</a>', {
        status: 200,
        headers: { "Content-Type": "text/html" },
      });
    });
    assert.equal(calls.length, 2);
    assert.equal(result.results.length, 1);
    assert.equal(result.searchedMirror, "https://animexin.dev");
  });

  it("Batch 5: a search page that loads but matches nothing is empty results, not a source error (P4)", async () => {
    const result = await searchProviderCatalog("animxin", "one piece", async () => {
      return new Response("<html><head><title>Search — AnimXin</title></head><body><p>لا توجد نتائج</p></body></html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      });
    });
    assert.deepEqual(result.results, []);
    assert.deepEqual(result.errors, []);
    assert.equal(result.noResults, true);
  });

  it("Batch 5: a search that fails on every mirror still reports errors (P4)", async () => {
    const result = await searchProviderCatalog("animxin", "one piece", async () => {
      return new Response("blocked", { status: 403 });
    });
    assert.deepEqual(result.results, []);
    assert.ok(result.errors.length > 0);
    assert.equal(result.noResults, undefined);
  });

  it("loads an allowlisted series page and discovers episode URLs", async () => {
    const html = '<title>Renegade Immortal - AnimXin</title>' +
      '<meta property="og:image" content="https://animxin.asia/poster.jpg">' +
      '<a href="/renegade-immortal-episode-169/">Renegade Immortal Episode 169</a>';
    const series = await fetchProviderSeries("animxin", "https://animxin.asia/anime/renegade-immortal/", async () =>
      new Response(html, { status: 200, headers: { "Content-Type": "text/html" } })
    );
    assert.equal(series.episodeCount, 1);
    assert.equal(series.episodes[0].kind, "episode");
    await assert.rejects(
      () => fetchProviderSeries("animxin", "https://evil.example/anime/test"),
      /لا ينتمي/
    );
  });
  it("retries a WIT series page on the original mirror after a 403", async () => {
    const calls = [];
    const series = await fetchProviderSeries(
      "witanime",
      "https://witanime.onl/anime/example/",
      async (url) => {
        calls.push(url);
        if (url.includes("witanime.onl")) return new Response("blocked", { status: 403 });
        if (url.includes("witanime.site")) {
          return new Response('<title>Example</title><a href="/episode/example-episode-1/">Example Episode 1</a>', { status: 200 });
        }
        return new Response("not found", { status: 404 });
      }
    );
    assert.deepEqual(calls, [
      "https://witanime.onl/anime/example/",
      "https://witanime.site/anime/example/",
    ]);
    assert.equal(series.sourceUrl, "https://witanime.site/anime/example/");
    assert.equal(series.episodeCount, 1);
  });

  it("normalizeProviderSeriesUrl lowercases only the first path segment", () => {
    assert.equal(
      normalizeProviderSeriesUrl("https://witanime.onl/Anime/one-piece/"),
      "https://witanime.onl/anime/one-piece/"
    );
    assert.equal(
      normalizeProviderSeriesUrl("https://witanime.onl/Series/Dragon-Ball-Z/"),
      "https://witanime.onl/series/Dragon-Ball-Z/"
    );
    assert.equal(
      normalizeProviderSeriesUrl("https://witanime.onl/anime/One-Piece-Gfjgfh/"),
      "https://witanime.onl/anime/One-Piece-Gfjgfh/"
    );
    assert.equal(normalizeProviderSeriesUrl("not a url"), "not a url");
    assert.equal(normalizeProviderSeriesUrl(""), "");
  });

  it("fetchProviderSeries returns the first usable page when every mirror is episode-free", async () => {
    // كل المرايا بلا حلقات: لا يُرمى خطأ — يُرجع المسلسل بلا حلقات
    // كما قبل، فيرد الاستيراد 422 وتعمل التوصيات من روابط الصفحة.
    const series = await fetchProviderSeries(
      "animxin",
      "https://animxin.asia/anime/empty-series/",
      async () => new Response("<title>Empty Series</title><p>no episodes here</p>", { status: 200 })
    );
    assert.equal(series.episodeCount, 0);
    assert.equal(series.title, "Empty Series");
  });

  it("extractSeriesEpisodes drops the WIT /episode/ archive root masquerading as an episode (2026-12-13)", () => {
    const html =
      '<a href="https://witanime.onl/episode/bai-ri-cheng-wang-episode-1/">الحلقة 1</a>' +
      '<a href="https://witanime.onl/episode/bai-ri-cheng-wang-episode-2/">الحلقة 2</a>' +
      '<a href="https://witanime.onl/episode/">قائمة الحلقات</a>';
    const episodes = extractSeriesEpisodes(html, "https://witanime.onl/anime/bai-ri-cheng-wang/", "witanime");
    assert.deepEqual(episodes.map((e) => e.episodeNumber), [1, 2]);
    const cleaned = sanitizeStoredEpisodes([
      { videoId: "DM_" + "a".repeat(24), title: "الحلقة 1", sourceUrl: "https://witanime.onl/episode/x-episode-1/", episodeNumber: 1 },
      { videoId: "DM_" + "b".repeat(24), title: "قائمة الحلقات", sourceUrl: "https://witanime.onl/episode/", episodeNumber: null },
    ]);
    assert.equal(cleaned.length, 1, "stored archive-root entry is dropped on sanitize");
  });

  it("fetchProviderSeries retries once more when every mirror answers episode-free (throttle burst)", async () => {
    let calls = 0;
    const goodPage =
      '<title>Black Clover 2nd Season</title>' +
      '<a href="/episode/black-clover-2nd-season-episode-1/">الحلقة 1</a>' +
      '<a href="/episode/black-clover-2nd-season-episode-2/">الحلقة 2</a>';
    const series = await fetchProviderSeries(
      "witanime",
      "https://witanime.onl/anime/black-clover-2nd-season/",
      async () => {
        calls++;
        // كل المرايا ترد صفحة خنق بلا حلقات، ثم تنجح المحاولة الأخيرة.
        if (calls <= 2) return new Response("<title>Just a moment</title>", { status: 200 });
        return new Response(goodPage, { status: 200 });
      }
    );
    assert.equal(series.episodeCount, 2);
    assert.ok(calls >= 3);
  });

  it("deriveSeriesUrlFromEpisode builds the series page URL per provider", () => {
    assert.equal(
      deriveSeriesUrlFromEpisode("witanime", "https://witanime.onl/episode/touch-episode-69/"),
      "https://witanime.onl/anime/touch/"
    );
    assert.equal(
      deriveSeriesUrlFromEpisode("animxin", "https://animxin.asia/dragon-ball-z-episode-12/"),
      "https://animxin.asia/anime/dragon-ball-z/"
    );
    assert.equal(
      deriveSeriesUrlFromEpisode("animxin", "https://animxin.asia/renegade-immortal-episode-170-indonesia-english-sub/"),
      "https://animxin.asia/anime/renegade-immortal/"
    );
    assert.equal(deriveSeriesUrlFromEpisode("witanime", "https://witanime.onl/anime/black-clover-2nd-season/"), "");
  });

  it("fetchProviderSeries normalizes a capital /Anime/ path and skips an empty 200 landing page", async () => {
    const calls = [];
    const goodPage =
      '<a href="/episode/%d8%a7%d9%86%d9%85%d9%8a-one-piece-%d8%a7%d9%84%d8%ad%d9%84%d9%82%d8%a9-1-%d9%85%d8%aa%d8%b1%d8%ac%d9%85%d8%a9/" class="anime-first-ep">مشاهدة وتحميل الآن</a>' +
      '<a href="/episode/x-one-piece-%d8%a7%d9%84%d8%ad%d9%84%d9%82%d8%a9-2/">الحلقة 2</a>';
    const series = await fetchProviderSeries(
      "witanime",
      "https://witanime.onl/Anime/one-piece/",
      async (url) => {
        calls.push(url);
        // المرآة الأولى ترد 200 بصفحة هبوط بلا حلقات — كانت تُقبل
        // كصفحة مسلسل فارغة فتظهر "تعذر قراءة حلقات المسلسل".
        if (url.startsWith("https://witanime.onl/")) {
          return new Response('<title>Anime4Up</title><p>ابحث عن الأنمي</p>', { status: 200 });
        }
        return new Response(goodPage, { status: 200 });
      }
    );
    assert.equal(calls[0], "https://witanime.onl/anime/one-piece/");
    assert.ok(calls.length >= 2);
    assert.equal(series.episodeCount, 2);
  });

  it("fetchProviderSeries retries the requested origin once after a transient failure", async () => {
    const calls = [];
    const series = await fetchProviderSeries(
      "animxin",
      "https://animxin.asia/anime/renegade-immortal/",
      async (url) => {
        calls.push(url);
        if (calls.length === 1) throw new TypeError("fetch failed");
        return new Response(
          '<title>Renegade Immortal</title><a href="/renegade-immortal-episode-169/">Renegade Immortal Episode 169</a>',
          { status: 200 }
        );
      }
    );
    // أول مكالمتين لنفس الرابط (إعادة بعد فشل عابر)؛ مكالمة ثالثة
    // متوقعة هنا: AnimXin يدمج الصيغة البديلة للمسار (/anime/<slug>/
    // مقابل /<slug>/) بعد الصفحة الأولى.
    assert.ok(calls.length >= 2);
    assert.equal(calls[0], calls[1]);
    assert.equal(series.episodeCount, 1);
  });

  it("dedupeCatalogItems merges the same URL under a live title and a slug-derived title", () => {
    const merged = dedupeCatalogItems([
      { providerId: "witanime", title: "Naruto Shippuuden Sgtfr", url: "https://witanime.onl/anime/naruto-shippuuden/", thumbnail: "", kind: "series" },
      { providerId: "witanime", title: "Naruto: Shippuuden", url: "https://witanime.onl/anime/naruto-shippuuden/", thumbnail: "https://witanime.onl/p.jpg", kind: "series" },
      { providerId: "witanime", title: "One Piece Gfjgfh", url: "https://witanime.onl/anime/one-piece/", thumbnail: "", kind: "series" },
      { providerId: "witanime", title: "One Piece", url: "https://witanime.onl/anime/one-piece/", thumbnail: "", kind: "series" },
    ]);
    assert.equal(merged.length, 2);
    assert.equal(merged[0].title, "Naruto: Shippuuden");
    assert.equal(merged[1].title, "One Piece");
  });

  it("discovers recent episode links from a provider homepage", async () => {
    const latest = await fetchProviderLatest("animxin", async () =>
      new Response(
        '<a href="/renegade-immortal-episode-169/">Renegade Immortal Episode 169</a>' +
        '<a href="/anime/renegade-immortal/">Renegade Immortal</a>',
        { status: 200 }
      )
    );
    assert.equal(latest.episodes.length, 1);
    assert.equal(latest.episodes[0].kind, "episode");
    assert.equal(latest.providerId, "animxin");
  });
  it("accepts only Dailymotion player embeds from an allowlisted episode page", async () => {
    const embed = '<iframe src="https://geo.dailymotion.com/player/xhojl.html?video=k3bfVnc1ZofnF7Nb81E"></iframe>';
    const player = await fetchProviderEpisode("animxin", "https://animxin.asia/100-years-episode-398/", async () =>
      new Response(embed, { status: 200 })
    );
    assert.equal(player.playerType, "dailymotion");
    assert.equal(player.playerId, "xhojl");
    assert.equal(player.dailymotionVideoId, "k3bfVnc1ZofnF7Nb81E");
    await assert.rejects(
      () => fetchProviderEpisode("animxin", "https://evil.example/episode/1"),
      /لا ينتمي/
    );
  });
  it("does not stop at the 30-result search limit when importing a series", async () => {
    const links = Array.from({ length: 45 }, (_, index) =>
      '<a href="/series-episode-' + (index + 1) + '/">Series Episode ' + (index + 1) + '</a>'
    ).join("");
    const series = await fetchProviderSeries("animxin", "https://animxin.asia/anime/anime/", async () =>
      new Response('<title>Series</title>' + links, { status: 200 })
    );
    assert.equal(series.episodeCount, 45);
  });
  it("recognizes Videa iframe embeds and extracts the 16-character video id", async () => {
    const html = '<iframe src="//videa.hu/player?v=AbCdEf1234567890"></iframe>';
    const player = await fetchProviderEpisode("witanime", "https://witanime.onl/episode/example-1/", async () =>
      new Response(html, { status: 200 })
    );
    assert.equal(player.playerType, "videa");
    assert.equal(player.videaVideoId, "AbCdEf1234567890");
    assert.equal(player.embedUrl, "https://videa.hu/player?v=AbCdEf1234567890");
  });

  it("collects multiple supported players from one episode page", async () => {
    const html =
      '<iframe src="https://geo.dailymotion.com/player/xhojl.html?video=k3bfVnc1ZofnF7Nb81E"></iframe>' +
      '<iframe src="//videa.hu/player?v=AbCdEf1234567890"></iframe>' +
      '<iframe src="https://unsupported.example/embed/123"></iframe>';
    const result = await fetchProviderEpisode("animxin", "https://animxin.asia/episode-1/", async () =>
      new Response(html, { status: 200 })
    );
    assert.equal(result.players.length, 2);
    assert.deepEqual(result.players.map((player) => player.playerType), ["videa", "dailymotion"]);
    assert.equal(result.playerType, "videa");
  });

  it("retries the same episode path on configured WIT mirrors after a 403", async () => {
    const calls = [];
    const player = await fetchProviderEpisode(
      "witanime",
      "https://witanime.onl/episode/example-1/",
      async (url) => {
        calls.push(url);
        if (url.includes("videa.hu")) return new Response("<html>player</html>", { status: 200 });
        if (url.includes("witanime.onl")) return new Response("blocked", { status: 403 });
        if (url.includes("witanime.site")) {
          return new Response(
            '<iframe src="https://videa.hu/player?v=AbCdEf1234567890"></iframe>',
            { status: 200 }
          );
        }
        return new Response("not found", { status: 404 });
      }
    );
    assert.deepEqual(calls, [
      "https://witanime.onl/episode/example-1/",
      "https://witanime.site/episode/example-1/",
      "https://videa.hu/player?v=AbCdEf1234567890",
    ]);
    assert.equal(player.playerType, "videa");
    assert.equal(player.episodeUrl, "https://witanime.site/episode/example-1/");
    assert.equal(player.players.length, 1);
  });

  it("accepts WIT/AnimXin mirror hosts and www variants, rejects removed and foreign hosts", () => {
    const wit = PROVIDERS.find((provider) => provider.id === "witanime");
    assert.equal(isAllowedProviderHost(wit, "witanime.site"), true);
    assert.equal(isAllowedProviderHost(wit, "witanime.onl"), true);
    assert.equal(isAllowedProviderHost(wit, "www.witanime.onl"), true);
    assert.equal(isAllowedProviderHost(wit, "witanime.net"), false);
    assert.equal(isAllowedProviderHost(wit, "animee4up.com"), false);
    assert.equal(isAllowedProviderHost(wit, "shahiid-anime.net"), false);
    assert.equal(isAllowedProviderHost(wit, "evil.example"), false);
    assert.equal(isAllowedProviderHost(null, "witanime.onl"), false);
  });

  it("drops a deleted Dailymotion video (oEmbed 404) but keeps players on network error", async () => {
    const players = [
      { playerType: "dailymotion", playerId: "xhojl", dailymotionVideoId: "dead12345", embedUrl: "https://geo.dailymotion.com/player/xhojl.html?video=dead12345", label: "Dailymotion" },
      { playerType: "dailymotion", playerId: "xhojl", dailymotionVideoId: "live45678", embedUrl: "https://geo.dailymotion.com/player/xhojl.html?video=live45678", label: "Dailymotion" },
      { playerType: "dailymotion", playerId: "xhojl", dailymotionVideoId: "flaky99999", embedUrl: "https://geo.dailymotion.com/player/xhojl.html?video=flaky99999", label: "Dailymotion" },
      { playerType: "videa", videaVideoId: "AbCdEf1234567890", embedUrl: "https://videa.hu/player?v=AbCdEf1234567890", label: "Videa" },
    ];
    const validated = await validatePlayers(players, async (url) => {
      if (String(url).includes("dead12345")) return new Response("gone", { status: 404 });
      if (String(url).includes("flaky99999")) throw new Error("boom");
      return new Response("{}", { status: 200 });
    });
    assert.equal(validated.length, 3);
    assert.ok(validated.some((player) => player.dailymotionVideoId === "live45678" && player.verified === true));
    assert.ok(validated.some((player) => player.playerType === "videa" && player.verified === true), "Videa probe 200 verifies (fake id 404s live)");
    assert.ok(validated.some((player) => player.dailymotionVideoId === "flaky99999" && player.verified === false));
  });

  it("ranks a Dailymotion player with an Arabic subtitle track first", async () => {
    const players = [
      { playerType: "dailymotion", playerId: "xhojl", dailymotionVideoId: "engonly1", embedUrl: "https://geo.dailymotion.com/player/xhojl.html?video=engonly1", label: "Dailymotion" },
      { playerType: "dailymotion", playerId: "xhojl", dailymotionVideoId: "multi2222", embedUrl: "https://geo.dailymotion.com/player/xhojl.html?video=multi2222", label: "Dailymotion" },
    ];
    const validated = await validatePlayers(players, async (url) => {
      if (String(url).includes("player/metadata/video/multi2222")) {
        return new Response(JSON.stringify({ subtitles: { data: { en: {}, ar: {} } } }), { status: 200 });
      }
      if (String(url).includes("player/metadata/video/engonly1")) {
        return new Response(JSON.stringify({ subtitles: { data: { en: {} } } }), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    });
    assert.equal(validated.length, 2);
    assert.equal(validated[0].dailymotionVideoId, "multi2222");
    assert.equal(validated[0].hasArabicTrack, true);
    assert.deepEqual(validated[0].subtitleLanguages, ["en", "ar"]);
    assert.equal(validated[1].hasArabicTrack, false);
  });

  it("keeps a player when the subtitle-language check fails", async () => {
    const players = [
      { playerType: "dailymotion", playerId: "xhojl", dailymotionVideoId: "noinfo123", embedUrl: "https://geo.dailymotion.com/player/xhojl.html?video=noinfo123", label: "Dailymotion" },
    ];
    const validated = await validatePlayers(players, async (url) => {
      if (String(url).includes("api.dailymotion.com")) throw new Error("blocked");
      return new Response("{}", { status: 200 });
    });
    assert.equal(validated.length, 1);
    assert.equal(validated[0].hasArabicTrack, false);
    assert.deepEqual(validated[0].subtitleLanguages, []);
  });

  it("shows the same Dailymotion video once even when two playerIds embed it", async () => {
    const html =
      '<iframe src="https://geo.dailymotion.com/player/xhojl.html?video=k3bfVnc1ZofnF7Nb81E"></iframe>' +
      '<iframe src="https://geo.dailymotion.com/player/x7abc.html?video=k3bfVnc1ZofnF7Nb81E"></iframe>';
    const result = await fetchProviderEpisode("animxin", "https://animxin.asia/episode-1/", async (url) => {
      if (String(url).includes("dailymotion.com/services/oembed")) return new Response("{}", { status: 200 });
      return new Response(html, { status: 200 });
    });
    assert.equal(result.players.length, 1);
    assert.equal(result.players[0].dailymotionVideoId, "k3bfVnc1ZofnF7Nb81E");
  });
});

describe("parser cleanup: template/CSS garbage and fragment links", () => {
  it("drops anchors hidden inside script/style/template blocks", () => {
    const html =
      '<script type="application/json">{"x":"<a href=\\"/fake-episode/\\">Fake Episode 1</a>"}</script>' +
      '<style>a{color:red} <a href="/css-episode/">CSS Episode 2</a></style>' +
      '<template><a href="/tpl-episode/">Template Episode 3</a></template>' +
      '<a href="/real-episode-4/">Real Episode 4</a>';
    const results = parseCatalogLinks(html, "https://animxin.asia/anime/", "animxin", "");
    assert.equal(results.length, 1);
    assert.equal(results[0].url, "https://animxin.asia/real-episode-4/");
  });

  it("drops mustache-template titles, CSS-looking titles and #-only hrefs", () => {
    const html =
      '<a href="https://animxin.asia/%22#/%22">{{series_name}} {{episode_label}} {{episode_number}} {{time}} img:is([sizes=auto i]</a>' +
      '<a href="#">First Episode Episode 1</a>' +
      '<a href="/shrouding-the-heavens-episode-192/">New Episode Episode 192</a>';
    const results = parseCatalogLinks(html, "https://animxin.asia/shrouding-the-heavens/", "animxin", "");
    assert.equal(results.length, 1);
    assert.equal(results[0].kind, "episode");
    assert.match(results[0].title, /Episode 192/);
  });

  it("parses the real episode number from titles and URLs", () => {
    assert.equal(parseEpisodeNumber("Shrouding the Heavens Episode 192", ""), 192);
    assert.equal(parseEpisodeNumber("191 Shrouding the Heavens Episode 191 Subtitle Sub November 24, 2026", ""), 191);
    assert.equal(parseEpisodeNumber("First Episode Episode 1", ""), 1);
    assert.equal(parseEpisodeNumber("الحلقة 12", ""), 12);
    // Conan عند Anime4Up: «الحلقة الخاصة 1202» — الرقم لازم يطلع
    // وإلا بدائل المصادر الأخرى ما بتتجابش أصلاً.
    assert.equal(parseEpisodeNumber("الحلقة الخاصة 1202", ""), 1202);
    assert.equal(parseEpisodeNumber("Renegade Immortal", "https://animxin.asia/renegade-immortal-episode-169/"), 169);
    assert.equal(parseEpisodeNumber("Renegade Immortal", "https://animxin.asia/anime/renegade-immortal/"), null);
  });

  it("orders series episodes chronologically with real numbers", async () => {
    const html = '<title>Series - AnimXin</title>' +
      '<a href="/series-episode-192/">Series Episode 192</a>' +
      '<a href="/series-episode-191/">Series Episode 191</a>' +
      '<a href="/series-episode-1/">First Episode Episode 1</a>';
    const series = await fetchProviderSeries("animxin", "https://animxin.asia/anime/anime/", async () =>
      new Response(html, { status: 200 })
    );
    assert.deepEqual(series.episodes.map((ep) => ep.episodeNumber), [1, 191, 192]);
    assert.deepEqual(series.episodes.map((ep) => ep.position), [0, 1, 2]);
  });

  it("sanitizes stored episode lists: drops old garbage, keeps minimal entries, sorts by real number", () => {
    const stored = [
      { videoId: "DM_garbage", title: '{{series_name}} {{episode_label}} {{episode_number}} {{time}} img:is([sizes=auto i]', sourceUrl: 'https://animxin.asia/"#/"', position: 0 },
      { videoId: "DM_firstep", title: "First Episode Episode 1", sourceUrl: "https://animxin.asia/anime/shrounding-the-heavens/#", position: 1 },
      { videoId: "DM_ep192", title: "New Episode Episode 192", sourceUrl: "https://animxin.asia/series-episode-192/", position: 1 },
      { videoId: "DM_ep1", title: "First Episode Episode 1", sourceUrl: "https://animxin.asia/series-episode-1/", position: 2 },
      { videoId: "DM_minimal", title: "Episode one" },
    ];
    const cleaned = sanitizeStoredEpisodes(stored);
    assert.equal(cleaned.length, 3);
    assert.deepEqual(cleaned.map((ep) => ep.videoId), ["DM_ep1", "DM_ep192", "DM_minimal"]);
    assert.equal(cleaned[0].episodeNumber, 1);
    assert.equal(cleaned[1].episodeNumber, 192);
    assert.equal(cleaned[0].position, 0);
  });
});

describe("library browse and series derivation", () => {
  it("captures the poster image inside a card anchor", () => {
    const html =
      '<a href="/renegade-immortal-episode-170-indonesia-english-sub/"><img src="https://animexin.dev/poster-ri.jpg">Renegade Immortal Episode 170</a>' +
      '<a href="/anime/martial-master/">Martial Master</a>';
    const results = parseCatalogLinks(html, "https://animxin.asia/", "animxin", "");
    assert.equal(results.length, 2);
    assert.equal(results[0].thumbnail, "https://animexin.dev/poster-ri.jpg");
    assert.equal(results[1].thumbnail, "");
  });

  it("accepts episode links on another mirror of the same provider", () => {
    const html =
      '<a href="https://witanime.onl/episode/%D8%A7%D9%86%D9%85%D9%8A-one-piece-%D8%A7%D9%84%D8%AD%D9%84%D9%82%D8%A9-1180-%D9%85%D8%AA%D8%B1%D8%AC%D9%85%D8%A9/">One Piece الحلقة 1180</a>' +
      '<a href="https://evil.example/episode/1/">Evil Episode 1</a>';
    const results = parseCatalogLinks(html, "https://witanime.onl/", "witanime", "");
    assert.equal(results.length, 1);
    assert.equal(results[0].kind, "episode");
    assert.equal(results[0].url, "https://witanime.onl/episode/%D8%A7%D9%86%D9%85%D9%8A-one-piece-%D8%A7%D9%84%D8%AD%D9%84%D9%82%D8%A9-1180-%D9%85%D8%AA%D8%B1%D8%AC%D9%85%D8%A9/");
  });

  it("searches WIT with the per-mirror template: /?s= on witanime.onl, /search?q= on witanime.site", async () => {
    const calls = [];
    const result = await searchProviderCatalog("witanime", "Naruto", async (url) => {
      calls.push(url);
      if (!url.includes("witanime.site/search?q=Naruto")) return new Response("blocked", { status: 403 });
      return new Response('<a href="/anime/naruto">Naruto</a>', { status: 200 });
    });
    assert.equal(calls[0], "https://witanime.onl/?s=Naruto");
    assert.equal(calls[1], "https://witanime.site/search?q=Naruto");
    assert.equal(result.results.length, 1);
    assert.equal(result.results[0].url, "https://witanime.site/anime/naruto");
  });

  it("searches WIT on the witanime.onl WordPress mirror and returns its results", async () => {
    const result = await searchProviderCatalog("witanime", "Naruto", async (url) => {
      if (url.includes("witanime.onl")) {
        return new Response('<a href="https://witanime.onl/anime/naruto-shippuuden/">Naruto Shippuden</a>', { status: 200 });
      }
      return new Response("blocked", { status: 403 });
    });
    assert.equal(result.results.length, 1);
    assert.equal(result.results[0].url, "https://witanime.onl/anime/naruto-shippuuden/");
    assert.equal(result.searchedMirror, "https://witanime.onl");
  });

  it("browses a provider list page and attaches episode-card posters by slug", async () => {
    const browse = await fetchProviderBrowse("animxin", async (url) => {
      if (url.includes("/anime/")) {
        return new Response(
          '<a href="/anime/martial-master/">Martial Master</a>' +
          '<a href="/renegade-immortal/">Renegade Immortal</a>' +
          '<a href="/genres/action/">Action</a>',
          { status: 200 }
        );
      }
      return new Response(
        '<a href="https://animexin.dev/renegade-immortal-episode-170-indonesia-english-sub/"><img src="https://animexin.dev/poster-ri.jpg">Renegade Immortal Episode 170</a>',
        { status: 200 }
      );
    });
    assert.equal(browse.providerId, "animxin");
    assert.equal(browse.series.length, 2);
    const renegade = browse.series.find((item) => item.title === "Renegade Immortal");
    assert.ok(renegade);
    assert.equal(renegade.thumbnail, "https://animexin.dev/poster-ri.jpg");
    const martial = browse.series.find((item) => item.title === "Martial Master");
    assert.ok(martial);
    assert.equal(martial.thumbnail, "");
    assert.equal(browse.error, null);
  });

  it("derives series URLs from episode URLs per provider", () => {
    assert.deepEqual(
      deriveSeriesUrlCandidates("animxin", "https://animexin.dev/renegade-immortal-episode-170-indonesia-english-sub/"),
      ["https://animexin.dev/renegade-immortal/", "https://animexin.dev/anime/renegade-immortal/"]
    );
    assert.deepEqual(
      deriveSeriesUrlCandidates("witanime", "https://witanime.site/watch/naruto/220"),
      ["https://witanime.site/anime/naruto"]
    );
    assert.deepEqual(
      deriveSeriesUrlCandidates("witanime", "https://witanime.onl/episode/%D8%A7%D9%86%D9%85%D9%8A-psyren-%D8%A7%D9%84%D8%AD%D9%84%D9%82%D8%A9-7-%D9%85%D8%AA%D8%B1%D8%AC%D9%85%D8%A9/"),
      ["https://witanime.onl/anime/psyren"]
    );
    assert.deepEqual(deriveSeriesUrlCandidates("animxin", "https://animexin.dev/anime/"), []);
  });

  it("tries derived series URLs in order until one yields episodes", async () => {
    const series = await fetchProviderSeriesFromCandidates(
      "animxin",
      ["https://animexin.dev/martial-master/", "https://animexin.dev/anime/martial-master/"],
      async (url) => {
        if (url.includes("/anime/martial-master/")) {
          return new Response('<title>Martial Master</title><a href="/martial-master-episode-715/">Martial Master Episode 715</a>', { status: 200 });
        }
        return new Response("gone", { status: 404 });
      }
    );
    assert.equal(series.sourceUrl, "https://animexin.dev/anime/martial-master/");
    assert.equal(series.episodeCount, 1);
    await assert.rejects(
      () => fetchProviderSeriesFromCandidates("animxin", [], async () => new Response("", { status: 200 })),
      /لا يوجد رابط/
    );
  });

  it("keeps only real series links in browse listings", () => {
    const series = { providerId: "animxin", title: "Renegade Immortal", url: "https://animexin.dev/renegade-immortal/", kind: "series" };
    assert.equal(isBrowseSeriesLink("animxin", series), true);
    assert.equal(isBrowseSeriesLink("animxin", { ...series, url: "https://animexin.dev/anime/martial-master/" }), true);
    assert.equal(isBrowseSeriesLink("animxin", { ...series, url: "https://animexin.dev/genres/action/" }), false);
    assert.equal(isBrowseSeriesLink("animxin", { ...series, url: "https://animexin.dev/anime/?status=&type=Movie" }), false);
    assert.equal(isBrowseSeriesLink("animxin", { ...series, url: "https://animexin.dev/blog/" }), false);
    assert.equal(isBrowseSeriesLink("witanime", { ...series, url: "https://witanime.onl/anime/psyren/" }), true);
    assert.equal(isBrowseSeriesLink("witanime", { ...series, url: "https://witanime.onl/anime-type/tv2/" }), false);
    assert.equal(isBrowseSeriesLink("witanime", { ...series, url: "https://witanime.site/anime/naruto" }), true);
    assert.equal(isBrowseSeriesLink("animxin", { ...series, kind: "episode", url: "https://animexin.dev/renegade-immortal-episode-170/" }), false);
  });

  it("extracts series slugs from series and episode URLs", () => {
    assert.equal(seriesSlugFromUrl("animxin", "https://animexin.dev/anime/martial-master/"), "martial-master");
    assert.equal(seriesSlugFromUrl("animxin", "https://animexin.dev/renegade-immortal/"), "renegade-immortal");
    assert.equal(seriesSlugFromUrl("witanime", "https://witanime.site/anime/naruto"), "naruto");
    assert.equal(seriesSlugFromEpisodeUrl("animxin", "https://animexin.dev/renegade-immortal-episode-170-indonesia-english-sub/"), "renegade-immortal");
    assert.equal(seriesSlugFromEpisodeUrl("witanime", "https://witanime.site/watch/naruto/220"), "naruto");
    assert.equal(seriesSlugFromEpisodeUrl("witanime", "https://witanime.onl/episode/%D8%A7%D9%86%D9%85%D9%8A-psyren-%D8%A7%D9%84%D8%AD%D9%84%D9%82%D8%A9-7-%D9%85%D8%AA%D8%B1%D8%AC%D9%85%D8%A9/"), "psyren");
  });

  it("normalizes the provider Shrounding typo slug to the correct Shrouding slug (2026-12-08)", () => {
    assert.equal(seriesSlugFromUrl("animxin", "https://animxin.asia/anime/shrounding-the-heavens/"), "shrouding-the-heavens");
    assert.equal(seriesSlugFromUrl("animxin", "https://animxin.asia/shrounding-the-heavens/"), "shrouding-the-heavens");
    assert.equal(seriesSlugFromUrl("animxin", "https://animxin.asia/anime/shrouding-the-heavens/"), "shrouding-the-heavens");
  });

  it("derives the alternate AnimXin path form for a series page (2026-12-08)", () => {
    assert.equal(alternateSeriesPathForm("https://animxin.asia/anime/martial-master/"), "https://animxin.asia/martial-master/");
    assert.equal(alternateSeriesPathForm("https://animxin.asia/martial-master/"), "https://animxin.asia/anime/martial-master/");
    assert.equal(alternateSeriesPathForm("https://animxin.asia/anime/martial-master"), "https://animxin.asia/martial-master/");
    assert.equal(alternateSeriesPathForm("https://animexin.dev/anime/renegade-immortal/"), "https://animexin.dev/renegade-immortal/");
    assert.equal(alternateSeriesPathForm("https://animxin.asia/"), "");
    assert.equal(alternateSeriesPathForm("not-a-url"), "");
  });

  it("merges episodes from both AnimXin path forms so a lagging form cannot hide the newest episode (2026-12-08)", async () => {
    const animeForm =
      '<title>Martial Master</title>' +
      '<a href="/martial-master-episode-714-indonesia-english-sub/">Martial Master Episode 714</a>';
    const bareForm =
      '<title>Martial Master</title>' +
      '<a href="/martial-master-episode-714-indonesia-english-sub/">Martial Master Episode 714</a>' +
      '<a href="/martial-master-episode-715-indonesia-english-sub/">Martial Master Episode 715</a>';
    const series = await fetchProviderSeries("animxin", "https://animxin.asia/anime/martial-master/", async (url) => {
      if (url === "https://animxin.asia/martial-master/") return new Response(bareForm, { status: 200 });
      return new Response(animeForm, { status: 200 });
    });
    assert.equal(series.episodeCount, 2);
    assert.equal(series.episodes[1].episodeNumber, 715);
    assert.equal(series.sourceUrl, "https://animxin.asia/anime/martial-master/");
  });

  it("excludes the Text Mode tool page from browse listings (2026-12-08)", () => {
    const tool = { providerId: "animxin", title: "Text Mode", url: "https://animxin.asia/anime/list-mode/", kind: "series" };
    assert.equal(isBrowseSeriesLink("animxin", tool), false);
    assert.equal(isBrowseSeriesLink("animxin", { ...tool, url: "https://animxin.asia/anime/text-mode/" }), false);
    assert.equal(
      isBrowseSeriesLink("animxin", { ...tool, title: "Martial Master", url: "https://animxin.asia/anime/martial-master/" }),
      true
    );
  });

  it("prefers the English synopsis section when the page starts with Indonesian (2026-12-08)", () => {
    const html =
      '<div class="entry-content">Indonesia Wang Lin adalah anak yang cerdas. Dia berjuang keras. ' +
      "English Wang Lin was a very intelligent child and had loving parents. He struggled to become an Immortal. " +
      "Indonesia Lanjutan yang tidak dibutuhkan.</div>";
    const synopsis = extractProviderSynopsis(html);
    assert.ok(synopsis.startsWith("Wang Lin was a very intelligent child"), "synopsis must start with the English section, got: " + synopsis);
    assert.ok(!synopsis.includes("adalah anak"), "Indonesian section must not leak into the synopsis");
    assert.ok(!synopsis.includes("Lanjutan"), "trailing Indonesian section must be cut");
  });

  it("recognizes preview (PV/trailer) links and drops them from episode lists (2026-12-08)", () => {
    assert.equal(isPreviewLink("Martial Master PV 2", "https://animxin.asia/martial-master-pv-2/"), true);
    assert.equal(isPreviewLink("Martial Master Trailer", "https://animxin.asia/martial-master-trailer/"), true);
    assert.equal(isPreviewLink("Martial Master Episode 715", "https://animxin.asia/martial-master-episode-715/"), false);
    assert.equal(isPreviewLink("Renegade Immortal Episode 170", "https://animxin.asia/renegade-immortal-episode-170/"), false);
    const episodes = extractSeriesEpisodes(
      '<a href="/test-series-pv-1/">Test Series PV 1</a>' +
      '<a href="/test-series-episode-1/">Test Series Episode 1</a>' +
      '<a href="/test-series-episode-2/">Test Series Episode 2</a>',
      "https://animxin.asia/anime/test-series/",
      "animxin"
    );
    assert.equal(episodes.length, 2);
    assert.equal(episodes[0].episodeNumber, 1);
    assert.equal(episodes[1].episodeNumber, 2);
  });

  it("fetches a series poster and episode count together for browse cards (2026-12-08)", async () => {
    const html =
      '<meta property="og:image" content="https://animxin.asia/poster.jpg">' +
      '<a href="/test-series-episode-1/">Test Series Episode 1</a>' +
      '<a href="/test-series-episode-2/">Test Series Episode 2</a>' +
      '<a href="/test-series-pv-1/">Test Series PV 1</a>';
    const meta = await fetchSeriesMeta("animxin", "https://animxin.asia/anime/test-series/", async () =>
      new Response(html, { status: 200 })
    );
    assert.equal(meta.thumbnail, "https://animxin.asia/poster.jpg");
    assert.equal(meta.episodeCount, 2, "PV must not count as an episode");
    assert.equal(await fetchSeriesPoster("animxin", "https://animxin.asia/anime/test-series/", async () =>
      new Response(html, { status: 200 })
    ), "https://animxin.asia/poster.jpg");
  });
});

describe("cleanCatalogTitle", () => {
  it("strips status/type/language metadata and duplicated series names", () => {
    assert.equal(
      cleanCatalogTitle("ONA Ep 170 Sub Renegade Immortal Renegade Immortal Episode 170 Indonesia, English Sub"),
      "Renegade Immortal Episode 170"
    );
    assert.equal(
      cleanCatalogTitle("Completed Movie Completed Sub Shrouding the Heavens: The Imperial Path Shrouding the Heavens: The Imperial Path"),
      "Shrouding the Heavens: The Imperial Path"
    );
    assert.equal(
      cleanCatalogTitle("ONA Ongoing Sub Martial Master Martial Master"),
      "Martial Master"
    );
    assert.equal(
      cleanCatalogTitle("Sub Swallowed Star Season 5 ONA Episode 45 [253] Swallowed Star Season 5 Episode 45 [253] Indonesia, English Sub"),
      "Swallowed Star Season 5 Episode 45 [253]"
    );
    assert.equal(
      cleanCatalogTitle("[253] Sub Swallowed Star Season 5 Swallowed Star Season 5 Episode 45 [253]"),
      "Swallowed Star Season 5 Episode 45 [253]"
    );
    assert.equal(
      cleanCatalogTitle("Gu An [One Slash to the Heavens] Gu An Episode 21"),
      "Gu An Episode 21"
    );
    assert.equal(
      cleanCatalogTitle("ONA Ep 45 [253] Sub Swallowed Star Season 5 Swallowed Star Season 5 Episode 45 [253] Indonesia, English Sub"),
      "Swallowed Star Season 5 Episode 45 [253]"
    );
    assert.equal(
      cleanCatalogTitle("Beyond Time’s Gaze Episode 51 Subtitle Indonesia, English"),
      "Beyond Time’s Gaze Episode 51"
    );
    assert.equal(cleanCatalogTitle("One Piece Episode 1180"), "One Piece Episode 1180");
    assert.equal(cleanCatalogTitle("Attack on Titan Season 2 Episode 5"), "Attack on Titan Season 2 Episode 5");
  });

  it("strips the provider suffix and leaves clean titles untouched", () => {
    assert.equal(cleanCatalogTitle("Shrouding the Heavens - AnimXin"), "Shrouding the Heavens");
    assert.equal(cleanCatalogTitle("Renegade Immortal"), "Renegade Immortal");
    assert.equal(cleanCatalogTitle("One Piece"), "One Piece");
    assert.equal(cleanCatalogTitle(""), "");
  });

  it("strips type disambiguation suffixes, fixes the provider Shrounding typo and drops FIX prefixes (2026-12-08)", () => {
    assert.equal(cleanCatalogTitle("A moment but forever (Anime)"), "A moment but forever");
    assert.equal(cleanCatalogTitle("A moment but forever (anime)"), "A moment but forever");
    assert.equal(cleanCatalogTitle("A moment but forever (Anime) A moment but forever"), "A moment but forever");
    assert.equal(cleanCatalogTitle("Some Series (Donghua) Some Series"), "Some Series");
    assert.equal(cleanCatalogTitle("Shrounding the Heavens Episode 192"), "Shrouding the Heavens Episode 192");
    assert.equal(cleanCatalogTitle("Shrounding the Heavens"), "Shrouding the Heavens");
    assert.equal(
      cleanCatalogTitle("FIX Shrouding the Heavens Episode 192 Subtitle Indonesia Sub"),
      "Shrouding the Heavens Episode 192"
    );
    assert.equal(cleanCatalogTitle("Some Series (Donghua)"), "Some Series");
    assert.equal(cleanCatalogTitle("Fixing the World Episode 1"), "Fixing the World Episode 1");
  });

  it("drops #-fragment links and cleans link titles in parseCatalogLinks", () => {
    const html =
      '<a href="/%22#/%22">{{series_name}}</a>' +
      '<a href="/renegade-immortal-episode-170/">ONA Ep 170 Sub Renegade Immortal Renegade Immortal Episode 170 Indonesia, English Sub</a>';
    const results = parseCatalogLinks(html, "https://animxin.asia/", "animxin", "");
    assert.equal(results.length, 1);
    assert.equal(results[0].kind, "episode");
    assert.equal(results[0].title, "Renegade Immortal Episode 170");
  });
});

describe("step 3 failover and series metadata", () => {
  it("fetchProviderLatest tries the next mirror when a homepage has no episode links", async () => {
    const latest = await fetchProviderLatest("animxin", async (url) => {
      if (String(url).includes("animxin.asia")) {
        return new Response('<a href="/anime/renegade-immortal/">Renegade Immortal</a>', { status: 200 });
      }
      return new Response('<a href="/renegade-immortal-episode-170/">Renegade Immortal Episode 170</a>', { status: 200 });
    });
    assert.equal(latest.episodes.length, 1);
    assert.equal(latest.episodes[0].title, "Renegade Immortal Episode 170");
    assert.ok(String(latest.source).includes("animexin.dev"));
    assert.equal(latest.error, null);
  });

  it("fetchProviderBrowse tries the next mirror when a list page has no series links", async () => {
    const browse = await fetchProviderBrowse("animxin", async (url) => {
      if (String(url).includes("animxin.asia")) {
        return new Response('<a href="/genres/action/">Action</a>', { status: 200 });
      }
      return new Response('<a href="/anime/martial-master/">Martial Master</a>', { status: 200 });
    });
    assert.equal(browse.series.length, 1);
    assert.equal(browse.series[0].title, "Martial Master");
    assert.equal(browse.error, null);
  });

  it("fetchProviderSeries returns a synopsis and related series from the page", async () => {
    const html =
      '<title>Renegade Immortal - AnimXin</title>' +
      '<meta property="og:description" content="Renegade Immortal Subtitle Indonesia, English, Portuguese, Turkish, Spanish, Italian, Polish, Arabic, Thai, German Renegade Immortal">' +
      '<div class="entry-content">English Wang Lin was a very intelligent child and had loving parents. One day he got the chance to become an Immortal! Indonesia Wang Lin adalah anak yang sangat cerdas.</div>' +
      '<a href="/renegade-immortal-episode-170/">Renegade Immortal Episode 170</a>' +
      '<a href="/anime/martial-master/">Martial Master</a>' +
      '<a href="/anime">Donghua List</a>' +
      '<a href="/release-date/">Release Date</a>' +
      '<a href="/genres/">Genres</a>' +
      '<a href="/bookmark-2/">Bookmark</a>';
    const series = await fetchProviderSeries("animxin", "https://animxin.asia/renegade-immortal/", async () =>
      new Response(html, { status: 200 })
    );
    assert.equal(series.title, "Renegade Immortal");
    assert.equal(series.synopsis, "Wang Lin was a very intelligent child and had loving parents. One day he got the chance to become an Immortal!");
    assert.equal(series.related.length, 1);
    assert.equal(series.related[0].title, "Martial Master");
    assert.equal(series.episodeCount, 1);
  });
});

describe("homepage rebuild + urgent fixes (2026-12-08)", () => {
  it("cleanCatalogTitle unwraps a leading bracketed franchise name", () => {
    assert.equal(
      cleanCatalogTitle("[Martial Universe] Wu Dong Qian Kun Season 2"),
      "Martial Universe Wu Dong Qian Kun Season 2"
    );
    assert.equal(
      cleanCatalogTitle("Completed ONA Completed Sub [Martial Universe] Wu Dong Qian Kun Season 4 [Martial Universe] Wu Dong Qian Kun Season 4"),
      "Martial Universe Wu Dong Qian Kun Season 4"
    );
    assert.equal(
      cleanCatalogTitle("[Martial Universe] Wu Dong Qian Kun Season 2 Episode 12"),
      "Martial Universe Wu Dong Qian Kun Season 2 Episode 12"
    );
    // A title that is only a bracket stays as-is.
    assert.equal(cleanCatalogTitle("[Martial Universe]"), "[Martial Universe]");
  });

  it("parseEpisodeNumber decodes percent-encoded Arabic episode slugs", () => {
    assert.equal(
      parseEpisodeNumber(
        "مشاهدة وتحميل الآن",
        "https://witanime.onl/episode/%d8%a7%d9%86%d9%85%d9%8a-black-clover-2nd-season-%d8%a7%d9%84%d8%ad%d9%84%d9%82%d8%a9-1-%d9%85%d8%aa%d8%b1%d8%ac%d9%85%d8%a9/"
      ),
      1
    );
    assert.equal(parseEpisodeNumber("الحلقة 12", "https://example.com/x/"), 12);
  });

  it("extractMirrorSelectPlayers decodes base64 mirror options and prefers All Sub", () => {
    const b64 = (s) => Buffer.from(s, "utf-8").toString("base64");
    const html =
      '<select name="mirror">' +
      '<option value="">Select Video Server</option>' +
      '<option value="' + b64('<iframe src="https://www.dailymotion.com/embed/video/k31tUu7ebcLoKVz4VYZ"></iframe>') + '">Hardsub Indonesia Daylimotion</option>' +
      '<option value="' + b64('<iframe src="https://www.dailymotion.com/embed/video/k2pxIS6xDPXX1Tz4VZ0"></iframe>') + '">Hardsub English Daylimotion</option>' +
      '<option value="' + b64('<iframe src="https://www.dailymotion.com/embed/video/k1slp8qR9ukY7ez4V3W"></iframe>') + '">All Sub Player Daylimotion</option>' +
      '<option value="' + b64('<iframe src="https://www.youtube.com/embed/YSqxazXg0xQ"></iframe>') + '">Hardsub English YT</option>' +
      "</select>";
    const players = extractMirrorSelectPlayers(html, "https://animexin.dev/shrounding-the-heavens-episode-1-subtitle-indonesia-english/");
    assert.equal(players.length, 3);
    assert.equal(players[0].dailymotionVideoId, "k1slp8qR9ukY7ez4V3W");
    assert.equal(players[0].allSub, true);
    assert.equal(players[0].embedUrl, "https://geo.dailymotion.com/player/xhojl.html?video=k1slp8qR9ukY7ez4V3W");
    assert.ok(players.every((p) => p.playerType === "dailymotion"));
  });

  it("fetchProviderEpisode plays old AnimXin episodes via the mirror select", async () => {
    const b64 = (s) => Buffer.from(s, "utf-8").toString("base64");
    const html =
      '<iframe src="https://www.youtube.com/embed/YSqxazXg0xQ"></iframe>' +
      '<select name="mirror">' +
      '<option value="' + b64('<iframe src="https://www.dailymotion.com/embed/video/k1slp8qR9ukY7ez4V3W"></iframe>') + '">All Sub Player Daylimotion</option>' +
      "</select>";
    const episode = await fetchProviderEpisode(
      "animxin",
      "https://animexin.dev/shrounding-the-heavens-episode-1-subtitle-indonesia-english/",
      async (url) => {
        if (String(url).includes("oembed")) return new Response("{}", { status: 200 });
        return new Response(html, { status: 200 });
      }
    );
    assert.equal(episode.players.length, 1);
    assert.equal(episode.dailymotionVideoId, "k1slp8qR9ukY7ez4V3W");
  });

  it("extractServerListPlayers reads Videa data-url servers from a WIT mirror episode page", () => {
    const html =
      '<ul class="server-list">' +
      '<li><a href="javascript:void(0);" data-url="https://videa.hu/player?v=jsz3bwQkxo5BCK4y" class="episode-server" data-type="iframe">Videa 1</a></li>' +
      '<li><a href="javascript:void(0);" data-url="https://videa.hu/player?v=LpYwxFSLNxYJV9vy" class="episode-server" data-type="iframe">Videa 2</a></li>' +
      '<li><a href="javascript:void(0);" data-url="https://videa.hu/player?v=jsz3bwQkxo5BCK4y" class="episode-server" data-type="iframe">Videa 1 again</a></li>' +
      '<li><a href="javascript:void(0);" data-url="https://unsupported.example/embed/1">Other</a></li>' +
      "</ul>" +
      '<script>var t = \'<a data-url="https://videa.hu/player?v=AAAAAAAAAAAAAAAA">x</a>\';</script>';
    const players = extractServerListPlayers(html, "https://witanime.onl/episode/bleach-1/");
    assert.equal(players.length, 2);
    assert.deepEqual(players.map((player) => player.playerType), ["videa", "videa"]);
    assert.deepEqual(players.map((player) => player.videaVideoId), ["jsz3bwQkxo5BCK4y", "LpYwxFSLNxYJV9vy"]);
  });

  it("fetchProviderEpisode plays WIT mirror episodes via the data-url server list", async () => {
    const html =
      '<div class="media-player"><ul class="server-list">' +
      '<li><a href="javascript:void(0);" data-url="https://videa.hu/player?v=jsz3bwQkxo5BCK4y" class="episode-server" data-type="iframe">Videa</a></li>' +
      "</ul></div>";
    const episode = await fetchProviderEpisode(
      "witanime",
      "https://witanime.onl/episode/bleach-sennen-kessen-hen-kashin-tan-%D8%A7%D9%84%D8%AD%D9%84%D9%82%D8%A9-1-%D9%85%D8%AA%D8%B1%D8%AC%D9%85%D8%A9/",
      async () => new Response(html, { status: 200 })
    );
    assert.equal(episode.players.length, 1);
    assert.equal(episode.playerType, "videa");
    assert.equal(episode.videaVideoId, "jsz3bwQkxo5BCK4y");
  });

  it("derives the series slug from a WIT mirror /episode/ URL", () => {
    assert.equal(
      seriesSlugFromEpisodeUrl("witanime", "https://witanime.onl/episode/bleach-sennen-kessen-hen-kashin-tan-%D8%A7%D9%84%D8%AD%D9%84%D9%82%D8%A9-1-%D9%85%D8%AA%D8%B1%D8%AC%D9%85%D8%A9/"),
      "bleach-sennen-kessen-hen-kashin-tan"
    );
    assert.equal(
      seriesSlugFromEpisodeUrl("witanime", "https://witanime.site/watch/naruto/220"),
      "naruto"
    );
    assert.deepEqual(
      deriveSeriesUrlCandidates("witanime", "https://witanime.onl/episode/bleach-sennen-kessen-hen-kashin-tan-%D8%A7%D9%84%D8%AD%D9%84%D9%82%D8%A9-1-%D9%85%D8%AA%D8%B1%D8%AC%D9%85%D8%A9/"),
      ["https://witanime.onl/anime/bleach-sennen-kessen-hen-kashin-tan"]
    );
  });

  it("fetchProviderSeries drops sort links and names the watch-now button", async () => {
    const html =
      '<title>Black Clover 2nd Season - Anime4Up</title>' +
      '<a href="/episode/%d8%a7%d9%86%d9%85%d9%8a-black-clover-2nd-season-%d8%a7%d9%84%d8%ad%d9%84%d9%82%d8%a9-1-%d9%85%d8%aa%d8%b1%d8%ac%d9%85%d8%a9/" class="anime-first-ep">مشاهدة وتحميل الآن</a>' +
      '<a href="/episode/x-black-clover-2nd-season-%d8%a7%d9%84%d8%ad%d9%84%d9%82%d8%a9-2/">الحلقة 2</a>' +
      '<a href="/anime/black-clover-2nd-season/?ep_order=asc">من الحلقة 1</a>';
    const series = await fetchProviderSeries("witanime", "https://witanime.onl/anime/black-clover-2nd-season/", async () =>
      new Response(html, { status: 200 })
    );
    assert.equal(series.episodeCount, 2);
    assert.equal(series.episodes[0].episodeNumber, 1);
    assert.equal(series.episodes[0].title, "الحلقة 1");
    assert.equal(series.episodes[1].episodeNumber, 2);
  });

  it("fetchProviderBrowse dedupes the same series across /slug/ and /anime/slug/ and keeps the poster", async () => {
    const html =
      '<a href="/anime/againts-the-sky-supreme/">Against Sky Supreme</a>' +
      '<article><a href="/againts-the-sky-supreme/" title="Against the Sky Supreme"><img src="https://animexin.dev/wp-content/uploads/2021/07/against-the-sky-supreme-768x1077.webp" alt="Against the Sky Supreme">Against the Sky Supreme</a></article>';
    const browse = await fetchProviderBrowse("animxin", async () => new Response(html, { status: 200 }));
    assert.equal(browse.series.length, 1);
    assert.equal(browse.series[0].title, "Against the Sky Supreme");
    assert.ok(browse.series[0].thumbnail.includes("against-the-sky-supreme"));
  });

  it("fetchProviderBrowse dedupes identical titles under different slugs and prefers the poster", async () => {
    const browse = await fetchProviderBrowse("animxin", async (url) => {
      if (String(url).includes("/anime/")) {
        return new Response(
          '<a href="/anime/battle-through-the-heavens-battle-of-the-two-emperors/">Battle Through the Heavens: Battle of the Two Emperors</a>' +
          '<a href="/anime/battle-through-the-heavens-battle-of-the-two-emperors-indonesia-english-sub/">Battle Through the Heavens: Battle of the Two Emperors</a>' +
          '<a href="/anime/a-record-of-mortals-journey-to-immortality-season-3/">A Record Of Mortal’s Journey To Immortality</a>' +
          '<a href="/anime/martial-cultivation-biography/">A Record Of Mortal’s Journey To Immortality</a>',
          { status: 200 }
        );
      }
      return new Response("", { status: 200 });
    });
    assert.equal(browse.series.length, 2);
    assert.deepEqual(
      browse.series.map((s) => s.title).sort(),
      ["A Record Of Mortal’s Journey To Immortality", "Battle Through the Heavens: Battle of the Two Emperors"]
    );
  });

  it("fetchSeriesPoster reads og:image from the series page", async () => {
    const poster = await fetchSeriesPoster(
      "animxin",
      "https://animexin.dev/shrouding-the-heavens/",
      async () =>
        new Response('<html><head><meta property="og:image" content="https://animexin.dev/wp-content/uploads/2023/05/Shrouding-the-Heavens-Arc.jpg"></head></html>', { status: 200 })
    );
    assert.equal(poster, "https://animexin.dev/wp-content/uploads/2023/05/Shrouding-the-Heavens-Arc.jpg");
    const missing = await fetchSeriesPoster("animxin", "https://animexin.dev/no-such-series/", async () => new Response("<html></html>", { status: 200 }));
    assert.equal(missing, "");
    assert.equal(normalizeSeriesName("Battle Through the Heavens: Battle of the Two Emperors!"), "battle through the heavens battle of the two emperors");
  });

  it("fetchProviderBrowse backfills missing posters from series pages", async () => {
    const browse = await fetchProviderBrowse("animxin", async (url) => {
      if (String(url).includes("/anime/shrouding-the-heavens/")) {
        return new Response('<html><head><meta property="og:image" content="https://animexin.dev/shrouding-poster.jpg"></head></html>', { status: 200 });
      }
      if (String(url).includes("/anime/")) {
        return new Response('<a href="/anime/shrouding-the-heavens/">Shrouding the Heavens</a>', { status: 200 });
      }
      return new Response("", { status: 200 });
    });
    assert.equal(browse.series.length, 1);
    assert.equal(browse.series[0].thumbnail, "https://animexin.dev/shrouding-poster.jpg");
  });


  it("resolveSeriesUrlFromEpisodePage follows the 'all episodes' link for One Piece", async () => {
    const html =
      '<a href="https://witanime.onl/anime/one-piece/">جميع حلقات One Piece</a>' +
      '<a href="https://witanime.onl/anime/one-piece-movie-01-rrtze/">One Piece Movie 01</a>';
    const resolved = await resolveSeriesUrlFromEpisodePage(
      "witanime",
      "https://witanime.onl/episode/%d8%a7%d9%86%d9%85%d9%8a-%d9%88%d9%86-%d8%a8%d9%8a%d8%b3-one-piece-%d8%a7%d9%84%d8%ad%d9%84%d9%82%d8%a9-1180-%d9%85%d8%aa%d8%b1%d8%ac%d9%85%d8%a9/",
      async () => new Response(html, { status: 200 })
    );
    assert.equal(resolved, "https://witanime.onl/anime/one-piece/");
  });

  it("extractAnchorThumbnail reads slider background-image posters", () => {
    const thumb = extractAnchorThumbnail(
      "<h2>One Piece الحلقة 1180</h2>",
      new URL("https://witanime.onl/"),
      " class=\"lucodeia-slider-slide-item\" style=\"background-image:url('https://witanime.onl/wp-content/uploads/2026/04/OnePiece-UW-LTR-1-scaled.png');\""
    );
    assert.equal(thumb, "https://witanime.onl/wp-content/uploads/2026/04/OnePiece-UW-LTR-1-scaled.png");
  });


  it("parsePopularWidget reads AnimXin's real all-time list with real scores", () => {
    const html =
      '<ul class="serieslist pop wpop wpop-alltime">' +
      '<li><div class="ctr">1</div><a class="series" href="https://animexin.dev/soul-land-s2/"><img src="https://animexin.dev/soul.jpg" alt="Soul Land Season 2"></a><h4><a href="https://animexin.dev/soul-land-s2/">Soul Land Season 2</a></h4><div class="numscore">9</div><span style="width:90%"></span></li>' +
      '<li><div class="ctr">2</div><a class="series" href="https://animexin.dev/btth-season-5/"><img src="https://animexin.dev/btth.jpg" alt="Battle Through The Heavens Season 5"></a><h4><a href="https://animexin.dev/btth-season-5/">Battle Through The Heavens Season 5</a></h4><div class="numscore">9.2</div><span style="width:92%"></span></li>' +
      "</ul>";
    const items = parsePopularWidget(html);
    assert.equal(items.length, 2);
    assert.equal(items[0].rank, 1);
    assert.equal(items[0].title, "Soul Land Season 2");
    assert.equal(items[0].rating, 9);
    assert.equal(items[1].rating, 9.2);
    assert.ok(items[1].thumbnail.includes("btth.jpg"));
  });

  it("fetchProviderPopular returns real entries and no entries for providers without a list", async () => {
    const html =
      '<ul class="serieslist pop wpop wpop-alltime">' +
      '<li><div class="ctr">1</div><a class="series" href="https://animexin.dev/soul-land-s2/"><img src="https://animexin.dev/soul.jpg" alt="Soul Land Season 2"></a><h4><a href="https://animexin.dev/soul-land-s2/">Soul Land Season 2</a></h4><div class="numscore">9</div></li>' +
      "</ul>";
    const popular = await fetchProviderPopular("animxin", async () => new Response(html, { status: 200 }));
    assert.equal(popular.entries.length, 1);
    assert.equal(popular.entries[0].title, "Soul Land Season 2");
    const empty = await fetchProviderPopular("witanime", async () => new Response("<html><body>no widget</body></html>", { status: 200 }));
    assert.equal(empty.entries.length, 0);
    assert.ok(empty.error);
  });
});

describe("stale series URL canonicalization (2026-12-08)", () => {
  it("strips a season suffix to the base title", () => {
    assert.equal(
      baseSeriesTitle("Black Clover 2nd Season", "https://witanime.onl/Anime/black-clover-2nd-season/"),
      "black clover"
    );
    assert.equal(baseSeriesTitle("Black Clover", "https://witanime.onl/anime/black-clover-fgh/"), "");
    assert.equal(baseSeriesTitle("One Piece", "https://witanime.onl/anime/one-piece/"), "");
    assert.equal(baseSeriesTitle("جميع حلقات انمي Black Clover 2nd Season مترجمة", ""), "Black Clover");
    assert.equal(
      baseSeriesTitle("Bleach: Sennen Kessen-hen - Kashin-tan", "https://witanime.onl/anime/bleach-sennen-kessen-hen-kashin-tan/"),
      ""
    );
  });

  it("reads the slug from a capital /Anime/ series path", () => {
    assert.equal(
      seriesSlugFromUrl("witanime", "https://witanime.onl/Anime/black-clover-2nd-season/"),
      "black-clover-2nd-season"
    );
  });


  function bcSeriesHtml(episodeCount, title, slug) {
    let links = "";
    for (let n = 1; n <= episodeCount; n++) {
      links += '<a href="/episode/انمي-' + slug + '-الحلقة-' + n + '-مترجمة/">الحلقة ' + n + "</a>";
    }
    return '<meta property="og:title" content="' + title + '" />' + links;
  }

  function bcFetch(canonicalEpisodes) {
    return async (url) => {
      const u = String(url);
      if (u.includes("/anime/black-clover-fgh/")) {
        return new Response(
          bcSeriesHtml(canonicalEpisodes, "جميع حلقات انمي Black Clover مترجمة اون لاين - Anime4up", "black-clover-fgh"),
          { status: 200 }
        );
      }
      if (u.includes("black-clover-2nd-season")) {
        return new Response(
          bcSeriesHtml(10, "جميع حلقات انمي Black Clover 2nd Season مترجمة", "black-clover-2nd-season"),
          { status: 200 }
        );
      }
      if (u.includes("/?s=")) {
        return new Response(
          '<a href="https://witanime.onl/anime/black-clover-fgh/">Black Clover</a>' +
            '<a href="https://witanime.onl/anime/black-clover-2nd-season/">Black Clover 2nd Season</a>',
          { status: 200 }
        );
      }
      return new Response("not found", { status: 404 });
    };
  }

  // صفحة موسم ليست "رابطاً قديماً" لصفحة الأساس: قائمة الحلقات
  // القانونية مختلفة (49 رابطاً مختلطاً) لا نسخة أكمل من حلقات
  // الموسم نفسه — وحلّها كان يخفي منتقي المواسم لكل مسلسل متعدد
  // المواسم (2026-12-08: Martial Universe S7 ← S1).
  it("keeps a season page instead of resolving it to the base page with more episodes", async () => {
    const series = await fetchProviderSeries(
      "witanime",
      "https://witanime.onl/Anime/black-clover-2nd-season/",
      bcFetch(48)
    );
    // الرابط المطلوب بحالة /Anime/ يُطبَّع إلى /anime/ قبل الجلب.
    assert.equal(series.sourceUrl, "https://witanime.onl/anime/black-clover-2nd-season/");
    assert.equal(series.episodeCount, 10);
    assert.ok(series.title.includes("Black Clover"));
  });

  it("keeps the original page when the canonical page has fewer episodes", async () => {
    const series = await fetchProviderSeries(
      "witanime",
      "https://witanime.onl/Anime/black-clover-2nd-season/",
      bcFetch(5)
    );
    assert.equal(series.sourceUrl, "https://witanime.onl/anime/black-clover-2nd-season/");
    assert.equal(series.episodeCount, 10);
  });

  it("does not run a search when the title has no season suffix", async () => {
    let searches = 0;
    const fetchImpl = async (url) => {
      const u = String(url);
      if (u.includes("/?s=")) searches++;
      return new Response(
        '<meta property="og:title" content="One Piece" />' +
          '<a href="/episode/انمي-ون-بيس-one-piece-الحلقة-1180-مترجمة/">الحلقة 1180</a>',
        { status: 200 }
      );
    };
    const series = await fetchProviderSeries("witanime", "https://witanime.onl/anime/one-piece/", fetchImpl);
    assert.equal(series.episodeCount, 1);
    assert.equal(searches, 0);
  });
});


describe("catalog merge + dedupe", () => {
  it("normalizeSeriesName strips the Arabic wrapper", () => {
    assert.equal(normalizeSeriesName("جميع حلقات انمي One Piece مترجمة اونلاين"), "one piece");
    assert.equal(normalizeSeriesName("One Piece"), "one piece");
    assert.equal(normalizeSeriesName("انمي One Piece مترجمة"), "one piece");
    assert.equal(normalizeSeriesName("جميع حلقات انمي Shrouding the Heavens مترجمة اون لاين"), "shrouding the heavens");
  });

  it("normalizeSeriesName strips the Arabic wrapper (أنمي/مسلسل prefix, مترجم suffix, hamza alef)", () => {
    assert.equal(normalizeSeriesName("أنمي One Piece ون بيس مترجم"), "one piece ون بيس");
    assert.equal(normalizeSeriesName("مسلسل ONE PIECE ون بيس مترجم"), "one piece ون بيس");
    assert.equal(normalizeSeriesName("One Piece"), "one piece");
  });

  it("seriesSearchQuery strips the Arabic wrapper for WIT search", () => {
    assert.equal(seriesSearchQuery("جميع حلقات انمي One Piece مترجمة اونلاين"), "One Piece");
    assert.equal(seriesSearchQuery("Shrouding the Heavens"), "Shrouding the Heavens");
  });

  it("dedupeCatalogItems keeps anime and donghua rows separate in all-search", () => {
    const merged = dedupeCatalogItems([
      { providerId: "witanime", title: "جميع حلقات انمي One Piece مترجمة اونلاين", url: "https://witanime.onl/anime/one-piece/", thumbnail: "", kind: "series", episodeCount: 51 },
      { providerId: "animxin", title: "One Piece", url: "https://animxin.asia/one-piece/", thumbnail: "https://animxin.asia/poster.jpg", kind: "series", episodeCount: 40 },
      { providerId: "witanime", title: "One Piece Film Red", url: "https://witanime.onl/anime/one-piece-film-red/", thumbnail: "", kind: "series" },
    ]);
    assert.equal(merged.length, 3);
    assert.equal(merged[0].providerId, "witanime");
    assert.equal(merged[1].providerId, "animxin");
    assert.equal(merged[2].title, "One Piece Film Red");
  });

  it("ensureExactTitleSeries does not restore a same-provider duplicate page", () => {
    // فحص 2026-12-09 02:05: بحث "dragon ball z" أرجع 41 نتيجة بلا
    // مسلسل Anime4Up — إدخال WIT الحي (مع بوستر) فاز في الدمج على
    // إدخال فهرس Anime4Up (بلا بوستر) فسقط المسلسل المطلوب.
    const all = [
      { providerId: "witanime", title: "Dragon Ball Z", url: "https://witanime.onl/anime/drdfagon-bqsall-fdz/", thumbnail: "", kind: "series", fromIndex: true },
      { providerId: "witanime", title: "Dragon Ball Z", url: "https://witanime.onl/anime/dragon-ball-z/", thumbnail: "https://witanime.onl/p.jpg", kind: "series" },
      { providerId: "witanime", title: "Dragon Ball Z Movie 14 Kami To Kami", url: "https://witanime.onl/anime/dragon-ball-z-movie-14-kami-to-kami/", thumbnail: "", kind: "series" },
    ];
    const merged = dedupeCatalogItems(all);
    assert.equal(merged.length, 2, "the title merge must collapse the two DBZ series rows first");
    assert.equal(merged[0].providerId, "witanime");
    const restored = ensureExactTitleSeries(all, merged, "dragon ball z");
    assert.equal(restored.length, 2);
    assert.ok(!restored.some((r) => r.url === "https://witanime.onl/anime/drdfagon-bqsall-fdz/"), "same-provider duplicate stays merged");
  });

  it("ensureExactTitleSeries never duplicates an already-present URL and ignores non-series and non-exact titles (Batch F, 2026-12-09)", () => {
    const all = [
      { providerId: "witanime", title: "Dragon Ball Z", url: "https://witanime.onl/anime/drdfagon-bqsall-fdz/", thumbnail: "https://witanime.onl/p.png", kind: "series" },
      { providerId: "witanime", title: "Dragon Ball Z Movie 14", url: "https://witanime.onl/anime/dragon-ball-z-movie-14-kami-to-kami/", thumbnail: "", kind: "series" },
      { providerId: "witanime", title: "Dragon Ball Z — الحلقة 169", url: "https://witanime.onl/episode/dragon-ball-z-169/", thumbnail: "", kind: "episode" },
    ];
    const merged = dedupeCatalogItems(all);
    const restored = ensureExactTitleSeries(all, merged, "dragon ball z");
    assert.equal(restored.length, merged.length, "nothing to restore when the exact title already survived");
    assert.deepEqual(ensureExactTitleSeries(all, merged, ""), merged, "an empty query restores nothing");
    assert.deepEqual(ensureExactTitleSeries(all, merged, "one piece"), merged, "a different query restores nothing");
  });

  it("ensureExactTitleSeries restores a series whose romanization doubles a letter the query does not (audit 2026-12-13)", () => {
    // فحص 2026-12-13: بحث "naruto shippuden" في كل المصادر أرجع 3
    // نتائج Shahiid فقط — مسلسل Anime4Up "Naruto Shippuuden" سقط في
    // دمج العناوين ولم تستعده شبكة الأمان لأن المقارنة كانت حرفية.
    const all = [
      { providerId: "witanime", title: "Naruto Shippuuden", url: "https://witanime.onl/anime/naruto-shippuuden/", thumbnail: "", kind: "series", fromIndex: true },
      { providerId: "witanime", title: "Naruto: Shippuuden مترجم", url: "https://witanime.onl/anime/naruto-shippuuden/", thumbnail: "https://witanime.onl/p.jpg", kind: "series" },
    ];
    const merged = dedupeCatalogItems(all);
    assert.equal(merged.length, 1, "the title merge collapses both spellings into one row first");
    assert.equal(merged[0].providerId, "witanime", "the thumbnailed Shahiid row wins the merge");
    const restored = ensureExactTitleSeries(all, merged, "naruto shippuden");
    assert.equal(restored.length, 1, "same-provider folded duplicate stays merged");
    assert.ok(restored.some((r) => r.providerId === "witanime"));
    // الأرقام لا تُطوى: "Season 11" ليس "Season 1".
    const seasons = [
      { providerId: "witanime", title: "Season 11", url: "https://witanime.onl/anime/season-11/", thumbnail: "", kind: "series" },
    ];
    assert.deepEqual(ensureExactTitleSeries(seasons, [], "season 1"), [], "digit doubling must not count as exact");
  });

  it("ensureExactTitleSeries keeps one exact-title row per provider, not provider duplicates (audit 2026-12-13)", () => {
    // فحص 2026-12-13: AnimXin يحمل صفحتين لـ Shrouding the Heavens
    // بعنوان واحد (/shrouding-the-heavens/ و/anime/shrounding-the-
    // heavens/) فظهر العمل صفّين متطابقين في البحث.
    const all = [
      { providerId: "animxin", title: "Shrouding the Heavens", url: "https://animxin.asia/shrouding-the-heavens/", thumbnail: "https://animxin.asia/p.jpg", kind: "series" },
      { providerId: "animxin", title: "Shrouding the Heavens", url: "https://animxin.asia/anime/shrounding-the-heavens/", thumbnail: "", kind: "series" },
    ];
    const merged = dedupeCatalogItems(all);
    assert.equal(merged.length, 1, "the merge collapses the duplicate pages first");
    const restored = ensureExactTitleSeries(all, merged, "shrouding the heavens");
    assert.equal(restored.length, 1, "the same-provider duplicate must not be restored");
  });

  it("ensureExactTitleFromIndex restores a folded-spelling series from the index (audit 2026-12-13)", async () => {
    const entries = {
      "naruto shippuuden": { title: "Naruto Shippuuden", url: "https://witanime.onl/anime/naruto-shippuuden/", thumbnail: "" },
    };
    const results = [
      { providerId: "animxin", title: "Naruto: Shippuuden مترجم", url: "https://animxin.asia/naruto-shippuuden/", kind: "series", thumbnail: "https://animxin.asia/p.jpg" },
    ];
    const out = await ensureExactTitleFromIndex(async () => entries, ["witanime"], "naruto shippuden", results);
    assert.equal(out.length, 2, "the WIT index entry must be appended despite the doubled letter");
    assert.ok(out.some((r) => r.providerId === "witanime" && r.fromIndex === true));
  });

  it("fetchProviderSeries prefers the real body poster over a site-logo og:image (Batch G, 2026-12-09)", async () => {
    // صفحة One Piece في Anime4Up: og:image = شعار الموقع (images.png
    // 225×225) والبوستر الحقيقي في <div class="anime-thumbnail">.
    const html = '<title>One Piece - Anime4Up</title>' +
      '<meta property="og:title" content="One Piece">' +
      '<meta property="og:image" content="https://witanime.onl/wp-content/uploads/2025/02/images.png">' +
      '<div class="anime-thumbnail"><img src="https://witanime.onl/wp-content/uploads/2026/04/ghkfglrftyeyu45.jpg" class="thumbnail img-responsive" alt="One Piece"></div>' +
      '<a href="https://witanime.onl/anime/one-piece/episode-1/">One Piece Episode 1</a>';
    const series = await fetchProviderSeries("witanime", "https://witanime.onl/anime/one-piece/", async () =>
      new Response(html, { status: 200, headers: { "Content-Type": "text/html" } })
    );
    assert.equal(series.thumbnail, "https://witanime.onl/wp-content/uploads/2026/04/ghkfglrftyeyu45.jpg", "the real body poster must win over the site logo");
    assert.equal(series.title, "One Piece");
  });

  it("fetchProviderSeries drops a site-logo og:image when no body poster exists (Batch G, 2026-12-09)", async () => {
    const html = '<title>Example - Anime4Up</title>' +
      '<meta property="og:title" content="Example">' +
      '<meta property="og:image" content="https://witanime.onl/wp-content/uploads/2025/02/images.png">' +
      '<a href="https://witanime.onl/anime/example/episode-1/">Example Episode 1</a>';
    const series = await fetchProviderSeries("witanime", "https://witanime.onl/anime/example/", async () =>
      new Response(html, { status: 200, headers: { "Content-Type": "text/html" } })
    );
    assert.equal(series.thumbnail, "", "a site logo must never pose as a series poster");
    assert.ok(isGenericPlaceholderImage("https://witanime.onl/wp-content/uploads/2025/02/images.png"), "images.png is a known generic placeholder");
    assert.equal(isGenericPlaceholderImage("https://witanime.onl/wp-content/uploads/2026/04/ghkfglrftyeyu45.jpg"), false, "a real poster filename is not a placeholder");
    assert.equal(isGenericPlaceholderImage("https://example.com/poster.png"), false, "an ordinary poster.png is not a placeholder");
    assert.equal(extractSeriesBodyPoster(html), "", "no anime-thumbnail block means no body poster");
    // قالب WIT: البوستر background-image فقط (2026-12-13).
    const witHtml =
      "<div style=\"background-image:url('data:image/svg+xml,<svg></svg>')\"></div>" +
      '<div style="background-image:url(\'https://witanime.onl/wp-content/uploads/2026/07/WITLOGO.png\')"></div>' +
      '<div class="poster" style="background-image:url(\'https://witanime.onl/wp-content/uploads/2026/08/touch-92-215x300.webp\')"></div>';
    assert.equal(
      extractSeriesBodyPoster(witHtml),
      "https://witanime.onl/wp-content/uploads/2026/08/touch-92-215x300.webp",
      "WIT background-image poster is found, logo and data URIs skipped"
    );
  });

  it("ensureExactTitleFromIndex restores the exact-title series of an unrepresented provider straight from its index (Batch G, 2026-12-09)", async () => {
    // سيناريو فحص المتصفح 2026-12-09: المسلسل ظهر من WIT وShahiid
    // وغاب من Anime4Up — الشبكة تفحص فهرس Anime4Up وحده وتُلحقه.
    const entries = {
      "dragon ball z": { title: "Dragon Ball Z", url: "https://witanime.onl/anime/drdfagon-bqsall-fdz/", thumbnail: "" },
      "dragon ball z movie 14 kami to kami": { title: "Dragon Ball Z Movie 14 Kami To Kami", url: "https://witanime.onl/anime/dragon-ball-z-movie-14-kami-to-kami/", thumbnail: "" },
    };
    const results = [
      { providerId: "animxin", title: "Dragon Ball Z", url: "https://animxin.asia/dragon-ball-z/", kind: "series", thumbnail: "" },
      { providerId: "animxin", title: "Dragon Ball Z Movie 14 Kami To Kami", url: "https://animxin.asia/dragon-ball-z-movie-14-kami-to-kami/", kind: "series", thumbnail: "" },
    ];
    const checked = [];
    const out = await ensureExactTitleFromIndex(async (pid) => { checked.push(pid); return entries; }, ["witanime", "animxin"], "dragon ball z", results);
    assert.deepEqual(checked, ["witanime"], "only the unrepresented provider's index is read");
    assert.equal(out.length, 3, "the WIT series must be appended");
    assert.ok(out.some((r) => r.url === "https://witanime.onl/anime/drdfagon-bqsall-fdz/" && r.providerId === "witanime" && r.fromIndex === true), "the appended row must be the WIT index entry");
    assert.ok(out.some((r) => r.url === "https://animxin.asia/dragon-ball-z/"), "the AnimXin row must stay");
  });

  it("ensureExactTitleFromIndex retries a failed index read and never duplicates a present URL (Batch G, 2026-12-09)", async () => {
    const entries = {
      "dragon ball z": { title: "Dragon Ball Z", url: "https://witanime.onl/anime/drdfagon-bqsall-fdz/", thumbnail: "" },
    };
    let calls = 0;
    const flaky = async () => { calls++; if (calls === 1) throw new Error("KV hiccup"); return entries; };
    const results = [
      { providerId: "animxin", title: "Dragon Ball Z", url: "https://animxin.asia/dragon-ball-z/", kind: "series", thumbnail: "" },
    ];
    const out = await ensureExactTitleFromIndex(flaky, ["witanime"], "dragon ball z", results);
    assert.equal(calls, 2, "one retry must follow a failed index read");
    assert.equal(out.length, 2, "the series must be restored after the retry");
    const again = await ensureExactTitleFromIndex(async () => entries, ["witanime"], "dragon ball z", out);
    assert.equal(again.length, 2, "a represented provider is never re-checked or duplicated");
    assert.deepEqual(await ensureExactTitleFromIndex(async () => entries, ["witanime"], "", results), results, "an empty query returns the results untouched");
    assert.deepEqual(await ensureExactTitleFromIndex(async () => ({}), ["witanime"], "dragon ball z", results), results, "an index without the title changes nothing");
  });

  it("dedupeCatalogItems merges episodes by series + number but keeps different episodes apart", () => {
    const merged = dedupeCatalogItems([
      { providerId: "witanime", title: "One Piece الحلقة 1158", url: "https://witanime.onl/episode/one-piece-1158/", thumbnail: "", kind: "episode", episodeNumber: 1158 },
      { providerId: "witanime", title: "One Piece Episode 1158", url: "https://witanime.site/episode-1158/", thumbnail: "https://witanime.site/p.jpg", kind: "episode", episodeNumber: 1158 },
      { providerId: "witanime", title: "One Piece الحلقة 1159", url: "https://witanime.onl/episode/one-piece-1159/", thumbnail: "", kind: "episode", episodeNumber: 1159 },
      { providerId: "witanime", title: "الحلقة 10", url: "https://witanime.onl/episode/x-10/", thumbnail: "", kind: "episode" },
      { providerId: "witanime", title: "الحلقة 10", url: "https://witanime.site/episode-y-10/", thumbnail: "", kind: "episode" },
    ]);
    assert.equal(merged.length, 4);
    assert.equal(merged[0].providerId, "witanime");
  });


  it("dedupeSeriesIndexEntries merges the same library title across providers, preferring more episodes", () => {
    const merged = dedupeSeriesIndexEntries([
      { playlistId: "SRC_" + "a".repeat(24), title: "One Piece", providerId: "animxin", episodeCount: 40, thumbnail: "" },
      { playlistId: "SRC_" + "b".repeat(24), title: "جميع حلقات انمي One Piece مترجمة اونلاين", providerId: "witanime", episodeCount: 51, thumbnail: "https://witanime.onl/p.jpg" },
      { playlistId: "SRC_" + "c".repeat(24), title: "Shrouding the Heavens", providerId: "animxin", episodeCount: 192, thumbnail: "" },
    ]);
    assert.equal(merged.length, 2);
    assert.equal(merged[0].providerId, "witanime");
    assert.equal(merged[0].episodeCount, 51);
  });

  it("fetchProviderBrowse merges split season entries under the base title", async () => {
    const browse = await fetchProviderBrowse("witanime", async (url) => {
      const u = String(url);
      if (u === "https://witanime.onl/" || u.includes("/anime-type/tv2/")) {
        return new Response(
          '<a href="https://witanime.onl/anime/black-clover/"><img src="https://witanime.onl/bc.jpg">Black Clover</a>' +
          '<a href="https://witanime.onl/anime/black-clover-2nd-season/">Black Clover 2nd Season</a>',
          { status: 200 }
        );
      }
      if (u.includes("/anime/black-clover")) {
        return new Response('<meta property="og:image" content="https://witanime.onl/bc.jpg" />', { status: 200 });
      }
      return new Response("", { status: 200 });
    });
    assert.equal(browse.series.length, 1);
    assert.equal(browse.series[0].title, "Black Clover");
  });

  it("mergePlayerLists dedupes the same video across primary and alternative lists", () => {
    const merged = mergePlayerLists(
      [{ playerType: "videa", videaVideoId: "AbCdEf1234567890", label: "Videa" }],
      [
        { playerType: "videa", videaVideoId: "AbCdEf1234567890", label: "Videa", alternative: true },
        { playerType: "dailymotion", dailymotionVideoId: "k7eni3msyGj23aNgt3s", label: "Dailymotion", alternative: true },
      ]
    );
    assert.equal(merged.length, 2);
    assert.equal(merged[0].alternative, undefined);
    assert.equal(merged[1].playerType, "dailymotion");
  });

  it("mergePlayerLists: healthy WIT first, Mega and every Ok.ru last", () => {
    const merged = mergePlayerLists(
      [
        { playerType: "embed", embedUrl: "https://mega" + ".nz/embed/wit1", label: "Mega", sourceProviderId: "witanime", sourceProviderName: "WIT" },
        { playerType: "okru", okruVideoId: "111", label: "Ok.ru", sourceProviderId: "witanime", sourceProviderName: "WIT" },
        { playerType: "embed", embedUrl: "https://voe.sx/e/wit2", label: "Voe", verified: true, sourceProviderId: "witanime", sourceProviderName: "WIT" },
      ],
      [
        { playerType: "okru", okruVideoId: "222", label: "Ok.ru", sourceProviderId: "witanime", sourceProviderName: "WIT" },
        { playerType: "embed", embedUrl: "https://megamax.me/e/sh1", label: "MegaMax", sourceProviderId: "witanime", sourceProviderName: "WIT" },
        { playerType: "share4max", share4maxVideoId: "abc", label: "Share4Max", sourceProviderId: "witanime", sourceProviderName: "WIT" },
      ]
    );
    assert.equal(merged[0].embedUrl, "https://voe.sx/e/wit2", "healthy WIT player is the default");
    assert.ok(!merged.some((p) => p.playerType === "share4max"), "Share4Max removed entirely");
    assert.ok(merged.slice(1).every((p) => /mega/i.test(p.label || "") || p.playerType === "okru"), "Mega/MegaMax/Ok.ru only as last choices");
    assert.equal(isBadDefaultPlayer(merged[1]), true);
  });

});


describe("Batch 2: seasons — parseSeasonFromTitle / groupSeasonEntries (2026-12-08)", () => {
  it("parses season/part numbers and the base title", () => {
    assert.deepEqual(parseSeasonFromTitle("Martial Universe Season 7"), { baseTitle: "Martial Universe", season: 7, kind: "season" });
    assert.deepEqual(parseSeasonFromTitle("Black Clover 2nd Season"), { baseTitle: "Black Clover", season: 2, kind: "season" });
    assert.deepEqual(parseSeasonFromTitle("Xing Chen Bian S3"), { baseTitle: "Xing Chen Bian", season: 3, kind: "season" });
    assert.deepEqual(parseSeasonFromTitle("Battle Through the Heavens Part 2"), { baseTitle: "Battle Through the Heavens", season: 2, kind: "part" });
    assert.deepEqual(parseSeasonFromTitle("الموسم 5 - سلسلة ما"), { baseTitle: "سلسلة ما", season: 5, kind: "season" });
    assert.equal(parseSeasonFromTitle("Martial Master"), null);
    assert.equal(parseSeasonFromTitle("One Piece"), null);
    assert.equal(parseSeasonFromTitle("Season of the Witch"), null);
  });

  it("groups season entries by title, never by slug (mortals vs mortal's)", () => {
    assert.equal(seasonGroupKey("A Record Of Mortal's Journey To Immortality Season 3"), seasonGroupKey("A Record Of Mortals Journey To Immortality Season 3"));
    assert.equal(seasonGroupKey("Martial Universe Season 7"), seasonGroupKey("Martial Universe"));
    const grouped = groupSeasonEntries([
      { providerId: "animxin", title: "Martial Universe Season 7", url: "https://animexin.dev/anime/martial-universe-season-7/", thumbnail: "", kind: "series" },
      { providerId: "animxin", title: "Martial Universe Season 1", url: "https://animexin.dev/anime/martial-universe-season-1/", thumbnail: "https://animexin.dev/mu1.jpg", kind: "series" },
      { providerId: "animxin", title: "Martial Universe", url: "https://animexin.dev/anime/martial-universe/", thumbnail: "", kind: "series" },
      { providerId: "animxin", title: "One Piece", url: "https://animexin.dev/one-piece/", thumbnail: "", kind: "series" },
    ]);
    assert.equal(grouped.length, 2, "seasons collapse to one card + One Piece");
    const mu = grouped.find((item) => item.title === "Martial Universe");
    assert.ok(mu, "representative must be the base entry");
    assert.equal(mu.seasons.length, 3);
    assert.deepEqual(mu.seasons.map((s) => s.season), [null, 1, 7]);
    assert.equal(mu.seasonCount, 3);
  });

  it("merges the same season under two spellings into one season, and leaves non-season duplicates alone", () => {
    const grouped = groupSeasonEntries([
      { providerId: "animxin", title: "A Record Of Mortal's Journey To Immortality Season 3", url: "https://animexin.dev/anime/a-record-of-mortals-journey-to-immortality-season-3/", thumbnail: "", kind: "series" },
      { providerId: "animxin", title: "A Record Of Mortals Journey To Immortality Season 3", url: "https://animexin.dev/anime/a-record-of-mortals-journey-to-immortality-season-3/", thumbnail: "https://animexin.dev/m.jpg", kind: "series" },
    ]);
    assert.equal(grouped.length, 1, "same season twice must be one card");
    assert.equal(grouped[0].seasons, undefined, "a single season needs no picker");
    const untouched = groupSeasonEntries([
      { providerId: "animxin", title: "Renegade Immortal", url: "https://animexin.dev/renegade-immortal/", thumbnail: "", kind: "series" },
      { providerId: "animxin", title: "Renegade Immortal Episode 170", url: "https://animexin.dev/renegade-immortal-episode-170/", thumbnail: "", kind: "episode" },
    ]);
    assert.equal(untouched.length, 2, "episodes are never season-grouped");
  });

  it("collectSiblingSeasons returns the current series plus its seasons, or nothing", () => {
    const seasons = collectSiblingSeasons(
      { title: "Martial Universe Season 7", url: "https://animexin.dev/anime/martial-universe-season-7/", providerId: "animxin" },
      [
        { title: "Martial Universe Season 1", url: "https://animexin.dev/anime/martial-universe-season-1/", kind: "series" },
        { title: "Martial Universe Season 3", url: "https://animexin.dev/anime/martial-universe-season-3/", kind: "series" },
        { title: "Martial Master", url: "https://animexin.dev/anime/martial-master/", kind: "series" },
      ]
    );
    assert.deepEqual(seasons.map((s) => s.season), [1, 3, 7]);
    assert.equal(
      collectSiblingSeasons(
        { title: "Renegade Immortal", url: "https://animexin.dev/renegade-immortal/", providerId: "animxin" },
        [{ title: "Martial Master", url: "https://animexin.dev/anime/martial-master/", kind: "series" }]
      ).length,
      0
    );
  });

  it("fetchProviderBrowse attaches a seasons list instead of dropping the other seasons", async () => {
    const browse = await fetchProviderBrowse("animxin", async (url) => {
      if (String(url).includes("/anime/")) {
        return new Response(
          '<a href="/anime/martial-universe/">Martial Universe</a>' +
          '<a href="/anime/martial-universe-season-7/">Martial Universe Season 7</a>' +
          '<a href="/anime/martial-universe-season-1/">Martial Universe Season 1</a>',
          { status: 200 }
        );
      }
      return new Response("", { status: 200 });
    });
    assert.equal(browse.series.length, 1, "one card for the whole work");
    assert.equal(browse.series[0].title, "Martial Universe");
    assert.ok(Array.isArray(browse.series[0].seasons), "seasons list missing");
    assert.deepEqual(browse.series[0].seasons.map((s) => s.season), [null, 1, 7]);
  });
});

describe("Batch 2: series episode pagination following (2026-12-08)", () => {
  it("seriesEpisodePageCount reads the highest /page/N/ link for the series itself", () => {
    const html =
      '<a href="/anime/one-piece/page/2/">2</a>' +
      '<a href="/anime/one-piece/page/26/">26</a>' +
      '<a href="/anime/page/2/">other list page 2</a>' +
      '<a href="/anime/one-piece/?ep_order=asc">sort</a>';
    assert.equal(seriesEpisodePageCount(html, "https://witanime.onl/anime/one-piece/"), 26);
    assert.equal(seriesEpisodePageCount('<a href="/anime/short/">Short</a>', "https://witanime.onl/anime/short/"), 1);
    assert.equal(seriesEpisodePageCount("", "not-a-url"), 1);
  });

  it("fetchProviderSeries follows /page/N/ so a long series lists all its episodes", async () => {
    const page1 =
      "<title>Long Anime</title>" +
      '<a href="/episode/long-anime-1/">Long Anime Episode 1</a>' +
      '<a href="/episode/long-anime-2/">Long Anime Episode 2</a>' +
      '<a href="/anime/long-anime/page/2/">2</a>' +
      '<a href="/anime/long-anime/page/3/">3</a>';
    const page2 =
      '<a href="/episode/long-anime-3/">Long Anime Episode 3</a>' +
      '<a href="/episode/long-anime-2/">Long Anime Episode 2</a>';
    const series = await fetchProviderSeries("witanime", "https://witanime.onl/anime/long-anime/", async (url) => {
      if (String(url).includes("/page/2/")) return new Response(page2, { status: 200 });
      if (String(url).includes("/page/3/")) return new Response("gone", { status: 404 });
      return new Response(page1, { status: 200 });
    });
    assert.equal(series.episodeCount, 3, "page 2 episodes must merge, duplicates dropped, a dead page must not fail the list");
    assert.deepEqual(series.episodes.map((e) => e.episodeNumber), [1, 2, 3]);
  });
});

describe("Batch 2: season from the series slug when the title has none (2026-12-08)", () => {
  it("parseSeasonFromSeries reads the season from the slug, title wins when present", () => {
    assert.deepEqual(
      parseSeasonFromSeries("Martial Universe Wu Dong Qian Kun", "https://animxin.asia/martial-universe-wu-dong-qian-kun-season-7/"),
      { baseTitle: "martial universe wu dong qian kun", season: 7, kind: "season" }
    );
    assert.deepEqual(
      parseSeasonFromSeries("Show Season 3", "https://example.com/show-season-9/"),
      { baseTitle: "Show", season: 3, kind: "season" }
    );
    assert.equal(parseSeasonFromSeries("Martial Universe Wu Dong Qian Kun", "https://animxin.asia/wu-dong-qian-kun/"), null);
  });

  it("collectSiblingSeasons groups a slug-seasoned current series with titled season entries", () => {
    const current = { title: "Martial Universe Wu Dong Qian Kun", url: "https://animxin.asia/martial-universe-wu-dong-qian-kun-season-7/", providerId: "animxin" };
    const items = [
      { title: "Martial Universe Wu Dong Qian Kun Season 1", url: "https://animxin.asia/martial-universe-wu-dong-qian-kun-season-1/", providerId: "animxin" },
      { title: "Martial Universe Wu Dong Qian Kun Season 7", url: "https://animxin.asia/martial-universe-wu-dong-qian-kun-season-7/", providerId: "animxin" },
    ];
    const seasons = collectSiblingSeasons(current, items);
    assert.deepEqual(seasons.map((s) => s.season), [1, 7], "current series must appear as season 7, not as a duplicate base entry");
  });
});

describe("Batch 2: canonicalization must not swallow a season page (2026-12-08)", () => {
  function muFetch() {
    return async (url) => {
      const u = String(url);
      if (u.includes("martial-universe-wu-dong-qian-kun-season-7/")) {
        let links = "";
        for (let n = 1; n <= 4; n++) links += '<a href="/martial-universe-wu-dong-qian-kun-season-7-episode-' + n + '/">Episode ' + n + "</a>";
        return new Response('<meta property="og:title" content="Martial Universe Wu Dong Qian Kun" />' + links, { status: 200 });
      }
      if (u.includes("/wu-dong-qian-kun/")) {
        let links = "";
        for (let n = 1; n <= 12; n++) links += '<a href="/wu-dong-qian-kun-episode-' + n + '/">Episode ' + n + "</a>";
        return new Response('<meta property="og:title" content="Martial Universe Wu Dong Qian Kun" />' + links, { status: 200 });
      }
      if (u.includes("/?s=")) {
        return new Response(
          '<a href="https://animxin.asia/wu-dong-qian-kun/">Martial Universe Wu Dong Qian Kun</a>' +
            '<a href="https://animxin.asia/martial-universe-wu-dong-qian-kun-season-7/">Martial Universe Wu Dong Qian Kun Season 7</a>',
          { status: 200 }
        );
      }
      return new Response("not found", { status: 404 });
    };
  }

  it("keeps a season page whose title has no season even when the base page lists more episodes", async () => {
    const series = await fetchProviderSeries(
      "animxin",
      "https://animxin.asia/martial-universe-wu-dong-qian-kun-season-7/",
      muFetch()
    );
    assert.equal(series.sourceUrl, "https://animxin.asia/martial-universe-wu-dong-qian-kun-season-7/", "S7 must not be replaced by the S1 page");
    assert.equal(series.episodeCount, 4, "S7 lists 4 episodes, not S1's 12");
  });
});

describe("Batch 2: a season page titled as a season is not canonicalized to S1 (2026-12-08)", () => {
  it("keeps the S7 page when its title carries Season 7, even though the base page lists more episodes", async () => {
    const fetchImpl = async (url) => {
      const u = String(url);
      if (u.includes("martial-universe-wu-dong-qian-kun-season-7/")) {
        let links = "";
        for (let n = 1; n <= 4; n++) links += '<a href="/martial-universe-wu-dong-qian-kun-season-7-episode-' + n + '/">Episode ' + n + "</a>";
        return new Response('<meta property="og:title" content="Martial Universe Wu Dong Qian Kun Season 7" />' + links, { status: 200 });
      }
      if (u.includes("/wu-dong-qian-kun/")) {
        let links = "";
        for (let n = 1; n <= 12; n++) links += '<a href="/wu-dong-qian-kun-episode-' + n + '/">Episode ' + n + "</a>";
        return new Response('<meta property="og:title" content="Martial Universe Wu Dong Qian Kun" />' + links, { status: 200 });
      }
      if (u.includes("/?s=")) {
        return new Response(
          '<a href="https://animxin.asia/wu-dong-qian-kun/">Martial Universe Wu Dong Qian Kun</a>' +
            '<a href="https://animxin.asia/martial-universe-wu-dong-qian-kun-season-7/">Martial Universe Wu Dong Qian Kun Season 7</a>',
          { status: 200 }
        );
      }
      return new Response("not found", { status: 404 });
    };
    const series = await fetchProviderSeries(
      "animxin",
      "https://animxin.asia/martial-universe-wu-dong-qian-kun-season-7/",
      fetchImpl
    );
    assert.equal(series.sourceUrl, "https://animxin.asia/martial-universe-wu-dong-qian-kun-season-7/");
    assert.equal(series.episodeCount, 4);
    assert.ok(series.title.includes("Season 7"));
  });
});

describe("Batch 3: Ok.ru / Rumble players restore AnimXin playback (2026-12-08)", () => {
  // صفحة حلقة AnimXin الحقيقية (Martial Master 716، 2026-12-08): مشغّلات
  // Dailymotion خاصّة (private) في خيارات المرايا، وبدائل Ok.ru/Rumble
  // مشفّرة base64 في الخيارات نفسها.
  const b64 = (html) => Buffer.from(html, "utf-8").toString("base64");
  const mm716MirrorSelect =
    '<select name="mirror">' +
    '<option value="">Select Video Server</option>' +
    '<option value="' + b64('<iframe src="https://geo.dailymotion.com/player/xhojl.html?video=k7xfCGz0mgFu83NuCfo"></iframe>') + '">Hardsub English Dailymotion AX</option>' +
    '<option value="' + b64('<iframe src="//ok.ru/videoembed/16741369842228?nochat=1"></iframe>') + '">Hardsub Indonesia Ok.ru AX</option>' +
    '<option value="' + b64('<iframe src="//ok.ru/videoembed/16741369776692?nochat=1"></iframe>') + '">Hardsub English Ok.ru AX</option>' +
    '<option value="' + b64('<iframe src="https://rumble.com/embed/v7hdr6y/?pub=4qfz5q"></iframe>') + '">Hardsub Indonesia Rumble AX</option>' +
    '<option value="' + b64('<iframe src="https://rumble.com/embed/v7hdr5m/?pub=4qfz5q"></iframe>') + '">Hardsub English Rumble AX</option>' +
    "</select>";

  it("extractMirrorSelectPlayers decodes Ok.ru and Rumble from base64 mirror options", () => {
    const players = extractMirrorSelectPlayers(mm716MirrorSelect, "https://animxin.asia/martial-master-episode-716-indonesia-english-sub/");
    assert.deepEqual(
      players.map((player) => player.playerType + ":" + (player.okruVideoId || player.rumbleVideoId || player.dailymotionVideoId)),
      [
        "dailymotion:k7xfCGz0mgFu83NuCfo",
        "okru:16741369842228",
        "okru:16741369776692",
        "rumble:v7hdr6y",
        "rumble:v7hdr5m",
      ]
    );
    assert.equal(players.find((player) => player.playerType === "okru").embedUrl, "https://ok.ru/videoembed/16741369842228?nochat=1");
    assert.equal(players.find((player) => player.playerType === "rumble").embedUrl, "https://rumble.com/embed/v7hdr6y/?pub=4qfz5q");
  });

  it("playerVideoKey dedupes the same Ok.ru video across mirror options", () => {
    assert.equal(playerVideoKey({ playerType: "okru", okruVideoId: "16741369842228" }), "okru:16741369842228");
    assert.equal(playerVideoKey({ playerType: "rumble", rumbleVideoId: "v7hdr6y" }), "rumble:v7hdr6y");
    assert.equal(isGenericIframePlayerType("okru"), true);
    assert.equal(isGenericIframePlayerType("rumble"), true);
    assert.equal(isGenericIframePlayerType("dailymotion"), false);
    assert.equal(isGenericIframePlayerType("videa"), true);
    assert.equal(isGenericIframePlayerType("embed"), true);
    assert.equal(isGenericIframePlayerType("share4max"), false);
  });

  it("fetchProviderEpisode plays an AnimXin episode via Ok.ru when its Dailymotion videos are private", async () => {
    const html =
      '<iframe src="https://geo.dailymotion.com/player/xhojl.html?video=k7xfCGz0mgFu83NuCfo"></iframe>' +
      mm716MirrorSelect;
    const result = await fetchProviderEpisode("animxin", "https://animxin.asia/martial-master-episode-716-indonesia-english-sub/", async (url, init) => {
      const target = String(url);
      if (target.includes("api.dailymotion.com/video/k7xfCGz0mgFu83NuCfo")) {
        return new Response(JSON.stringify({ private: true, status: "published" }), { status: 200 });
      }
      if (target.includes("ok.ru/videoembed/") || target.includes("rumble.com/embed/")) {
        return new Response("", { status: 200 });
      }
      return new Response(html, { status: 200 });
    });
    assert.equal(result.players.length, 4);
    assert.equal(result.playerType, "okru");
    assert.equal(result.okruVideoId, "16741369842228");
    assert.ok(result.players.every((player) => player.playerType === "okru" || player.playerType === "rumble"));
    assert.ok(!result.players.some((player) => player.playerType === "dailymotion"));
  });

  it("fetchProviderEpisode accepts direct Ok.ru and Rumble iframes in the page", async () => {
    const html =
      '<iframe src="https://ok.ru/videoembed/11971182004788?nochat=1"></iframe>' +
      '<iframe src="https://rumble.com/embed/v740pxi/?pub=4l4o9x"></iframe>';
    const result = await fetchProviderEpisode("animxin", "https://animxin.asia/shrouding-the-heavens-episode-150-indonesia-english-sub/", async (url) => {
      if (String(url).includes("ok.ru/videoembed/") || String(url).includes("rumble.com/embed/")) {
        return new Response("", { status: 200 });
      }
      return new Response(html, { status: 200 });
    });
    assert.deepEqual(result.players.map((player) => player.playerType), ["okru", "rumble"]);
  });

  it("validatePlayersDetailed drops a gone Rumble video (410) and a private Dailymotion video, and names both", async () => {
    const players = [
      { playerType: "rumble", rumbleVideoId: "v740pwc", embedUrl: "https://rumble.com/embed/v740pwc/", label: "Rumble" },
      { playerType: "okru", okruVideoId: "11971182004788", embedUrl: "https://ok.ru/videoembed/11971182004788?nochat=1", label: "Ok.ru" },
      { playerType: "dailymotion", playerId: "xhojl", dailymotionVideoId: "k7srJ1QGCDuVnLEZHiM", embedUrl: "https://geo.dailymotion.com/player/xhojl.html?video=k7srJ1QGCDuVnLEZHiM", label: "Dailymotion" },
    ];
    const detailed = await validatePlayersDetailed(players, async (url) => {
      const target = String(url);
      if (target.includes("rumble.com/embed/v740pwc")) return new Response("gone", { status: 410 });
      if (target.includes("ok.ru/videoembed/")) return new Response("", { status: 200 });
      if (target.includes("api.dailymotion.com/video/k7srJ1QGCDuVnLEZHiM")) {
        return new Response(JSON.stringify({ private: true, status: "published" }), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    });
    assert.equal(detailed.players.length, 1);
    assert.equal(detailed.players[0].playerType, "okru");
    assert.equal(detailed.players[0].verified, true);
    assert.deepEqual(
      detailed.dropped.map((entry) => entry.playerType + ":" + entry.reason),
      ["rumble:gone", "dailymotion:private"]
    );
    assert.ok(detailed.dropped.every((entry) => entry.reasonLabel));
  });

  it("validatePlayers keeps a generic iframe player when its probe fails on the network (fail-open)", async () => {
    const players = [
      { playerType: "okru", okruVideoId: "16741369842228", embedUrl: "https://ok.ru/videoembed/16741369842228?nochat=1", label: "Ok.ru" },
    ];
    const validated = await validatePlayers(players, async () => { throw new Error("boom"); });
    assert.equal(validated.length, 1);
    assert.equal(validated[0].verified, false);
  });

  it("validatePlayers keeps a Rumble player on a 403 probe (bot wall, not proof of deletion)", async () => {
    const players = [
      { playerType: "rumble", rumbleVideoId: "v7hdr5m", embedUrl: "https://rumble.com/embed/v7hdr5m/", label: "Rumble" },
    ];
    const validated = await validatePlayers(players, async () => new Response("forbidden", { status: 403 }));
    assert.equal(validated.length, 1);
    assert.equal(validated[0].verified, false);
  });

  it("fetchProviderEpisode names the privated Dailymotion videos' reason in its error (count, not dead IDs)", async () => {
    const html = '<iframe src="https://geo.dailymotion.com/player/xhojl.html?video=k7srJ1QGCDuVnLEZHiM"></iframe>';
    await assert.rejects(
      () => fetchProviderEpisode("animxin", "https://animxin.asia/shrouding-the-heavens-episode-150-indonesia-english-sub/", async (url) => {
        if (String(url).includes("api.dailymotion.com/video/k7srJ1QGCDuVnLEZHiM")) {
          return new Response(JSON.stringify({ private: true, status: "published" }), { status: 200 });
        }
        return new Response(html, { status: 200 });
      }),
      /1 فيديو Dailymotion خاص \(private\)/
    );
  });
});


describe("Batch 3.2 fix: poster-card duplicate links keep the real title (2026-12-08)", () => {
  it("prefers the title link over the badge-only poster link for the same Shahiid series URL", () => {
    const html =
      '<a href="https://witanime.onl/anime/black-clover/">' +
      '<img src="https://witanime.onl/wp-content/uploads/88336l-200x283.jpg">' +
      '<span class="poster-type type-tv">TV</span><span class="rated-poster">8.14</span>' +
      '<span class="poster-completed">مكتمل</span></a>' +
      '<h2><a href="https://witanime.onl/anime/black-clover/">Black Clover مترجم</a></h2>';
    const results = parseCatalogLinks(html, "https://witanime.onl/?s=black+clover", "witanime", "black clover");
    assert.equal(results.length, 1);
    assert.equal(results[0].title, "Black Clover مترجم");
    assert.equal(results[0].thumbnail, "https://witanime.onl/wp-content/uploads/88336l-200x283.jpg");
    assert.equal(results[0].kind, "series");
  });
});

describe("Batch 4: Share4Max .org + Odysee players (2026-12-08)", () => {
  it("never extracts a Share4Max .org or /e/ embed (banned 2026-12-14)", async () => {
    for (const src of ["https://share4max.org/iframe/VnjFsoOYPadOD", "https://share4max.com/e/VnjFsoOYPadOD"]) {
      await assert.rejects(
        fetchProviderEpisode(
          "witanime",
          "https://witanime.onl/episodes/cyberpunk-edgerunners-ep-1/",
          async () => new Response('<iframe src="' + src + '"></iframe>', { status: 200 })
        ),
        /no supported public embed/
      );
    }
    assert.ok(!isGenericIframePlayerType("share4max"));
  });

  it("extracts an Odysee embed player from an AnimXin episode page (Shrouding 193)", async () => {
    const html =
      '<iframe src="https://geo.dailymotion.com/player/xhojl.html?video=k47RJD9BRrXldjNvjdg"></iframe>' +
      '<iframe src="https://odysee.com/%24/embed/%40Dontreto%3A9%2FAX-shrouding-ep-193-eng%3Af?r=abc"></iframe>';
    const episode = await fetchProviderEpisode(
      "animxin",
      "https://animxin.asia/shrouding-the-heavens-episode-193-indonesia-english-sub/",
      async (url) => {
        if (String(url).includes("api.dailymotion.com/video/k47RJD9BRrXldjNvjdg")) {
          return new Response(JSON.stringify({ private: true, status: "published" }), { status: 200 });
        }
        return new Response(html, { status: 200 });
      }
    );
    const odysee = episode.players.find((p) => p.playerType === "odysee");
    assert.ok(odysee, "Odysee player must be extracted, got: " + JSON.stringify(episode.players.map((p) => p.playerType)));
    assert.ok(odysee.odyseeVideoId.includes("AX-shrouding-ep-193-eng"));
    assert.equal(odysee.verified, true);
    assert.ok(isGenericIframePlayerType("odysee"));
    assert.equal(playerVideoKey(odysee), "odysee:" + odysee.odyseeVideoId);
  });
});

describe("Batch 4: badge-only titles never surface (2026-12-08)", () => {
  it("isBadgeOnlyTitle matches Shahiid badge text and not real titles", () => {
    for (const badge of ["Web 7.76", "مدبلج 8.20", "TV 8.14 مكتمل", "8.14 مكتمل", "مكتمل", "7.76", "220PX", "ONA 8.45"]) {
      assert.ok(isBadgeOnlyTitle(badge), badge + " must be badge-only");
    }
    for (const real of ["Black Clover مترجم", "فيلم Boku no Kokoro مترجم", "One Piece", "الحلقة 10", "Shrouding the Heavens"]) {
      assert.ok(!isBadgeOnlyTitle(real), real + " must not be badge-only");
    }
  });

  it("replaces a 'Web 7.76' poster-link title with the real <h2> title, keeping the poster", () => {
    const html =
      '<div class="one-poster"><div class="wrap-poster">' +
      '<a href="https://witanime.onl/anime/%d9%81%d9%8a%d9%84%d9%85-boku-no-kokoro-no-yabai-yatsu-%d9%85%d8%aa%d8%b1%d8%ac%d9%85/">' +
      '<img src="https://witanime.onl/wp-content/uploads/153935l-200x283.jpg">' +
      '<span class="poster-type type-web">Web</span><span class="rated-poster">7.76</span></a>' +
      '<h2><a href="https://witanime.onl/anime/%d9%81%d9%8a%d9%84%d9%85-boku-no-kokoro-no-yabai-yatsu-%d9%85%d8%aa%d8%b1%d8%ac%d9%85/">فيلم Boku no Kokoro no Yabai Yatsu مترجم</a></h2>' +
      "</div></div>";
    const results = parseCatalogLinks(html, "https://witanime.onl/anime/", "witanime", "");
    assert.equal(results.length, 1);
    assert.equal(results[0].title, "فيلم Boku no Kokoro no Yabai Yatsu مترجم");
    assert.equal(results[0].thumbnail, "https://witanime.onl/wp-content/uploads/153935l-200x283.jpg");
  });

  it("drops a badge-only title with no real title link and the junk /anime/\"\" URL", () => {
    const html =
      '<a href="https://witanime.onl/anime/%22%22">220PX</a>' +
      '<a href="https://witanime.onl/anime/mononoke-movie-3-hebigami/">' +
      '<img src="https://witanime.onl/wp-content/uploads/156670l-200x283.jpg">' +
      '<span class="poster-type type-web">Web</span><span class="rated-poster">7.33</span></a>';
    const results = parseCatalogLinks(html, "https://witanime.onl/anime/", "witanime", "");
    assert.equal(results.length, 0, "badge-only and junk-URL entries must be dropped, got: " + JSON.stringify(results.map((r) => r.title)));
  });
});


describe("Batch 4.1: season tags survive sanitizing (2026-12-08)", () => {
  it("sanitizeStoredEpisodes keeps S1 episodes before S2 instead of interleaving by number", async () => {
    const { sanitizeStoredEpisodes } = await import("../src/catalog.js");
    const eps = [1, 2].flatMap((season) =>
      [1, 2, 3].map((n) => ({
        videoId: "DM_" + "s" + season + "e" + n + "0".repeat(20),
        title: "الحلقة " + n,
        episodeNumber: n,
        position: 0,
        season,
        seasonLabel: "الموسم " + season,
        sourceUrl: "https://witanime.onl/episodes/x-ep-" + n + "/",
      }))
    );
    const cleaned = sanitizeStoredEpisodes(eps);
    assert.deepEqual(cleaned.map((e) => e.season), [1, 1, 1, 2, 2, 2]);
    assert.deepEqual(cleaned.map((e) => e.seasonLabel), ["الموسم 1", "الموسم 1", "الموسم 1", "الموسم 2", "الموسم 2", "الموسم 2"]);
  });

  it("sanitizeStoredEpisodes still sorts plain episodes by number when no season is set", async () => {
    const { sanitizeStoredEpisodes } = await import("../src/catalog.js");
    const eps = [3, 1, 2].map((n) => ({
      videoId: "DM_" + "p".repeat(21) + n,
      title: "Episode " + n,
      episodeNumber: n,
      position: 0,
      sourceUrl: "https://animxin.asia/ep-" + n + "/",
    }));
    assert.deepEqual(sanitizeStoredEpisodes(eps).map((e) => e.episodeNumber), [1, 2, 3]);
  });
});

describe("entity titles + poster fallback", () => {
  // صفحة حلقة Shahiid حقيقية الشكل (Cyberpunk: Edgerunners ep 1):
  // iframe افتراضي Share4Max + 6 تبويبات خوادم، أولها Ok.ru.
  const SHAHIID_EPISODE_HTML =
    '<html><body>' +
    '<iframe src="https://share4max.com/iframe/VnjFsoOYPadOD" width="640" height="360" frameborder="0" allowfullscreen></iframe>' +
    '<div class="nav nav-tabs" id="ep-tab"><ul>' +
    '<li><a class="buttosn" data-serv="_server_movie_41363" data-server-id="41363" data-post="99002">ok.ru</a></li>' +
    '<li><a class="buttosn" data-serv="_server_movie_41364" data-server-id="41364" data-post="99002">Share4Max</a></li>' +
    '<li><a class="buttosn" data-serv="_server_movie_41365" data-server-id="41365" data-post="99002">Videa</a></li>' +
    '</ul></div></body></html>';





  it("cleanCatalogTitle decodes literal HTML entities (Demons&#039; Crest, 2026-12-08)", () => {
    assert.equal(cleanCatalogTitle("Demons&#039; Crest"), "Demons' Crest");
    assert.equal(cleanCatalogTitle("Tom &amp; Jerry"), "Tom & Jerry");
  });


  it("fetchSeriesMeta reads a WIT .onl poster from the anime-card background-image when og:image is absent (2026-12-08)", async () => {
    const html =
      '<html><head><title>Bai Ri Cheng Wang</title></head><body>' +
      '<aside><div class="anime-card"><div class="image" style="background-image:url(\'https://witanime.onl/wp-content/uploads/2026/08/bai-ri-cheng-wang-16-215x300.webp\');"></div></div></aside>' +
      '<ul class="episodes-lists"><li><a href="https://witanime.onl/episode/bai-ri-cheng-wang-%d8%a7%d9%84%d8%ad%d9%84%d9%82%d8%a9-1-%d9%85%d8%aa%d8%b1%d8%ac%d9%85%d8%a9/" class="image" style="background-image:url(\'https://witanime.onl/wp-content/uploads/2026/07/bai-ri-cheng-wang-270x165.webp\');"></a></li></ul>' +
      "</body></html>";
    const fetchImpl = async () => new Response(html, { status: 200 });
    const meta = await fetchSeriesMeta("witanime", "https://witanime.onl/anime/bai-ri-cheng-wang/", fetchImpl);
    assert.equal(meta.thumbnail, "https://witanime.onl/wp-content/uploads/2026/08/bai-ri-cheng-wang-16-215x300.webp");
  });

  it("fetchSeriesMeta falls back to a portrait background-image when no anime-card is present", async () => {
    const html =
      '<html><head><title>X</title></head><body>' +
      '<a href="https://witanime.onl/episode/x-1/" style="background-image:url(\'https://witanime.onl/wp-content/uploads/x-270x165.webp\');"></a>' +
      '<div style="background-image:url(\'https://witanime.onl/wp-content/uploads/x-215x300.webp\');"></div>' +
      "</body></html>";
    const fetchImpl = async () => new Response(html, { status: 200 });
    const meta = await fetchSeriesMeta("witanime", "https://witanime.onl/anime/x/", fetchImpl);
    assert.equal(meta.thumbnail, "https://witanime.onl/wp-content/uploads/x-215x300.webp");
  });

  it("parseEplisterEpisodes reads a Movie entry as episode 1 (Imperial Path, 2026-12-08)", () => {
    const html =
      '<div class="eplister"><div class="ephead"></div><ul>' +
      '<li data-index="0"><a href="https://animxin.asia/shrouding-the-heavens-the-imperial-path-indonesia-english-sub/">' +
      '<div class="epl-num">Movie</div><div class="epl-title">Shrouding the Heavens: The Imperial Path Subtitle</div>' +
      '<div class="epl-sub"><span class="status Sub">Sub</span></div><div class="epl-date">April 4, 2026</div>' +
      "</a></li></ul></div>";
    const episodes = parseEplisterEpisodes(html, "https://animxin.asia/shrouding-the-heavens-the-imperial-path/", "animxin");
    assert.equal(episodes.length, 1);
    assert.equal(episodes[0].episodeNumber, 1);
    assert.equal(episodes[0].url, "https://animxin.asia/shrouding-the-heavens-the-imperial-path-indonesia-english-sub/");
    assert.equal(episodes[0].kind, "episode");
    assert.equal(episodes[0].eplister, true);
  });

  it("sanitizeStoredEpisodes keeps an eplister episode whose URL has no 'episode' and no digit (Imperial Path film, 2026-12-08)", () => {
    const kept = sanitizeStoredEpisodes([
      { videoId: "DM_000000000000000000000001", title: "Shrouding the Heavens: The Imperial Path Subtitle", sourceUrl: "https://animxin.asia/shrouding-the-heavens-the-imperial-path-indonesia-english-sub/", episodeNumber: 1, eplister: true },
    ]);
    assert.equal(kept.length, 1);
    assert.equal(kept[0].episodeNumber, 1);
  });

  it("extractSeriesEpisodes keeps the Imperial Path movie from the eplister when the generic parse finds nothing", () => {
    const html =
      '<html><head><title>Shrouding the Heavens: The Imperial Path</title></head><body>' +
      '<div class="eplister"><ul>' +
      '<li><a href="https://animxin.asia/shrouding-the-heavens-the-imperial-path-indonesia-english-sub/">' +
      '<div class="epl-num">Movie</div><div class="epl-title">Shrouding the Heavens: The Imperial Path Subtitle</div>' +
      "</a></li></ul></div></body></html>";
    const episodes = extractSeriesEpisodes(html, "https://animxin.asia/shrouding-the-heavens-the-imperial-path/", "animxin");
    assert.equal(episodes.length, 1);
    assert.equal(episodes[0].episodeNumber, 1);
  });

  it("extractSeriesEpisodes lets the eplister entry replace a generic entry for the same URL (Imperial Path real page, 2026-12-08)", () => {
    const html =
      '<html><head><title>Shrouding the Heavens: The Imperial Path</title></head><body>' +
      '<a href="https://animxin.asia/shrouding-the-heavens-the-imperial-path-indonesia-english-sub/">Episode Movie</a>' +
      '<div class="eplister"><ul>' +
      '<li><a href="https://animxin.asia/shrouding-the-heavens-the-imperial-path-indonesia-english-sub/">' +
      '<div class="epl-num">Movie</div><div class="epl-title">Shrouding the Heavens: The Imperial Path Subtitle</div>' +
      "</a></li></ul></div></body></html>";
    const episodes = extractSeriesEpisodes(html, "https://animxin.asia/shrouding-the-heavens-the-imperial-path/", "animxin");
    assert.equal(episodes.length, 1);
    assert.equal(episodes[0].episodeNumber, 1);
    assert.equal(episodes[0].eplister, true);
    assert.match(episodes[0].title, /Imperial Path/);
  });

  it("extractSeriesEpisodes marks a broken-source episode URL unavailable instead of dropping its number (Perfect World ep 9, 2026-12-08)", () => {
    const html =
      '<div class="eplister"><ul>' +
      '<li><a href="https://animxin.asia/perfect-world-wanmei-shijie-episode-8-subtitle/">' +
      '<div class="epl-num">8</div><div class="epl-title">Perfect World Episode 8 Subtitle</div></a></li>' +
      '<li><a href="https://animxin.asia/animxin/">' +
      '<div class="epl-num">9</div><div class="epl-title">Perfect World Episode 9 Subtitle</div></a></li>' +
      '<li><a href="https://animxin.asia/perfect-world-wanmei-shijie-episode-10-subtitle/">' +
      '<div class="epl-num">10</div><div class="epl-title">Perfect World Episode 10 Subtitle</div></a></li>' +
      '<li><a href="https://animxin.asia/perfect-world-wanmei-shijie-hiatus/">' +
      '<div class="epl-num">Hiatus</div><div class="epl-title">Episode Hiatus</div></a></li></ul></div>';
    const episodes = extractSeriesEpisodes(html, "https://animxin.asia/anime/perfect-world-wanmei-shijie/", "animxin");
    assert.deepEqual(episodes.map((e) => e.episodeNumber), [8, 9, 10]);
    assert.equal(episodes.find((e) => e.episodeNumber === 9).unavailable, true);
    assert.equal(episodes.find((e) => e.episodeNumber === 8).unavailable, undefined);
    const kept = sanitizeStoredEpisodes(episodes.map((e) => ({ ...e, videoId: "DM_" + e.episodeNumber, sourceUrl: e.url })));
    assert.deepEqual(kept.map((e) => e.episodeNumber), [8, 9, 10]);
  });
});


describe("Final batch: humanizeSlug + bare WIT episode titles (2026-12-08)", () => {
  it("humanizes slugs into readable titles", () => {
    assert.equal(humanizeSlug("shinseiki-evangelion"), "Shinseiki Evangelion");
    assert.equal(humanizeSlug("yuu☆yuu☆hakusho"), "Yuu Yuu Hakusho");
    assert.equal(humanizeSlug("slam-dunk"), "Slam Dunk");
    assert.equal(humanizeSlug("dragon-ball-z"), "Dragon Ball Z");
    assert.equal(humanizeSlug("one-piece-مترجم"), "One Piece");
    assert.equal(humanizeSlug(""), "");
  });

  it("prefixes bare episode titles with the series name from the URL", () => {
    const results = [
      { providerId: "witanime", title: "الحلقة 24", url: "https://witanime.onl/episode/shinseiki-evangelion-الحلقة-24-مترجمة/", thumbnail: "", kind: "episode" },
      { providerId: "witanime", title: "الحلقة 1", url: "https://witanime.onl/episode/the-first-slam-dunk-الحلقة-1-مترجمة-episode/", thumbnail: "", kind: "episode" },
      { providerId: "witanime", title: "One Piece الحلقة 1158", url: "https://witanime.onl/episode/one-piece-الحلقة-1158-مترجمة/", thumbnail: "", kind: "episode" },
      { providerId: "witanime", title: "Naruto Shippuden", url: "https://witanime.onl/anime/naruto-shippuuden/", thumbnail: "", kind: "series" },
    ];
    fixBareEpisodeTitles(results, "witanime");
    assert.equal(results[0].title, "Shinseiki Evangelion — الحلقة 24");
    assert.equal(results[1].title, "The First Slam Dunk — الحلقة 1");
    assert.equal(results[2].title, "One Piece الحلقة 1158");
    assert.equal(results[3].title, "Naruto Shippuden");
  });

  it("searchProviderCatalog titles bare WIT episode rows", async () => {
    const html =
      '<html><body>' +
      '<a href="https://witanime.onl/episode/shinseiki-evangelion-الحلقة-24-مترجمة/">الحلقة 24</a>' +
      '<a href="https://witanime.onl/anime/shinseiki-evangelion/">Shinseiki Evangelion</a>' +
      '</body></html>';
    const result = await searchProviderCatalog("witanime", "evangelion", async () => ({
      ok: true, status: 200, url: "https://witanime.onl/?s=evangelion", text: async () => html,
    }));
    const episode = result.results.find((r) => r.kind === "episode");
    assert.ok(episode, "episode result present");
    assert.equal(episode.title, "Shinseiki Evangelion — الحلقة 24");
  });
});

describe("Final batch P10e: synopsis boilerplate rejection (2026-12-08)", () => {
  it("rejects the AnimXin download boilerplate instead of returning it as a synopsis", () => {
    const html =
      '<html><head><meta property="og:description" content="Shrouding the Heavens Episode 10 Subtitle Indonesia, English, Arabic" /></head><body>' +
      '<div class="entry-content">Download Shrouding the Heavens Episode 10 Indonesia, English Sub. Terabox Mirror Mediafire. ' +
      "don't forget to click Like and Share this video. Thanks for watching.</div></body></html>";
    assert.equal(extractProviderSynopsis(html), "");
  });

  it("returns a real English synopsis untouched", () => {
    const html =
      '<html><body><div class="entry-content">Ye Fan is a young man who embarks on a journey to become the strongest cultivator in the world, facing ancient clans and heavenly tribulations along the way.</div></body></html>';
    assert.match(extractProviderSynopsis(html), /^Ye Fan is a young man/);
  });

  it("prefers the English section over an Indonesian section that precedes it", () => {
    const html =
      '<html><body><div class="entry-content">Indonesia Ye Fan adalah seorang pemuda yang memulai perjalanan panjang yang penuh bahaya dan tantangan besar. ' +
      "English Ye Fan is a young man who embarks on a journey to become the strongest cultivator in the world, facing ancient clans and heavenly tribulations.</div></body></html>";
    assert.match(extractProviderSynopsis(html), /^Ye Fan is a young man/);
    assert.ok(!extractProviderSynopsis(html).includes("adalah seorang pemuda"), "Indonesian section must not leak into the synopsis");
  });

  it("isSynopsisBoilerplate flags download mirrors and click-bait reminders", () => {
    assert.ok(isSynopsisBoilerplate("Download One Piece Episode 5 Indonesia, English Sub Terabox"));
    assert.ok(isSynopsisBoilerplate("Watch the episode now. don't forget to click Like and Share!"));
    assert.ok(!isSynopsisBoilerplate("Ye Fan travels the starry sky seeking the path to immortality."));
  });
});

describe("Final batch: bare movie-page episode rows (2026-12-08)", () => {
  it("titles a bare الحلقة 1 row that links to an /anime-movies/ page", () => {
    const results = [
      { providerId: "witanime", title: "الحلقة 1", url: "https://witanime.onl/anime-movies/%d9%81%d9%8a%d9%84%d9%85-the-first-slam-dunk/", thumbnail: "", kind: "episode" },
    ];
    fixBareEpisodeTitles(results, "witanime");
    assert.equal(results[0].title, "The First Slam Dunk — الحلقة 1");
  });

  it("humanizeSlug strips فيلم from a movie slug", () => {
    assert.equal(humanizeSlug("فيلم-the-first-slam-dunk"), "The First Slam Dunk");
  });
});

describe("Final batch: episode pagination survives percent-encoding case (2026-12-08)", () => {
  it("counts /page/ links when the slug's percent-encoding differs in case", () => {
    const html =
      '<html><body>' +
      '<a href="https://witanime.onl/anime/yuu%e2%98%86yuu%e2%98%86hakusho/page/2/">2</a>' +
      '<a href="https://witanime.onl/anime/yuu%e2%98%86yuu%e2%98%86hakusho/page/3/">3</a>' +
      '</body></html>';
    // محلل URL يرمّز ☆ بهكس كبير %E2%98%86 بينما الصفحة تكتبها صغيرة.
    assert.equal(seriesEpisodePageCount(html, "https://witanime.onl/anime/yuu%E2%98%86yuu%E2%98%86hakusho/"), 3);
    assert.equal(seriesEpisodePageCount(html, "https://witanime.onl/anime/yuu☆yuu☆hakusho/"), 3);
  });
});

describe("blocked embeds + player order + slug title", () => {




  it("validatePlayersDetailed drops a copyright-blocked ok.ru embed and a Cloudflare-challenged Rumble embed", async () => {
    const players = [
      { playerType: "okru", okruVideoId: "19012139289159", embedUrl: "https://ok.ru/videoembed/19012139289159", label: "Ok.ru 1" },
      { playerType: "rumble", rumbleVideoId: "v7h0zxo", embedUrl: "https://rumble.com/embed/v7h0zxo/?pub=4qfz5q", label: "Rumble 1" },
      { playerType: "share4max", embedUrl: "https://share4max.example/iframe/VnjFsoOYPadOD", label: "Share4Max" },
      { playerType: "videa", videaVideoId: "AbCdEf1234567890", embedUrl: "https://videa.hu/player?v=AbCdEf1234567890", label: "Videa" },
    ];
    const detailed = await validatePlayersDetailed(players, async (url) => {
      const target = String(url);
      if (target.includes("ok.ru/videoembed/19012139289159")) {
        return new Response('<div class="vp_video_stub_txt">Видео заблокировано из-за нарушений авторских прав</div><script>OK.VideoPlayer.yandexError(\'copyrightsRestricted\')</script>', { status: 200, headers: { "Content-Type": "text/html" } });
      }
      if (target.includes("rumble.com/embed/v7h0zxo")) {
        return new Response('<html><head><title>Just a moment...</title></head><body><script src="https://challenges.cloudflare.com/turnstile/v0/api.js"></script></body></html>', { status: 403, headers: { "Content-Type": "text/html" } });
      }
      return new Response("<html><body>player</body></html>", { status: 200, headers: { "Content-Type": "text/html" } });
    });
    assert.equal(detailed.players.length, 1);
    assert.equal(detailed.players[0].playerType, "videa", "the only playable player survives; Share4Max banned");
    assert.deepEqual(
      detailed.dropped.map((entry) => entry.playerType + ":" + entry.reason).sort(),
      ["okru:blocked", "rumble:blocked", "share4max:blocked"]
    );
    assert.ok(detailed.dropped.every((entry) => entry.reasonLabel));
  });


  it("fetchProviderSeries probes the next donghua episode when the source list lags (ATS 574)", async () => {
    const page = (eps) => "<html><head><title>Against the Sky Supreme</title></head><body>" +
      eps.map((n) => '<a href="https://animxin.asia/against-the-sky-supreme-episode-' + n + '-indonesia-english-sub/">Against the Sky Supreme Episode ' + n + "</a>").join("") +
      "</body></html>";
    const series = await fetchProviderSeries("animxin", "https://animxin.asia/againts-the-sky-supreme/", async (url) => {
      const target = String(url);
      if (target.includes("episode-574")) {
        return new Response("<html><head><title>Against the Sky Supreme Episode 574 Indonesia English Sub</title></head><body>player</body></html>", { status: 200 });
      }
      if (target.includes("episode-575")) return new Response("not found", { status: 404 });
      return new Response(page([572, 573]), { status: 200 });
    });
    assert.deepEqual(series.episodes.map((e) => e.episodeNumber), [572, 573, 574]);
  });

  it("validatePlayersDetailed orders verified players by type reliability: ok.ru above Rumble above Odysee", async () => {
    const players = [
      { playerType: "odysee", embedUrl: "https://odysee.com/$/embed/x:1", label: "Odysee 1" },
      { playerType: "embed", embedUrl: "https://voe.sx/e/abc", label: "Voe" },
      { playerType: "rumble", embedUrl: "https://rumble.com/embed/v1/", label: "Rumble 1" },
      { playerType: "okru", embedUrl: "https://ok.ru/videoembed/1", label: "Ok.ru 1" },
    ];
    const detailed = await validatePlayersDetailed(players, async () => new Response("<html>player</html>", { status: 200 }));
    assert.deepEqual(detailed.players.map((p) => p.playerType), ["okru", "embed", "rumble", "odysee"]);
  });

  it("stripSlugGibberishSuffix drops a vowel-less random slug suffix and keeps real words", () => {
    assert.equal(stripSlugGibberishSuffix("Naruto Shippuuden Sgtfr"), "Naruto Shippuuden");
    assert.equal(stripSlugGibberishSuffix("One Piece Gfjgfh"), "One Piece");
    assert.equal(stripSlugGibberishSuffix("Dragon Ball Z Kai"), "Dragon Ball Z Kai");
    assert.equal(stripSlugGibberishSuffix("Naruto Uef"), "Naruto Uef", "vowel-ful gibberish cannot be told from a real word — only the live page title fixes it");
    assert.equal(stripSlugGibberishSuffix("Sgtfr"), "Sgtfr");
    assert.equal(stripSlugGibberishSuffix(""), "");
  });

  it("humanizeSlug drops the random suffix when deriving a title from a slug", () => {
    assert.equal(humanizeSlug("naruto-shippuuden"), "Naruto Shippuuden");
    assert.equal(humanizeSlug("one-piece"), "One Piece");
  });
});


describe("mergePlayerLists owner ordering + banned servers (2026-12-14)", () => {
  it("working WIT players first, Mega/Ok.ru not default, Share4Max/Mp4upload dropped", () => {
    const merged = mergePlayerLists(
      [
        { playerType: "okru", okruVideoId: "111111", label: "Ok.ru", sourceProviderId: "witanime", sourceProviderName: "WIT" },
        { playerType: "embed", embedUrl: "https://mp4upload.com/embed-x.html", label: "Mp4upload", sourceProviderId: "witanime", sourceProviderName: "WIT" },
        { playerType: "videa", videaVideoId: "AbCdEf1234567890", label: "Videa", serverName: "videa", sourceProviderId: "witanime", sourceProviderName: "WIT" },
      ],
      [
        { playerType: "embed", embedUrl: "https://megamax.me/e/abc", label: "MegaMax", serverName: "megamax", sourceProviderId: "witanime", sourceProviderName: "WIT" },
        { playerType: "share4max", share4maxVideoId: "abc123", label: "Share4Max", sourceProviderId: "witanime", sourceProviderName: "WIT" },
      ]
    );
    assert.equal(merged[0].serverName, "videa", "healthy WIT server is default");
    assert.ok(merged.slice(1).every((p) => isBadDefaultPlayer(p)), "MegaMax/Ok.ru are manual-only");
    assert.ok(!merged.some((p) => /share4max|mp4upload/i.test(p.label || "")), "banned servers never appear");
  });
  it("isBadDefaultPlayer: Mega/.shop/blocked/Ok.ru never default; healthy WIT is", () => {
    assert.equal(isBadDefaultPlayer({ playerType: "embed", serverName: "megamax", label: "MegaMax", embedUrl: "https://megamax.me/e/x" }), true);
    assert.equal(isBadDefaultPlayer({ playerType: "embed", serverName: "mega", label: "Mega", embedUrl: "https://mega" + ".nz/embed/x" }), true);
    assert.equal(isBadDefaultPlayer({ playerType: "embed", serverName: "private", label: "Private", embedUrl: "https://x.y.shop/a" }), true);
    assert.equal(isBadDefaultPlayer({ playerType: "okru", label: "Ok.ru", sourceProviderId: "witanime" }), true);
    assert.equal(isBadDefaultPlayer({ playerType: "embed", label: "Voe", blocked: true, embedUrl: "https://voe.sx/e/x" }), true);
    assert.equal(isBadDefaultPlayer({ playerType: "embed", label: "Uqload", verified: true, sourceProviderId: "witanime", embedUrl: "https://uqload.is/e/x" }), false);
    assert.equal(isBannedPlayer({ playerType: "embed", label: "Mp4upload", embedUrl: "https://mp4upload.com/embed-x" }), true);
    assert.equal(isBannedPlayer({ playerType: "embed", label: "Leech", embedUrl: "https://share4max.com/e/x" }), true);
    assert.equal(isBannedPlayer({ playerType: "embed", label: "Private", embedUrl: "https://x.y.shop/a" }), true);
  });
  it("mergePlayerLists: unverified WIT embed above Mega/Ok.ru; megamax deduped", () => {
    const merged = mergePlayerLists(
      [
        { playerType: "embed", embedUrl: "https://megamax.me/iframe/abc", label: "MegaMax", serverName: "megamax", sourceProviderId: "witanime" },
        { playerType: "embed", embedUrl: "https://megamax.me/e/abc", label: "MegaMax", serverName: "megamax 2", sourceProviderId: "witanime" },
        { playerType: "embed", embedUrl: "https://voe.sx/e/wit", label: "Voe", sourceProviderId: "witanime" },
      ],
      [
        { playerType: "okru", okruVideoId: "222", label: "Ok.ru", verified: true, sourceProviderId: "witanime" },
      ]
    );
    assert.equal(merged[0].label, "Voe", "unverified WIT embed still beats Mega/Ok.ru");
    assert.equal(merged.filter((p) => /megamax/i.test(p.label)).length, 1, "same MegaMax video once");
    assert.ok(isBadDefaultPlayer(merged[merged.length - 1]));
  });
  it("validatePlayersDetailed probes embed players: 404/challenge kept as blocked last choices, clean 200 verified", async () => {
    const players = [
      { playerType: "embed", label: "Voe", serverName: "voe.sx", embedUrl: "https://voe.sx/e/dead" },
      { playerType: "embed", label: "Doodstream", serverName: "DoodStream", embedUrl: "https://playmogo.com/e/challenged" },
      { playerType: "embed", label: "Uqload", serverName: "uqload", embedUrl: "https://uqload.is/e/live" },
    ];
    const detailed = await validatePlayersDetailed(players, async (url) => {
      const u = String(url);
      if (u.includes("voe.sx")) return new Response("not found", { status: 404 });
      if (u.includes("playmogo")) return new Response("<title>Just a moment...</title>", { status: 403 });
      return new Response("<html>player</html>", { status: 200 });
    });
    assert.equal(detailed.players.length, 3, "blocked embeds stay as manual choices, page does not break");
    assert.equal(detailed.players[0].label, "Uqload");
    assert.equal(detailed.players[0].verified, true);
    assert.ok(detailed.players.slice(1).every((p) => p.blocked === true && isBadDefaultPlayer(p)));
  });

  it("extractSeriesEpisodes drops WIT movie pages from episode lists (One Piece 1203/1204)", () => {
    const html =
      '<a href="https://witanime.onl/episode/one-piece-1180/">الحلقة 1180</a>' +
      '<a href="https://witanime.onl/anime/one-piece-movie-08-episode-of-alabasta/">One Piece Movie 08: Episode of Alabasta</a>' +
      '<a href="https://witanime.onl/anime/one-piece-movie-09-episode-of-chopper-plus/">One Piece Movie 09: Episode of Chopper Plus</a>';
    const episodes = extractSeriesEpisodes(html, "https://witanime.onl/anime/one-piece/", "witanime");
    assert.deepEqual(episodes.map((e) => e.episodeNumber), [1180]);
    const cleaned = sanitizeStoredEpisodes([
      { videoId: "DM_a", title: "الحلقة 1180", sourceUrl: "https://witanime.onl/episode/one-piece-1180/", episodeNumber: 1180 },
      { videoId: "DM_b", title: "One Piece Movie 09: Episode of Chopper Plus", sourceUrl: "https://witanime.onl/anime/one-piece-movie-09-episode-of-chopper-plus/", episodeNumber: null },
    ]);
    assert.deepEqual(cleaned.map((e) => e.episodeNumber), [1180]);
  });

});


describe("WIT source status/year/type extraction", () => {
  it("reads explicit airing and completed status without guessing", () => {
    assert.deepEqual(
      extractProviderSeriesMeta("<div>النوع: مسلسل</div><div>حالة الأنمي: يعرض الآن</div><div>سنة العرض: 1999</div>", "witanime"),
      { status: "airing", year: 1999, type: "مسلسل" }
    );
    assert.deepEqual(
      extractProviderSeriesMeta("<div>النوع: مسلسل</div><div>حالة الأنمي: مكتمل</div><div>سنة العرض: 1989</div>", "witanime"),
      { status: "completed", year: 1989, type: "مسلسل" }
    );
    assert.deepEqual(
      extractProviderSeriesMeta("<title>Example</title>", "witanime"),
      { status: null, year: null, type: null }
    );
  });
});

describe("WIT long-series REST episode completion", () => {
  it("merges all mirror episodes when the series page truncates at 50", async () => {
    const pageEpisodes = Array.from({ length: 50 }, (_, i) =>
      '<a href="/episode/one-piece-' + (i + 1) + '/">One Piece الحلقة ' + (i + 1) + '</a>'
    ).join("");
    const page = "<title>One Piece</title><p>يعرض الآن النوع: مسلسل سنة العرض: 1999</p>" + pageEpisodes;
    const fetched = [];
    const series = await fetchProviderSeries("witanime", "https://witanime.onl/anime/one-piece/", async (url) => {
      const target = String(url);
      fetched.push(target);
      if (target.includes("/wp-json/wp/v2/anime?slug=one-piece")) {
        return Response.json([{ id: 10, count: 52, name: "One Piece", slug: "one-piece", link: "https://witanime.onl/anime/one-piece/" }]);
      }
      if (target.includes("/wp-json/wp/v2/episode?anime=10")) {
        return Response.json([50, 51, 52].map((n) => ({
          link: "https://witanime.onl/episode/one-piece-" + n + "/",
          slug: "one-piece-" + n,
          title: { rendered: "One Piece الحلقة " + n + " مترجمة" },
        })));
      }
      return new Response(page, { status: 200 });
    });
    assert.equal(series.episodeCount, 52);
    assert.deepEqual(series.episodes.slice(-3).map((e) => e.episodeNumber), [50, 51, 52]);
    assert.equal(series.status, "airing");
    assert.ok(fetched.some((u) => u.includes("/wp-json/wp/v2/episode?anime=10") && u.includes("orderby=id")), "WIT mirror REST episodes are used with stable pagination");
    assert.ok(!fetched.some((u) => /anime4up|animee4up|shahiid/i.test(u)), "no removed provider is fetched");
  });
});
