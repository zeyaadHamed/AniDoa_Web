/**
 * AniDoa — tests/ui.test.js
 * اختبارات دخان (Smoke Tests) لواجهات src/ui.js.
 * Node built-ins فقط — بدون أي اعتماديات.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { renderHome, renderExternalWatchPage, renderErrorPage, renderLibraryPage, renderSeriesPage, logoSVG, witClientEpisodeUrl } from "../src/ui.js";

const SAMPLE_SERIES = {
  playlistId: "SRC_" + "a".repeat(24),
  title: "Test Series",
  thumbnail: "https://example.com/poster.jpg",
  episodeCount: 2,
  truncated: false,
};

const SAMPLE_EPISODES = [
  { videoId: "DM_" + "b".repeat(24), title: "Episode One", thumbnail: "", position: 0, publishedAt: "" },
  { videoId: "DM_" + "c".repeat(24), title: "Episode Two", thumbnail: "", position: 1, publishedAt: "" },
];

describe("logoSVG", () => {
  it("returns an inline SVG with the Qi gradient", () => {
    const svg = logoSVG(40);
    assert.ok(svg.includes("<svg"));
    assert.ok(svg.includes("qiGrad"));
    assert.ok(svg.includes("#FF7A1A"), "AnimeFox theme 2026-12-14: orange is the brand gradient start");
    assert.ok(svg.includes("#F59E0B"));
  });
});

describe("renderHome", () => {
  it("renders the library; search lives in the libraries, not on home (owner 2026-12-13)", () => {
    const html = renderHome([SAMPLE_SERIES]);
    assert.ok(html.includes("<svg"), "logo SVG missing");
    assert.ok(html.includes("ارتقِ إلى"), "cultivation hero missing");
    assert.ok(html.includes("WIT"), "WIT source badge missing");
    assert.ok(!html.includes("Anime4Up") && !html.includes("Shahiid"), "removed anime sources must not appear on home");
    assert.ok(html.includes("AnimXin"), "Animxin source badge missing");
    assert.ok(html.includes("Test Series"), "series title missing");
    assert.ok(!html.includes('id="searchInput"'), "home search input must be gone");
    assert.ok(!html.includes('id="catalogSearch"'), "home catalog search must be gone");
    assert.ok(!html.includes('class="header-search"'), "header search must be gone");
    assert.ok(html.includes("/login"), "login link missing");
    assert.ok(html.includes("/register"), "register link missing");
    assert.ok(html.includes("/watch?playlist=" + SAMPLE_SERIES.playlistId), "watch link missing");
    assert.ok(!html.includes('id="ytAddForm"'), "YouTube playlist add form must be gone");
    assert.ok(!html.includes('id="ytPlaylistUrl"'), "YouTube playlist URL input must be gone");
    assert.ok(!html.includes("youtube-panel"), "YouTube panel must be gone");
    assert.ok(!html.includes("youtube.com"), "no youtube.com references on home");
    assert.ok(!html.includes("youtu.be"), "no youtu.be references on home");
    assert.ok(html.includes('id="refreshLatestBtn"'), "refresh-latest button missing");
    assert.ok(html.includes('id="syncStatus"'), "sync status element missing");
    assert.ok(!html.includes("catalogAdminSecret"), "admin password field must be gone");
    assert.ok(!html.includes('type="password"'), "no password inputs anywhere on home");
    // Homepage rebuild: 4 swipers, no old panels, no raw provider errors.
    assert.ok(html.includes('id="swiperAnime"'), "anime latest swiper missing");
    assert.ok(html.includes('id="swiperDonghua"'), "donghua latest swiper missing");
    assert.ok(html.includes('id="swiperPopular"'), "popular swiper missing");
    assert.ok(html.includes('id="swiperTopRated"'), "top-rated swiper missing");
    assert.ok(html.includes("أحدث حلقات الأنمي"), "anime swiper title missing");
    assert.ok(html.includes("أحدث حلقات الدونغهوا"), "donghua swiper title missing");
    assert.ok(html.includes("الرائج هذا الموسم"), "popular swiper title missing");
    assert.ok(html.includes("أعلى تقييم"), "top-rated swiper title missing");
    assert.ok(html.includes("/api/catalog/popular?provider=animxin"), "popular data source missing");
    assert.ok(!html.includes('id="trending-panel"'), "old trending panel must be gone");
    assert.ok(!html.includes('id="latest-panel"'), "old latest list panel must be gone");
    assert.ok(!html.includes("أخطاء: "), "raw provider errors must not be printed on the homepage");
    assert.ok(!html.includes("HTTP 403"), "raw HTTP errors must not be printed on the homepage");
    // Owner 2026-12-13 evening: account sections live on /account,
    // not home; header carries an avatar button; no latest nav link.
    const accountHtml = renderHome([SAMPLE_SERIES], { user: { username: "ziad" } });
    assert.ok(accountHtml.includes('href="/account"'), "avatar account link missing");
    assert.ok(accountHtml.includes("avatar-circle"), "avatar circle missing");
    assert.ok(!accountHtml.includes("آخر مشاهدة"), "history section must move off home");
    assert.ok(!html.includes("/#latest-swipers"), "latest nav link must be gone");
  });

  it("shows the truncated badge when a series is capped at 2000 episodes", () => {
    const html = renderHome([{ ...SAMPLE_SERIES, truncated: true }]);
    assert.ok(html.includes("أول 2000 حلقة"));
  });

  it("shows an empty state when the library is empty", () => {
    const html = renderHome([]);
    assert.ok(html.includes("لا توجد مسلسلات بعد"));
  });

  it("offers removing a series from the library and labels resume as استئناف المشاهدة (2026-12-08)", () => {
    const html = renderHome([SAMPLE_SERIES]);
    assert.ok(html.includes('data-remove-playlist="' + SAMPLE_SERIES.playlistId + '"'), "remove button missing on library card");
    assert.ok(html.includes("حذف"), "remove button label missing");
    assert.ok(html.includes("استئناف المشاهدة"), "resume button must say استئناف المشاهدة");
    assert.ok(!html.includes(">متابعة</button>"), "ambiguous متابعة label must be gone");
    assert.ok(html.includes("method: 'DELETE'"), "remove handler must call DELETE");
    assert.ok(html.includes("/api/series?playlistId="), "remove handler must target the series endpoint");
  });

  it("library pages carry scoped search + genre/source/order filters (owner 2026-12-13)", () => {
    const donghua = renderLibraryPage("donghua", [], { pageItems: [], totalCount: 0, totalPages: 1, page: 1 });
    assert.ok(donghua.includes('id="librarySearch"'), "donghua library search missing");
    assert.ok(donghua.includes('SEARCH_SCOPE = "donghua"'), "donghua search must scope to donghua sources");
    assert.ok(donghua.includes('name="genre"'), "genre filter missing");
    assert.ok(donghua.includes('name="order"'), "order filter missing");
    const anime = renderLibraryPage("anime", [], { pageItems: [], totalCount: 0, totalPages: 1, page: 1 });
    assert.ok(anime.includes('SEARCH_SCOPE = "anime"'), "anime search must scope to anime sources");
    assert.ok(anime.includes('name="source"'), "source filter missing");
    assert.ok(anime.includes("attempt < 2"), "search retry loop missing");
  });
});

describe("renderExternalWatchPage", () => {
  const externalSeries = {
    playlistId: "SRC_" + "a".repeat(24),
    title: "External Donghua",
    providerId: "animxin",
    thumbnail: "https://example.com/poster.jpg",
  };
  const externalEpisodes = [
    { videoId: "DM_" + "b".repeat(24), title: "Episode One", position: 0 },
    { videoId: "DM_" + "c".repeat(24), title: "Episode Two", position: 1 },
  ];
  const externalPlayer = {
    playerId: "xhojl",
    dailymotionVideoId: "k3bfVnc1ZofnF7Nb81E",
    episodeUrl: "https://animxin.asia/episode-1/",
  };
  const html = renderExternalWatchPage(externalSeries, externalEpisodes[0], externalEpisodes, externalPlayer);

  it("plays ONLY provider players inside AniDoa — no YouTube player anywhere", () => {
    assert.ok(html.includes("geo.dailymotion.com/player/"), "Dailymotion player missing");
    assert.ok(!html.includes("iframe_api"), "YouTube IFrame API must be gone");
    assert.ok(!html.includes("youtube.com"), "no youtube.com references in the watch page");
    assert.ok(!html.includes("youtu.be"), "no youtu.be references in the watch page");
    assert.ok(!html.includes("YT.Player"), "no YT.Player in the watch page");
    assert.ok(html.includes('id="subtitleOverlay"'), "subtitle overlay missing");
    assert.ok(html.includes('id="subtitleText"'), "subtitle text element missing");
  });

  it("includes the subtitle sync and font controls", () => {
    assert.ok(html.includes('id="syncPlus"'), "sync + button missing");
    assert.ok(html.includes('id="syncMinus"'), "sync - button missing");
    assert.ok(html.includes('id="fontUp"'), "font size up missing");
    assert.ok(html.includes('id="fontDown"'), "font size down missing");
  });

  it("includes the manual form WITHOUT any admin password field", () => {
    assert.ok(html.includes('id="manualBox"'), "manual box missing");
    assert.ok(!html.includes('id="manualAdminSecret"'), "admin password field must be gone");
    assert.ok(!html.includes('type="password"'), "no password inputs in the watch page");
    assert.ok(!html.includes("adminSecret"), "no admin secret references in the watch page");
    assert.ok(html.includes('id="srtFile"'), "SRT file input missing");
    assert.ok(html.includes('id="srtText"'), "SRT paste area missing");
    assert.ok(html.includes('id="manualBtn"'), "manual translate button missing");
  });

  it("includes the SRT download button", () => {
    assert.ok(html.includes('id="downloadSrtBtn"'), "SRT download button missing");
    assert.ok(html.includes("تحميل الترجمة (.srt)"), "SRT download label missing");
  });

  it("sends the playlist param when fetching subtitles", () => {
    assert.ok(html.includes("/api/subtitles?videoId="), "subtitles fetch URL missing");
    assert.ok(html.includes("&playlist="), "playlist param missing from subtitles fetch");
  });

  it("offers a subtitle-source choice (Dailymotion Arabic vs AniDoa AI) and passes dmVideoId", () => {
    assert.ok(html.includes('id="srcDmBtn"'), "Dailymotion source button missing");
    assert.ok(html.includes('id="srcAiBtn"'), "AniDoa source button missing");
    assert.ok(html.includes("التلقائية من Dailymotion"), "Dailymotion source label missing");
    assert.ok(html.includes("ترجمة AniDoa"), "AniDoa source label missing");
    assert.ok(html.includes("dmVideoId="), "dmVideoId missing from subtitles fetch");
    assert.ok(html.includes("setSubtitleSource"), "subtitle source switcher missing");
    assert.ok(html.includes("updateSubtitleSourceUI"), "subtitle source UI updater missing");
  });

  it("marks the player with an Arabic track on its chip", () => {
    const multiHtml = renderExternalWatchPage(
      externalSeries,
      externalEpisodes[0],
      externalEpisodes,
      {
        players: [
          { playerId: "xhojl", playerType: "dailymotion", dailymotionVideoId: "k3jreOVJV3xNNJNgw38", label: "Dailymotion", hasArabicTrack: false, verified: true },
          { playerId: "xhojl", playerType: "dailymotion", dailymotionVideoId: "k7eni3msyGj23aNgt3s", label: "Dailymotion", hasArabicTrack: true, verified: true },
        ],
        selectedPlayerIndex: 1,
      }
    );
    assert.ok(multiHtml.includes("عربي ✓"), "Arabic track marker missing on player chip");
  });

  it("shows next/previous navigation and the episode list", () => {
    assert.ok(html.includes("الحلقة التالية"), "next episode button missing");
    assert.ok(html.includes("الحلقة السابقة"), "previous episode button missing");
    assert.ok(html.includes("Episode One"), "episode list missing");
    assert.ok(html.includes("Episode Two"), "episode list missing");
  });

  it("renders the redesigned series page: hero, episode grid, relations sections", () => {
    assert.ok(html.includes('class="series-hero"'), "series hero missing");
    assert.ok(html.includes('class="series-poster"'), "series poster missing");
    assert.ok(html.includes('id="seriesSynopsis"'), "synopsis container missing");
    assert.ok(html.includes('class="ep-grid"'), "numbered episode grid missing");
    assert.ok(!html.includes('id="seriesSections"'), "relations belong on series page only");
  });

  it("shows a note when the series is truncated at 2000 episodes", () => {
    const truncatedHtml = renderExternalWatchPage(
      { ...externalSeries, truncated: true },
      externalEpisodes[0],
      externalEpisodes,
      externalPlayer
    );
    assert.ok(truncatedHtml.includes("2000 حلقة"));
  });

  it("offers both subtitle sources for AnimeXin instead of forcing one (2026-12-08)", () => {
    assert.ok(html.includes('id="srcDmBtn"'), "Dailymotion source choice missing");
    assert.ok(html.includes('id="srcAiBtn"'), "AniDoa source choice missing");
    assert.ok(html.includes("overlayEnabled=false"), "DM source must disable the AI overlay (no double Arabic)");
  });

  it("applies the caption offset with the correct sign (2026-12-08)", () => {
    // The +34.6s offset must DELAY overlay cues (they were ~34s early):
    // renderCue matches when time-offset is inside the cue, never time+offset.
    assert.ok(html.includes("time-offset>="), "renderCue must subtract the offset");
    assert.ok(html.includes("time-offset<="), "renderCue must subtract the offset");
    assert.ok(!html.includes("time+offset"), "old time+offset rendered cues ~35s early (1:05 screenshot)");
  });

  it("shows an honest gap note instead of silently blanking the overlay between cues (Batch G, 2026-12-09)", () => {
    // فحص 2026-12-09: الحلقة 192 فيها فجوة ترجمة 42.1–77.7ث فبدا
    // المؤقت يعمل بلا سطور — الفجوة الآن تُعرض بعدّاد تنازلي أو
    // "لا ترجمة في هذا المقطع" بدل الفراغ الصامت.
    assert.ok(html.includes("الترجمة التالية بعد"), "renderCue must show the next line's time during a cue gap");
    assert.ok(html.includes("لا ترجمة في هذا المقطع"), "a far next cue must say plainly there is no line in this part");
    assert.ok(html.includes("next.start"), "renderCue must track the next cue to measure the gap");
  });

  it("resolves the subtitle source from the server-known Arabic track before the player boots (2026-12-08)", () => {
    assert.ok(html.includes("hasArabicTrack === true"), "default must come from the server-validated track, not a lazy player check");
    assert.ok(html.includes("anidoa_subsrc_v2_"), "versioned choice key missing");
    assert.ok(!html.includes('"anidoa_subsrc_"+'), "old unversioned choice key must be gone (stale choices from the buggy build)");
    assert.ok(html.includes("updateSubtitleSourceUI();"), "source must resolve at script start, before the player exists");
  });

  it("starts with the AI overlay off until exactly one source is resolved (2026-12-08)", () => {
    assert.ok(html.includes("var overlayEnabled = false"), "overlay must start OFF — no double layer at load");
    assert.ok(html.includes("subtitleSourceResolved"), "resolve-once guard missing");
  });

  it("re-asserts the resolved source so the Dailymotion track cannot sneak back on (2026-12-08)", () => {
    assert.ok(html.includes("applySubtitleSource(subtitleSource)"), "periodic re-assert missing");
    assert.ok(html.includes("playerHasArabic||tracks.indexOf"), "player track list must OR into the server-known flag");
  });

  it("lets a loaded subtitle list clear the flag, but an empty list never does (2026-12-08)", () => {
    // The live list may be empty before subtitles load, so an empty list
    // must never clear the server-known Arabic flag; but a LOADED list
    // without Arabic is positive evidence the CURRENT player has no
    // Arabic track, so the DM button must follow it and disable.
    assert.ok(html.includes("syncArabicFromTracks"), "live track sync helper missing");
    assert.ok(
      html.includes('tracks.indexOf("ar")===-1){playerHasArabic=false;}'),
      "a loaded list without Arabic must clear the flag"
    );
    assert.ok(html.includes("if(playerHasArabic!==before){updateSubtitleSourceUI();}"), "button must refresh when the flag changes");
  });

  it("explains in the note when the current player has no Arabic track (2026-12-08)", () => {
    assert.ok(html.includes("المشغل الحالي لا يوفر مساراً عربياً"), "missing-Arabic explanation missing");
  });

  it("shifts downloaded SRT times by the caption offset (2026-12-08)", () => {
    assert.ok(html.includes("stamp(cue.start+offset)"), "downloaded SRT must match the video, not the YouTube timings");
    assert.ok(html.includes("stamp(cue.end+offset)"), "downloaded SRT must match the video, not the YouTube timings");
  });

  it("auto-enables the source Arabic track for WIT (genuine Arabic subs)", () => {
    const witHtml = renderExternalWatchPage(
      { ...externalSeries, providerId: "witanime" },
      externalEpisodes[0],
      externalEpisodes,
      externalPlayer
    );
    assert.ok(witHtml.includes("الترجمة العربية التلقائية من Dailymotion مفعّلة"));
  });
});

describe("renderErrorPage", () => {
  it("renders an Arabic error page with a home link", () => {
    const html = renderErrorPage("المسلسل غير موجود في مكتبة AniDoa", "اختر مسلسلاً من المكتبة.");
    assert.ok(html.includes("المسلسل غير موجود في مكتبة AniDoa"));
    assert.ok(html.includes('href="/"'));
  });
});


describe("renderExternalWatchPage", () => {
  it("renders a Dailymotion player, Arabic subtitle overlay, and manual SRT translation", () => {
    const html = renderExternalWatchPage(
      { playlistId: "SRC_" + "a".repeat(24), title: "External Donghua" },
      { videoId: "DM_" + "b".repeat(24), title: "Episode 1", sourceUrl: "https://animxin.asia/episode-1/" },
      [{ videoId: "DM_" + "b".repeat(24), title: "Episode 1", sourceUrl: "https://animxin.asia/episode-1/" }],
      { playerId: "xhojl", dailymotionVideoId: "k3bfVnc1ZofnF7Nb81E", episodeUrl: "https://animxin.asia/episode-1/" }
    );
    assert.ok(html.includes("geo.dailymotion.com/player/"));
    assert.ok(html.includes('id="subtitleOverlay"'));
    assert.ok(html.includes("/api/translate-manual"));
    assert.ok(!html.includes('id="manualAdminSecret"'), "admin password field must be gone");
    assert.ok(!html.includes("adminSecret"), "no admin secret references in the external watch page");
    assert.ok(html.includes('class="series-hero"'), "series hero missing");
    assert.ok(!html.includes('id="seriesSections"'), "relations belong on series page only");
  });

  it("offers a player switcher with verified badges and auto-advance to the next player", () => {
    const html = renderExternalWatchPage(
      { playlistId: "SRC_" + "a".repeat(24), title: "External Donghua" },
      { videoId: "DM_" + "b".repeat(24), title: "Episode 1", sourceUrl: "https://animxin.asia/episode-1/" },
      [{ videoId: "DM_" + "b".repeat(24), title: "Episode 1", sourceUrl: "https://animxin.asia/episode-1/" }],
      {
        players: [
          { playerType: "dailymotion", playerId: "xhojl", dailymotionVideoId: "k3bfVnc1ZofnF7Nb81E", embedUrl: "https://geo.dailymotion.com/player/xhojl.html?video=k3bfVnc1ZofnF7Nb81E", label: "Dailymotion", verified: true },
          { playerType: "videa", videaVideoId: "AbCdEf1234567890", embedUrl: "https://videa.hu/player?v=AbCdEf1234567890", label: "Videa", verified: false },
        ],
        selectedPlayerIndex: 0,
      }
    );
    assert.ok(html.includes("مصادر التشغيل"), "player choices label missing");
    assert.ok(html.includes('id="nextPlayerBtn"'), "try-next-player button missing");
    assert.ok(html.includes("tryNextPlayer"), "auto-advance function missing");
    assert.ok(html.includes("✓"), "verified badge missing");
    assert.ok(html.includes("&player=1"), "second player link missing");
  });

  it("renders a synchronized Videa player when its optional API key is configured", () => {
    const html = renderExternalWatchPage(
      { playlistId: "SRC_" + "a".repeat(24), title: "WIT Donghua" },
      { videoId: "DM_" + "b".repeat(24), title: "Episode 1", sourceUrl: "https://witanime.net/episode-1/" },
      [{ videoId: "DM_" + "b".repeat(24), title: "Episode 1", sourceUrl: "https://witanime.net/episode-1/" }],
      { playerType: "videa", videaVideoId: "AbCdEf1234567890", embedUrl: "https://videa.hu/player?v=AbCdEf1234567890", apiKey: "test-videa-key" }
    );
    assert.ok(html.includes('id="videa_player_iframe"'));
    assert.ok(html.includes("enableJsApi=1&amp;apiKey=test-videa-key"));
    assert.ok(html.includes("videa.hu/static/api/player_api_v1.0.3.js"));
    assert.ok(html.includes("getCurrentTime()"));
  });
});

describe("renderExternalWatchPage boot script", () => {
  const watchHtml = renderExternalWatchPage(
    { playlistId: "SRC_" + "a".repeat(24), title: "External Donghua", providerId: "animxin" },
    { videoId: "DM_" + "b".repeat(24), title: "Episode 1", sourceUrl: "https://animxin.asia/episode-1/" },
    [{ videoId: "DM_" + "b".repeat(24), title: "Episode 1", sourceUrl: "https://animxin.asia/episode-1/" }],
    { playerId: "xhojl", dailymotionVideoId: "k3bfVnc1ZofnF7Nb81E", episodeUrl: "https://animxin.asia/episode-1/" }
  );
  const scriptMatch = watchHtml.match(/<script>([\s\S]*?)<\/script>/);
  const script = scriptMatch ? scriptMatch[1] : "";

  it("emits a watch-page script that parses as valid JavaScript (no silent dead page)", () => {
    assert.ok(script.length > 1000, "watch script missing from the page");
    assert.doesNotThrow(
      () => new Function(script),
      "watch script must parse — a syntax error kills the player, the subtitles and every button"
    );
  });

  it("starts the player immediately instead of waiting on the subtitle fetch", () => {
    assert.ok(!script.includes("loadCachedSubtitles().then(startPlayer)"), "playback must not wait on subtitles");
    assert.ok(script.includes("loadCachedSubtitles();"), "subtitles must still load in parallel");
    assert.ok(script.includes("startPlayer();"), "player must start unconditionally");
    assert.ok(script.includes("try{updateSubtitleSourceUI();}catch(e){}"), "a subtitle-UI failure must not kill the boot");
  });

  it("auto-advances when the player library hangs instead of staying black forever", () => {
    assert.ok(script.includes("generic_player_iframe"), "Dailymotion iframe missing");
    
    const videaHtml = renderExternalWatchPage(
      { playlistId: "SRC_" + "a".repeat(24), title: "Videa Donghua", providerId: "animxin" },
      { videoId: "DM_" + "b".repeat(24), title: "Episode 1", sourceUrl: "https://animxin.asia/episode-1/" },
      [{ videoId: "DM_" + "b".repeat(24), title: "Episode 1", sourceUrl: "https://animxin.asia/episode-1/" }],
      { playerType: "videa", videaVideoId: "AbCdEf1234567890", embedUrl: "https://videa.hu/player?v=AbCdEf1234567890", apiKey: "test-videa-key" }
    );
    const videaScript = (videaHtml.match(/<script>([\s\S]*?)<\/script>/) || [null, ""])[1];
    assert.ok(videaScript.includes("videaWatchdog"), "Videa watchdog missing");
    assert.ok(videaScript.includes("clearTimeout(videaWatchdog)"), "Videa watchdog must clear once the player is ready");
    assert.doesNotThrow(() => new Function(videaScript), "Videa watch script must parse too");
  });

  it("never claims the video is verified before it actually plays", () => {
    assert.ok(!watchHtml.includes("تم التحقق من وجود الفيديو"), "static verified claim must be gone");
  });
});

describe("navigation and library pages", () => {
  it("home has links to both libraries and no source-status widget", () => {
    const html = renderHome([SAMPLE_SERIES]);
    assert.ok(html.includes('href="/library/donghua"'), "donghua library nav missing");
    assert.ok(html.includes('href="/library/anime"'), "anime library nav missing");
    assert.ok(!html.includes('href="/#latest-swipers"'), "latest nav link removed by owner request");
    assert.ok(!html.includes('class="header-search"'), "header search removed by owner request 2026-12-13");
    assert.ok(!html.includes("source-strip"), "unreliable source-status widget must be gone");
    assert.ok(!html.includes("حالة نطاقات المصادر"), "status widget label must be gone");
    assert.ok(!html.includes("api/providers"), "providers status fetch must be gone");
    assert.ok(html.includes('id="swiperPopular"'), "popular swiper replaces the old trending strip");
    assert.ok(html.includes('id="swiperTopRated"'), "top-rated swiper replaces the old trending strip");
    assert.ok(html.includes("/series?playlist=" + SAMPLE_SERIES.playlistId), "library card must link to the series page");
  });
});

describe("renderLibraryPage", () => {
  it("renders real series cards linking to series pages, with a filter", async () => {
    const { renderLibraryPage } = await import("../src/ui.js");
    const html = renderLibraryPage("donghua", [
      {
        providerId: "animxin",
        providerName: "AnimXin / AnimeXin",
        series: [
          { providerId: "animxin", title: "Renegade Immortal", url: "https://animexin.dev/renegade-immortal/", thumbnail: "https://animexin.dev/poster.jpg", kind: "series" },
          { providerId: "animxin", title: "Martial Master", url: "https://animexin.dev/anime/martial-master/", thumbnail: "", kind: "series" },
        ],
        fetchedAt: new Date().toISOString(),
        error: null,
      },
    ]);
    assert.ok(html.includes("مكتبة الدونغهوا"), "library title missing");
    assert.ok(html.includes("Renegade Immortal"), "series title missing");
    assert.ok(html.includes("/series?provider=animxin&amp;url=https%3A%2F%2Fanimexin.dev%2Frenegade-immortal%2F") || html.includes("/series?provider=animxin&url=https%3A%2F%2Fanimexin.dev%2Frenegade-immortal%2F"), "series page link missing");
    assert.ok(html.includes("/poster?u=https%3A%2F%2Fanimexin.dev%2Fposter.jpg"), "poster must go through the same-origin poster proxy");
    assert.ok(html.includes('id="librarySearch"'), "library scoped search missing (2026-12-13)");
    assert.ok(html.includes('href="/library/anime"'), "anime library nav missing");
  });

  it("shows provider errors honestly when a list is empty", async () => {
    const { renderLibraryPage } = await import("../src/ui.js");
    const html = renderLibraryPage("anime", [
      { providerId: "witanime", providerName: "WIT", series: [], fetchedAt: new Date().toISOString(), error: "witanime.site HTTP 403" },
    ]);
    assert.ok(html.includes("مكتبة الأنمي"), "anime library title missing");
    assert.ok(html.includes("WIT"), "provider error must name the provider");
    assert.ok(html.includes("WIT غير متاح حالياً"), "clean per-source notice missing");
    assert.ok(!html.includes("HTTP 403"), "raw HTTP error must not be printed to visitors");
    assert.ok(html.includes("لا توجد مسلسلات بعد"), "empty state missing");
  });

  it("renders the total count and pager when paginating the full index (Final batch)", async () => {
    const { renderLibraryPage } = await import("../src/ui.js");
    const pageItems = [
      { providerId: "witanime", providerName: "WIT", title: "One Piece", url: "https://witanime.site/anime/one-piece/", thumbnail: "", kind: "series" },
    ];
    const html = renderLibraryPage("anime", [
      { providerId: "witanime", providerName: "WIT", series: pageItems, fetchedAt: new Date().toISOString(), error: null },
    ], { page: 1, totalPages: 42, totalCount: 2459, pageItems, basePath: "/library/anime" });
    assert.ok(html.includes("المكتبة: 2459 عمل"), "total count missing");
    assert.ok(html.includes("الصفحة 1 من 42"), "page indicator missing");
    assert.ok(html.includes('href="/library/anime?page=2"'), "next page link missing");
    assert.ok(html.includes("التالية"), "next label missing");
    const last = renderLibraryPage("anime", [
      { providerId: "witanime", providerName: "WIT", series: pageItems, fetchedAt: new Date().toISOString(), error: null },
    ], { page: 42, totalPages: 42, totalCount: 2459, pageItems, basePath: "/library/anime" });
    assert.ok(last.includes('href="/library/anime?page=41"'), "previous page link missing");
    assert.ok(!last.includes("?page=43"), "pager must not link past the last page");
  });
});

describe("renderSeriesPage", () => {
  it("renders hero, episode grid and add-to-library for a series not in the library", async () => {
    const { renderSeriesPage } = await import("../src/ui.js");
    const series = {
      playlistId: SAMPLE_SERIES.playlistId,
      providerId: "animxin",
      sourceType: "provider",
      sourceUrl: "https://animexin.dev/renegade-immortal/",
      title: "Renegade Immortal",
      thumbnail: "https://animexin.dev/poster.jpg",
      truncated: false,
    };
    const episodes = SAMPLE_EPISODES.map((ep, i) => ({ ...ep, episodeNumber: i + 1, sourceUrl: "https://animexin.dev/ep-" + (i + 1) + "/" }));
    const html = renderSeriesPage(series, episodes, { inLibrary: false });
    assert.ok(html.includes("Renegade Immortal"), "series title missing");
    assert.ok(html.includes("/poster?u=https%3A%2F%2Fanimexin.dev%2Fposter.jpg"), "poster must go through the same-origin poster proxy");
    assert.ok(html.includes("كل الحلقات (2)"), "episode grid heading missing");
    assert.ok(html.includes("/watch?playlist=" + SAMPLE_SERIES.playlistId), "episode watch link missing");
    assert.ok(html.includes('id="addToLibraryBtn"'), "add-to-library button missing for non-library series");
    assert.ok(html.includes("api/relations?title="), "relations must load by title for non-library series");
    assert.ok(html.includes("اقتراحات مشابهة"), "recommendations section missing");
  });

  it("renders a watch button instead of add-to-library for a series in the library", async () => {
    const { renderSeriesPage } = await import("../src/ui.js");
    const series = {
      playlistId: SAMPLE_SERIES.playlistId,
      providerId: "animxin",
      sourceType: "provider",
      sourceUrl: "https://animexin.dev/renegade-immortal/",
      title: "Renegade Immortal",
      thumbnail: "",
      truncated: false,
    };
    const html = renderSeriesPage(series, SAMPLE_EPISODES, { inLibrary: true });
    assert.ok(!html.includes('id="addToLibraryBtn"'), "add button must not appear for library series");
    assert.ok(html.includes("ابدأ المشاهدة"), "watch-latest button missing");
    assert.ok(html.includes("api/relations?playlist="), "relations must load by playlist for library series");
  });

  it("offers removing the series from the library page when in the library (2026-12-08)", async () => {
    const { renderSeriesPage } = await import("../src/ui.js");
    const series = {
      playlistId: SAMPLE_SERIES.playlistId,
      providerId: "animxin",
      sourceType: "provider",
      sourceUrl: "https://animexin.dev/renegade-immortal/",
      title: "Renegade Immortal",
      thumbnail: "",
      truncated: false,
    };
    const inLibrary = renderSeriesPage(series, SAMPLE_EPISODES, { inLibrary: true });
    assert.ok(inLibrary.includes('id="removeFromLibraryBtn"'), "remove button missing on in-library series page");
    assert.ok(inLibrary.includes("حذف من المكتبة"), "remove button label missing");
    assert.ok(inLibrary.includes("method: 'DELETE'"), "series-page remove must call DELETE");
    const notInLibrary = renderSeriesPage(series, SAMPLE_EPISODES, { inLibrary: false });
    assert.ok(!notInLibrary.includes('id="removeFromLibraryBtn"'), "remove button must not appear for non-library series");
    assert.ok(notInLibrary.includes('id="addToLibraryBtn"'), "add button must appear for non-library series");
  });

  it("shows a letter fallback instead of the clapper emoji on related works without covers (2026-12-08)", async () => {
    const { renderSeriesPage } = await import("../src/ui.js");
    const series = {
      playlistId: SAMPLE_SERIES.playlistId,
      providerId: "animxin",
      sourceType: "provider",
      sourceUrl: "https://animexin.dev/renegade-immortal/",
      title: "Renegade Immortal",
      thumbnail: "",
      truncated: false,
    };
    const html = renderSeriesPage(series, SAMPLE_EPISODES, { inLibrary: true });
    assert.ok(!html.includes('font-size:24px\\">🎬</div>'), "related-work fallback must not use the clapper emoji");
    assert.ok(html.includes("linear-gradient(135deg,#151C2C,#0F172A)"), "related-work fallback must be a letter block");
  });

  it("shows last-aired and next episode dates, and relations must not wipe them (2026-12-14)", async () => {
    const { renderSeriesPage } = await import("../src/ui.js");
    const series = {
      playlistId: SAMPLE_SERIES.playlistId,
      providerId: "witanime",
      sourceType: "provider",
      sourceUrl: "https://witanime.site/anime/one-piece/",
      title: "One Piece",
      thumbnail: "",
      truncated: false,
    };
    const html = renderSeriesPage(series, SAMPLE_EPISODES, { inLibrary: false });
    assert.ok(html.includes("آخر حلقة نزلت"), "last-aired episode date missing from series page script");
    assert.ok(html.includes("الحلقة القادمة"), "next episode date missing from series page script");
    assert.ok(
      html.includes("!meta.textContent.trim()"),
      "relations loader must not overwrite the meta line carrying the episode dates"
    );
  });
});

describe("renderLibraryPage", () => {
  it("shows episode counts on library cards when the browse data carries them (2026-12-08)", async () => {
    const { renderLibraryPage } = await import("../src/ui.js");
    const html = renderLibraryPage("donghua", [
      {
        providerId: "animxin",
        providerName: "AnimXin",
        series: [
          { providerId: "animxin", title: "Martial Master", url: "https://animxin.asia/anime/martial-master/", thumbnail: "https://animxin.asia/mm.jpg", episodeCount: 715 },
          { providerId: "animxin", title: "No Count Series", url: "https://animxin.asia/anime/no-count/", thumbnail: "" },
        ],
      },
    ]);
    assert.ok(html.includes("715 حلقة"), "episode count must appear on the card");
    assert.ok(html.includes("Martial Master"), "series title missing");
    assert.equal(html.split("حلقة</span>").length - 1, 1, "only the series with a count must show one");
  });
});

describe("watch-page source notice + player labels", () => {
  const series = {
    playlistId: "SRC_" + "a".repeat(24),
    title: "Shrouding the Heavens",
    providerId: "animxin",
    thumbnail: "https://example.com/poster.jpg",
  };
  const episodes = [
    { videoId: "DM_" + "e".repeat(24), title: "Shrouding the Heavens Episode 192", position: 0 },
  ];

  it("says plainly when the sole source is unavailable and a cached player is shown", () => {
    const html = renderExternalWatchPage(series, episodes[0], episodes, {
      players: [
        { playerType: "videa", videaVideoId: "AbCdEf1234567890", label: "Videa", sourceProviderId: "animxin", sourceProviderName: "AnimXin / AnimeXin" },
      ],
      selectedPlayerIndex: 0,
      primaryUnavailable: true,
      primaryProviderName: "AnimXin / AnimeXin",
    });
    assert.ok(html.includes("مصدر العمل"), "source notice missing");
    assert.ok(html.includes("غير متاح حالياً"), "exact source wording missing");
    assert.ok(html.includes("مشغل محفوظ من AnimXin / AnimeXin"), "cached player source missing from the notice");
    assert.ok(html.includes("AbCdEf1234567890"), "cached Videa player missing");
  });

  it("labels each player chip with its source and shows no notice when the primary works", () => {
    const html = renderExternalWatchPage(series, episodes[0], episodes, {
      players: [
        { playerType: "dailymotion", playerId: "xhojl", dailymotionVideoId: "k3bfVnc1ZofnF7Nb81E", label: "Dailymotion", sourceProviderId: "animxin", sourceProviderName: "AnimXin / AnimeXin", verified: true },
        { playerType: "videa", videaVideoId: "AbCdEf1234567890", label: "Videa", sourceProviderId: "animxin", sourceProviderName: "AnimXin / AnimeXin" },
      ],
      selectedPlayerIndex: 0,
    });
    assert.ok(!html.includes("مصدر العمل"), "no source notice when the source works");
    assert.ok(html.includes("Dailymotion 1 • AnimXin / AnimeXin"), "primary chip must name its source");
    assert.ok(html.includes("Videa 2 • AnimXin / AnimeXin"), "player chip must name its source");
  });
});

describe("Batch 2: episode pagination (2026-12-08)", () => {
  const makeEpisodes = (count) =>
    Array.from({ length: count }, (_, i) => ({
      videoId: "DM_" + String(i + 1).padStart(24, "0"),
      title: "Episode " + (i + 1),
      episodeNumber: i + 1,
      position: i,
    }));

  it("episodePageRanges splits into 100-episode ranges", async () => {
    const { episodePageRanges, episodeRangeLabel } = await import("../src/ui.js");
    assert.deepEqual(episodePageRanges(0), []);
    assert.deepEqual(episodePageRanges(100), [{ page: 1, start: 1, end: 100 }]);
    assert.deepEqual(episodePageRanges(101), [
      { page: 1, start: 1, end: 100 },
      { page: 2, start: 101, end: 101 },
    ]);
    assert.deepEqual(episodePageRanges(250), [
      { page: 1, start: 1, end: 100 },
      { page: 2, start: 101, end: 200 },
      { page: 3, start: 201, end: 250 },
    ]);
    assert.equal(episodeRangeLabel({ start: 101, end: 200 }), "101–200");
  });

  it("series page shows range tabs and only the selected range's episodes", async () => {
    const { renderSeriesPage } = await import("../src/ui.js");
    const series = {
      playlistId: SAMPLE_SERIES.playlistId,
      providerId: "animxin",
      sourceType: "provider",
      sourceUrl: "https://animexin.dev/martial-master/",
      title: "Martial Master",
      thumbnail: "",
      truncated: false,
    };
    const episodes = makeEpisodes(250);
    const first = renderSeriesPage(series, episodes, { inLibrary: true, rangeBaseUrl: "/series?playlist=" + SAMPLE_SERIES.playlistId });
    assert.ok(first.includes('class="range-tabs"'), "range tabs missing");
    assert.ok(first.includes("1–100"), "range 1 tab missing");
    assert.ok(first.includes("101–200"), "range 2 tab missing");
    assert.ok(first.includes("201–250"), "range 3 tab missing");
    assert.ok(first.includes(">100<"), "episode 100 must be in range 1");
    assert.ok(!first.includes(">101<"), "episode 101 must not leak into range 1");
    assert.ok(!first.includes(">250<"), "episode 250 must not leak into range 1");
    assert.ok(first.includes("الحلقات 1–100"), "range note missing from the heading");
    const second = renderSeriesPage(series, episodes, { inLibrary: true, range: 2, rangeBaseUrl: "/series?playlist=" + SAMPLE_SERIES.playlistId });
    assert.ok(second.includes(">101<"), "episode 101 must be in range 2");
    assert.ok(second.includes(">200<"), "episode 200 must be in range 2");
    assert.ok(!second.includes(">100<"), "episode 100 must not leak into range 2");
    assert.ok(!second.includes(">201<"), "episode 201 must not leak into range 2");
    assert.ok(second.includes("range=2"), "range tab link must carry ?range=2");
    assert.ok(second.includes('class="range-tab active"'), "active range tab missing");
  });

  it("series with 100 episodes or fewer show no range tabs", async () => {
    const { renderSeriesPage } = await import("../src/ui.js");
    const series = {
      playlistId: SAMPLE_SERIES.playlistId,
      providerId: "animxin",
      sourceType: "provider",
      sourceUrl: "https://animexin.dev/short/",
      title: "Short Series",
      thumbnail: "",
      truncated: false,
    };
    const html = renderSeriesPage(series, makeEpisodes(50), { inLibrary: true, rangeBaseUrl: "/series?playlist=" + SAMPLE_SERIES.playlistId });
    assert.ok(!html.includes('class="range-tabs"'), "range tabs must not appear for 50 episodes");
    assert.ok(html.includes(">50<"), "episode 50 must be shown");
  });

  it("watch page defaults to the range holding the current episode", async () => {
    const series = {
      playlistId: SAMPLE_SERIES.playlistId,
      title: "Long Series",
      providerId: "animxin",
      thumbnail: "",
    };
    const episodes = makeEpisodes(150);
    const player = { playerId: "xhojl", dailymotionVideoId: "k3bfVnc1ZofnF7Nb81E", episodeUrl: "https://animxin.dev/episode-120/" };
    const html = renderExternalWatchPage(series, episodes[119], episodes, player);
    assert.ok(html.includes('class="range-tabs"'), "range tabs missing on the watch page");
    assert.ok(html.includes(">120<"), "current episode 120 must be visible");
    assert.ok(html.includes(">150<"), "episode 150 must be in the current range");
    assert.ok(!html.includes(">100<"), "episode 100 must not leak into range 2");
    const firstRange = renderExternalWatchPage(series, episodes[119], episodes, player, {
      range: 1,
      rangeBaseUrl: "/watch?playlist=" + SAMPLE_SERIES.playlistId + "&episode=" + episodes[119].videoId,
    });
    assert.ok(firstRange.includes(">100<"), "explicit range=1 must show episode 100");
    assert.ok(!firstRange.includes(">101<"), "explicit range=1 must not show episode 101");
    assert.ok(firstRange.includes("range=1"), "range tab link must carry ?range=1");
  });
});

describe("Batch 2: seasons on the series and library pages (2026-12-08)", () => {
  it("series page shows a season picker with the viewed season marked, plus a season badge", async () => {
    const { renderSeriesPage } = await import("../src/ui.js");
    const series = {
      playlistId: SAMPLE_SERIES.playlistId,
      providerId: "animxin",
      sourceType: "provider",
      sourceUrl: "https://animexin.dev/anime/martial-universe-season-7/",
      title: "Martial Universe Season 7",
      thumbnail: "",
      truncated: false,
    };
    const seasons = [
      { season: null, kind: null, title: "Martial Universe", url: "https://animexin.dev/anime/martial-universe/", providerId: "animxin", thumbnail: "", episodeCount: null },
      { season: 1, kind: "season", title: "Martial Universe Season 1", url: "https://animexin.dev/anime/martial-universe-season-1/", providerId: "animxin", thumbnail: "", episodeCount: null },
      { season: 7, kind: "season", title: "Martial Universe Season 7", url: "https://animexin.dev/anime/martial-universe-season-7/", providerId: "animxin", thumbnail: "", episodeCount: null },
    ];
    const html = renderSeriesPage(series, SAMPLE_EPISODES, { inLibrary: false, seasons, currentSeason: 7, seasonKind: "season" });
    assert.ok(html.includes('class="seasons"'), "seasons section missing");
    assert.ok(html.includes("المواسم (3)"), "seasons heading missing");
    assert.ok(html.includes("الموسم 1"), "season 1 chip missing");
    assert.ok(html.includes("الموسم 7"), "season 7 chip missing");
    assert.ok(html.includes("الصفحة الأساسية"), "base-entry chip missing");
    assert.ok(html.includes('class="chip active"'), "viewed season must be marked active");
    assert.ok(html.includes("martial-universe-season-1"), "season 1 link missing");
    assert.ok(html.includes('<span class="badge">الموسم 7</span>'), "viewed-season badge missing from the hero");
    const plain = renderSeriesPage(series, SAMPLE_EPISODES, { inLibrary: false });
    assert.ok(!plain.includes('class="seasons"'), "no seasons section without season data");
  });

  it("library cards show a season picker when the browse entry carries seasons", async () => {
    const { renderLibraryPage } = await import("../src/ui.js");
    const html = renderLibraryPage("donghua", [
      {
        providerId: "animxin",
        providerName: "AnimXin",
        series: [
          {
            providerId: "animxin",
            title: "Martial Universe",
            url: "https://animexin.dev/anime/martial-universe/",
            thumbnail: "",
            episodeCount: 40,
            seasons: [
              { season: null, kind: null, title: "Martial Universe", url: "https://animexin.dev/anime/martial-universe/", providerId: "animxin" },
              { season: 7, kind: "season", title: "Martial Universe Season 7", url: "https://animexin.dev/anime/martial-universe-season-7/", providerId: "animxin" },
            ],
          },
          { providerId: "animxin", title: "Single Season", url: "https://animexin.dev/anime/single/", thumbnail: "" },
        ],
      },
    ]);
    assert.ok(html.includes('<div class="season-picker">'), "season picker missing on the library card");
    assert.ok(html.includes("الموسم 7"), "season 7 chip missing on the library card");
    assert.equal(html.split('<div class="season-picker">').length - 1, 1, "only the multi-season card must have a picker");
  });

  it("relations loader falls back to the provider browse list so recommendations never stay empty", async () => {
    const { renderSeriesPage } = await import("../src/ui.js");
    const series = {
      playlistId: SAMPLE_SERIES.playlistId,
      providerId: "animxin",
      sourceType: "provider",
      sourceUrl: "https://animexin.dev/renegade-immortal/",
      title: "Renegade Immortal",
      thumbnail: "",
      truncated: false,
    };
    const html = renderSeriesPage(series, SAMPLE_EPISODES, { inLibrary: true });
    assert.ok(html.includes("loadRelationsFallback"), "client recommendations fallback missing");
    assert.ok(html.includes("/api/catalog/browse?provider="), "fallback must read the provider browse list");
    assert.ok(html.includes("var SERIES_TITLE"), "fallback needs the series title to exclude the series itself");
    const library = renderLibraryPage("anime", [], { pageItems: [], totalCount: 0, totalPages: 1, page: 1 });
    assert.ok(library.includes("season-picker"), "library search results must render season chips for grouped seasons");
  });
});

describe("Batch 3: generic iframe players (Ok.ru / Rumble) render as plain iframes (2026-12-08)", () => {
  const series = { playlistId: "SRC_" + "a".repeat(24), title: "Martial Master", providerId: "animxin" };
  const episodes = [{ videoId: "DM_" + "b".repeat(24), title: "Episode 716", sourceUrl: "https://animxin.asia/martial-master-episode-716-indonesia-english-sub/" }];
  const okruHtml = renderExternalWatchPage(series, episodes[0], episodes, {
    players: [
      { playerType: "okru", okruVideoId: "16741369842228", embedUrl: "https://ok.ru/videoembed/16741369842228?nochat=1", label: "Ok.ru", verified: true },
      { playerType: "rumble", rumbleVideoId: "v7hdr6y", embedUrl: "https://rumble.com/embed/v7hdr6y/?pub=4qfz5q", label: "Rumble", verified: true },
    ],
    selectedPlayerIndex: 0,
  });
  const okruScript = (okruHtml.match(/<script>([\s\S]*?)<\/script>/) || [null, ""])[1];

  it("renders the selected Ok.ru player as a plain iframe, not a Dailymotion mount", () => {
    assert.ok(okruHtml.includes('id="generic_player_iframe"'), "generic iframe missing");
    assert.ok(okruHtml.includes("https://ok.ru/videoembed/16741369842228?nochat=1"), "Ok.ru embed URL missing");
    assert.ok(!okruHtml.includes('id="dm-player"'), "Dailymotion mount must not render for an Ok.ru player");
    assert.ok(okruHtml.includes("Rumble 2"), "second player chip missing");
  });

  it("renders the selected Rumble player as a plain iframe too", () => {
    const rumbleHtml = renderExternalWatchPage(series, episodes[0], episodes, {
      players: [
        { playerType: "okru", okruVideoId: "16741369842228", embedUrl: "https://ok.ru/videoembed/16741369842228?nochat=1", label: "Ok.ru", verified: true },
        { playerType: "rumble", rumbleVideoId: "v7hdr6y", embedUrl: "https://rumble.com/embed/v7hdr6y/?pub=4qfz5q", label: "Rumble", verified: true },
      ],
      selectedPlayerIndex: 1,
    });
    assert.ok(rumbleHtml.includes('id="generic_player_iframe"'), "generic iframe missing for Rumble");
    assert.ok(rumbleHtml.includes("https://rumble.com/embed/v7hdr6y/?pub=4qfz5q"), "Rumble embed URL missing");
  });

  it("emits a parseable watch script with a timer-synced Arabic overlay (P9, 2026-12-08)", () => {
    assert.doesNotThrow(() => new Function(okruScript), "generic-player watch script must parse");
    assert.ok(okruScript.includes("isGenericIframePlayer"), "generic-player guard missing");
    assert.ok(!okruScript.includes("لا يوفّر مزامنة وقت"), "the old 'no subtitles on this player' note must be gone");
    assert.ok(okruScript.includes("overlayEnabled=true;"), "the AniDoa overlay must now be enabled for generic players too");
    assert.ok(okruScript.includes("startGenericTimerTicker"), "timer ticker missing");
    assert.ok(okruScript.includes("timerNow"), "timer clock missing");
    assert.ok(okruScript.includes("مؤقّت يدوي"), "timer note missing");
    assert.ok(okruScript.includes("تشغيل الترجمة"), "timer play control missing");
    assert.ok(okruHtml.includes('id="timerPlayBtn"'), "timer play button missing from HTML");
    assert.ok(okruHtml.includes('id="timerResetBtn"'), "timer reset button missing from HTML");
    assert.ok(okruScript.includes("startPlayer();"), "player must still start");
  });
});

describe("renderExternalWatchPage with a Yandex direct-video player (Batch 3.3)", () => {
  const yandexHtml = renderExternalWatchPage(
    { playlistId: "SRC_" + "a".repeat(24), title: "Yandex Series", providerId: "animxin" },
    { videoId: "DM_" + "b".repeat(24), title: "Episode 1", sourceUrl: "https://animxin.asia/episode-1/" },
    [{ videoId: "DM_" + "b".repeat(24), title: "Episode 1", sourceUrl: "https://animxin.asia/episode-1/" }],
    { playerType: "yandex", yandexVideoId: "yd12345678", embedUrl: "https://downloader.disk.yandex.net/dl/abc/episode.mp4", label: "Yandex Disk", verified: true }
  );
  const yandexScript = (yandexHtml.match(/<script>([\s\S]*?)<\/script>/) || [null, ""])[1];

  it("renders a native <video> element (not an iframe) for the direct Yandex URL", () => {
    assert.ok(yandexHtml.includes('<video id="yandex_player"'), "native video element missing");
    assert.ok(yandexHtml.includes("downloader.disk.yandex.net"), "direct URL missing from the page");
    assert.ok(!yandexHtml.includes('id="generic_player_iframe"'), "Yandex must not use the generic iframe");
  });

  it("syncs the AniDoa subtitle overlay from the video's currentTime", () => {
    assert.ok(yandexScript.includes('getElementById("yandex_player")'), "bootstrap must find the video element");
    assert.ok(yandexScript.includes("v.currentTime"), "bootstrap must read currentTime for subtitle sync");
    assert.ok(yandexScript.includes("renderCue(v.currentTime)"), "bootstrap must render cues from currentTime");
    assert.doesNotThrow(() => new Function(yandexScript), "Yandex watch script must parse");
  });
});

describe("radical redesign: aurora identity, hero CTAs, WIT labels", () => {
  const homeHtml = renderHome([{ playlistId: "SRC_" + "a".repeat(24), title: "Test Series", thumbnail: "https://example.com/poster.jpg", episodeCount: 10 }]);
  const seriesHtml = renderSeriesPage(
    { playlistId: "SRC_" + "a".repeat(24), title: "Black Clover", providerId: "witanime", sourceType: "provider", sourceUrl: "https://witanime.site/anime/black-clover-2nd-season/", thumbnail: "https://witanime.site/poster.jpg", episodeCount: 10 },
    [{ videoId: "DM_" + "b".repeat(24), title: "Episode 1", position: 0, episodeNumber: 1 }],
    { inLibrary: true }
  );

  it("uses the AnimeFox-style navy/orange design tokens (2026-12-14)", () => {
    assert.ok(homeHtml.includes("--primary:#FF7A1A"), "primary must be orange");
    assert.ok(homeHtml.includes("--bg:#0A111C"), "background must be near-black navy");
    assert.ok(!homeHtml.includes("--primary:#8B5CF6"), "old violet primary must be gone");
    for (const legacy of ["#A78BFA", "#6D28D9", "139,92,246", "#1C1539", "#14102E", "167,139,250", "109,40,217"]) {
      assert.ok(!homeHtml.includes(legacy), "legacy violet palette must not survive outside the tokens: " + legacy);
    }
  });

  it("keeps the hero text and adds CTA buttons to the library and the catalog", () => {
    assert.ok(homeHtml.includes("ارتقِ إلى"), "hero title must stay");
    assert.ok(homeHtml.includes('class="hero-cta"'), "hero CTA row missing");
    assert.ok(homeHtml.includes('href="#library"'), "library CTA missing");
    assert.ok(homeHtml.includes('href="/library/donghua"'), "donghua library CTA missing");
    assert.ok(homeHtml.includes('href="/library/anime"'), "anime library CTA missing");
    assert.ok(homeHtml.includes('class="hero-seal"'), "the 道 seal stays");
  });

  it("keeps every JS hook the home page needs", () => {
    for (const id of ["seriesGrid", "refreshLatestBtn", "syncStatus", "resumeBar", "latest-swipers", "swiperAnime", "swiperDonghua", "swiperPopular", "swiperTopRated"]) {
      assert.ok(homeHtml.includes('id="' + id + '"'), "home id missing after redesign: " + id);
    }
    assert.ok(!homeHtml.includes('id="catalogSearch"'), "home catalog search removed by owner 2026-12-13");
  });

  it("shows WIT as the series source label", () => {
    assert.ok(seriesHtml.includes(">WIT<"), "series page must name WIT");
    assert.ok(!seriesHtml.includes("Anime4Up") && !seriesHtml.includes("Shahiid"), "removed sources must not appear");
  });

  it("names WIT only in the anime library subtitle", () => {
    const libHtml = renderLibraryPage("anime", []);
    assert.ok(libHtml.includes("كل الأنمي من WIT فقط"), "anime library subtitle must name WIT only");
    assert.ok(!libHtml.includes("Anime4Up") && !libHtml.includes("Shahiid"), "removed sources must not appear");
    assert.ok(libHtml.includes('id="librarySearch"'), "library scoped search must stay");
    assert.ok(libHtml.includes('id="libraryGrid"') || libHtml.includes("لا توجد مسلسلات بعد"), "library grid/empty state must stay");
  });
});

describe("Batch 4: poster retry/fallback + mobile overflow (2026-12-08)", () => {
  it("defines the poster error handler and wires it into every poster img", () => {
    const html = renderHome([SAMPLE_SERIES]);
    assert.ok(html.includes("function anidoaPosterError"), "poster error handler missing from layout");
    assert.ok(html.includes('onerror="anidoaPosterError(this)"'), "poster imgs must carry the retry handler");
    assert.ok(html.includes('referrerpolicy="no-referrer"'), "poster imgs must not send a referrer");
  });

  it("keeps the header from forcing page width on narrow screens", () => {
    const html = renderHome([SAMPLE_SERIES]);
    assert.ok(html.includes("overflow-x:clip"), "html/body must clip horizontal overflow");
    assert.ok(html.includes(".nav{margin-inline-start:auto;display:flex;gap:8px;align-items:center;overflow-x:auto"), "nav must scroll inside the header instead of widening the page");
    assert.ok(html.includes(".brand small{display:none}"), "brand tagline must hide on small screens");
  });

  it("groups merged-season episodes under season headers", () => {
    const episodes = [
      { videoId: "DM_" + "b".repeat(24), title: "الحلقة 1", episodeNumber: 1, position: 0, season: 1, seasonLabel: "الموسم 1" },
      { videoId: "DM_" + "c".repeat(24), title: "الحلقة 2", episodeNumber: 2, position: 1, season: 1, seasonLabel: "الموسم 1" },
      { videoId: "DM_" + "d".repeat(24), title: "الحلقة 1", episodeNumber: 1, position: 2, season: 2, seasonLabel: "الموسم 2" },
      { videoId: "DM_" + "e".repeat(24), title: "الحلقة 2", episodeNumber: 2, position: 3, season: 2, seasonLabel: "الموسم 2" },
    ];
    const html = renderSeriesPage({ ...SAMPLE_SERIES, providerId: "witanime" }, episodes, { inLibrary: true });
    assert.ok(html.includes('class="season-group-head">الموسم 1<'), "season 1 header missing");
    assert.ok(html.includes('class="season-group-head">الموسم 2<'), "season 2 header missing");
    // Two "1" buttons (one per season) must both exist, distinguished by their group.
    assert.equal((html.match(/>1<\/a>/g) || []).length, 2, "each season must keep its own episode 1 button");
  });

  it("does not add season headers for a single-season list", () => {
    const html = renderSeriesPage(SAMPLE_SERIES, SAMPLE_EPISODES, { inLibrary: true });
    assert.ok(!html.includes('class="season-group-head"'), "single-season lists must render exactly as before");
  });
});

describe("Batch F: poster late retries + truthful diagnostics (2026-12-09)", () => {
  it("retries failing posters 5 times including late 30s/90s attempts before the SVG placeholder", () => {
    const html = renderHome([SAMPLE_SERIES]);
    assert.ok(html.includes("if(n<5)"), "poster retries must run 5 times, not 3");
    assert.ok(html.includes("[1000,3000,8000,30000,90000]"), "late retries at +30s/+90s must be scheduled");
    assert.ok(html.includes("function anidoaPosterDiag"), "poster diag must still be defined");
  });

  it("reports the failing poster's origin host and path, with a 10-per-page cap", () => {
    const html = renderHome([SAMPLE_SERIES]);
    assert.ok(html.includes("__anidoaPosterDiagCount>=10"), "diag cap must be 10 per page, not 3");
    assert.ok(html.includes("searchParams.get('u')"), "diag must parse the origin host out of the /poster URL instead of reporting the proxy host");
    assert.ok(html.includes("path:path"), "diag must include the failing origin path");
  });
});

describe("Batch 5: poster proxy + sandbox + honest player status + wrapped header (2026-12-08)", () => {
  it("posterProxyUrl routes allowlisted poster hosts through /poster and leaves other hosts alone", async () => {
    const { posterProxyUrl } = await import("../src/ui.js");
    assert.equal(posterProxyUrl("https://witanime.site/wp-content/uploads/2026/01/kuromukuro.jpg"), "/poster?u=https%3A%2F%2Fwitanime.site%2Fwp-content%2Fuploads%2F2026%2F01%2Fkuromukuro.jpg");
    assert.equal(posterProxyUrl("https://witanime.site/wp-content/uploads/2025/11/dreamland.jpg"), "/poster?u=https%3A%2F%2Fwitanime.site%2Fwp-content%2Fuploads%2F2025%2F11%2Fdreamland.jpg");
    assert.equal(posterProxyUrl("https://example.com/poster.jpg"), "https://example.com/poster.jpg");
    assert.equal(posterProxyUrl("http://animee4up.com/poster.jpg"), "http://animee4up.com/poster.jpg");
    assert.equal(posterProxyUrl(""), "");
  });

  it("library cards use the poster proxy and decode literal title entities", () => {
    const html = renderLibraryPage("anime", [
      {
        providerId: "witanime",
        providerName: "WIT",
        series: [
          { providerId: "witanime", title: "Kuromukuro", url: "https://witanime.site/anime/kuromukuro/", thumbnail: "https://witanime.site/wp-content/uploads/2026/01/kuromukuro.jpg", kind: "series" },
          { providerId: "witanime", title: "Demons&#039; Crest", url: "https://witanime.site/anime/demons-crest/", thumbnail: "https://witanime.site/wp-content/uploads/2025/11/demons-crest.jpg", kind: "series" },
        ],
        fetchedAt: new Date().toISOString(),
        error: null,
      },
    ]);
    assert.ok(html.includes('/poster?u=https%3A%2F%2Fwitanime.site%2Fwp-content%2Fuploads%2F2026%2F01%2Fkuromukuro.jpg'), "WIT poster must go through the same-origin proxy");
    assert.ok(html.includes("Demons&#39; Crest"), "entity must be decoded then re-escaped, not shown literally");
    assert.ok(!html.includes("Demons&amp;#039; Crest"), "literal entity must not survive into the card");
  });

  it("client-rendered posters (swipers, search) go through posterUrl", () => {
    const html = renderHome([SAMPLE_SERIES]);
    assert.ok(html.includes("function posterUrl(u)"), "posterUrl helper must be in the home script");
    assert.ok(html.includes("posterUrl(card.thumbnail)"), "swiper cards must proxy their posters");
    const libHtml = renderLibraryPage("anime", [], { pageItems: [], totalCount: 0, totalPages: 1, page: 1 });
    assert.ok(libHtml.includes("posterUrl(item.thumbnail)"), "library search results must proxy their posters");
  });

  it("generic player iframes are sandboxed without top navigation, and only a verified player says it is ready", () => {
    const series = {
      playlistId: "SRC_" + "a".repeat(24),
      title: "Cyberpunk: Edgerunners",
      providerId: "witanime",
      thumbnail: "https://example.com/poster.jpg",
    };
    const episodes = [{ videoId: "DM_" + "e".repeat(24), title: "Episode 1", position: 0 }];
    const okruPlayer = {
      playerType: "okru",
      okruVideoId: "16741369842228",
      embedUrl: "https://ok.ru/videoembed/16741369842228",
      label: "Ok.ru",
      sourceProviderId: "witanime",
      sourceProviderName: "WIT",
    };
    const verifiedHtml = renderExternalWatchPage(series, episodes[0], episodes, {
      players: [{ ...okruPlayer, verified: true }],
      selectedPlayerIndex: 0,
    });
    assert.ok(verifiedHtml.includes('sandbox="allow-scripts allow-same-origin allow-forms allow-presentation"'), "generic iframe must be sandboxed");
    assert.ok(!verifiedHtml.includes("allow-top-navigation"), "sandbox must never allow top navigation");
    assert.ok(verifiedHtml.includes("المشغل جاهز — يُعرض فيديو المصدر داخل AniDoa."), "verified player may say it is ready");
    const unverifiedHtml = renderExternalWatchPage(series, episodes[0], episodes, {
      players: [{ ...okruPlayer, verified: false }],
      selectedPlayerIndex: 0,
    });
    assert.ok(!unverifiedHtml.includes("المشغل جاهز — يُعرض فيديو المصدر داخل AniDoa."), "unverified player must not claim to be ready");
    assert.ok(unverifiedHtml.includes("لم يُتحقَّق منه"), "unverified player must say so plainly");
  });

  it("header wraps the nav onto its own row on narrow screens so the fourth pill is reachable", () => {
    const html = renderHome([SAMPLE_SERIES]);
    assert.ok(html.includes(".header-inner{flex-wrap:wrap}"), "header must wrap on narrow screens");
    assert.ok(html.includes(".nav{flex:1 1 100%;margin-inline-start:0;flex-wrap:wrap;overflow-x:visible}"), "nav must take its own full-width row on narrow screens and wrap its pills (Batch C Push 2: scroll truncated the last pill)");
    assert.ok(html.includes(".nav{margin-inline-start:auto;display:flex;gap:8px;align-items:center;overflow-x:auto"), "nav must still scroll on very narrow screens");
  });
});

describe("P1: library delete uses two-tap in-page confirmation, no native dialogs (2026-12-08)", () => {
  it("home delete button confirms in-page on first tap and deletes on second", () => {
    const html = renderHome([SAMPLE_SERIES]);
    assert.ok(html.includes("تأكيد الحذف؟"), "first tap must turn the button into an in-page confirm");
    assert.ok(html.includes("data-confirming"), "confirm state must be tracked on the button");
    assert.ok(html.includes("فشل الحذف — حاول مجدداً"), "a failed delete must say so on the button itself");
    assert.ok(!html.includes("window.confirm("), "native confirm must not gate the delete");
    assert.ok(!html.includes("window.alert("), "native alert must not be the error path");
  });

  it("series-page delete button confirms in-page on first tap and deletes on second", () => {
    const series = { ...SAMPLE_SERIES, providerId: "animxin", sourceType: "provider", sourceUrl: "https://animexin.dev/test/" };
    const html = renderSeriesPage(series, SAMPLE_EPISODES, { inLibrary: true });
    assert.ok(html.includes("تأكيد الحذف؟"), "series-page delete must confirm in-page first");
    assert.ok(!html.includes("window.confirm("), "native confirm must not gate the series-page delete");
  });
});

describe("Batch C Push 2: posters load in real browsers + mobile nav fits + delete window (2026-12-08)", () => {
  it("poster error handler retries 5 times with backoff (including late 30s/90s attempts) and the watchdog rescues silent failures (Batch F, 2026-12-09)", () => {
    const html = renderHome([SAMPLE_SERIES]);
    assert.ok(html.includes("function anidoaPosterError"), "poster error handler missing");
    assert.ok(html.includes("dataset.retries"), "handler must count retries instead of a single retry");
    assert.ok(html.includes("[1000,3000,8000,30000,90000]"), "retries must back off 1s/3s/8s/30s/90s");
    assert.ok(html.includes("function anidoaPosterWatchdog"), "watchdog missing");
    assert.ok(html.includes("naturalWidth===0"), "watchdog must catch images that completed with zero width");
    assert.ok(html.includes("DOMContentLoaded"), "watchdog must be wired to run after load");
  });

  it("first-screen posters load eagerly instead of waiting for a lazy trigger", () => {
    const many = Array.from({ length: 10 }, (_, i) => ({
      providerId: "witanime",
      providerName: "WIT",
      series: [{ providerId: "witanime", title: "S" + i, url: "https://witanime.site/anime/s" + i + "/", thumbnail: "https://witanime.site/p" + i + ".jpg", kind: "series" }],
      fetchedAt: new Date().toISOString(),
      error: null,
    }));
    const html = renderLibraryPage("anime", many);
    assert.equal((html.match(/<img[^>]*loading="eager"/g) || []).length, 8, "first 8 library posters must load eagerly");
    assert.equal((html.match(/class="thumb"[^>]*loading="lazy"/g) || []).length, 2, "posters below the fold must stay lazy");
    const homeHtml = renderHome([SAMPLE_SERIES]);
    assert.ok(homeHtml.includes('loading="eager"'), "home library posters must load eagerly");
    assert.ok(homeHtml.includes("fetchLatest(0)"), "home latest fetch must be wrapped with a retry");
  });

  it("series hero poster loads eagerly", () => {
    const html = renderSeriesPage(SAMPLE_SERIES, SAMPLE_EPISODES, { inLibrary: true });
    assert.ok(html.includes('class="series-poster"'), "series poster missing");
    assert.ok(html.includes('loading="eager"'), "series hero poster must not wait for a lazy trigger");
  });

  it("grid and search-result rows cannot force the page wider than the viewport", () => {
    const html = renderHome([SAMPLE_SERIES]);
    assert.ok(html.includes(".grid>*,.ep-grid>*,.rel-grid>*{min-width:0}"), "grid children must be allowed to shrink below content width");
    assert.ok(html.includes(".card{min-width:0}"), "cards must be allowed to shrink");
    assert.ok(html.includes("justify-content:space-between;flex-wrap:wrap;"), "search result rows must wrap instead of pushing actions off-screen");
    assert.ok(html.includes(".header-inner>*{min-width:0}"), "header children must be allowed to shrink");
  });

  it("narrow-screen nav wraps its pills instead of truncating the last one", () => {
    const html = renderHome([SAMPLE_SERIES]);
    assert.ok(html.includes(".nav{flex:1 1 100%;margin-inline-start:0;flex-wrap:wrap;overflow-x:visible}"), "narrow nav must wrap pills onto a second row instead of scrolling them off the left edge");
    assert.ok(html.includes(".nav a{padding:6px 9px;font-size:11px}"), "very narrow screens must shrink the pills");
  });

  it("delete confirm stays open 30s and clears when the user taps elsewhere", () => {
    const homeHtml = renderHome([SAMPLE_SERIES]);
    assert.ok(homeHtml.includes("30000"), "delete confirm window must be 30s, not 5s");
    assert.ok(!homeHtml.includes("}, 5000)"), "no 5s delete timeout must remain");
    assert.ok(homeHtml.includes("removeEventListener('click',clear,true)"), "tapping elsewhere must clear the confirm");
    const series = { ...SAMPLE_SERIES, providerId: "animxin", sourceType: "provider", sourceUrl: "https://animexin.dev/test/" };
    const seriesHtml = renderSeriesPage(series, SAMPLE_EPISODES, { inLibrary: true });
    assert.ok(seriesHtml.includes("30000"), "series-page delete confirm must also be 30s");
  });
});

describe("Batch C Push 3: state-aware timer subtitles (2026-12-08)", () => {
  const series = {
    playlistId: "SRC_" + "a".repeat(24),
    title: "Timer Test",
    providerId: "animxin",
    thumbnail: "https://example.com/poster.jpg",
  };
  const episodes = [
    { videoId: "DM_" + "b".repeat(24), title: "Episode One", position: 0 },
  ];
  const player = {
    playerId: "xhojl",
    dailymotionVideoId: "k3bfVnc1ZofnF7Nb81E",
    episodeUrl: "https://animxin.asia/episode-1/",
  };
  const html = renderExternalWatchPage(series, episodes[0], episodes, player);

  it("pauses the timer when the tab is hidden instead of running lines on a free clock", () => {
    assert.ok(html.includes("visibilitychange"), "tab-hide listener missing");
    assert.ok(html.includes("أُوقف المؤقّت لأن التبويب لم يعد ظاهراً"), "tab-hide pause message missing");
    assert.ok(html.includes("if(document.hidden&&timerRunning){timerBase=timerNow();timerRunning=false;"), "timer must freeze at its current position when hidden");
  });

  it("resets the timer when switching players, since the new video starts at 0", () => {
    const start = html.indexOf("function tryNextPlayer");
    assert.ok(start >= 0, "tryNextPlayer missing");
    const body = html.slice(start, start + 400);
    assert.ok(body.includes("timerBase=0;timerRunning=false;updateTimerButtons();"), "player switch must reset the timer");
  });

  it("says plainly the timer is manual and must stop when the video is frozen at 0:00", () => {
    assert.ok(html.includes("المؤقّت يدوي — يعمل فقط بينما الفيديو يعمل؛ أوقفه إن توقّف الفيديو أو بقي عند 0:00"), "timer-start warning missing");
    assert.ok(html.includes("إن تجمّد الفيديو أو بقي عند 0:00 فالمؤقّت يعرض سطوراً بلا مزامنة — أوقفه وجرّب المشغل التالي"), "frozen-video warning missing from the note");
  });
});

describe("Batch E: poster retry race + Jetpack posters (2026-12-08)", () => {
  it("posterProxyUrl routes Jetpack Photon (i0.wp.com) posters through /poster", async () => {
    const { posterProxyUrl } = await import("../src/ui.js");
    assert.equal(
      posterProxyUrl("https://i0.wp.com/witanime.site/wp-content/uploads/dbkai_saiyan_promo1.jpg?fit=694%2C1000&ssl=1"),
      "/poster?u=https%3A%2F%2Fi0.wp.com%2Fwitanime.site%2Fwp-content%2Fuploads%2Fdbkai_saiyan_promo1.jpg%3Ffit%3D694%252C1000%26ssl%3D1"
    );
    assert.equal(posterProxyUrl("https://example.com/poster.jpg"), "https://example.com/poster.jpg");
  });

  it("the poster fallback never burns retries twice and diagnoses the final failure instead of silently replacing with the placeholder", () => {
    const html = renderHome([SAMPLE_SERIES]);
    // محاولة مجدولة واحدة فقط: الحارس يتخطى الصور بانتظار محاولة.
    assert.ok(html.includes("if(img.dataset.retryPending==='1')return;"), "retryPending guard missing from anidoaPosterError");
    assert.ok(html.includes("if(im.dataset.retryPending==='1')continue;"), "watchdog must skip images with a pending retry");
    // المحاولة الأخيرة مشخَّصة: fetch + blob ثم منارة تشخيص.
    assert.ok(html.includes("function anidoaPosterDiag"), "poster diag beacon missing");
    assert.ok(html.includes("'/api/poster-diag'"), "diag endpoint missing from the fallback script");
    assert.ok(html.includes("URL.createObjectURL"), "fetch-recovered posters must display via a blob URL");
    assert.ok(html.includes("function anidoaPosterPlaceholder"), "placeholder helper missing");
    assert.ok(html.includes("anidoa-retry="), "retry query param must stay");
  });

  it("an SVG placeholder is revived in the background after a long throttle instead of staying dead forever (Batch G, 2026-12-09)", () => {
    const html = renderHome([SAMPLE_SERIES]);
    // فحص 2026-12-09: خنق دام 6+ دقائق فلم تكفِ محاولات الـ 90ث —
    // الـ SVG نفسه يُعاد جلبه بعد +5د و+10د (محاولتان كحد أقصى).
    assert.ok(html.includes("function anidoaPosterRevive"), "poster revive helper missing");
    assert.ok(html.includes("anidoaPosterRevive(img)"), "the SVG placeholder must schedule a revive");
    assert.ok(html.includes("300000"), "the first revive must wait 5 minutes for a long throttle to clear");
    assert.ok(html.includes("posterRevive"), "revive attempts must be counted and bounded per image");
    assert.ok(html.includes("anidoaPosterDiag(img.dataset.posterSrc,200,true)"), "a successful revive must beacon a 200 recovery");
    assert.ok(html.includes("__anidoaPosterDiagReviveCount"), "revive beacons must use their own cap so they never crowd out failure beacons");
  });
});

describe("calm navy UI + working controls (2026-12-17)", () => {
  it("home: no rainbow genre tiles, bottom nav marks the current page, arrows get disabled state", () => {
    const html = renderHome([SAMPLE_SERIES]);
    for (const c of ["#E11D48", "#EC4899", "#8B5CF6", "#2563EB", "#0891B2"]) {
      assert.ok(!html.includes("genre-tile\" style=\"background:" + c), "rainbow genre tile must be gone: " + c);
    }
    assert.ok(html.includes('class="genre-tile" href="/library/anime?genre=Action"'), "genre tile link must still work");
    assert.ok(html.includes('<a href="/" class="active" aria-current="page"><span>⌂</span>الرئيسية</a>'), "bottom nav must mark home active");
    assert.ok(html.includes("swiperArrowsState"), "swiper arrows must reflect scroll position (disabled at the ends)");
    assert.ok(html.includes('name="theme-color"'), "theme-color missing");
    assert.ok(html.includes(":focus-visible"), "visible keyboard focus missing");
    assert.ok(html.includes("prefers-reduced-motion"), "reduced-motion support missing");
  });

  it("library: genres collapse into details, reset link, honest filtered-empty, pager first/last, search clear", async () => {
    const { renderLibraryPage } = await import("../src/ui.js");
    const plain = renderLibraryPage("anime", [], { pageItems: [], totalCount: 0, totalPages: 1, page: 1 });
    assert.ok(plain.includes('<details class="filter-details">'), "35 genre chips must start collapsed on mobile");
    assert.ok(!plain.includes("مسح الفلاتر"), "no reset link without active filters");
    assert.ok(plain.includes('id="librarySearchClear"'), "search clear button missing");
    const filtered = renderLibraryPage("anime", [], {
      pageItems: [], totalCount: 0, totalPages: 1, page: 1,
      filters: { genre: ["Action"], source: "", order: "" },
    });
    assert.ok(filtered.includes('<details class="filter-details" open>'), "selected genres must start expanded");
    assert.ok(filtered.includes("التصنيفات (1 مختار)"), "selected genre count missing");
    assert.ok(filtered.includes("مسح الفلاتر"), "reset-filters link missing");
    assert.ok(filtered.includes("لا توجد نتائج مطابقة للفلاتر"), "filtered-empty must not blame the sources");
    assert.ok(filtered.includes("حتى 4 تصنيفات"), "genre limit hint missing (server caps at 4)");
    const item = { providerId: "witanime", providerName: "WIT", title: "One Piece", url: "https://witanime.site/anime/one-piece/", thumbnail: "", kind: "series" };
    const mid = renderLibraryPage("anime", [{ providerId: "witanime", providerName: "WIT", series: [item], error: null }],
      { page: 20, totalPages: 42, totalCount: 2459, pageItems: [item], basePath: "/library/anime" });
    assert.ok(mid.includes('href="/library/anime?page=1"'), "pager first-page link missing");
    assert.ok(mid.includes('href="/library/anime?page=42"'), "pager last-page link missing");
    assert.ok(mid.includes('aria-current="page">20<'), "pager must mark current page");
  });

  it("series: genre chips stay in the series' own library, tabs toggle active, relations fallback is called", async () => {
    const { renderSeriesPage } = await import("../src/ui.js");
    const donghua = renderSeriesPage(
      { playlistId: SAMPLE_SERIES.playlistId, providerId: "animxin", sourceType: "provider", sourceUrl: "https://animexin.dev/x/", title: "X", thumbnail: "" },
      SAMPLE_EPISODES, { inLibrary: false });
    assert.ok(donghua.includes("PROVIDER_ID === 'animxin' ? '/library/donghua' : '/library/anime'"), "donghua genre chips must open the donghua library");
    assert.ok(donghua.includes("if(!recsShown)loadRelationsFallback();"), "recommendations fallback must actually run");
    assert.ok(donghua.includes("querySelectorAll('.app-tabs a')"), "series tabs must move the active state on tap");
  });

  it("watch: markWatchedEpisode is defined on the watch page (its absence killed player boot)", () => {
    const html = renderExternalWatchPage(
      { playlistId: SAMPLE_SERIES.playlistId, title: "X", providerId: "animxin" },
      { videoId: "DM_" + "b".repeat(24), title: "E1" },
      [{ videoId: "DM_" + "b".repeat(24), title: "E1" }],
      { playerId: "xhojl", dailymotionVideoId: "k3bfVnc1ZofnF7Nb81E" });
    assert.ok(html.includes("function markWatchedEpisode()"), "watch page must define markWatchedEpisode before calling it");
    assert.ok(html.indexOf("function markWatchedEpisode()") < html.indexOf("markWatchedEpisode();"), "definition must precede the call");
    const script = (html.match(/<script>([\s\S]*?)<\/script>/) || [null, ""])[1];
    assert.doesNotThrow(() => new Function(script), "watch script must still parse");
  });
});


describe("watch page servers: no bad default / no player / deferred (2026-12-17)", () => {
  const series = { playlistId: "SRC_" + "a".repeat(24), title: "Psyren", providerId: "witanime" };
  const episodes = [
    { videoId: "DM_" + "b".repeat(24), title: "الحلقة 8", episodeNumber: 8, position: 0 },
    { videoId: "DM_" + "c".repeat(24), title: "الحلقة 9", episodeNumber: 9, position: 1 },
  ];

  it("selectedPlayerIndex -1 renders chips and episode grid without loading any iframe", () => {
    const html = renderExternalWatchPage(series, episodes[0], episodes, {
      players: [
        { playerType: "embed", label: "MegaMax", serverName: "megamax", embedUrl: "https://megamax.me/iframe/abc", sourceProviderId: "witanime" },
        { playerType: "okru", label: "Ok.ru", okruVideoId: "123", embedUrl: "https://ok.ru/videoembed/123", sourceProviderId: "witanime" },
      ],
      selectedPlayerIndex: -1,
    });
    assert.ok(html.includes('id="noPlayerBox"'));
    assert.ok(html.includes("لم نشغّل أيّاً منها تلقائياً"));
    assert.ok(!html.includes('id="generic_player_iframe"'), "no bad-default iframe loaded");
    assert.ok(html.includes("player=0"), "manual chip choice still offered");
    assert.ok(html.includes("الحلقة 9"), "episode grid intact");
    assert.ok(html.includes("CURRENT_PLAYER_INDEX = -1"));
  });

  it("empty players renders the watch shell with an honest message, not a broken page", () => {
    const html = renderExternalWatchPage(series, episodes[0], episodes, {
      players: [],
      selectedPlayerIndex: -1,
      noPlayerMessage: "لا يوجد سيرفر شغال لهذه الحلقة حالياً.",
    });
    assert.ok(html.includes('id="noPlayerBox"'));
    assert.ok(html.includes("لا يوجد سيرفر شغال"));
    assert.ok(html.includes("الحلقة 9"));
    assert.ok(!html.includes('id="generic_player_iframe"'));
  });

  it("deferPlayer withholds iframe src and no alternatives are fetched", () => {
    const html = renderExternalWatchPage(series, episodes[0], episodes, {
      players: [
        { playerType: "embed", label: "Uqload", serverName: "uqload", embedUrl: "https://uqload.is/e/abc", verified: true, sourceProviderId: "witanime" },
      ],
      selectedPlayerIndex: 0,
      deferPlayer: true,
    }, { alternativesUrl: "/api/watch-alternatives?playlist=x&episode=y" });
    assert.ok(html.includes('data-src="https://uqload.is/e/abc"'), "iframe src deferred");
    assert.ok(!html.includes('<iframe id="generic_player_iframe" src='), "no eager iframe load");
    assert.ok(html.includes("PLAYER_DEFERRED = true"));
    assert.ok(html.includes("activateDeferredPlayer"));
    assert.ok(html.includes("isBadDefaultJs"));
    assert.ok(!html.includes("loadAlternativePlayers"), "no alternative-source fetch");
    assert.ok(!html.includes("altPlayersPending"), "no alternatives pending chip");
  });
});

describe("witClientEpisodeUrl (client-side WIT fetch)", () => {
  it("builds the original WIT episode URL from the series slug", () => {
    assert.equal(
      witClientEpisodeUrl({ providerId: "witanime", title: "Psyren", sourceUrl: "https://witanime.site/anime/psyren/" }, { episodeNumber: 8 }, 7),
      "https://witanime.site/watch/psyren/8"
    );
  });
  it("never fetches WIT for donghua", () => {
    assert.equal(witClientEpisodeUrl({ providerId: "animxin", title: "X", sourceUrl: "https://animxin.asia/x/" }, { episodeNumber: 1 }, 0), "");
  });
  it("watch page fetches WIT servers via our server with original-page embed fallback", () => {
    const html = renderExternalWatchPage(
      { playlistId: "SRC_" + "a".repeat(24), title: "Psyren", providerId: "witanime", sourceUrl: "https://witanime.site/anime/psyren/", thumbnail: "" },
      { videoId: "DM_" + "b".repeat(24), title: "الحلقة 8", episodeNumber: 8 },
      [{ videoId: "DM_" + "b".repeat(24), title: "الحلقة 8", episodeNumber: 8 }],
      { players: [], selectedPlayerIndex: -1 }
    );
    assert.ok(html.includes("https://witanime.site/watch/psyren/8"));
    assert.ok(html.includes("loadWitClientPlayers"));
    assert.ok(html.includes("__witClientTried"));
    assert.ok(html.includes("/api/wit/servers"), "server-side WIT gate flow is wired");
    assert.ok(html.includes("embedWitOriginalPage"), "original WIT page embed fallback is wired");
  });
});
