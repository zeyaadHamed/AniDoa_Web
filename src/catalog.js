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

/**
 * تنظيف عنوان آتٍ من صفحة مصدر: صفحات المصادر تكرر اسم المسلسل وتُلحق
 * به بيانات وصفية (الحالة/النوع/اللغات) داخل نص الرابط نفسه، مثلاً:
 * "ONA Ep 170 Sub Renegade Immortal Renegade Immortal Episode 170
 * Indonesia, English Sub" ← "Renegade Immortal Episode 170"، و
 * "Completed Movie Completed Sub Shrouding the Heavens: The Imperial
 * Path Shrouding the Heavens: The Imperial Path" ← "Shrouding the
 * Heavens: The Imperial Path". لا يُخترع شيء — فقط تُزال الزوائد.
 */
export function cleanCatalogTitle(title) {
  let text = String(title || "").replace(/\s+/g, " ").trim();
  if (!text) return "";
  // لاحقة اسم المصدر ليست جزءاً من العنوان.
  text = text.replace(/[\s|\u2013\u2014-]+(?:animexin|animxin|anime4up|witanime|wit)\b.*$/i, "").trim();
  // رموز حالة/نوع في بداية العنوان.
  const LEADING = /^(?:completed|ongoing|upcoming|hiatus|movie|ona|tv|special|sub|new)\b\s*/i;
  const LEADING_BRACKET = /^\[\d+\]\s*/;
  let prev = "";
  while (prev !== text) {
    prev = text;
    text = text.replace(LEADING, "").replace(LEADING_BRACKET, "").trim();
  }
  // "Ep N" في البداية عندما يظهر "Episode N" كاملاً لاحقاً في العنوان نفسه.
  const epLead = text.match(/^(?:ep|episode)\s*(\d{1,4})\b\s*/i);
  if (epLead && /(?:episode|ep)\s*\d{1,4}/i.test(text.slice(epLead[0].length))) {
    text = text.slice(epLead[0].length).trim();
    // قد يكشف الحذف رمزاً جديداً في البداية (مثلاً "Sub" بعد "Ep 170"،
    // أو "[253] Sub" بعد "Ep 45 [253]").
    prev = "";
    while (prev !== text) {
      prev = text;
      text = text.replace(LEADING, "").replace(LEADING_BRACKET, "").trim();
    }
  }
  // لاحقات اللغات/الترجمة في نهاية العنوان — سواء انتهت بـ "Sub" أو بـ
  // "Subtitle <لغات>" بلا "Sub" (مثل "Episode 51 Subtitle Indonesia, English").
  prev = "";
  while (prev !== text) {
    prev = text;
    text = text
      .replace(/\s+subtitle\s+(?:indonesia|english|arabic|chinese)(?:\s*,\s*(?:indonesia|english|arabic|chinese))*\s*$/i, "")
      .replace(/\s+(?:subtitle\s+)?(?:indonesia|english|arabic|chinese)(?:\s*,\s*(?:indonesia|english|arabic|chinese))*\s+sub\s*$/i, "")
      .replace(/\s+sub\s*$/i, "")
      .trim();
  }
  // "[Series] ONA Episode N [tag] [Series] Episode N [tag]" — خذ الذيل النظيف.
  const dup = text.match(/^(.*?)\s+(?:ona|tv|movie|special)\s+(?:episode|ep)\s*(\d{1,4})\b(.*)$/i);
  if (dup) {
    const seriesPart = dup[1].trim();
    const rest = dup[3] || "";
    const idx = rest.indexOf(seriesPart);
    if (idx >= 0) {
      const tail = rest.slice(idx).trim();
      if (tail) text = tail;
    }
  }
  // عبارة مكررة حرفياً في البداية: "X X ..." ← "X ...".
  const repeated = text.match(/^(.+?)\s+\1(\s+.*)?$/);
  if (repeated) text = (repeated[1] + (repeated[2] || "")).trim();
  // "[Series] ... [Series] Episode N" — اسم المسلسل مكرر قبل رقم الحلقة
  // (مع نص بين التكرارين، مثل "[One Slash to the Heavens]" أو تكرار صريح).
  const epSplit = text.match(/^(.*?)\s+(?:episode|ep)\s*(\d{1,4})\b(.*)$/i);
  if (epSplit) {
    const prefix = epSplit[1];
    const suffix = epSplit[3] || "";
    let seriesName = null;
    for (let len = prefix.length - 1; len >= 3; len--) {
      const candidate = prefix.slice(0, len);
      if (/\s$/.test(candidate)) continue;
      if (!prefix.endsWith(candidate)) continue;
      if (prefix.length <= candidate.length * 2) continue;
      if (prefix[prefix.length - candidate.length - 1] !== " ") continue;
      seriesName = candidate;
      break;
    }
    if (seriesName) text = seriesName + " Episode " + epSplit[2] + suffix;
  }
  return text;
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
    const innerHtml = match[6] || "";
    const title = cleanCatalogTitle(stripTags(innerHtml));
    if (!href || !title || title.length < 2) continue;
    if (looksLikeGarbageTitle(title)) continue;
    // روابط مقطوعة "#" فقط ليست حلقات ولا مسلسلات.
    if (href === "#" || href.startsWith("#")) continue;
    let target;
    try { target = new URL(href, page); } catch { continue; }
    if (target.protocol !== "https:") continue;
    // روابط أجزاء "#" (مثل "/#/") ليست صفحات محتوى.
    if (target.hash) continue;
    // روابط المصدر قد تعبر بين مراياه (مثلاً روابط حلقات Anime4Up على
    // w1.anime4up.rest داخل صفحة animee4up.com) — يُقبل أي مضيف من مرايا
    // المصدر نفسه، لا مضيف الصفحة فقط.
    if (!isAllowedProviderHost(provider, target.hostname)) continue;
    if (target.href === page.href || seen.has(target.href)) continue;
    if (/\/(?:wp-content|wp-includes|category|tag|author|page)\//i.test(target.pathname)) continue;
    if (/^(?:home|login|register|contact|privacy|terms|next|previous|read more|view all)$/i.test(title)) continue;
    if (q && !(title.toLocaleLowerCase().includes(q) || target.pathname.toLocaleLowerCase().includes(q.replace(/\s+/g, "-")))) continue;
    seen.add(target.href);
    results.push({
      providerId,
      title: title.slice(0, 180),
      url: target.href,
      thumbnail: extractAnchorThumbnail(innerHtml, page),
      kind: EPISODE_HINT.test(title + " " + target.pathname) ? "episode" : "series",
    });
  }
  return results;
}

/**
 * أول صورة داخل رابط البطاقة (بوستر المسلسل/الحلقة) — تُستخدم في بطاقات
 * المكتبة. تُحلّل الروابط النسبية مقابل صفحة المصدر، وتُقبل صور https فقط.
 */
export function extractAnchorThumbnail(innerHtml, page) {
  const imgMatch = String(innerHtml || "").match(/<img\b[^>]*?\s(?:data-src|src)\s*=\s*(?:"([^"]+)"|'([^']+)')/i);
  const raw = imgMatch && (imgMatch[1] || imgMatch[2] || "").trim();
  if (!raw) return "";
  try {
    const resolved = new URL(raw, page);
    if (resolved.protocol !== "https:") return "";
    return resolved.href;
  } catch {
    return "";
  }
}

export async function searchProviderCatalog(providerId, query, fetchImpl = fetch) {
  const provider = safeProvider(providerId);
  const normalizedQuery = typeof query === "string" ? query.trim().slice(0, 100) : "";
  if (!provider) throw new Error("مصدر البحث غير معروف.");
  if (normalizedQuery.length < 2) throw new Error("اكتب اسم مسلسل من حرفين على الأقل.");

  const errors = [];
  for (const origin of provider.mirrors) {
    try {
      // كل مصدر له قالب بحثه: AnimXin/Anime4Up ووردبريس (/?s=)،
      // أما WIT فمدونة Blogger (/search?q=) — قالب ?s= عليها يعيد الصفحة
      // الرئيسية ويوهم بنتائج صفرية.
      const template = provider.searchTemplate || "/?s={q}";
      const [templatePath, templateQuery] = template.split("?");
      const searchUrl = new URL(templatePath || "/", origin);
      if (templateQuery) {
        for (const [key, value] of new URLSearchParams(templateQuery)) {
          searchUrl.searchParams.set(key, value === "{q}" ? normalizedQuery : value);
        }
      } else {
        searchUrl.searchParams.set("s", normalizedQuery);
      }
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

const SYNOPSIS_LANGUAGES = [
  "indonesia", "arabic", "portuguese", "turkish", "spanish", "italian",
  "polish", "thai", "german", "french", "russian", "malay",
];

/**
 * ملخص العمل من صفحة المسلسل نفسها. og:description في AnimXin ليست ملخصاً
 * بل قائمة لغات ("Renegade Immortal Subtitle Indonesia, English, ...")،
 * والملخص الحقيقي في <div class="entry-content"> متعدد اللغات: نأخذ القسم
 * الإنجليزي الأول (بعد تسمية اللغة وقبل بداية ترجمة اللغة التالية).
 */
export function extractProviderSynopsis(html) {
  const entryMatch = html.match(/<div[^>]*class=["'][^"']*entry-content[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);
  if (entryMatch) {
    let text = stripTags(entryMatch[1]).replace(/\s+/g, " ").trim();
    text = text.replace(/^(?:english|indonesia|arabic|portuguese|turkish|spanish|italian|polish|thai|german|french|russian|malay)\s+/i, "");
    const langCut = text.match(/[.!?]\s+(?:indonesia|arabic|portuguese|turkish|spanish|italian|polish|thai|german|french|russian|malay)\s+[A-Z\u00C0-\u00FF]/i);
    if (langCut && langCut.index > 50) text = text.slice(0, langCut.index + 1).trim();
    if (text.length > 40) return text;
  }
  const descMatch = html.match(/<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)/i);
  if (descMatch) {
    let text = stripTags(descMatch[1]).replace(/\s+/g, " ").trim();
    // تجاهل وصف هو مجرد "عنوان + Subtitle + قائمة لغات" بلا ملخص.
    text = text.replace(/^.+?\bsubtitle\s+(?:indonesia|english|arabic|portuguese|turkish|spanish|italian|polish|thai|german|french|russian|malay)(?:\s*,\s*(?:indonesia|english|arabic|portuguese|turkish|spanish|italian|polish|thai|german|french|russian|malay))*\s*/i, "");
    if (text.length > 40) return text;
  }
  return "";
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
  const episodes = parseCatalogLinks(html, finalUrl, providerId, "", 2000)
    .filter((item) => item.kind === "episode")
    .slice(0, 2000)
    .map((item) => ({ ...item, episodeNumber: parseEpisodeNumber(item.title, item.url) }));
  // ترتيب زمني (الأقدم أولاً) حتى يطابق رقم البطاقة رقم الحلقة الحقيقي.
  episodes.sort((a, b) => {
    const an = typeof a.episodeNumber === "number" ? a.episodeNumber : Infinity;
    const bn = typeof b.episodeNumber === "number" ? b.episodeNumber : Infinity;
    return an - bn;
  });
  episodes.forEach((item, index) => { item.position = index; });
  const synopsis = extractProviderSynopsis(html);
  const related = parseCatalogLinks(html, finalUrl, providerId, "", 100)
    .filter((item) => item.kind === "series" && item.url !== finalUrl && isBrowseSeriesLink(providerId, item))
    .slice(0, 8)
    .map((item) => ({ title: item.title, url: item.url, thumbnail: item.thumbnail || "" }));
  return {
    providerId,
    providerName: provider.name,
    title: cleanCatalogTitle(stripTags(titleMatch && titleMatch[1])) || provider.name,
    thumbnail: decodeEntities(imageMatch && imageMatch[1] || ""),
    synopsis,
    related,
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
      if (episodes.length) {
        return {
          providerId,
          providerName: provider.name,
          checkedAt: new Date().toISOString(),
          source: origin,
          episodes,
          error: null,
        };
      }
      // صفحة رئيسية بلا روابط حلقات (صفحة تعريفية/هبوط) ليست فشلاً نهائياً:
      // جرّب المرآة التالية قبل إعلان صفر حلقات.
      errors.push(origin + " no episode links on homepage");
      continue;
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
 * سلَغ المسلسل من رابط صفحة مسلسل.
 * أمثلة: /anime/martial-master/ ← martial-master، /anime/naruto ← naruto.
 */
export function seriesSlugFromUrl(providerId, seriesUrl) {
  let path = "";
  try { path = new URL(seriesUrl).pathname; } catch { return ""; }
  const decoded = (() => { try { return decodeURIComponent(path); } catch { return path; } })();
  const parts = decoded.split("/").filter(Boolean);
  if (!parts.length) return "";
  if (parts[0] === "anime" && parts.length >= 2) return parts[1];
  if (parts.length === 1) return parts[0];
  return "";
}

/**
 * سلَغ المسلسل الذي تنتمي إليه حلقة، من رابط الحلقة.
 * أمثلة: /renegade-immortal-episode-170-.../ ← renegade-immortal،
 * /watch/naruto/220 ← naruto، /episode/انمي-psyren-الحلقة-7-مترجمة/ ← psyren.
 */
export function seriesSlugFromEpisodeUrl(providerId, episodeUrl) {
  let path = "";
  try { path = new URL(episodeUrl).pathname; } catch { return ""; }
  const decoded = (() => { try { return decodeURIComponent(path); } catch { return path; } })();
  if (providerId === "witanime") {
    const match = decoded.match(/^\/watch\/([^/]+)\/\d+/i);
    return match ? match[1] : "";
  }
  if (providerId === "anime4up") {
    const match = decoded.match(/^\/episode\/(?:انمي-)?(.+?)-(?:الحلقة|episode)-/i);
    return match ? match[1] : "";
  }
  const match = decoded.match(/^\/([^/]+?)-episode-\d+/i);
  if (match) return match[1];
  const animeMatch = decoded.match(/^\/anime\/([^/]+?)-episode-\d+/i);
  return animeMatch ? animeMatch[1] : "";
}

/**
 * روابط صفحات مسلسل مرشحة من رابط حلقة (لبطاقات أحدث الحلقات): تُجرَّب
 * بالترتيب حتى ينجح أحدها. AnimXin قد يضع المسلسل في /<slug>/ أو
 * /anime/<slug>/، وWIT في /anime/<slug>، وAnime4Up في /anime/<slug>/.
 */
export function deriveSeriesUrlCandidates(providerId, episodeUrl) {
  let origin = "";
  try { origin = new URL(episodeUrl).origin; } catch { return []; }
  const slug = seriesSlugFromEpisodeUrl(providerId, episodeUrl);
  if (!slug) return [];
  const encoded = encodeURIComponent(slug);
  if (providerId === "witanime") return [origin + "/anime/" + encoded];
  if (providerId === "anime4up") return [origin + "/anime/" + encoded + "/"];
  return [origin + "/" + encoded + "/", origin + "/anime/" + encoded + "/"];
}

/**
 * جرّب روابط مسلسل مرشحة حتى يعيد أحدها حلقات. تُستخدم عندما لا نملك
 * إلا رابط حلقة (بطاقات أحدث الحلقات).
 */
export async function fetchProviderSeriesFromCandidates(providerId, urls, fetchImpl = fetch) {
  const candidates = Array.isArray(urls) ? urls.filter(Boolean) : [];
  if (!candidates.length) throw new Error("لا يوجد رابط مسلسل مرشح.");
  const failures = [];
  for (const url of candidates) {
    try {
      const series = await fetchProviderSeries(providerId, url, fetchImpl);
      if (series.episodes.length) return series;
      failures.push(url + " بلا حلقات");
    } catch (error) {
      failures.push(url + " " + (error && error.message ? error.message : "فشل"));
    }
  }
  throw new Error("تعذر فتح صفحة المسلسل من الروابط المرشحة. " + failures.join("; "));
}

const BROWSE_DENY_SLUGS = new Set([
  "anime", "genres", "genre", "blog", "release-date", "bookmark", "bookmark-2",
  "how-to-download", "help-information", "privacy-policy", "az-lists", "az-lists-2",
  "forum", "anime-type", "anime-show-dates", "register", "login", "contact", "big-brother",
  "search", "browse", "page",
]);

/**
 * هل يبدو الرابط صفحة مسلسل صالحة لقوائم التصفح (مكتبة الدونغهوا/الأنمي)؟
 * يستبعد روابط التصنيفات والمدونة والصفحات الثابتة وروابط الحلقات.
 */
export function isBrowseSeriesLink(providerId, link) {
  if (!link || link.kind !== "series") return false;
  let parsed;
  try { parsed = new URL(link.url); } catch { return false; }
  if (parsed.search) return false;
  const parts = parsed.pathname.split("/").filter(Boolean);
  if (providerId === "anime4up") {
    return parts.length === 2 && parts[0] === "anime" && !BROWSE_DENY_SLUGS.has(parts[1]);
  }
  if (providerId === "witanime") {
    return parts.length === 2 && parts[0] === "anime" && !BROWSE_DENY_SLUGS.has(parts[1]);
  }
  if (parts.length === 2 && parts[0] === "anime") {
    return !BROWSE_DENY_SLUGS.has(parts[1]);
  }
  if (parts.length === 1) {
    return !BROWSE_DENY_SLUGS.has(parts[0]) && !/episode/i.test(parts[0]);
  }
  return false;
}

/**
 * تصفح كتالوج مصدر: يجلب صفحات قوائمه (قائمة الدونغهوا / قائمة الأنمي /
 * الرئيسية) ويعيد مسلسلات حقيقية ببوستراتها حيث تتوفر. البوسترات تُؤخذ
 * من بطاقات الحلقات في الصفحة نفسها (نفس صورة بوستر المسلسل) وتُطابَق
 * بالسلَغ. لا يُخترع أي مسلسل: الفشل يعيد قائمة فارغة مع سبب واضح.
 */
export async function fetchProviderBrowse(providerId, fetchImpl = fetch) {
  const provider = safeProvider(providerId);
  if (!provider) throw new Error("مصدر التصفح غير معروف.");
  const errors = [];
  const seriesByUrl = new Map();
  const thumbBySlug = new Map();
  for (const browsePath of provider.browseUrls || ["/"]) {
    for (const origin of provider.mirrors) {
      let pageUrl = "";
      try {
        pageUrl = new URL(browsePath, origin).toString();
        const response = await fetchImpl(pageUrl, catalogFetchOptions());
        if (!response.ok) {
          errors.push(origin + browsePath + " HTTP " + response.status);
          continue;
        }
        const finalUrl = response.url || pageUrl;
        const finalHost = new URL(finalUrl).hostname;
        if (!isAllowedProviderHost(provider, finalHost)) {
          errors.push(origin + browsePath + " redirected outside configured mirrors");
          continue;
        }
        const html = await response.text();
        const links = parseCatalogLinks(html, finalUrl, providerId, "", 200);
        for (const link of links) {
          if (link.kind === "episode" && link.thumbnail) {
            const slug = seriesSlugFromEpisodeUrl(providerId, link.url);
            if (slug && !thumbBySlug.has(slug)) thumbBySlug.set(slug, link.thumbnail);
          }
        }
        let foundOnPage = 0;
        for (const link of links) {
          if (!isBrowseSeriesLink(providerId, link)) continue;
          foundOnPage++;
          if (!seriesByUrl.has(link.url)) {
            seriesByUrl.set(link.url, {
              providerId,
              title: link.title,
              url: link.url,
              thumbnail: link.thumbnail || "",
              kind: "series",
            });
          }
        }
        if (foundOnPage > 0) break;
      } catch (error) {
        errors.push(origin + browsePath + " " + (error && error.name === "TimeoutError" ? "timeout" : "unreachable"));
      }
    }
  }
  const series = [...seriesByUrl.values()].map((item) => {
    if (!item.thumbnail) {
      const slug = seriesSlugFromUrl(providerId, item.url);
      if (slug && thumbBySlug.has(slug)) item.thumbnail = thumbBySlug.get(slug);
    }
    return item;
  }).slice(0, 60);
  return {
    providerId,
    providerName: provider.name,
    kind: provider.kind || null,
    series,
    fetchedAt: new Date().toISOString(),
    error: series.length ? null : (errors.join("; ") || "لا توجد مسلسلات في قوائم المصدر."),
  };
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
