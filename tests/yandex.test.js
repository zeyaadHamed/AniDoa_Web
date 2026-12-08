/**
 * AniDoa — tests/yandex.test.js
 * Yandex Disk resolver (Batch 3.3): public API, no auth, probe-gated,
 * KV cache ≤10 min. No live link supply exists — nothing is invented.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  extractYandexPublicLinks,
  resolveYandexDisk,
  probeYandexHref,
  resolveYandexPlayer,
  yandexCacheKey,
  yandexVideoId,
} from "../src/yandex.js";
import { fetchProviderEpisode, validatePlayersDetailed } from "../src/catalog.js";

const PUBLIC_URL = "https://yadi.sk/d/AbCdEfGhIjKlMn";
const DIRECT_URL = "https://downloader.disk.yandex.net/dl/AbCdEfGhIjKlMn/episode.mp4";

function memoryCache() {
  const store = new Map();
  return {
    store,
    get: async (key) => store.get(key) || null,
    put: async (key, value) => { store.set(key, value); },
  };
}

describe("extractYandexPublicLinks", () => {
  it("finds yadi.sk, disk.yandex.com and yandex.ru/disk/public links, deduped", () => {
    const html =
      '<a href="https://yadi.sk/d/AbCdEfGhIjKlMn">Yandex</a>' +
      '<a href="https://disk.yandex.com/d/QwErTy123456">Yandex 2</a>' +
      '<a href="https://yandex.ru/disk/public/abc123">Yandex 3</a>' +
      '<a href="https://yadi.sk/d/AbCdEfGhIjKlMn">Yandex again</a>' +
      '<a href="https://example.com/video.mp4">other</a>';
    assert.deepEqual(extractYandexPublicLinks(html), [
      "https://yadi.sk/d/AbCdEfGhIjKlMn",
      "https://disk.yandex.com/d/QwErTy123456",
      "https://yandex.ru/disk/public/abc123",
    ]);
  });

  it("returns [] when the page carries no Yandex link", () => {
    assert.deepEqual(extractYandexPublicLinks('<iframe src="https://ok.ru/videoembed/123"></iframe>'), []);
    assert.deepEqual(extractYandexPublicLinks(""), []);
  });
});

describe("resolveYandexDisk", () => {
  it("calls the public API without auth and returns the direct href", async () => {
    const calls = [];
    const result = await resolveYandexDisk(PUBLIC_URL, async (url) => {
      calls.push(String(url));
      assert.ok(!String(url).includes("oauth") && !String(url).includes("Authorization"), "no auth on the public API");
      return new Response(JSON.stringify({ href: DIRECT_URL }), { status: 200 });
    });
    assert.deepEqual(result, { href: DIRECT_URL });
    assert.ok(calls[0].startsWith("https://cloud-api.yandex.net/v1/disk/public/resources/download?public_key="));
    assert.ok(calls[0].includes(encodeURIComponent(PUBLIC_URL)));
  });

  it("returns null on a missing public resource (404) and on a bad body", async () => {
    assert.equal(await resolveYandexDisk(PUBLIC_URL, async () => new Response(JSON.stringify({ error: "NotFoundError" }), { status: 404 })), null);
    assert.equal(await resolveYandexDisk(PUBLIC_URL, async () => new Response(JSON.stringify({}), { status: 200 })), null);
    assert.equal(await resolveYandexDisk(PUBLIC_URL, async () => { throw new Error("boom"); }), null);
  });
});

describe("probeYandexHref", () => {
  it("accepts a 206 Range response and a 200 response", async () => {
    assert.equal(await probeYandexHref(DIRECT_URL, async (url, opts) => {
      assert.equal(opts.headers.Range, "bytes=0-1023");
      return new Response("", { status: 206 });
    }), true);
    assert.equal(await probeYandexHref(DIRECT_URL, async () => new Response("", { status: 200 })), true);
  });

  it("rejects 404/410 and falls back to HEAD on 405", async () => {
    assert.equal(await probeYandexHref(DIRECT_URL, async () => new Response("", { status: 404 })), false);
    assert.equal(await probeYandexHref(DIRECT_URL, async () => new Response("", { status: 410 })), false);
    assert.equal(await probeYandexHref(DIRECT_URL, async (url, opts) => {
      if (opts.method === "HEAD") return new Response("", { status: 200 });
      return new Response("", { status: 405 });
    }), true);
    assert.equal(await probeYandexHref(DIRECT_URL, async () => { throw new Error("boom"); }), false);
  });
});

describe("resolveYandexPlayer", () => {
  function apiAndProbeFetch() {
    return async (url, opts) => {
      const u = String(url);
      if (u.includes("cloud-api.yandex.net")) {
        return new Response(JSON.stringify({ href: DIRECT_URL }), { status: 200 });
      }
      if (u.includes("downloader.disk.yandex.net")) {
        return new Response("", { status: 206 });
      }
      return new Response("not found", { status: 404 });
    };
  }

  it("returns a verified yandex player only when resolve + probe both succeed", async () => {
    const player = await resolveYandexPlayer(PUBLIC_URL, apiAndProbeFetch(), null);
    assert.ok(player);
    assert.equal(player.playerType, "yandex");
    assert.equal(player.embedUrl, DIRECT_URL);
    assert.equal(player.verified, true);
    assert.equal(player.yandexVideoId, yandexVideoId(PUBLIC_URL));
  });

  it("returns null when the public link does not resolve or the probe fails", async () => {
    assert.equal(await resolveYandexPlayer(PUBLIC_URL, async () => new Response("", { status: 404 }), null), null);
    const probeFails = async (url) => {
      if (String(url).includes("cloud-api.yandex.net")) {
        return new Response(JSON.stringify({ href: DIRECT_URL }), { status: 200 });
      }
      return new Response("", { status: 404 });
    };
    assert.equal(await resolveYandexPlayer(PUBLIC_URL, probeFails, null), null);
  });

  it("caches the resolved href for 10 minutes and re-resolves after expiry", async () => {
    const cache = memoryCache();
    let apiCalls = 0;
    const fetchImpl = async (url) => {
      const u = String(url);
      if (u.includes("cloud-api.yandex.net")) {
        apiCalls++;
        return new Response(JSON.stringify({ href: DIRECT_URL }), { status: 200 });
      }
      return new Response("", { status: 206 });
    };
    const first = await resolveYandexPlayer(PUBLIC_URL, fetchImpl, cache);
    assert.ok(first);
    assert.equal(apiCalls, 1);
    assert.ok(cache.store.has(yandexCacheKey(PUBLIC_URL)));
    const second = await resolveYandexPlayer(PUBLIC_URL, fetchImpl, cache);
    assert.ok(second);
    assert.equal(apiCalls, 1, "second call must use the cache, not the API");
    cache.store.set(yandexCacheKey(PUBLIC_URL), { href: DIRECT_URL, cachedAt: Date.now() - 11 * 60 * 1000 });
    const third = await resolveYandexPlayer(PUBLIC_URL, fetchImpl, cache);
    assert.ok(third);
    assert.equal(apiCalls, 2, "expired cache must re-resolve");
  });
});

describe("fetchProviderEpisode with a Yandex link on the page", () => {
  it("adds a verified yandex player when the episode page carries a public link", async () => {
    const html = '<a href="https://yadi.sk/d/AbCdEfGhIjKlMn">Yandex Server</a>';
    const episode = await fetchProviderEpisode("animxin", "https://animxin.asia/episode-1/", async (url, opts) => {
      const u = String(url);
      if (u.includes("cloud-api.yandex.net")) {
        return new Response(JSON.stringify({ href: DIRECT_URL }), { status: 200 });
      }
      if (u.includes("downloader.disk.yandex.net")) {
        return new Response("", { status: 206 });
      }
      return new Response(html, { status: 200 });
    });
    assert.equal(episode.players.length, 1);
    assert.equal(episode.players[0].playerType, "yandex");
    assert.equal(episode.players[0].verified, true);
  });

  it("adds no yandex player when the episode page carries no Yandex link", async () => {
    const html = '<iframe src="https://geo.dailymotion.com/player/xhojl.html?video=k3bfVnc1ZofnF7Nb81E"></iframe>';
    const episode = await fetchProviderEpisode("animxin", "https://animxin.asia/episode-1/", async (url) => {
      if (String(url).includes("cloud-api.yandex.net")) throw new Error("API must not be called without a link");
      if (String(url).includes("dailymotion.com")) {
        return new Response(JSON.stringify({ private: false, status: "published" }), { status: 200 });
      }
      return new Response(html, { status: 200 });
    });
    assert.ok(episode.players.every((p) => p.playerType !== "yandex"));
  });
});

describe("validatePlayersDetailed with yandex players", () => {
  it("keeps a probe-verified yandex player and drops an unverified one", async () => {
    const kept = await validatePlayersDetailed([
      { playerType: "yandex", yandexVideoId: "yd12345678", embedUrl: DIRECT_URL, label: "Yandex Disk", verified: true },
    ]);
    assert.equal(kept.players.length, 1);
    assert.equal(kept.players[0].verified, true);
    const dropped = await validatePlayersDetailed([
      { playerType: "yandex", yandexVideoId: "yd12345678", embedUrl: DIRECT_URL, label: "Yandex Disk", verified: false },
    ]);
    assert.equal(dropped.players.length, 0);
    assert.equal(dropped.dropped.length, 1);
  });
});
