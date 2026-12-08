/**
 * AniDoa provider mirror registry.
 * Domains are grouped by the platform identity as requested by the site owner.
 * Health checks only test reachability; they do not imply an authorized API,
 * playable embed, or permission to extract media.
 *
 * Mirror list verified live 2026-12-07 (raw HTML fetch + text crawl):
 * - Anime4Up: animee4up.com is the ONLY mirror returning a full catalog in a
 *   plain fetch (?s= search works, /anime/<slug>/ series pages carry real
 *   episode links /episode/...). anime4up.bond loads but returns only a
 *   search-prompt landing (JS/SPA, no catalog in HTML). w1.anime4up.rest
 *   still serves some episode links, so it stays as a failover host.
 *   Episode pages are JS-driven (li[data-watch] hashes, no static iframe),
 *   so Anime4Up playback is not extractable by static parsing.
 *   2026-12-08: the anime list page /قائمة-الأنمي/ 404s on EVERY mirror
 *   (the site removed it), which emptied /library/anime once the browse
 *   cache expired. Browse now uses the type archives (/anime-type/tv2/ for
 *   TV, movie-3 for movies, ona1 for ONA — 24 series + posters each, page
 *   1), with the homepage as a last fallback.
 * - WIT: witanime.site is the real catalog (Blogger-style search
 *   /search?q=, series /anime/<slug>, episodes /watch/<slug>/<n>).
 *   witanime.net / www.witanime.net are now marketing landing pages with
 *   no catalog at all; the Blogger feed has 0 entries. witanime.site is
 *   Cloudflare-protected and may 403 server-side fetches — search/latest
 *   fail gracefully and say so instead of pretending success.
 *   2026-12-08: witanime.onl is a WordPress mirror under the WIT name
 *   (same title, /anime/ series, /episode/ links, /?s= search) with NO
 *   bot wall from the VM (200, full catalog) — its episode pages carry
 *   static Videa players as <a data-url="https://videa.hu/player?v=…">
 *   in .server-list. It is the first WIT mirror because .site 403s.
 *   Caveat: its catalog lags on some series (Bleach Kashin-tan 5/10 eps
 *   on 2026-12-08) and its provenance as an official WIT mirror is
 *   unverified — it is a site operating under the WIT name.
 * - AnimXin: animexin.dev / animxin.asia are WordPress (?s= search,
 *   /anime/ Donghua list, /az-lists-2/ A–Z list). animexin.xyz is parked.
 *   animexin.vip 301s to its own homepage — dead as a mirror, removed
 *   2026-12-08. The uploader's Dailymotion videos are being made
 *   private account-wide (11 verified private by 2026-12-08), while the
 *   same episode pages still carry working Ok.ru/Rumble mirrors.
 * - Shahiid Anime: shahiid-anime.net is WordPress, Arabic-subbed anime
 *   (anime only, no donghua). Series live under /series/<slug>/ (which
 *   redirects to a /seasons/?serie=<id> seasons archive) and seasons
 *   under /seasons/<slug>/ (the page with the episode list); episodes
 *   under /episodes/<slug>-ep-<n>/ with a Share4Max iframe in raw
 *   HTML; movies under /anime/<slug>/ with up to 6 servers incl. Ok.ru
 *   and Videa. No bot wall observed (2026-12-08).
 *
 * searchTemplate: {q} is replaced with the URL-encoded query.
 * browseUrls: listing pages used by the library pages, in priority order.
 * kind: "donghua" (AnimXin) or "anime" (WIT / Anime4Up) — drives the two
 * library pages.
 */
export const PROVIDERS = [
  {
    id: "anime4up",
    name: "Anime4Up",
    kind: "anime",
    mirrors: ["https://animee4up.com", "https://w1.anime4up.rest", "https://anime4up.bond", "https://anime4up.moe", "https://anime4up.rest", "https://anime4up.com"],
    searchTemplate: "/?s={q}",
    browseUrls: ["/anime-type/tv2/", "/anime-type/movie-3/", "/anime-type/ona1/", "/"],
  },
  {
    id: "witanime",
    name: "WIT",
    kind: "anime",
    mirrors: ["https://witanime.onl", "https://witanime.site", "https://www.witanime.net", "https://witanime.net"],
    searchTemplate: "/search?q={q}",
    // المرآة الووردبريس لها قالب بحث مختلف (?s=) عن مدونة Blogger
    // (/search?q=) — يُختار القالب حسب مضيف المرآة في البحث.
    searchTemplates: { "witanime.onl": "/?s={q}" },
    browseUrls: ["/"],
  },
  {
    id: "shahiid",
    name: "Shahiid Anime",
    kind: "anime",
    mirrors: ["https://shahiid-anime.net"],
    searchTemplate: "/?s={q}",
    browseUrls: ["/series/", "/anime/", "/"],
  },
  {
    id: "animxin",
    name: "AnimXin / AnimeXin",
    kind: "donghua",
    mirrors: ["https://animxin.asia", "https://animexin.dev"],
    searchTemplate: "/?s={q}",
    browseUrls: ["/anime/", "/"],
  },
];

const REQUEST_TIMEOUT_MS = 8000;

async function probeMirror(origin, fetchImpl) {
  const startedAt = Date.now();
  try {
    let response = await fetchImpl(origin, {
      method: "HEAD",
      redirect: "follow",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: { "User-Agent": "AniDoa-Mirror-Monitor/1.0" },
    });
    if (response.status === 405 || response.status === 501) {
      response = await fetchImpl(origin, {
        method: "GET",
        redirect: "follow",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        headers: { "User-Agent": "AniDoa-Mirror-Monitor/1.0", Range: "bytes=0-0" },
      });
    }
    return {
      origin,
      ok: response.status >= 200 && response.status < 400,
      status: response.status,
      finalUrl: response.url || origin,
      checkedAt: new Date().toISOString(),
      latencyMs: Date.now() - startedAt,
    };
  } catch (error) {
    return {
      origin,
      ok: false,
      status: 0,
      error: error && error.name === "TimeoutError" ? "timeout" : "unreachable",
      checkedAt: new Date().toISOString(),
      latencyMs: Date.now() - startedAt,
    };
  }
}

export async function checkProviderMirrors(fetchImpl = fetch) {
  const providers = await Promise.all(
    PROVIDERS.map(async (provider) => ({
      id: provider.id,
      name: provider.name,
      mirrors: await Promise.all(provider.mirrors.map((origin) => probeMirror(origin, fetchImpl))),
    }))
  );
  return { checkedAt: new Date().toISOString(), providers };
}

export function publicProviderRegistry(health) {
  const latest = new Map(
    (health && Array.isArray(health.providers) ? health.providers : []).map((provider) => [provider.id, provider])
  );
  return PROVIDERS.map((provider) => {
    const checked = latest.get(provider.id);
    const results = new Map((checked && Array.isArray(checked.mirrors) ? checked.mirrors : []).map((item) => [item.origin, item]));
    return {
      id: provider.id,
      name: provider.name,
      mirrors: provider.mirrors.map((origin) => ({
        origin,
        status: results.has(origin) ? (results.get(origin).ok ? "online" : "offline") : "unchecked",
        httpStatus: results.has(origin) ? results.get(origin).status : null,
        checkedAt: results.has(origin) ? results.get(origin).checkedAt : null,
      })),
    };
  });
}
