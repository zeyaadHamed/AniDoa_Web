import { PROVIDERS } from "./providers.js";

const TIMEOUT_MS = 9000;
const MAX_RESULTS = 30;
const EPISODE_HINT = /(?:episode|ep(?:isode)?[-_\s]?\d+|الحلقة|حلقة|ONA\s*Ep)/i;

function decodeEntities(value) {
  return String(value || "")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([\da-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
}

function stripTags(value) {
  return decodeEntities(String(value || "").replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function safeProvider(providerId) {
  return PROVIDERS.find((provider) => provider.id === providerId);
}

export function parseCatalogLinks(html, pageUrl, providerId, query, maxResults) {
  const provider = safeProvider(providerId);
  if (!provider || typeof html !== "string") return [];
  const page = new URL(pageUrl);
  const q = String(query || "").trim().toLocaleLowerCase();
  const results = [];
  const seen = new Set();
  const anchorPattern = /<a\b([^>]*?)href\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))([^>]*)>([\s\S]*?)<\/a>/gi;
  let match;
  while ((match = anchorPattern.exec(html)) && results.length < (Number.isInteger(maxResults) ? Math.min(Math.max(maxResults, 1), 1000) : MAX_RESULTS)) {
    const href = decodeEntities(match[2] || match[3] || match[4] || "").trim();
    const title = stripTags(match[6]);
    if (!href || !title || title.length < 2) continue;
    let target;
    try { target = new URL(href, page); } catch { continue; }
    if (target.protocol !== "https:" || target.hostname !== page.hostname) continue;
    if (target.href === page.href || seen.has(target.href)) continue;
    if (/\/(?:wp-content|wp-includes|category|tag|author|page)\//i.test(target.pathname)) continue;
    if (/^(?:home|login|register|contact|privacy|terms|next|previous|read more|view all)$/i.test(title)) continue;
    if (q && !(title.toLocaleLowerCase().includes(q) || target.pathname.toLocaleLowerCase().includes(q.replace(/\s+/g, "-")))) continue;
    seen.add(target.href);
    results.push({
      providerId,
      title: title.slice(0, 180),
      url: target.href,
      kind: EPISODE_HINT.test(title + " " + target.pathname) ? "episode" : "series",
    });
  }
  return results;
}

export async function searchProviderCatalog(providerId, query, fetchImpl = fetch) {
  const provider = safeProvider(providerId);
  const normalizedQuery = typeof query === "string" ? query.trim().slice(0, 100) : "";
  if (!provider) throw new Error("مصدر البحث غير معروف.");
  if (normalizedQuery.length < 2) throw new Error("اكتب اسم مسلسل من حرفين على الأقل.");

  const errors = [];
  for (const origin of provider.mirrors) {
    try {
      const searchUrl = new URL("/", origin);
      searchUrl.searchParams.set("s", normalizedQuery);
      const response = await fetchImpl(searchUrl.toString(), {
        method: "GET",
        redirect: "follow",
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: {
          "Accept": "text/html,application/xhtml+xml",
          "User-Agent": "Mozilla/5.0 (compatible; AniDoaCatalog/1.0)",
        },
      });
      if (!response.ok) {
        errors.push(origin + " HTTP " + response.status);
        continue;
      }
      const finalUrl = response.url || searchUrl.toString();
      const finalHost = new URL(finalUrl).hostname;
      if (!provider.mirrors.some((mirror) => new URL(mirror).hostname === finalHost)) {
        errors.push(origin + " redirected outside configured mirrors");
        continue;
      }
      const html = await response.text();
      const results = parseCatalogLinks(html, finalUrl, providerId, normalizedQuery);
      if (results.length) {
        return { providerId, providerName: provider.name, query: normalizedQuery, results, searchedMirror: origin };
      }
      errors.push(origin + " no matching public links");
    } catch (error) {
      errors.push(origin + " " + (error && error.name === "TimeoutError" ? "timeout" : "unreachable"));
    }
  }
  return {
    providerId,
    providerName: provider.name,
    query: normalizedQuery,
    results: [],
    errors,
    message: "لم أستطع العثور على نتائج قابلة للقراءة من النطاقات الحالية. قد يمنع المصدر طلبات السيرفر أو يستخدم بحثاً مختلفاً.",
  };
}

export function getProvider(providerId) {
  return safeProvider(providerId) || null;
}

export async function fetchProviderSeries(providerId, seriesUrl, fetchImpl = fetch) {
  const provider = safeProvider(providerId);
  if (!provider) throw new Error("مصدر المسلسل غير معروف.");
  let requested;
  try { requested = new URL(seriesUrl); } catch { throw new Error("رابط صفحة المسلسل غير صالح."); }
  if (requested.protocol !== "https:" || !provider.mirrors.some((mirror) => new URL(mirror).hostname === requested.hostname)) {
    throw new Error("الرابط لا ينتمي إلى نطاق معروف لهذا المصدر.");
  }

  const orderedMirrors = [
    requested.origin,
    ...provider.mirrors.filter((mirror) => new URL(mirror).hostname !== requested.hostname),
  ];
  const failures = [];
  let html = "";
  let finalUrl = "";
  for (const origin of orderedMirrors) {
    const candidate = new URL(requested.pathname + requested.search + requested.hash, origin);
    try {
      const response = await fetchImpl(candidate.toString(), {
        method: "GET",
        redirect: "follow",
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: {
          "Accept": "text/html,application/xhtml+xml",
          "User-Agent": "Mozilla/5.0 (compatible; AniDoaCatalog/1.0)",
        },
      });
      if (!response.ok) {
        failures.push(origin + " HTTP " + response.status);
        continue;
      }
      const resolvedUrl = response.url || candidate.toString();
      const resolvedHost = new URL(resolvedUrl).hostname;
      if (!provider.mirrors.some((mirror) => new URL(mirror).hostname === resolvedHost)) {
        failures.push(origin + " redirected outside configured mirrors");
        continue;
      }
      html = await response.text();
      finalUrl = resolvedUrl;
      break;
    } catch (error) {
      failures.push(origin + " " + (error && error.name === "TimeoutError" ? "timeout" : "unreachable"));
    }
  }
  if (!html || !finalUrl) {
    throw new Error("تعذر فتح صفحة المسلسل عبر مرايا المصدر المعلنة. " + failures.join("; "));
  }

  const titleMatch = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)/i) ||
    html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const imageMatch = html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)/i);
  const episodes = parseCatalogLinks(html, finalUrl, providerId, "", 1000)
    .filter((item) => item.kind === "episode")
    .slice(0, 500)
    .map((item, index) => ({ ...item, position: index }));
  return {
    providerId,
    providerName: provider.name,
    title: stripTags(titleMatch && titleMatch[1]) || provider.name,
    thumbnail: decodeEntities(imageMatch && imageMatch[1] || ""),
    sourceUrl: finalUrl,
    episodes,
    episodeCount: episodes.length,
    fetchedAt: new Date().toISOString(),
  };
}

export async function fetchProviderLatest(providerId, fetchImpl = fetch) {
  const provider = safeProvider(providerId);
  if (!provider) throw new Error("مصدر الحلقات غير معروف.");
  const errors = [];
  for (const origin of provider.mirrors) {
    try {
      const response = await fetchImpl(origin, {
        method: "GET",
        redirect: "follow",
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { "Accept": "text/html,application/xhtml+xml", "User-Agent": "Mozilla/5.0 (compatible; AniDoaCatalog/1.0)" },
      });
      if (!response.ok) {
        errors.push(origin + " HTTP " + response.status);
        continue;
      }
      const finalUrl = response.url || origin;
      const finalHost = new URL(finalUrl).hostname;
      if (!provider.mirrors.some((mirror) => new URL(mirror).hostname === finalHost)) {
        errors.push(origin + " redirected outside configured mirrors");
        continue;
      }
      const html = await response.text();
      const episodes = parseCatalogLinks(html, finalUrl, providerId, "", 1000)
        .filter((item) => item.kind === "episode")
        .slice(0, 30)
        .map((item, index) => ({ ...item, position: index }));
      return {
        providerId,
        providerName: provider.name,
        checkedAt: new Date().toISOString(),
        source: origin,
        episodes,
        error: episodes.length ? null : "لم يتم العثور على روابط حلقات في الصفحة الرئيسية.",
      };
    } catch (error) {
      errors.push(origin + " " + (error && error.name === "TimeoutError" ? "timeout" : "unreachable"));
    }
  }
  return {
    providerId,
    providerName: provider.name,
    checkedAt: new Date().toISOString(),
    episodes: [],
    error: errors.join("; ") || "لا توجد نطاقات متاحة.",
  };
}

export async function fetchAllProviderLatest(fetchImpl = fetch) {
  return await Promise.all(PROVIDERS.map((provider) => fetchProviderLatest(provider.id, fetchImpl)));
}

export async function fetchProviderEpisode(providerId, episodeUrl, fetchImpl = fetch) {
  const provider = safeProvider(providerId);
  if (!provider) throw new Error("مصدر الحلقة غير معروف.");
  let requested;
  try { requested = new URL(episodeUrl); } catch { throw new Error("رابط الحلقة غير صالح."); }
  if (requested.protocol !== "https:" || !provider.mirrors.some((mirror) => new URL(mirror).hostname === requested.hostname)) {
    throw new Error("رابط الحلقة لا ينتمي إلى نطاق معروف لهذا المصدر.");
  }

  // Retry only the same public path on explicitly configured provider mirrors.
  // This is ordinary failover, not a challenge, CAPTCHA, or access-control bypass.
  const orderedMirrors = [
    requested.origin,
    ...provider.mirrors.filter((mirror) => new URL(mirror).hostname !== requested.hostname),
  ];
  const failures = [];
  for (const origin of orderedMirrors) {
    const candidate = new URL(requested.pathname + requested.search + requested.hash, origin);
    try {
      const response = await fetchImpl(candidate.toString(), {
        method: "GET",
        redirect: "follow",
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: {
          "Accept": "text/html,application/xhtml+xml",
          "User-Agent": "Mozilla/5.0 (compatible; AniDoaPlayer/1.0)",
        },
      });
      if (!response.ok) {
        failures.push(origin + " HTTP " + response.status);
        continue;
      }
      const finalUrl = response.url || candidate.toString();
      const finalHost = new URL(finalUrl).hostname;
      if (!provider.mirrors.some((mirror) => new URL(mirror).hostname === finalHost)) {
        failures.push(origin + " redirected outside configured mirrors");
        continue;
      }

      const html = await response.text();
      const iframePattern = /<iframe\b[^>]*?src\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))[^>]*>/gi;
      const players = [];
      const seen = new Set();
      let match;
      while ((match = iframePattern.exec(html)) && players.length < 8) {
        const src = decodeEntities(match[1] || match[2] || match[3] || "").trim();
        let embed;
        try { embed = new URL(src, finalUrl); } catch { continue; }
        if (embed.protocol !== "https:" || embed.username || embed.password) continue;

        let player = null;
        if (embed.hostname === "videa.hu" && embed.pathname === "/player") {
          const videaVideoId = embed.searchParams.get("v");
          if (/^[A-Za-z0-9_-]{16}$/.test(videaVideoId || "")) {
            player = { playerType: "videa", videaVideoId, embedUrl: embed.toString(), label: "Videa" };
          }
        } else if (embed.hostname === "geo.dailymotion.com") {
          const playerMatch = embed.pathname.match(/^\/player\/([A-Za-z0-9_-]+)\.html$/);
          const dailymotionVideoId = embed.searchParams.get("video");
          if (playerMatch && dailymotionVideoId && /^[A-Za-z0-9_-]{5,40}$/.test(dailymotionVideoId)) {
            player = {
              playerType: "dailymotion",
              playerId: playerMatch[1],
              dailymotionVideoId,
              embedUrl: embed.toString(),
              label: "Dailymotion",
            };
          }
        }
        if (player && !seen.has(player.embedUrl)) {
          seen.add(player.embedUrl);
          players.push(player);
        }
      }
      if (players.length) {
        return {
          providerId,
          providerName: provider.name,
          episodeUrl: finalUrl,
          players,
          ...players[0],
        };
      }
      failures.push(origin + " no supported public embed found");
    } catch (error) {
      failures.push(origin + " " + (error && error.name === "TimeoutError" ? "timeout" : "unreachable"));
    }
  }
  throw new Error(
    "تعذر الوصول إلى صفحة الحلقة أو لم يظهر مشغل مدعوم عبر مرايا المصدر المعلنة. " +
    (failures.length ? failures.join("; ") : "")
  );
}
