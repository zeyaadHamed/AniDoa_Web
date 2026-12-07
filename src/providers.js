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
 * - WIT: witanime.site is the real catalog (Blogger-style search
 *   /search?q=, series /anime/<slug>, episodes /watch/<slug>/<n>).
 *   witanime.net / www.witanime.net are now marketing landing pages with
 *   no catalog at all; the Blogger feed has 0 entries. witanime.site is
 *   Cloudflare-protected and may 403 server-side fetches — search/latest
 *   fail gracefully and say so instead of pretending success.
 * - AnimXin: animexin.dev / animxin.asia are WordPress (?s= search,
 *   /anime/ Donghua list, /az-lists-2/ A–Z list). animexin.xyz is parked.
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
    browseUrls: ["/%D9%82%D8%A7%D8%A6%D9%85%D8%A9-%D8%A7%D9%84%D8%A3%D9%86%D9%85%D9%8A/", "/"],
  },
  {
    id: "witanime",
    name: "WIT",
    kind: "anime",
    mirrors: ["https://witanime.site", "https://www.witanime.net", "https://witanime.net"],
    searchTemplate: "/search?q={q}",
    browseUrls: ["/"],
  },
  {
    id: "animxin",
    name: "AnimXin / AnimeXin",
    kind: "donghua",
    mirrors: ["https://animxin.asia", "https://animexin.dev", "https://animexin.vip"],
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
