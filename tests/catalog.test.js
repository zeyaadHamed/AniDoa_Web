import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseCatalogLinks, searchProviderCatalog, fetchProviderSeries, fetchProviderLatest, fetchProviderEpisode, isAllowedProviderHost, validatePlayers } from "../src/catalog.js";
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


  it("accepts the currently indexed Anime4Up w1 mirror after a redirect", async () => {
    const result = await searchProviderCatalog("anime4up", "Digimon", async (url) => {
      if (url.includes("anime4up.moe")) return new Response("blocked", { status: 403 });
      return {
        ok: true,
        status: 200,
        url: "https://w1.anime4up.rest/?s=Digimon",
        text: async () => '<a href="/anime/digimon/">Digimon</a>',
      };
    });
    assert.equal(result.results.length, 1);
    assert.equal(result.results[0].url, "https://w1.anime4up.rest/anime/digimon/");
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
  it("retries a provider series page on configured mirrors after a 403", async () => {
    const calls = [];
    const series = await fetchProviderSeries(
      "witanime",
      "https://witanime.net/anime/example/",
      async (url) => {
        calls.push(url);
        if (url.includes("witanime.net") && !url.includes("www.witanime.net")) return new Response("blocked", { status: 403 });
        if (url.includes("www.witanime.net")) {
          return new Response('<title>Example</title><a href="/example-episode-1/">Example Episode 1</a>', { status: 200 });
        }
        return new Response("not found", { status: 404 });
      }
    );
    assert.equal(calls.length, 2);
    assert.equal(calls[1], "https://www.witanime.net/anime/example/");
    assert.equal(series.sourceUrl, "https://www.witanime.net/anime/example/");
    assert.equal(series.episodeCount, 1);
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
    const series = await fetchProviderSeries("animxin", "https://animxin.asia/anime/series/", async () =>
      new Response('<title>Series</title>' + links, { status: 200 })
    );
    assert.equal(series.episodeCount, 45);
  });
  it("recognizes Videa iframe embeds and extracts the 16-character video id", async () => {
    const html = '<iframe src="//videa.hu/player?v=AbCdEf1234567890"></iframe>';
    const player = await fetchProviderEpisode("witanime", "https://witanime.net/anime/episode-1/", async () =>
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
    assert.deepEqual(result.players.map((player) => player.playerType), ["dailymotion", "videa"]);
    assert.equal(result.playerType, "dailymotion");
  });

  it("retries the same episode path on configured WIT mirrors after a 403", async () => {
    const calls = [];
    const player = await fetchProviderEpisode(
      "witanime",
      "https://witanime.net/anime/episode-1/",
      async (url) => {
        calls.push(url);
        if (url.includes("witanime.net")) return new Response("blocked", { status: 403 });
        if (url.includes("witanime.site")) {
          return new Response(
            '<iframe src="https://videa.hu/player?v=AbCdEf1234567890"></iframe>',
            { status: 200 }
          );
        }
        return new Response("not found", { status: 404 });
      }
    );
    assert.equal(calls.length, 3);
    assert.equal(calls[0], "https://witanime.net/anime/episode-1/");
    assert.equal(calls[1], "https://www.witanime.net/anime/episode-1/");
    assert.equal(calls[2], "https://witanime.site/anime/episode-1/");
    assert.equal(player.playerType, "videa");
    assert.equal(player.episodeUrl, "https://witanime.site/anime/episode-1/");
    assert.equal(player.players.length, 1);
  });

  it("accepts mirror hosts and www variants, rejects foreign hosts", () => {
    const wit = PROVIDERS.find((provider) => provider.id === "witanime");
    assert.equal(isAllowedProviderHost(wit, "witanime.net"), true);
    assert.equal(isAllowedProviderHost(wit, "www.witanime.net"), true);
    assert.equal(isAllowedProviderHost(wit, "witanime.site"), true);
    assert.equal(isAllowedProviderHost(wit, "evil.example"), false);
    assert.equal(isAllowedProviderHost(wit, "witanime.rest"), false);
    assert.equal(isAllowedProviderHost(null, "witanime.net"), false);
    const fake = { mirrors: ["https://anime4up.moe", "https://animee4up.com"] };
    assert.equal(isAllowedProviderHost(fake, "animee4up.com"), true);
    assert.equal(isAllowedProviderHost(fake, "www.anime4up.moe"), true);
    assert.equal(isAllowedProviderHost(fake, "anime4up.bond"), false);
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
    assert.equal(validated[0].dailymotionVideoId, "live45678");
    assert.equal(validated[0].verified, true);
    assert.ok(validated.some((player) => player.playerType === "videa" && player.verified === false));
    assert.ok(validated.some((player) => player.dailymotionVideoId === "flaky99999" && player.verified === false));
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
