/**
 * AniDoa provider registry — قرار المالك 2026-12-17:
 * - الأنمي من WIT فقط، بلا أي مصدر بديل.
 * - الدونغهوا من AnimXin فقط.
 *
 * WIT الأصلي (witanime.site) يمنع طلبات السيرفر/مراكز البيانات،
 * فيُستخدم من متصفح الزائر عند فتح حلقة أنمي. مرآة witanime.onl
 * تُستخدم خادمياً للفهرس والمكتبة والبحث وأحدث الحلقات وصفحات
 * الأعمال والحلقات عند الحاجة؛ كتالوجها قد يتأخر عن الأصلي،
 * ولا يُعوَّض النقص من مصدر آخر.
 */
export const PROVIDERS = [
  {
    id: "witanime",
    name: "WIT",
    kind: "anime",
    mirrors: ["https://witanime.onl", "https://witanime.site"],
    searchTemplate: "/search?q={q}",
    searchTemplates: { "witanime.onl": "/?s={q}" },
    browseUrls: ["/"],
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
