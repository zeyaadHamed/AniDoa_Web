import { PROVIDERS } from "./providers.js";

const TIMEOUT_MS = 9000;
const MAX_RESULTS = 30;
const EPISODE_HINT = /(?:episode|ep(?:isode)?[-_\s]?\d+|الحلقة|حلقة|ONA\s*Ep)/i;

// ترويسات متصفح كاملة: بعض المواقع ترد بصفحة رئيسية مخزّنة أو تحدي بوت
// عندما يأتي الطلب بهوية سيرفر مختصرة.
const CATALOG_HEADERS = {
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "ar,en-US;q=0.9,en;q=0.8",
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
};

/**
 * هل يجوز أن ينتهي إعادة التوجيه عند هذا المضيف؟
 * المواقع تعيد التوجيه شرعياً إلى www. أو إلى نطاقها الجديد (مثلاً
 * anime4up.rest ← animee4up.com)، فيُقبل المضيف إن كان أحد مرايا المصدر
 * أو نسخة www. منه. أي مضيف آخر مرفوض.
 */
export function isAllowedProviderHost(provider, host) {
  if (!provider || typeof host !== "string") return false;
  return provider.mirrors.some((mirror) => {
    let mirrorHost = "";
    try {
      mirrorHost = new URL(mirror).hostname;
    } catch {
      return false;
    }
    return host === mirrorHost || host === "www." + mirrorHost || mirrorHost === "www." + host;
  });
}

function catalogFetchOptions() {
  return {
    method: "GET",
    redirect: "follow",
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: CATALOG_HEADERS,
  };
}

/**
 * إزالة كتل <script> و<style> و<template> قبل تحليل الروابط: صفحات المصادر
 * تحوي قوالب JS/CSS داخل هذه الكتل، وتحليلها كروابط ينتج حلقات وهمية
 * (مثلاً عنوان "{{series_name}} {{episode_label}} ..." مع CSS).
 */
export function stripNonContentBlocks(html) {
  return String(html || "")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, " ")
    .replace(/<template\b[^>]*>[\s\S]*?<\/template\s*>/gi, " ");
}

/**
 * هل يبدو العنوان قالباً/كود CSS تسرّب من صفحة المصدر بدل عنوان حلقة حقيقي؟
 */
export function looksLikeGarbageTitle(title) {
  const text = String(title || "");
  if (!text.trim()) return true;
  if (/{{|}}|[{}]/.test(text)) return true;
  if (/\[sizes\s*=/i.test(text) || /:is\(|:where\(|:not\(/i.test(text)) return true;
  if (/\bimg\s*:/i.test(text) || /url\(/i.test(text)) return true;
  return false;
}

/**
 * استخراج رقم الحلقة الحقيقي من عنوان الحلقة أو رابطها.
 * أمثلة: "Shrouding the Heavens Episode 192" ← 192،
 * "191 Shrouding ... Episode 191 ..." ← 191، "الحلقة 12" ← 12،
 * "/series-episode-169/" ← 169.
 */
export function parseEpisodeNumber(title, url) {
  const text = String(title || "");
  const titleMatch = text.match(/(?:episode|ep|الحلقة|حلقة)\s*[-#:–—]?\s*(\d{1,4})/i);
  if (titleMatch) return Number.parseInt(titleMatch[1], 10);
  const path = String(url || "");
  const urlMatch = path.match(/(?:episode|ep)[-_]?(\d{1,4})(?:[^\d]|$)/i);
  if (urlMatch) return Number.parseInt(urlMatch[1], 10);
  return null;
}

/**
 * تنظيف قائمة حلقات مخزّنة في KV (قد تحوي القمامة القديمة من قبل إصلاح
 * المحلل): إسقاط العناوين القالبية/الروابط المقطوعة، اشتقاق رقم الحلقة،
 * وترتيب الحلقات زمنياً (الأقدم أولاً) حتى يطابق الرقم على البطاقة رقم
 * الحلقة الحقيقي دائماً. حلقات بلا رقم تحافظ على ترتيبها النسبي في النهاية.
 */
export function sanitizeStoredEpisodes(episodes) {
  if (!Array.isArray(episodes)) return [];
  const seen = new Set();
  const cleaned = [];
  for (const episode of episodes) {
    if (!episode || typeof episode !== "object") continue;
    const videoId = episode.videoId;
    if (!videoId || seen.has(videoId)) continue;
    const title = String(episode.title || "");
    if (looksLikeGarbageTitle(title)) continue;
    const sourceUrl = String(episode.sourceUrl || "");
    if (sourceUrl) {
      let parsed = null;
      try { parsed = new URL(sourceUrl); } catch { parsed = null; }
      // رابط مقطوع "#" أو رابط يعيد إلى صفحة المسلسل نفسها ليس حلقة.
      if (!parsed || !parsed.pathname || parsed.pathname === "/") continue;
      // روابط الحلقات لا تحمل أجزاء "#" أبداً — "#..." رابط صفحة مسلسل.
      if (parsed.hash) continue;
      // رابط بلا أي رقم وبلا كلمة episode هو صفحة مسلسل/تصنيف، لا حلقة.
      if (!/episode/i.test(parsed.pathname) && !/\d/.test(parsed.pathname)) continue;
    }
    seen.add(videoId);
    const episodeNumber =
      typeof episode.episodeNumber === "number" && Number.isFinite(episode.episodeNumber)
        ? episode.episodeNumber
        : parseEpisodeNumber(title, sourceUrl);
    cleaned.push({ ...episode, episodeNumber });
  }
  cleaned.sort((a, b) => {
    const an = typeof a.episodeNumber === "number" ? a.episodeNumber : Infinity;
    const bn = typeof b.episodeNumber === "number" ? b.episodeNumber : Infinity;
    return an - bn;
  });
  cleaned.forEach((episode, index) => { episode.position = index; });
  return cleaned;
}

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
  const cleanHtml = stripNonContentBlocks(html);
  const anchorPattern = /<a\b([^>]*?)href\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))([^>]*)>([\s\S]*?)<\/a>/gi;
  let match;
  while ((match = anchorPattern.exec(cleanHtml)) && results.length < (Number.isInteger(maxResults) ? Math.min(Math.max(maxResults, 1), 1000) : MAX_RESULTS)) {
    const href = decodeEntities(match[2] || match[3] || match[4] || "").trim();
    const title = stripTags(match[6]);
    if (!href || !title || title.length < 2) continue;
    if (looksLikeGarbageTitle(title)) continue;
    // روابط مقطوعة "#" فقط ليست حلقات ولا مسلسلات.
    if (href === "#" || href.startsWith("#")) continue;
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
      const response = await fetchImpl(searchUrl.toString(), catalogFetchOptions());
      if (!response.ok) {
        errors.push(origin + " HTTP " + response.status);
        continue;
      }
      const finalUrl = response.url || searchUrl.toString();
      const finalHost = new URL(finalUrl).hostname;
      if (!isAllowedProviderHost(provider, finalHost)) {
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
      const response = await fetchImpl(candidate.toString(), catalogFetchOptions());
      if (!response.ok) {
        failures.push(origin + " HTTP " + response.status);
        continue;
      }
      const resolvedUrl = response.url || candidate.toString();
      const resolvedHost = new URL(resolvedUrl).hostname;
      if (!isAllowedProviderHost(provider, resolvedHost)) {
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
    .map((item) => ({ ...item, episodeNumber: parseEpisodeNumber(item.title, item.url) }));
  // ترتيب زمني (الأقدم أولاً) حتى يطابق رقم البطاقة رقم الحلقة الحقيقي.
  episodes.sort((a, b) => {
    const an = typeof a.episodeNumber === "number" ? a.episodeNumber : Infinity;
    const bn = typeof b.episodeNumber === "number" ? b.episodeNumber : Infinity;
    return an - bn;
  });
  episodes.forEach((item, index) => { item.position = index; });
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
      const response = await fetchImpl(origin, catalogFetchOptions());
      if (!response.ok) {
        errors.push(origin + " HTTP " + response.status);
        continue;
      }
      const finalUrl = response.url || origin;
      const finalHost = new URL(finalUrl).hostname;
      if (!isAllowedProviderHost(provider, finalHost)) {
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

/**
 * التحقق من المشغلات المستخرجة قبل عرضها:
 * - فيديو Dailymotion يُفحص عبر oEmbed العام: 404 تعني أن الفيديو محذوف
 *   فيُحذف من القائمة؛ أي خطأ شبكي آخر يُبقي المشغل (قد يكون الحجب مؤقتاً).
 * - Videa لا يوفر نقطة تحقق عامة، فيُقبل كما هو ويُترك للتبديل اليدوي.
 * - المشغلات المتحقَّق منها تأتي أولاً، فالمشغل الافتراضي هو الأرجح للعمل.
 */
export async function validatePlayers(players, fetchImpl = fetch) {
  const checked = await Promise.all(
    (Array.isArray(players) ? players : []).map(async (player) => {
      if (!player || player.playerType !== "dailymotion" || !player.dailymotionVideoId) {
        // Videa has no public existence endpoint: keep it, marked unverified.
        return player ? { ...player, verified: false } : null;
      }
      try {
        const response = await fetchImpl(
          "https://www.dailymotion.com/services/oembed?url=" +
            encodeURIComponent("https://www.dailymotion.com/video/" + player.dailymotionVideoId),
          { method: "GET", redirect: "follow", signal: AbortSignal.timeout(4000) }
        );
        if (response.status === 404) return null;
        return { ...player, verified: response.ok };
      } catch {
        return { ...player, verified: false };
      }
    })
  );
  const kept = checked.filter(Boolean);
  kept.sort((a, b) => (b.verified === true ? 1 : 0) - (a.verified === true ? 1 : 0));
  return kept;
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
      const response = await fetchImpl(candidate.toString(), catalogFetchOptions());
      if (!response.ok) {
        failures.push(origin + " HTTP " + response.status);
        continue;
      }
      const finalUrl = response.url || candidate.toString();
      const finalHost = new URL(finalUrl).hostname;
      if (!isAllowedProviderHost(provider, finalHost)) {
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
        // نفس الفيديو عبر playerId مختلف هو نفس المشغل — لا نعرضه مرتين.
        if (player) {
          const videoKey = player.playerType + ":" + (player.dailymotionVideoId || player.videaVideoId || "");
          if (seen.has(videoKey)) continue;
          seen.add(videoKey);
          players.push(player);
        }
      }
      if (players.length) {
        const validated = await validatePlayers(players, fetchImpl);
        if (validated.length) {
          return {
            providerId,
            providerName: provider.name,
            episodeUrl: finalUrl,
            players: validated,
            ...validated[0],
          };
        }
        failures.push(origin + " all extracted players failed validation");
        continue;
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
