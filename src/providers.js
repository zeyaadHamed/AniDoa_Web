/**
 * AniDoa provider mirror registry.
 * Domains are grouped by the platform identity as requested by the site owner.
 * Health checks only test reachability; they do not imply an authorized API,
 * playable embed, or permission to extract media.
 *
 * Mirror list verified live 2026-12-07:
 * - anime4up.rest / w1.anime4up.rest redirect to animee4up.com (note the
 *   double "e"); anime4up.com redirects to anime4up.bond.
 * - witanime.rest / witanime.xyz are dead (empty reply); witanime.net is
 *   alive but redirects to www.witanime.net.
 * - animexin.xyz is a parked domain (no content); animexin.vip redirects
 *   to animexin.dev.
 */
export const PROVIDERS = [
  {
    id: "anime4up",
    name: "Anime4Up",
    mirrors: ["https://anime4up.moe", "https://animee4up.com", "https://anime4up.bond", "https://anime4up.rest", "https://w1.anime4up.rest", "https://anime4up.com"],
  },
  {
    id: "witanime",
    name: "WIT",
    mirrors: ["https://witanime.net", "https://www.witanime.net", "https://witanime.site"],
  },
  {
    id: "animxin",
    name: "AnimXin / AnimeXin",
    mirrors: ["https://animxin.asia", "https://animexin.dev", "https://animexin.vip"],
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
