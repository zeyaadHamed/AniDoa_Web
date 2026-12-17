import { PROVIDERS } from "./providers.js";
import { extractYandexPublicLinks, resolveYandexPlayer } from "./yandex.js";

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
 * المواقع تعيد التوجيه شرعياً إلى www.، فيُقبل المضيف إن كان أحد
 * مرايا المصدر أو نسخة www. منه. أي مضيف آخر مرفوض.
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

// مسار عربي مشفّر (%d8%a7...) يُفكّ قبل إعادة بنائه على مرآة:
// تمريره كما هو كان يشفّره مرتين عند جلب الـ Worker فيرجع 404
// لكل حلقات السلَغ العربي (Psyren كلها، 2026-12-14) بينما يعمل
// محلياً. فكّ التشفير ثم URL يعيد تشفيره مرة واحدة صحيحة.
function decodedPathname(url) {
  try { return decodeURIComponent(url.pathname); } catch { return url.pathname; }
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
 * تطبيع رابط صفحة مسلسل قبل الجلب/التخزين/المقارنة: المقطع الأول من
 * المسار ("anime") لا يفرّق المصدر بين حالتيه (/Anime/ مقابل /anime/)
 * لكن اختلاف الحالة يفرّق مفاتيح الكاش ويفكّ دمج التكرار — يُخفَّض
 * المقطع إلى صغيرة دائماً. باقي المسار يُترك كما هو (قد تحمل سلَغات
 * عربية/لاتينية حالةً مهمة).
 */
export function normalizeProviderSeriesUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || ""));
    const parts = parsed.pathname.split("/");
    if (parts.length > 1 && parts[1].toLowerCase() === "anime") parts[1] = "anime";
    if (parts.length > 1 && parts[1].toLowerCase() === "series") parts[1] = "series";
    if (parts.length > 1 && parts[1].toLowerCase() === "seasons") parts[1] = "seasons";
    parsed.pathname = parts.join("/");
    // شرطة أخيرة موحّدة لصفحات المسلسل: /anime/<slug> و/anime/<slug>/
    // نفس الصفحة، وبدون التوحيد يتفرع مفتاح الكاش فلا يخدم التسخين
    // ضغطة البطاقة (2026-12-13).
    if (/^\/(?:anime|series|seasons)\/[^/]+$/.test(parsed.pathname)) {
      parsed.pathname += "/";
    }
    return parsed.toString();
  } catch {
    return String(rawUrl || "");
  }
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
  // دقة فيديو وحدها ليست عنواناً ("220PX" من بطاقات المصدر القديم).
  if (/^\d+\s*px$/i.test(text.trim())) return true;
  return false;
}

/**
 * عنوان شارة فقط لا اسم عمل: كلمة نوع/جودة/حالة وحدها أو مع تقييم
 * رقمي ("Web 7.76"، "مدبلج 8.20"، "TV 8.14"، "مكتمل") — بطاقات
 * المصدر القديم تضع هذا النص في رابط البوستر، والاسم الحقيقي في رابط
 * العنوان <h2> بعده لنفس الرابط. لا يُقبل كعنوان نهائي أبداً.
 */
export const BADGE_ONLY_TITLE =
  /^(?:(?:tv|ona|ova|movie|special|web|bluray|cam|مكتمل|مترجم|مدبلج|مستمر|جاري|منتهي)(?:\s+[\d.]+)?(?:\s+(?:مكتمل|مترجم|مدبلج|مستمر|جاري|منتهي))?|[\d.]+(?:\s+(?:مكتمل|مترجم|مدبلج|مستمر|جاري|منتهي))?|\d+\s*px)$/i;

export function isBadgeOnlyTitle(title) {
  return BADGE_ONLY_TITLE.test(String(title || "").trim());
}

/**
 * استخراج رقم الحلقة الحقيقي من عنوان الحلقة أو رابطها.
 * أمثلة: "Shrouding the Heavens Episode 192" ← 192،
 * "191 Shrouding ... Episode 191 ..." ← 191، "الحلقة 12" ← 12،
 * "/series-episode-169/" ← 169.
 */
export function parseEpisodeNumber(title, url) {
  const text = String(title || "");
  // «الحلقة الخاصة 1202» (Conan عند المصدر القديم): كلمة «الخاصة» بين
  // «الحلقة» والرقم كانت تُسقط الرقم كله، فلا تُجلب بدائل المصادر
  // الأخرى أصلاً (sources فارغة) ولا يُكشف خلط الحلقات.
  const titleMatch = text.match(/(?:episode|ep|الحلقة|حلقة)\s*(?:الخاصة|الخاص|special)?\s*[-#:–—]?\s*(\d{1,4})/i);
  if (titleMatch) return Number.parseInt(titleMatch[1], 10);
  // الروابط العربية مشفّرة بالمئة (%d8%a7... = الحلقة): تُفكّ قبل المطابقة.
  let path = String(url || "");
  try { path = decodeURIComponent(path); } catch { /* يُستخدم المشفّر */ }
  const urlMatch = path.match(/(?:episode|ep|الحلقة|حلقة)[-_ ]?(\d{1,4})(?:[^\d]|$)/i);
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
      // رابط بلا أي رقم وبلا كلمة episode هو صفحة مسلسل/تصنيف، لا حلقة —
      // إلا حلقة موسومة غير متاحة (رابطها معطّل في المصدر) أو حلقة من
      // جدول الحلقات الرسمي (eplister) فتُحفظ برقمها.
      if (!episode.unavailable && !episode.eplister && !/episode/i.test(parsed.pathname) && !/\d/.test(parsed.pathname)) continue;
      // جذر أرشيف الحلقات (/episode/ في WIT) ليس حلقة — كان يُستورد
      // كحلقة أخيرة مكررة الرقم ويضرب "لا مشغل" عند فتحه (2026-12-13).
      if (/^\/(?:episode|episodes|anime|series|seasons)\/?$/i.test(parsed.pathname)) continue;
      // صفحة عمل/فيلم WIT (/anime/<slug>/) ليست حلقة من المسلسل —
      // أفلام One Piece تسللت لقائمة الحلقات لأن عنوانها يحمل
      // "Episode of ..." فظهرت أرقام وهمية وضربت 502 عند فتحها.
      // حلقات WIT الحقيقية تحت /episode/ فقط.
      if (/^witanime\.(?:onl|site)$/i.test(parsed.hostname) && /^\/anime\//i.test(parsed.pathname)) continue;
      // سجلات مصادر أُزيلت جذرياً لا تُجلب ولا تُشغَّل؛ تُحفظ في
      // مكتبة المستخدم كما هي وتُربط ببديل WIT عند الفتح إن وُجد.
      if (/(?:^|\.)anime4up\.|animee4up\.com|shahiid-anime\.net/i.test(parsed.hostname)) continue;
    }
    seen.add(videoId);
    const episodeNumber =
      typeof episode.episodeNumber === "number" && Number.isFinite(episode.episodeNumber)
        ? episode.episodeNumber
        : parseEpisodeNumber(title, sourceUrl);
    cleaned.push({ ...episode, episodeNumber });
  }
  // ترتيب واعٍ بالمواسم: حلقات الموسم 1 كلها قبل الموسم 2، حتى لو
  // تشابهت أرقام الحلقات (المصدر القديم) — بلا مواسم يعود لترتيب رقم الحلقة.
  cleaned.sort(compareSeasonedEpisodes);
  cleaned.forEach((episode, index) => { episode.position = index; });
  return cleaned;
}

export function decodeEntities(value) {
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
  // عناوين المصادر تصل أحياناً بكيانات HTML حرفية ("Demons&#039; Crest")
  // فتُعرض كما هي في البطاقات — فكّها هنا أولاً فينظف كل مسار تمرير.
  let text = decodeEntities(String(title || "")).replace(/\s+/g, " ").trim();
  if (!text) return "";
  // أخطاء إملائية في سلَغ/عناوين المصدر نفسه (AnimXin يكتب
  // "Shrounding the Heavens" في روابطه) — تُصحَّح قبل أي تنظيف آخر
  // حتى تتطابق العناوين والسلَغات مع الاسم الصحيح.
  text = text.replace(/\bshrounding\b/gi, "Shrouding");
  // لاحقة توضيح نوع العمل في نهاية العنوان — ليست جزءاً من الاسم
  // (مثل "A moment but forever (Anime)" في قائمة دونغهوا).
  text = text.replace(/\s*\((?:anime|donghua|tv|ona|movie|series)\)\s*$/i, "").trim();
  // لاحقة اسم المصدر ليست جزءاً من العنوان.
  text = text.replace(/[\s|\u2013\u2014-]+(?:animexin|animxin|witanime|wit|anime4up|shahiid(?: anime)?)\b.*$/i, "").trim();
  // غلاف المصدر القديم العربي كاملاً مع لاحقة اسم الموقع بالعربي
  // ("جميع حلقات انمي Detective Conan مترجمة اون لاين | انمي فور اب")
  if (/^جميع حلقات/i.test(text)) {
    text = text.replace(/^(?:جميع حلقات(?: انمي)?|انمي|مسلسل)\s+/i, "")
      .replace(/\s*\|.*$/, "")
      .replace(/\s+(?:مترجمة(?: اون ?لاين| اونلاين)?|اون ?لاين|اونلاين)\s*$/i, "").trim();
  }
  // رموز حالة/نوع في بداية العنوان.
  const LEADING = /^(?:completed|ongoing|upcoming|hiatus|movie|ona|tv|special|sub|new|fix)\b\s*/i;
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
  // "X (Anime) X" — الاسم مكرر ولاصقة النوع في المنتصف (بطاقة المصدر
  // تضع الاسم مرتين داخل الرابط نفسه)، فلا يطابقها تكرار البداية الحرفي.
  const midDup = text.match(/^(.+?)\s*\((?:anime|donghua|tv|ona|movie|series)\)\s+\1$/i);
  if (midDup) text = midDup[1].trim();
  // عبارة مكررة حرفياً في البداية: "X X ..." ← "X ...".
  const repeated = text.match(/^(.+?)\s+\1(\s+.*)?$/);
  if (repeated) text = (repeated[1] + (repeated[2] || "")).trim();
  // "[Martial Universe] Wu Dong Qian Kun Season 2" — قوس أوله اسم العمل
  // نفسه: يُفكّ القوس ويُبقى محتواه (لا يُحذف الاسم ولا يُترك قوساً خاماً).
  const bracketLead = text.match(/^\[([^\[\]]+)\]\s+(.+)$/);
  if (bracketLead && !/^\d+$/.test(bracketLead[1].trim())) {
    text = (bracketLead[1].trim() + " " + bracketLead[2].trim()).trim();
  }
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
  // بوستر بالرابط بلا عنوان قابل للاستخدام: رابط بوستر المصدر القديم قد
  // تنظف شارته إلى "" (\"ONA\" بلا تقييم/حالة) فيُتخطى الرابط ويضيع
  // البوستر — يُحفظ البوستر هنا بالرابط حتى يلتقطه رابط العنوان
  // التالي للبطاقة نفسها.
  const thumbByUrl = new Map();
  const cleanHtml = stripNonContentBlocks(html);
  const anchorPattern = /<a\b([^>]*?)href\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))([^>]*)>([\s\S]*?)<\/a>/gi;
  let match;
  while ((match = anchorPattern.exec(cleanHtml)) && results.length < (Number.isInteger(maxResults) ? Math.min(Math.max(maxResults, 1), 1000) : MAX_RESULTS)) {
    const anchorStart = match.index;
    const href = decodeEntities(match[2] || match[3] || match[4] || "").trim();
    const innerHtml = match[6] || "";
    let title = cleanCatalogTitle(stripTags(innerHtml));
    if (!title) {
      // روابط بلا نص داخلي (مثل <a class="overlay" aria-label="One Piece">
      // في بطاقات بحث المصدر القديم) — العنوان في aria-label.
      const ariaMatch = ((match[1] || "") + " " + (match[5] || "")).match(/aria-label\s*=\s*(?:"([^"]+)"|'([^']+)')/i);
      title = cleanCatalogTitle(ariaMatch ? ariaMatch[1] || ariaMatch[2] || "" : "");
    }
    if (!title) {
      // بطاقات ووردبريس WIT: رابط البوستر بلا نص داخلي لكن خاصية title
      // تحمل اسم المسلسل، والبوستر خلفية CSS على الرابط نفسه — يُقبل
      // كعنوان بعد التنظيف نفسه (لا عبارات فعلية مثل \"عرض المسلسل\").
      const titleAttrMatch = ((match[1] || "") + " " + (match[5] || "")).match(/title\s*=\s*(?:"([^"]+)"|'([^']+)')/i);
      const attrTitle = cleanCatalogTitle(titleAttrMatch ? titleAttrMatch[1] || titleAttrMatch[2] || "" : "");
      if (attrTitle && attrTitle.length >= 3 && !/^(?:عرض|شاهد|المزيد|اقرأ|تفاصيل|المزيد من)/i.test(attrTitle)) title = attrTitle;
    }
    if (!href || !title || title.length < 2) {
      if (href) {
        try {
          const stashTarget = new URL(href, page);
          if (stashTarget.protocol === "https:" && !stashTarget.hash && !thumbByUrl.has(stashTarget.href)) {
            const stashThumb = extractAnchorThumbnail(innerHtml, page, (match[1] || "") + " " + (match[5] || ""), "");
            if (stashThumb) thumbByUrl.set(stashTarget.href, stashThumb);
          }
        } catch { /* بلا بوستر يُحفظ */ }
      }
      continue;
    }
    if (looksLikeGarbageTitle(title)) continue;
    // روابط مقطوعة "#" فقط ليست حلقات ولا مسلسلات.
    if (href === "#" || href.startsWith("#")) continue;
    let target;
    try { target = new URL(href, page); } catch { continue; }
    if (target.protocol !== "https:") continue;
    // روابط أجزاء "#" (مثل "/#/") ليست صفحات محتوى.
    if (target.hash) continue;
    // روابط المصدر قد تعبر بين مراياه (مثلاً روابط حلقات المصدر القديم على
    // مرآة أخرى داخل صفحة المصدر) — يُقبل أي مضيف من مرايا
    // المصدر نفسه، لا مضيف الصفحة فقط.
    if (!isAllowedProviderHost(provider, target.hostname)) continue;
    if (target.href === page.href) continue;
    if (seen.has(target.href)) {
      // الرابط نفسه قد يظهر مرتين في البطاقة الواحدة: مرة رابط البوستر
      // بنص شارات («TV 8.14 مكتمل» في المصدر القديم) ومرة رابط العنوان
      // بالاسم الحقيقي. يُفضَّل العنوان الأطول عندما يكون المحفوظ شارةً
      // فقط (يبدأ بتقييم رقمي أو كلمة حالة وحدها)، ويُؤخذ البوستر إن
      // كان المحفوظ بلا صورة.
      const beforeWindowDup = cleanHtml.slice(Math.max(0, anchorStart - 600), anchorStart);
      const prevCloseDup = beforeWindowDup.toLowerCase().lastIndexOf("</a>");
      const beforeHtmlDup = prevCloseDup === -1 ? beforeWindowDup : beforeWindowDup.slice(prevCloseDup + 4);
      const existing = results.find((r) => r.url === target.href);
      if (existing) {
        const dupThumb = extractAnchorThumbnail(innerHtml, page, (match[1] || "") + " " + (match[5] || ""), beforeHtmlDup);
        if (!existing.thumbnail && dupThumb) existing.thumbnail = dupThumb;
        if (!existing.thumbnail && thumbByUrl.get(target.href)) existing.thumbnail = thumbByUrl.get(target.href);
        // شارة فقط ("Web 7.76"، "مدبلج 8.20") تُستبدل بالاسم الحقيقي
        // من رابط العنوان <h2> — البوستر يبقى من رابط البوستر.
        if (isBadgeOnlyTitle(existing.title) && title.length > existing.title.length) existing.title = title.slice(0, 180);
      }
      continue;
    }
    if (/\/(?:wp-content|wp-includes|category|tag|author|page)\//i.test(target.pathname)) continue;
    // رابط قمامة: مساره بعد فك التشفير يحوي علامة تنصيص أو سلَغاً
    // فارغاً ("/series/%22%22" في المصدر القديم → عنوان "220PX").
    try {
      const decodedPath = decodeURIComponent(target.pathname);
      if (decodedPath.includes('"')) continue;
      const lastSegment = decodedPath.split("/").filter(Boolean).pop() || "";
      if (!lastSegment) continue;
    } catch { /* يُقبل المسار المشفّر كما هو */ }
    if (/^(?:home|login|register|contact|privacy|terms|next|previous|read more|view all)$/i.test(title)) continue;
    if (q && !(title.toLocaleLowerCase().includes(q) || target.pathname.toLocaleLowerCase().includes(q.replace(/\s+/g, "-")))) continue;
    seen.add(target.href);
    // البوستر قد يكون شقيقاً للرابط لا داخله (بطاقات بحث المصدر القديم) —
    // ابحث عن آخر صورة في الـ 600 حرف السابقة للرابط، داخل البطاقة نفسها:
    // بعد إغلاق الرابط السابق مباشرة، حتى لا تلتقط البطاقة بوستر البطاقة
    // التي قبلها.
    const beforeWindow = cleanHtml.slice(Math.max(0, anchorStart - 600), anchorStart);
    const prevClose = beforeWindow.toLowerCase().lastIndexOf("</a>");
    const beforeHtml = prevClose === -1 ? beforeWindow : beforeWindow.slice(prevClose + 4);
    results.push({
      providerId,
      title: title.slice(0, 180),
      url: target.href,
      thumbnail: extractAnchorThumbnail(innerHtml, page, (match[1] || "") + " " + (match[5] || ""), beforeHtml) || thumbByUrl.get(target.href) || "",
      kind: EPISODE_HINT.test(title + " " + target.pathname) ? "episode" : "series",
    });
  }
  // روابط بلا بوستر تأخذ بوستر أول نتيجة بنفس العنوان تحمل صورة —
  // روابط جدول مواعيد AnimXin مثلاً تشير لنفس المسلسل بلا صور، بينما
  // بطاقة نتيجة البحث الحقيقية لنفس العنوان تحمل البوستر.
  const thumbByTitle = new Map();
  for (const r of results) {
    if (r.thumbnail) {
      const key = r.title.toLocaleLowerCase().replace(/\s+/g, " ").trim();
      if (!thumbByTitle.has(key)) thumbByTitle.set(key, r.thumbnail);
    }
  }
  for (const r of results) {
    if (!r.thumbnail) {
      const key = r.title.toLocaleLowerCase().replace(/\s+/g, " ").trim();
      if (thumbByTitle.has(key)) r.thumbnail = thumbByTitle.get(key);
    }
  }
  // شبكة أمان أخيرة: شارة بلا اسم حقيقي ("Web 7.76" بلا رابط <h2>
  // يليه) لا تظهر في المكتبة/البحث أبداً — كانت تظهر كعناوين مشوّهة.
  return results.filter((r) => !isBadgeOnlyTitle(r.title));
}

/**
 * أول صورة داخل رابط البطاقة (بوستر المسلسل/الحلقة) — تُستخدم في بطاقات
 * المكتبة. تُحلّل الروابط النسبية مقابل صفحة المصدر، وتُقبل صور https فقط.
 * بعض بطاقات المصدر القديم (السلايدر) تحمل البوستر كخلفية CSS على الرابط نفسه
 * (background-image) لا كـ <img> — تُقرأ من خصائص الرابط عند غياب <img>.
 */
export function extractAnchorThumbnail(innerHtml, page, attrs, fallbackHtml) {
  const imgMatch = String(innerHtml || "").match(/<img\b[^>]*?\s(?:data-src|src)\s*=\s*(?:"([^"]+)"|'([^']+)')/i);
  let raw = imgMatch && (imgMatch[1] || imgMatch[2] || "").trim();
  if (!raw) {
    const bgMatch = String(attrs || "").match(/background-image\s*:\s*url\(\s*['"]?(https?:[^'")]+)['"]?\s*\)/i);
    raw = bgMatch ? bgMatch[1].trim() : "";
  }
  if (!raw && fallbackHtml) {
    // آخر صورة قبل الرابط (بوستر البطاقة حين تكون الصورة شقيقة للرابط
    // لا داخله — كما في بطاقات بحث المصدر القديم: <img> ثم <a class="overlay">).
    const all = [...String(fallbackHtml).matchAll(/<img\b[^>]*?\s(?:data-src|src)\s*=\s*(?:"([^"]+)"|'([^']+)')/gi)];
    const last = all.length ? all[all.length - 1] : null;
    raw = last ? (last[1] || last[2] || "").trim() : "";
  }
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
  let loadedWithoutResults = false;
  for (const origin of provider.mirrors) {
    try {
      // WIT/AnimXin ووردبريس (/?s=)،
      // أما WIT فمدونة Blogger (/search?q=) — قالب ?s= عليها يعيد الصفحة
      // الرئيسية ويوهم بنتائج صفرية. والمرايا قد تختلف فيما بينها:
      // مرآة WIT الووردبريس witanime.onl تستخدم /?s= بينما تستخدم
      // مرايا Blogger /search?q= — يُختار القالب حسب مضيف المرآة.
      let mirrorHost = "";
      try { mirrorHost = new URL(origin).hostname; } catch { mirrorHost = ""; }
      const template =
        (provider.searchTemplates && provider.searchTemplates[mirrorHost]) ||
        provider.searchTemplate ||
        "/?s={q}";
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
        // نتائج حلقات بلا عنوان مسلسل ("الحلقة 1" وحدها في WIT) تُعنوَن
        // باسم مسلسلها المشتق من رابط الحلقة حتى تُقرأ في البحث.
        fixBareEpisodeTitles(results, providerId);
        return { providerId, providerName: provider.name, query: normalizedQuery, results, searchedMirror: origin };
      }
      loadedWithoutResults = true;
    } catch (error) {
      errors.push(origin + " " + (error && error.name === "TimeoutError" ? "timeout" : "unreachable"));
    }
  }
  if (loadedWithoutResults) {
    // صفحة البحث حُمّلت بنجاح لكن بلا نتائج مطابقة (مثلاً "one piece"
    // على AnimXin — لا يوجد ذلك العمل أصلاً على موقع دونغهوا): نتيجة
    // فارغة لا خطأ، حتى لا تُبلَّغ الواجهة أن المصدر معطّل.
    return { providerId, providerName: provider.name, query: normalizedQuery, results: [], errors: [], noResults: true };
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
/**
 * هل نص "الملخص" هو في الحقيقة قالب تنزيلات لا ملخص؟ قالب AnimXin
 * النمطي: "Download <Series> Episode N Indonesia, English Sub ...
 * Terabox Mirror Mediafire ..." مع تذكير "don't forget to click" /
 * "Like and Share". يُرفض ليظهر لا شيء بدل نص مشوَّه.
 */
export function isSynopsisBoilerplate(text) {
  const t = String(text || "");
  if (/terabox|mediafire/i.test(t)) return true;
  if (/download\s+\S+\s+episode/i.test(t) && /sub/i.test(t)) return true;
  if (/don'?t forget to click|like and share/i.test(t)) return true;
  if (/^(?:download|watch|stream)\b/i.test(t) && /episode\s*\d+/i.test(t)) return true;
  return false;
}

export function extractProviderSynopsis(html) {
  const entryMatch = html.match(/<div[^>]*class=["'][^"']*entry-content[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);
  if (entryMatch) {
    let text = stripTags(entryMatch[1]).replace(/\s+/g, " ").trim();
    text = text.replace(/^(?:english|indonesia|arabic|portuguese|turkish|spanish|italian|polish|thai|german|french|russian|malay)\s+/i, "");
    // محتوى متعدد اللغات قد يبدأ بقسم إندونيسي كامل قبل القسم الإنجليزي
    // ("Indonesia <نص> English <نص>") — يُؤخذ القسم الإنجليزي لا الأول.
    const englishCut = text.match(/\bEnglish\s+[A-Z\u00C0-\u00FF]/);
    if (englishCut && englishCut.index > 40) text = text.slice(englishCut.index + "English ".length).trim();
    const langCut = text.match(/[.!?]\s+(?:indonesia|arabic|portuguese|turkish|spanish|italian|polish|thai|german|french|russian|malay)\s+[A-Z\u00C0-\u00FF]/i);
    if (langCut && langCut.index > 50) text = text.slice(0, langCut.index + 1).trim();
    if (!isSynopsisBoilerplate(text) && text.length > 40) return text;
  }
  const descMatch = html.match(/<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)/i);
  if (descMatch) {
    let text = stripTags(descMatch[1]).replace(/\s+/g, " ").trim();
    // تجاهل وصف هو مجرد "عنوان + Subtitle + قائمة لغات" بلا ملخص.
    text = text.replace(/^.+?\bsubtitle\s+(?:indonesia|english|arabic|portuguese|turkish|spanish|italian|polish|thai|german|french|russian|malay)(?:\s*,\s*(?:indonesia|english|arabic|portuguese|turkish|spanish|italian|polish|thai|german|french|russian|malay))*\s*/i, "");
    if (!isSynopsisBoilerplate(text) && text.length > 40) return text;
  }
  return "";
}

/**
 * هل يبدو الرابط/العنوان معاينة (PV/Trailer/Teaser) لا حلقة؟ معاينات
 * المصدر تتسلل إلى قوائم "أحدث الحلقات" وقوائم الحلقات فتُحسب حلقة
 * وتُفسد الترقيم — تُستبعد من قوائم الحلقات لا من نتائج البحث.
 */
export function isPreviewLink(title, url) {
  const text = String(title || "");
  const href = String(url || "");
  if (/\bPV\s*\d*\b/i.test(text)) return true;
  if (/\b(trailer|teaser|teaser\s*PV|preview)\b/i.test(text)) return true;
  if (/-pv\b/i.test(href) || /\/pv\d*\//i.test(href)) return true;
  return false;
}

/**
 * روابط أرشيف/تنقّل تتسلل إلى "أحدث الحلقات" من الصفحات الرئيسية
 * (فحص 2026-12-13: بطاقة WIT الأولى "قائمة الحلقات" ← /episode/
 * وبطاقة المصدر القديم الأولى "تصفح المزيد ..." ← /episodes/): ليست
 * حلقات ولا أعمالاً — تُسقط من القائمة قبل العرض. الحكم بالمسار
 * الأرشيفي العاري أو بعنوان تنقّل صريح وحده.
 */
const NAV_LINK_TITLE =
  /^(?:قائمة الحلقات|تصفح المزيد|جميع الحلقات|أحدث الحلقات|عرض المزيد|المزيد|browse more|view all|load more)[\s.…]*$/i;

export function isArchiveOrNavLink(title, url) {
  if (NAV_LINK_TITLE.test(String(title || "").trim())) return true;
  let path = "";
  try { path = new URL(String(url || "")).pathname; } catch { return false; }
  return /^\/(?:episode|episodes|anime|series|seasons)\/?$/i.test(path);
}

/**
 * تنظيف عنوان حلقة في "أحدث الحلقات" (فحص 2026-12-13): AnimXin
 * يكتب أحياناً "Ep 204 Sub <الاسم> New <الاسم> 204" فيظهر الاسم
 * مكرراً مشوَّشاً على البطاقة. يُعاد إلى "<الاسم> Episode 204".
 * أي عنوان آخر يمر كما هو.
 */
export function cleanLatestEpisodeTitle(title) {
  const text = String(title || "").trim();
  const dup = text.match(/^Ep\.?\s+(\d{1,4})\s+Sub\s+(.+?)\s+New\s+\2\s+\1$/i);
  if (dup) return dup[2].trim() + " Episode " + dup[1];
  const prefixed = text.match(/^Ep\.?\s+(\d{1,4})\s+Sub\s+(.+)$/i);
  if (prefixed && !/episode\s*\d/i.test(prefixed[2])) {
    return prefixed[2].trim() + " Episode " + prefixed[1];
  }
  return text;
}

/**
 * عدد صفحات ترقيم حلقات صفحة مسلسل: أعلى N في روابط
 * "<مسار المسلسل>page/N/" داخل الصفحة نفسها (ترقيم ووردبريس، كما
 * في المصدر القديم). تُرجع 1 عند غياب أي رابط ترقيم — فلا تُجلب صفحات
 * إضافية للمسلسلات القصيرة.
 */
export function seriesEpisodePageCount(html, pageUrl) {
  let seriesPath = "";
  try {
    seriesPath = new URL(pageUrl).pathname || "/";
  } catch {
    return 1;
  }
  if (!seriesPath.endsWith("/")) seriesPath += "/";
  // مقارنة بلا حساسية لحالة الأحرف: محلل URL يرمّز الأحرف غير
  // ASCII بهكس كبير (%E2%98%86) بينما صفحات المصدر القديم تكتبها صغيرة
  // (%e2%98%86) — مقارنة حساسة كانت تُسقط ترقيم الحلقات كله
  // للسلَغات غير اللاتينية (مثل yuu☆yuu☆hakusho) فيبقى 49 حلقة
  // بدل 112.
  const seriesPathLower = seriesPath.toLowerCase();
  let max = 1;
  const hrefPattern = /href\s*=\s*(?:"([^"]+)"|'([^']+)')/gi;
  let match;
  while ((match = hrefPattern.exec(String(html || "")))) {
    const raw = (match[1] || match[2] || "").trim();
    if (!raw) continue;
    let resolved;
    try {
      resolved = new URL(raw, pageUrl);
    } catch {
      continue;
    }
    if (!resolved.pathname.toLowerCase().startsWith(seriesPathLower)) continue;
    const pageMatch = resolved.pathname.match(/\/page\/(\d+)\/?$/);
    if (!pageMatch) continue;
    const n = Number.parseInt(pageMatch[1], 10);
    if (Number.isFinite(n) && n > max) max = n;
  }
  return max;
}

/**
 * قائمة حلقات AnimXin من كتلة <div class="eplister">: بعض صفحات الأفلام
 * (Shrouding the Heavens: The Imperial Path) لا تحمل في رابط حلقتها
 * كلمة episode ولا رقماً — رقمها نص \"Movie\" ورابطها
 * .../shrouding-the-heavens-the-imperial-path-indonesia-english-sub/
 * فيُسقطها التحليل العام فتبقى الصفحة بلا حلقات. تُقرأ من رقم
 * .epl-num (\"Movie\" ← 1، وأرقام ← نفسها) وعنوان .epl-title.
 */
export function parseEplisterEpisodes(html, pageUrl, providerId) {
  if (typeof html !== "string" || !html) return [];
  const lister = html.match(/<div[^>]*class=["'][^"']*eplister[^"']*["'][\s\S]*?<ul>([\s\S]*?)<\/ul>/i);
  if (!lister) return [];
  let page;
  try { page = new URL(pageUrl); } catch { return []; }
  const out = [];
  const items = [...lister[1].matchAll(/<li[^>]*>\s*<a\b[^>]*href\s*=\s*(?:"([^"]+)"|'([^']+)')[^>]*>([\s\S]*?)<\/a>/gi)];
  for (const item of items) {
    const href = decodeEntities(item[1] || item[2] || "").trim();
    if (!href || href === "#") continue;
    const inner = item[3] || "";
    const numText = ((inner.match(/<div[^>]*class=["'][^"']*epl-num[^"']*["'][^>]*>([^<]*)</i) || [])[1] || "").trim();
    const titleText = ((inner.match(/<div[^>]*class=["'][^"']*epl-title[^"']*["'][^>]*>([^<]*)</i) || [])[1] || "").trim();
    let target;
    try { target = new URL(href, page); } catch { continue; }
    if (target.protocol !== "https:" || target.hash) continue;
    let episodeNumber = null;
    if (/^\d+$/.test(numText)) episodeNumber = Number.parseInt(numText, 10);
    else if (/movie/i.test(numText)) episodeNumber = 1;
    const title = cleanCatalogTitle(titleText) || (episodeNumber === 1 && /movie/i.test(numText) ? "الفيلم" : "");
    if (!title && episodeNumber === null) continue;
    if (episodeNumber === null) episodeNumber = parseEpisodeNumber(title, target.href);
    if (episodeNumber === null) continue;
    out.push({
      providerId,
      title: title || ("الحلقة " + episodeNumber),
      url: target.href,
      thumbnail: "",
      kind: "episode",
      episodeNumber,
      // حلقة من جدول الحلقات الرسمي (eplister) — رابطها قد لا يحمل
      // كلمة episode ولا رقماً (فيلم Imperial Path: ...-indonesia-english-sub/)
      // لكنها حلقة صريحة من المصدر، فتُوسم ليستثنيها التنظيف لاحقاً.
      eplister: true,
    });
  }
  return out;
}

/**
 * حلقات صفحة مسلسل من HTML: روابط الحلقات بلا روابط الفرز، مرتبة
 * زمنياً (الأقدم أولاً) حتى يطابق رقم البطاقة رقم الحلقة الحقيقي.
 */
export function extractSeriesEpisodes(html, pageUrl, providerId) {
  const episodes = parseCatalogLinks(html, pageUrl, providerId, "", 2000)
    .filter((item) => item.kind === "episode")
    // صفحة عمل/فيلم WIT (/anime/<slug>/) ليست حلقة — "One Piece
    // Movie 08: Episode of Alabasta" كانت تُصنَّف حلقة لكلمة
    // Episode في العنوان فتضرب 502 (فحص حي 2026-12-17).
    .filter((item) => {
      if (providerId !== "witanime") return true;
      try { return /^\/episode\//i.test(new URL(item.url).pathname); } catch { return false; }
    })
    .filter((item) => !isArchiveOrNavLink(item.title, item.url))
    .filter((item) => !isPreviewLink(item.title, item.url))
    // روابط فرز/ترقيم ("?ep_order=asc") ليست حلقات — تُستبعد قبل العد.
    .filter((item) => { try { return !new URL(item.url).search; } catch { return false; } })
    .slice(0, 2000)
    .map((item) => ({ ...item, episodeNumber: parseEpisodeNumber(item.title, item.url) }))
    // عنوان بلا رقم ("مشاهدة وتحميل الآن" في WIT) يُستبدل برقم
    // الحلقة المستخرج من الرابط حتى لا تظهر بطاقة بلا اسم.
    .map((item) => {
      if (providerId === "witanime" && typeof item.episodeNumber === "number" && !/\d/.test(item.title)) {
        return { ...item, title: "الحلقة " + item.episodeNumber };
      }
      return item;
    })
    // رابط حلقة معطّل في المصدر نفسه (Perfect World ep 9 → /animxin/):
    // لا يُحذف بصمت فيُفقد رقم الحلقة من الشبكة، بل يُوسم غير متاح حتى
    // تعرضه الشبكة زراً معطّلاً، ويبقى العدد متسقاً بين البطاقة والصفحة.
    .map((item) => {
      if (typeof item.episodeNumber === "number") {
        try {
          const u = new URL(item.url);
          if (!/episode/i.test(u.pathname) && !/\d/.test(u.pathname)) return { ...item, unavailable: true };
        } catch { /* يُترك كما هو */ }
      }
      return item;
    })
    // إشعار \"Hiatus\" في قائمة الحلقات ليس حلقة — يُسقط حتى لا يُحسب.
    .filter((item) => !(typeof item.episodeNumber !== "number" && /^\s*(?:episode\s+)?hiatus\s*$/i.test(item.title || "")));
  episodes.sort((a, b) => {
    const an = typeof a.episodeNumber === "number" ? a.episodeNumber : Infinity;
    const bn = typeof b.episodeNumber === "number" ? b.episodeNumber : Infinity;
    return an - bn;
  });
  // كتلة eplister في AnimXin: تُدمج حلقاتها الغائبة عن التحليل العام
  // (أفلام بلا رقم في الرابط) حتى لا تبقى صفحة الفيلم بلا حلقات.
  // جدول الحلقات الرسمي أدق من التحليل العام (رقم الحلقة الصحيح
  // ووسم eplister) — فيحل محل الإدخال العام لنفس الرابط بدل تخطيه،
  // وإلا بقيت الحلقة برقم null وبلا وسم فأسقطها التنظيف لاحقاً.
  for (const extra of parseEplisterEpisodes(html, pageUrl, providerId)) {
    const at = episodes.findIndex((item) => item.url === extra.url);
    if (at >= 0) episodes[at] = { ...episodes[at], ...extra };
    else episodes.push(extra);
  }
  episodes.sort((a, b) => {
    const an = typeof a.episodeNumber === "number" ? a.episodeNumber : Infinity;
    const bn = typeof b.episodeNumber === "number" ? b.episodeNumber : Infinity;
    return an - bn;
  });
  episodes.forEach((item, index) => { item.position = index; });
  return episodes;
}

/**
 * الصيغة البديلة لمسار صفحة مسلسل AnimXin: /anime/<slug>/ ←→ /<slug>/.
 * تُرجع "" إن لم يكن المسار بإحدى الصيغتين.
 */
export function alternateSeriesPathForm(seriesUrl) {
  let parsed;
  try { parsed = new URL(seriesUrl); } catch { return ""; }
  const slug = seriesSlugFromUrl("", seriesUrl);
  if (!slug) return "";
  const path = parsed.pathname || "";
  if (path === "/anime/" + slug + "/" || path === "/anime/" + slug) {
    return parsed.origin + "/" + slug + "/";
  }
  if (path === "/" + slug + "/" || path === "/" + slug) {
    return parsed.origin + "/anime/" + slug + "/";
  }
  return "";
}

/**
 * الاسم الأساسي لمسلسل من عنوان صفحته أو سلَغ رابطه، بعد تجريد لاحقة
 * موسم/جزء ("Black Clover 2nd Season" ← "Black Clover"). صفحات المصدر
 * القديمة تحمل سلَغاً قديماً وحلقات أقل من الصفحة القانونية، فيُبحث
 * بالاسم الأساسي وتُستخدم الصفحة القانونية إن كانت أكمل. تُرجع ""
 * إن لم تكن هناك لاحقة موسم/جزء — فلا داعي لأي بحث إضافي.
 */
export function baseSeriesTitle(title, seriesUrl) {
  let text = "";
  const slug = seriesUrl ? seriesSlugFromUrl("", seriesUrl) : "";
  if (slug) {
    text = slug.replace(/-/g, " ");
  } else {
    text = cleanCatalogTitle(title);
    // الغلاف العربي حول العنوان الإنجليزي في صفحات المصدر القديم
    // ("جميع حلقات انمي X مترجمة اون لاين").
    text = text.replace(/^(?:جميع حلقات(?: انمي)?|انمي)\s+/i, "").replace(/\s+(?:مترجمة(?: اون ?لاين| اونلاين)?|اون ?لاين|اونلاين)\s*$/i, "").trim();
  }
  if (!text) return "";
  let prev = "";
  let base = text;
  while (prev !== base) {
    prev = base;
    base = base.replace(/\s+(?:\d+(?:st|nd|rd|th)\s+season|season\s+\d+|part\s+\d+|\d+(?:st|nd|rd|th)\s+part)\s*$/i, "").trim();
  }
  return base && base.toLowerCase() !== text.toLowerCase() ? base : "";
}

/**
 * رقم الموسم/الجزء من عنوان مسلسل، مع الاسم الأساسي بلا اللاحقة.
 * أمثلة: "Martial Universe Season 7" ← {baseTitle:"Martial Universe", season:7},
 * "Black Clover 2nd Season" ← {baseTitle:"Black Clover", season:2},
 * "Xing Chen Bian S3" ← {baseTitle:"Xing Chen Bian", season:3},
 * "Battle Through the Heavens Part 2" ← {baseTitle:"Battle Through the Heavens", season:2, kind:"part"}.
 * تُرجع null إن لم يحمل العنوان لاحقة موسم/جزء برقم — فلا يُستنتج موسم
 * من عنوان بلا رقم أبداً.
 */
export function parseSeasonFromTitle(title) {
  const text = cleanCatalogTitle(title || "");
  if (!text) return null;
  const patterns = [
    { kind: "season", re: /\b(\d{1,2})(?:st|nd|rd|th)\s+season\b/i },
    { kind: "season", re: /\bseason\s*(\d{1,2})\b/i },
    { kind: "season", re: /\bS(\d{1,2})\b(?=\s*(?:[(:\-–—]|$))/ },
    { kind: "season", re: /الموسم\s*(\d{1,2})\b/ },
    { kind: "part", re: /\b(\d{1,2})(?:st|nd|rd|th)\s+part\b/i },
    { kind: "part", re: /\bpart\s*(\d{1,2})\b/i },
    { kind: "part", re: /الجزء\s*(\d{1,2})\b/ },
  ];
  for (const { kind, re } of patterns) {
    const match = text.match(re);
    if (!match) continue;
    const season = Number.parseInt(match[1], 10);
    if (!Number.isFinite(season) || season < 1 || season > 99) continue;
    let base = (text.slice(0, match.index) + " " + text.slice(match.index + match[0].length))
      .replace(/[\s:|\-–—()]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    // الغلاف العربي حول العنوان ("جميع حلقات انمي X مترجمة") ليس جزءاً
    // من الاسم الأساسي.
    base = base
      .replace(/^(?:جميع حلقات(?: انمي)?|انمي)\s+/i, "")
      .replace(/\s+(?:مترجمة(?: اون\s?لاين)?|اون\s?لاين)\s*$/i, "")
      .trim();
    if (!base || base.length < 2) continue;
    return { baseTitle: base, season, kind };
  }
  return null;
}

/**
 * مفتاح تجميع المواسم من العنوان: الاسم الأساسي مطبَّعاً، مع معالجة
 * اختلاف الملكية/الجمع في المصدر نفسه ("Mortal's" مقابل "Mortals"
 * سلَغاً وعنواناً — الدمج بالسلَغ فكّكهما في Batch 1، فالدمج هنا
 * بالعنوان فقط). تُحذف الـ "s" المنفردة (بقايا 's) وتُجرَّد الـ "s"
 * الأخيرة من الكلمات الطويلة، بالتساوي على الطرفين، حتى يتطابق
 * "A Record Of Mortal's ..." مع "A Record Of Mortals ... Season 3".
 */
export function seasonGroupKey(title) {
  const parsed = parseSeasonFromTitle(title);
  const base = parsed ? parsed.baseTitle : String(title || "");
  return normalizeSeriesName(base)
    .split(" ")
    .map((token) => (token.length > 3 ? token.replace(/s$/, "") : token))
    .filter((token) => token && token !== "s")
    .join(" ");
}

/**
 * رقم الموسم/الجزء لمسلسل من عنوانه أو — عند غيابه من العنوان —
 * من سلَغ رابطه (صفحات AnimXin نفسها تعنون صفحة الموسم بالاسم
 * الأساسي وحده، مثل "Martial Universe Wu Dong Qian Kun" لرابط
 * "...-season-7/"). يُستخدم للتعرف على موسم الصفحة الحالية فقط؛
 * دمج الإدخالات يبقى بالعنوان (seasonGroupKey) حتى لا يفكّك
 * اختلاف السلَغ ("mortals" مقابل "mortal's") دمجاً صحيحاً.
 */
export function parseSeasonFromSeries(title, seriesUrl) {
  const fromTitle = parseSeasonFromTitle(title);
  if (fromTitle) return fromTitle;
  const slug = seriesUrl ? seriesSlugFromUrl("", seriesUrl) : "";
  if (!slug) return null;
  return parseSeasonFromTitle(slug.replace(/-/g, " "));
}

function seasonEntryFromItem(item) {
  const parsed = parseSeasonFromSeries(item.title, item.url);
  return {
    season: parsed ? parsed.season : null,
    kind: parsed ? parsed.kind : null,
    title: item.title,
    url: item.url,
    providerId: item.providerId || "",
    thumbnail: item.thumbnail || "",
    episodeCount: typeof item.episodeCount === "number" ? item.episodeCount : null,
  };
}

function sortSeasonEntries(entries) {
  return [...entries].sort((a, b) => {
    if (a.season === null && b.season === null) return 0;
    if (a.season === null) return -1;
    if (b.season === null) return 1;
    return a.season - b.season;
  });
}

/**
 * دمج إدخالات المواسم المنفصلة لمسلسل واحد في إدخال واحد يحمل قائمة
 * `seasons` (للبطاقة الواحدة مع منتقي مواسم). الدمج بالعنوان فقط
 * (seasonGroupKey) لا بالسلَغ. يُدمج فقط عندما تحمل المجموعة رقم
 * موسم واحد على الأقل؛ إدخالات بلا أرقام مواسم تُترك كما هي حتى لا
 * يُدمج عملان مختلفان تشابها عنوانهما. الممثل هو إدخال القاعدة
 * (بلا رقم موسم) إن وُجد، وإلا أدنى موسم — حتى تبدأ المشاهدة من
 * الموسم الأول لا من الأحدث. الموسم نفسه بتهجئتين مختلفتين
 * ("Mortals" مقابل "Mortal's") يُدمج في موسم واحد (يُفضَّل صاحب
 * البوستر). الحلقات (kind !== "series") لا تُمسّ أبداً.
 */
export function groupSeasonEntries(entries) {
  const list = Array.isArray(entries) ? entries : [];
  const groups = new Map();
  const order = [];
  for (const item of list) {
    if (!item || typeof item !== "object" || item.kind !== "series" || !item.title) {
      order.push({ item, key: null });
      continue;
    }
    const key = seasonGroupKey(item.title);
    if (!key) {
      order.push({ item, key: null });
      continue;
    }
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
    order.push({ item, key });
  }
  const mergedByKey = new Map();
  for (const [key, items] of groups) {
    // موسم مُرفق مسبقاً (من دمج التصفح) يُحتسب رقم موسم أيضاً — لا
    // يُفقد منتقي المواسم لمجرد أن عنوان الممثل نفسه بلا رقم.
    const hasSeasonNumber = (item) =>
      parseSeasonFromSeries(item.title, item.url) ||
      (Array.isArray(item.seasons) && item.seasons.some((s) => s && typeof s.season === "number"));
    const withSeason = items.filter(hasSeasonNumber);
    if (items.length < 2 || withSeason.length === 0) {
      mergedByKey.set(key, null);
      continue;
    }
    // المرشحون: كل إدخال بنفسه + أي مواسم مُرفقة به مسبقاً (دمج
    // التصفح)، حتى تتحد مواسم المجموعة كلها في منتقي واحد.
    const candidates = [];
    for (const item of items) {
      candidates.push(seasonEntryFromItem(item));
      for (const attached of Array.isArray(item.seasons) ? item.seasons : []) {
        if (!attached || typeof attached !== "object" || !attached.url) continue;
        candidates.push({
          season: typeof attached.season === "number" ? attached.season : null,
          kind: typeof attached.kind === "string" ? attached.kind : null,
          title: attached.title || item.title,
          url: attached.url,
          providerId: attached.providerId || item.providerId || "",
          thumbnail: attached.thumbnail || "",
          episodeCount: typeof attached.episodeCount === "number" ? attached.episodeCount : null,
        });
      }
    }
    const seasonByNumber = new Map();
    let baseEntry = null;
    for (const entry of candidates) {
      if (entry.season === null) {
        if (!baseEntry || (entry.thumbnail && !baseEntry.thumbnail)) baseEntry = entry;
        continue;
      }
      const prev = seasonByNumber.get(entry.season);
      if (!prev || (!prev.thumbnail && entry.thumbnail)) seasonByNumber.set(entry.season, entry);
    }
    const seasons = sortSeasonEntries([
      ...(baseEntry ? [baseEntry] : []),
      ...seasonByNumber.values(),
    ]);
    const representative =
      items.find((item) => parseSeasonFromSeries(item.title, item.url) === null) ||
      items
        .filter((item) => parseSeasonFromSeries(item.title, item.url))
        .sort((a, b) => parseSeasonFromSeries(a.title, a.url).season - parseSeasonFromSeries(b.title, b.url).season)[0];
    if (seasons.length < 2) {
      // نفس الموسم بتهجئتين مختلفتين ("Mortals" مقابل "Mortal's"):
      // بطاقة واحدة بلا منتقي مواسم، لا بطاقتان مكررتان.
      const rep = { ...representative };
      delete rep.seasons;
      delete rep.seasonCount;
      mergedByKey.set(key, rep);
      continue;
    }
    mergedByKey.set(key, { ...representative, seasons, seasonCount: seasons.length });
  }
  const seen = new Set();
  const out = [];
  for (const { item, key } of order) {
    if (!key || !mergedByKey.get(key)) {
      out.push(item);
      continue;
    }
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(mergedByKey.get(key));
  }
  return out;
}

/**
 * مواسم مسلسل من قائمة إدخالات (نتائج بحث أو "أعمال مرتبطة" في صفحة
 * المسلسل): نفس المفتاح بالعنوان (seasonGroupKey) — لا بالسلَغ.
 * تُرجع قائمة مواسم مرتبة تحوي المسلسل الحالي نفسه، أو [] عندما لا
 * يوجد موسم آخر فعلاً — فلا يُعرض منتقي مواسم بموسم واحد.
 */
export function collectSiblingSeasons(current, items) {
  if (!current || typeof current !== "object" || !current.title) return [];
  const key = seasonGroupKey(current.title);
  if (!key) return [];
  const candidates = [seasonEntryFromItem({ ...current, providerId: current.providerId || "" })];
  for (const item of Array.isArray(items) ? items : []) {
    if (!item || typeof item !== "object" || item.kind === "episode" || !item.title || !item.url) continue;
    if (seasonGroupKey(item.title) !== key) continue;
    candidates.push(seasonEntryFromItem(item));
  }
  const unique = new Map();
  for (const entry of candidates) {
    const ukey = (entry.season === null ? "base" : "s" + entry.season) + "|" + entry.url;
    const prev = unique.get(ukey);
    if (!prev || (!prev.thumbnail && entry.thumbnail)) unique.set(ukey, entry);
  }
  const seasons = sortSeasonEntries([...unique.values()]);
  return seasons.length >= 2 ? seasons : [];
}

/**
 * حلّ صفحة مسلسل قديمة إلى صفحتها القانونية في المصدر نفسه: يُبحث
 * بالاسم الأساسي، فإن وُجدت نتيجة مسلسل بنفس الاسم ورابط مختلف،
 * تُجلب صفحتها وتُستخدم فقط إن كانت تحوي حلقات أكثر. أي فشل يعيد
 * null — تُستخدم الصفحة الأصلية كما هي، فالحلّ تحسين لا شرط.
 * القيد: صفحة موسم لا تُحلّ إلى صفحة الأساس أبداً — الموسم الأول
 * ليس "الصفحة القانونية" لموسم آخر (S7: 4 حلقات ← S1: 12 حلقة كان
 * يستبدل الموسم المطلوب ويخفي منتقي المواسم، 2026-12-08). يُحلّ
 * الموسم فقط إلى صفحة تحمل رقم الموسم نفسه، والصفحة بلا موسم إلى
 * صفحة الأساس كالسابق (رابط قديم بسلَغ قديم مثل One Piece العربي).
 */
export async function resolveCanonicalSeries(providerId, series, fetchImpl = fetch) {
  if (!series || typeof series.title !== "string" || !Array.isArray(series.episodes)) return null;
  const base = baseSeriesTitle(series.title, series.sourceUrl || "");
  if (!base) return null;
  let search;
  try {
    search = await searchProviderCatalog(providerId, base, fetchImpl);
  } catch {
    return null;
  }
  const sourceSlug = series.sourceUrl ? seriesSlugFromUrl(providerId, series.sourceUrl) : "";
  const requestedSeason = parseSeasonFromSeries(series.title, series.sourceUrl);
  const hit = (search.results || []).find((item) => {
    if (!item || item.kind !== "series" || !item.url) return false;
    if (item.url.toLowerCase() === (series.sourceUrl || "").toLowerCase()) return false;
    if (sourceSlug && seriesSlugFromUrl(providerId, item.url) === sourceSlug) return false;
    if (normalizeSeriesName(item.title) !== normalizeSeriesName(base)) return false;
    if (requestedSeason) {
      const hitSeason = parseSeasonFromSeries(item.title, item.url);
      if (!hitSeason || hitSeason.season !== requestedSeason.season || hitSeason.kind !== requestedSeason.kind) return false;
    }
    return true;
  });
  if (!hit) return null;
  let canonical = null;
  try {
    canonical = await fetchProviderSeries(providerId, hit.url, fetchImpl, false);
  } catch {
    return null;
  }
  if (canonical && Array.isArray(canonical.episodes) && canonical.episodes.length > series.episodes.length) {
    return canonical;
  }
  return null;
}

export function compareSeasonedEpisodes(a, b) {
  const as = typeof a.season === "number" ? a.season : 0;
  const bs = typeof b.season === "number" ? b.season : 0;
  if (as !== bs) return as - bs;
  const an = typeof a.episodeNumber === "number" ? a.episodeNumber : Infinity;
  const bn = typeof b.episodeNumber === "number" ? b.episodeNumber : Infinity;
  return an - bn;
}

/**
 * حالة/سنة/نوع العمل من صفحة المصدر نفسها (WIT يكتب حرفياً:
 * "يعرض الآن" أو "مكتمل" ثم "النوع: مسلسل" و"سنة العرض: 1999").
 * لا تخمين: غياب النص الصريح يعني null، وتكمل AniList/بدائلها
 * البيانات الوصفية في طبقة العرض.
 */
export function extractProviderSeriesMeta(html, providerId) {
  const text = stripTags(stripNonContentBlocks(html || ""));
  let status = null;
  const statusMatch = text.match(/(?:حالة الأنمي|الحالة)\s*:\s*(يعرض الآن|يعرض حالياً|قيد العرض|مستمر|مكتمل|منتهي)/) ||
    text.match(/(يعرض الآن|يعرض حالياً|قيد العرض|مستمر|مكتمل|منتهي)\s+النوع\s*:/);
  if (statusMatch) status = /مكتمل|منتهي/.test(statusMatch[1]) ? "completed" : "airing";
  const yearMatch = text.match(/سنة العرض\s*:\s*((?:19|20)\d{2})/);
  const typeMatch = text.match(/النوع\s*:\s*([^\s]+(?:\s+(?!حالة الأنمي\s*:|الحالة\s*:|سنة العرض\s*:)[^\s]+)?)(?=\s+(?:حالة الأنمي\s*:|الحالة\s*:|سنة العرض\s*:)|$)/);
  return {
    status,
    year: yearMatch ? Number.parseInt(yearMatch[1], 10) : null,
    type: typeMatch ? typeMatch[1].trim().slice(0, 40) : null,
  };
}


/**
 * مرآة WIT تعرض أول 50 حلقة فقط في صفحة العمل (One Piece مثالاً:
 * الصفحة 1-50 بينما الحلقات المنشورة 355 متفرقة حتى 1175).
 * WordPress REST العام على المرآة نفسها يعطي كل حلقات العمل
 * بتصنيف anime، فيُدمج عند بلوغ حد الخمسين بدل اختراع روابط
 * أو الرجوع لمصدر آخر. أي فشل يبقي حلقات الصفحة كما هي.
 */
async function fetchWitRestEpisodes(finalUrl, fetchImpl) {
  let parsed;
  try { parsed = new URL(finalUrl); } catch { return []; }
  if (parsed.hostname !== "witanime.onl") return [];
  const slug = seriesSlugFromUrl("witanime", finalUrl);
  if (!slug) return [];
  const termUrl = parsed.origin + "/wp-json/wp/v2/anime?slug=" + encodeURIComponent(slug) + "&_fields=id,count,name,slug,link";
  const termResponse = await fetchImpl(termUrl, catalogFetchOptions());
  if (!termResponse || !termResponse.ok) return [];
  const terms = await termResponse.json().catch(() => null);
  const term = Array.isArray(terms)
    ? terms.find((item) => item && String(item.slug || "").toLowerCase() === String(slug).toLowerCase())
    : null;
  if (!term || !Number.isInteger(term.id)) return [];
  const total = typeof term.count === "number" && term.count > 0 ? term.count : 100;
  const pages = Math.min(20, Math.max(1, Math.ceil(total / 100)));
  const episodes = [];
  for (let page = 1; page <= pages; page++) {
    const url = parsed.origin + "/wp-json/wp/v2/episode?anime=" + term.id +
      "&per_page=100&page=" + page + "&orderby=id&order=asc&_fields=link,slug,title,date";
    const response = await fetchImpl(url, catalogFetchOptions());
    if (!response || !response.ok) continue;
    const items = await response.json().catch(() => null);
    if (!Array.isArray(items)) continue;
    for (const item of items) {
      const link = String((item && item.link) || "");
      if (!link || !/\/episode\//i.test(link)) continue;
      const rawTitle = item.title && typeof item.title === "object" ? item.title.rendered : item.title;
      const title = cleanCatalogTitle(stripTags(rawTitle || "")) || humanizeSlug(item.slug || "");
      episodes.push({
        url: link,
        title,
        episodeNumber: parseEpisodeNumber(title, link),
        position: episodes.length,
        kind: "episode",
      });
    }
  }
  return episodes;
}

export async function fetchProviderSeries(providerId, seriesUrl, fetchImpl = fetch, allowCanonicalize = true, options = {}) {
  const provider = safeProvider(providerId);
  if (!provider) throw new Error("مصدر المسلسل غير معروف.");
  let requested;
  try { requested = new URL(seriesUrl); } catch { throw new Error("رابط صفحة المسلسل غير صالح."); }
  if (requested.protocol !== "https:" || !isAllowedProviderHost(provider, requested.hostname)) {
    throw new Error("الرابط لا ينتمي إلى نطاق معروف لهذا المصدر.");
  }

  // تطبيع حالة المسار قبل أي جلب (انظر normalizeProviderSeriesUrl).
  const normalizedSeriesUrl = normalizeProviderSeriesUrl(requested.toString());
  try { requested = new URL(normalizedSeriesUrl); } catch { /* يُبقى الأصل */ }

  const orderedMirrors = [
    requested.origin,
    ...provider.mirrors.filter((mirror) => new URL(mirror).hostname !== requested.hostname),
  ];
  const failures = [];
  let html = "";
  let finalUrl = "";
  let firstPageEpisodes = null;
  // أول صفحة 200 تُجلب (حتى لو بلا حلقات): تُستخدم كملاذ أخير إن
  // خلت كل المرايا من الحلقات — فبعض المسارات تعتمد على كائن المسلسل
  // نفسه (عنوانه وروابطه ذات الصلة) لا على الحلقات: الاستيراد يرد
  // 422 "لم أجد حلقات..."، وقسم التوصيات يستخرج الأعمال ذات الصلة من
  // الصفحة. الرمي هنا كان يحوّل تلك المسارات إلى 502 بلا مضمون.
  let firstUsablePage = null;
  for (let mi = 0; mi < orderedMirrors.length; mi++) {
    const origin = orderedMirrors[mi];
    const candidate = new URL(decodedPathname(requested) + requested.search + requested.hash, origin);
    // المرآة الأولى (المطلوبة أصلاً): محاولة ثانية بعد تعثّر عابر
    // (429/مهلة من المصدر) قبل الانتقال إلى مرايا قد ترد صفحات
    // هبوط فارغة — فشل عابر واحد كان يُسقط الصفحة كاملة.
    const attempts = mi === 0 ? 2 : 1;
    let response = null;
    let lastError = null;
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (attempt > 0) {
        try { await new Promise((res) => setTimeout(res, 400)); } catch { /* لا شيء */ }
      }
      try {
        response = await fetchImpl(candidate.toString(), catalogFetchOptions());
        lastError = null;
        break;
      } catch (error) {
        lastError = error;
        response = null;
      }
    }
    if (!response) {
      failures.push(origin + " " + (lastError && lastError.name === "TimeoutError" ? "timeout" : "unreachable"));
      continue;
    }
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
    const pageHtml = await response.text();
    // لا تُقبل أول صفحة 200 كما هي: مرآة ميتة أو صفحة هبوط ترد 200
    // بلا حلقات فتُظهر "تعذر قراءة حلقات المسلسل" رغم أن المرآة
    // التالية تحمل الصفحة كاملة. تُفحص الحلقات فوراً وتُجرَّب
    // المرآة التالية عند الفراغ.
    const pageEpisodes = extractSeriesEpisodes(pageHtml, resolvedUrl, providerId);
    if (!firstUsablePage) firstUsablePage = { html: pageHtml, url: resolvedUrl, episodes: pageEpisodes };
    if (pageEpisodes.length === 0) {
      failures.push(origin + " بلا حلقات");
      continue;
    }
    html = pageHtml;
    finalUrl = resolvedUrl;
    firstPageEpisodes = pageEpisodes;
    break;
  }
  if ((!html || !finalUrl) && firstUsablePage) {
    // كل المرايا ردّت بلا حلقات (خنق/تحدٍّ عابر من الأصل):
    // محاولة أخيرة بعد
    // مهلة قصيرة قبل الاستسلام، فالخنق دفعات قصيرة غالباً وصفحة
    // المسلسل كانت تضرب خطأً على هاتف المالك بينما تنجح بعد دقائق
    // (2026-12-13).
    try { await new Promise((res) => setTimeout(res, 1500)); } catch { /* لا شيء */ }
    try {
      const retryCandidate = new URL(decodedPathname(requested) + requested.search + requested.hash, orderedMirrors[0]);
      const retryResponse = await fetchImpl(retryCandidate.toString(), catalogFetchOptions());
      if (retryResponse && retryResponse.ok) {
        const retryUrl = retryResponse.url || retryCandidate.toString();
        if (isAllowedProviderHost(provider, new URL(retryUrl).hostname)) {
          const retryHtml = await retryResponse.text();
          const retryEpisodes = extractSeriesEpisodes(retryHtml, retryUrl, providerId);
          if (retryEpisodes.length) {
            html = retryHtml;
            finalUrl = retryUrl;
            firstPageEpisodes = retryEpisodes;
          }
        }
      }
    } catch { /* الملاذ الأخير أدناه */ }
  }
  if ((!html || !finalUrl) && firstUsablePage) {
    // كل المرايا بلا حلقات: تُرجع أول صفحة صالحة كما كانت تفعل النسخة
    // السابقة (مسلسل بلا حلقات) بدل رمي خطأ يخفي العنوان والروابط
    // ذات الصلة عن الاستيراد والتوصيات.
    html = firstUsablePage.html;
    finalUrl = firstUsablePage.url;
    firstPageEpisodes = firstUsablePage.episodes;
  }
  if (!html || !finalUrl) {
    throw new Error("تعذر فتح صفحة المسلسل عبر مرايا المصدر المعلنة. " + failures.join("; "));
  }

  const titleMatch = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)/i) ||
    html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const imageMatch = html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)/i);
  let seriesTitle = cleanCatalogTitle(stripTags(titleMatch && titleMatch[1])) || provider.name;
  // og:image ليس دائماً بوستر المسلسل؛ قد يكون شعار الموقع نفسه
  // بينما البوستر الحقيقي في جسم الصفحة. يُفضَّل بوستر الجسم،
  // وإن غاب وكانت og:image شعاراً عاماً تُسقط تماماً.
  const bodyPoster = extractSeriesBodyPoster(html);
  const ogImage = decodeEntities(imageMatch && imageMatch[1] || "");
  let seriesThumbnail = bodyPoster || (isGenericPlaceholderImage(ogImage) ? "" : ogImage);
  // حلقات الصفحة الأولى فُحصت أثناء اختيار المرآة (انظر أعلاه) فلا
  // تُعاد قراءتها — تُستخدم كما هي.
  let episodes = firstPageEpisodes || extractSeriesEpisodes(html, finalUrl, providerId);
  if (providerId === "animxin") {
    // AnimXin يخدم المسلسل نفسه تحت /<slug>/ و /anime/<slug>/ وقد
    // تتأخر إحدى الصيغتين بحلقة عن الأخرى (Martial Master: صيغة
    // /anime/ أظهرت 714 بينما الصيغة الأخرى أظهرت 715) — تُدمج
    // حلقات الصيغتين حتى لا يفقد المسلسل أحدث حلقاته. أي فشل هنا
    // غير قاتل: تُستخدم حلقات الصفحة الأولى كما هي.
    try {
      const alt = alternateSeriesPathForm(finalUrl);
      if (alt && alt !== finalUrl) {
        const altResponse = await fetchImpl(alt, catalogFetchOptions());
        if (altResponse.ok) {
          const altHtml = await altResponse.text();
          const altEpisodes = extractSeriesEpisodes(altHtml, altResponse.url || alt, providerId);
          const seen = new Set(episodes.map((item) => item.url));
          for (const item of altEpisodes) {
            if (!seen.has(item.url)) { seen.add(item.url); episodes.push(item); }
          }
          episodes.sort((a, b) => {
            const an = typeof a.episodeNumber === "number" ? a.episodeNumber : Infinity;
            const bn = typeof b.episodeNumber === "number" ? b.episodeNumber : Infinity;
            return an - bn;
          });
          episodes.forEach((item, index) => { item.position = index; });
        }
      }
    } catch {
      // تُتجاهل — حلقات الصفحة الأولى كافية.
    }
    // قائمة المصدر قد تتأخر عن الحلقة المنشورة فعلاً (Against the
    // Sky Supreme: القائمة عند 573 و574 منشورة، 2026-12-14) —
    // يُفحص رابط الحلقة التالية بعد آخر رقم مباشرة (حتى 3 حلقات)
    // ويُضاف فقط إن ردّت الصفحة فعلاً برقم الحلقة نفسه. لا تخمين:
    // 404 أو إعادة توجيه لغيرها = لا إضافة.
    try {
      for (let probe = 0; probe < 3; probe++) {
        const numbered = episodes.filter((e) => typeof e.episodeNumber === "number" && e.url);
        if (!numbered.length) break;
        const last = numbered.reduce((a, b) => (b.episodeNumber > a.episodeNumber ? b : a));
        const nextNumber = last.episodeNumber + 1;
        const pattern = new RegExp("episode[-_ ]?" + last.episodeNumber + "(?=[^0-9]|$)", "i");
        if (!pattern.test(last.url)) break;
        const candidateUrl = last.url.replace(pattern, (m) => m.replace(String(last.episodeNumber), String(nextNumber)));
        if (episodes.some((e) => e.url === candidateUrl)) break;
        const probeResponse = await fetchImpl(candidateUrl, catalogFetchOptions());
        if (!probeResponse || !probeResponse.ok) break;
        const probeFinal = probeResponse.url || candidateUrl;
        if (!new RegExp("episode[-_ ]?" + nextNumber + "(?=[^0-9]|$)", "i").test(probeFinal)) break;
        const probeHtml = await probeResponse.text();
        const titleMatch = probeHtml.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
        const probeTitle = cleanCatalogTitle(stripTags(titleMatch && titleMatch[1]));
        // عنوان الصفحة نفسه لازم يحمل رقم الحلقة — صفحة مسلسل
        // تُعاد لأي رابط لا تثبت وجود الحلقة.
        if (parseEpisodeNumber(probeTitle, "") !== nextNumber) break;
        episodes.push({
          url: probeFinal,
          title: probeTitle || (seriesTitle + " Episode " + nextNumber),
          episodeNumber: nextNumber,
          position: episodes.length,
          kind: "episode",
        });
      }
      episodes.sort((a, b) => {
        const an = typeof a.episodeNumber === "number" ? a.episodeNumber : Infinity;
        const bn = typeof b.episodeNumber === "number" ? b.episodeNumber : Infinity;
        return an - bn;
      });
      episodes.forEach((item, index) => { item.position = index; });
    } catch {
      // فحص الحلقة التالية تحسين فقط — فشله لا يسقط المسلسل.
    }
  }
  // صفحات ترقيم الحلقات (/page/N/): المسلسلات الطويلة تعرض ~51 حلقة
  // فقط في الصفحة الأولى (One Piece: 1202 حلقة معلنة، 51 رابطاً في
  // الصفحة الأولى)، وبقية الحلقات في صفحات /page/2/ ... /page/N/ —
  // تُجلب وتُدمج حتى تكتمل القائمة. بحد 40 صفحة و2000 حلقة، وأي فشل
  // في صفحة لا يُسقط الصفحات الأخرى ولا الصفحة الأولى.
  try {
    const maxPage = seriesEpisodePageCount(html, finalUrl);
    if (maxPage >= 2) {
      const seenUrls = new Set(episodes.map((item) => item.url));
      const pages = [];
      for (let n = 2; n <= Math.min(maxPage, 40); n++) pages.push(n);
      for (let i = 0; i < pages.length && episodes.length < 2000; i += 6) {
        const batch = pages.slice(i, i + 6);
        const results = await Promise.all(
          batch.map(async (n) => {
            try {
              const pageUrl = new URL(finalUrl);
              let path = pageUrl.pathname || "/";
              if (!path.endsWith("/")) path += "/";
              pageUrl.pathname = path + "page/" + n + "/";
              pageUrl.search = "";
              pageUrl.hash = "";
              const pageResponse = await fetchImpl(pageUrl.toString(), catalogFetchOptions());
              if (!pageResponse.ok) return [];
              const pageHtml = await pageResponse.text();
              return extractSeriesEpisodes(pageHtml, pageResponse.url || pageUrl.toString(), providerId);
            } catch {
              return [];
            }
          })
        );
        for (const list of results) {
          for (const item of list) {
            if (!seenUrls.has(item.url)) {
              seenUrls.add(item.url);
              episodes.push(item);
            }
          }
        }
      }
      episodes.sort((a, b) => {
        const an = typeof a.episodeNumber === "number" ? a.episodeNumber : Infinity;
        const bn = typeof b.episodeNumber === "number" ? b.episodeNumber : Infinity;
        return an - bn;
      });
      episodes.forEach((item, index) => { item.position = index; });
    }
  } catch {
    // تُتجاهل — حلقات الصفحة الأولى كافية.
  }
  if (providerId === "witanime" && episodes.length >= 50) {
    try {
      const restEpisodes = await fetchWitRestEpisodes(finalUrl, fetchImpl);
      if (restEpisodes.length) {
        const seenUrls = new Set(episodes.map((item) => item.url));
        for (const item of restEpisodes) {
          if (!seenUrls.has(item.url)) {
            seenUrls.add(item.url);
            episodes.push(item);
          }
        }
        episodes.sort(compareSeasonedEpisodes);
        episodes.forEach((item, index) => { item.position = index; });
      }
    } catch {
      // REST تحسين لاكتمال القائمة — فشله لا يسقط صفحة العمل.
    }
  }
  const sourceMeta = extractProviderSeriesMeta(html, providerId);
  const synopsis = extractProviderSynopsis(html);
  const related = parseCatalogLinks(html, finalUrl, providerId, "", 100)
    .filter((item) => item.kind === "series" && item.url !== finalUrl && isBrowseSeriesLink(providerId, item))
    .slice(0, 8)
    .map((item) => ({ title: item.title, url: item.url, thumbnail: item.thumbnail || "" }));
  const result = {
    providerId,
    providerName: provider.name,
    title: seriesTitle,
    thumbnail: seriesThumbnail,
    synopsis,
    status: sourceMeta.status,
    year: sourceMeta.year,
    type: sourceMeta.type,
    related,
    sourceUrl: finalUrl,
    episodes,
    episodeCount: episodes.length,
    fetchedAt: new Date().toISOString(),
  };
  // رابط قديم بسلَغ قديم (مثلاً /Anime/black-clover-2nd-season/ بعشر
  // حلقات بينما الصفحة القانونية /anime/black-clover-fgh/ فيها 48):
  // تُحلّ إلى الصفحة القانونية إن كانت أكمل — أي فشل يُبقي الأصلية.
  if (allowCanonicalize) {
    try {
      const canonical = await resolveCanonicalSeries(providerId, result, fetchImpl);
      if (canonical) return canonical;
    } catch {
      // تُتجاهل — الصفحة الأصلية كافية.
    }
  }
  return result;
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
      let episodes = parseCatalogLinks(html, finalUrl, providerId, "", 1000)
        .filter((item) => item.kind === "episode")
        .filter((item) => !isPreviewLink(item.title, item.url))
        .filter((item) => !isArchiveOrNavLink(item.title, item.url));
      // بطاقات WIT تحمل "الحلقة N" عارية بلا اسم مسلسل (فحص
      // 2026-12-13) — يُشتق الاسم من سلَغ الرابط كما في البحث،
      // وما بقي عارياً بعد الاشتقاق بطاقة بلا معنى تُسقط.
      fixBareEpisodeTitles(episodes, providerId);
      episodes = episodes
        .filter((item) => !BARE_EPISODE_TITLE.test(String(item.title || "").trim()))
        // تنظيف عناوين AnimXin المشوَّشة ("Ep 204 Sub X New X 204"
        // ← "X Episode 204") واشتقاق رقم الحلقة لكل المصادر حتى
        // تظهر شارة "الحلقة N" على كل البطاقات، وإسقاط بطاقات
        // المسلسلات بلا رقم حلقة من قائمة "أحدث الحلقات"
        // (فحص 2026-12-13: 7 بطاقات مسلسلات في ذيل قائمة الدونغهوا).
        .map((item) => {
          const title = cleanLatestEpisodeTitle(item.title);
          const episodeNumber =
            typeof item.episodeNumber === "number" ? item.episodeNumber : parseEpisodeNumber(title, item.url);
          return { ...item, title, episodeNumber };
        })
        .filter(
          (item) =>
            typeof item.episodeNumber === "number" ||
            /(?:الحلقة|حلقة|episode|ep\.?\s*\d)/i.test(String(item.title || ""))
        )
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
 * قائمة "Popular Donghua" في الشريط الجانبي للصفحة الرئيسية لـ AnimXin:
 * ترتيب حقيقي من المصدر نفسه (Weekly / Monthly / All time) مع بوستر
 * وتقييم رقمي حقيقي لكل عمل (مثال: 9 من <div class="numscore">).
 * نستخدم قائمة All time لأنها مستقرة، ونشتق "الأعلى تقييماً" بترتيب
 * نفس القائمة حسب التقييم — لا نخترع أي تقييم أو ترتيب.
 */
export function parsePopularWidget(html) {
  if (typeof html !== "string" || !html) return [];
  const blockMatch = String(html).match(/class=['"]serieslist pop wpop wpop-alltime['"]>([\s\S]*?)<\/ul>/i);
  if (!blockMatch) return [];
  const items = [];
  const seen = new Set();
  const liParts = blockMatch[1].split(/<li>/i).slice(1);
  for (const part of liParts) {
    const rankMatch = part.match(/<div class="ctr">(\d+)<\/div>/i);
    const linkMatch = part.match(/<a class="series" href="([^"]+)"/i);
    const titleMatch = part.match(/<h4>\s*<a[^>]*>([^<]+)<\/a>/i) || part.match(/<img[^>]*\salt="([^"]+)"/i);
    const imgMatch = part.match(/<img\b[^>]*\ssrc="([^"]+)"/i);
    const pctMatch = part.match(/<span style="width:([\d.]+)%">/i);
    const scoreMatch = part.match(/<div class="numscore">([\d.]+)<\/div>/i);
    if (!linkMatch || !titleMatch) continue;
    const url = decodeEntities(linkMatch[1]).trim();
    if (!url || seen.has(url)) continue;
    const title = cleanCatalogTitle(stripTags(titleMatch[1]));
    if (!title || looksLikeGarbageTitle(title)) continue;
    const score = scoreMatch ? Number.parseFloat(scoreMatch[1]) : (pctMatch ? Math.round(Number.parseFloat(pctMatch[1]) / 10 * 10) / 10 : null);
    seen.add(url);
    items.push({
      rank: rankMatch ? Number.parseInt(rankMatch[1], 10) : items.length + 1,
      title,
      url,
      thumbnail: imgMatch ? decodeEntities(imgMatch[1]).trim() : "",
      rating: Number.isFinite(score) && score > 0 ? score : null,
    });
  }
  items.sort((a, b) => a.rank - b.rank);
  return items;
}

/**
 * رواج مصدر: يجلب الصفحة الرئيسية عبر المرايا ويحلل قائمة الرواج.
 * مصدر بلا قائمة رواج في صفحته (مثل WIT) يعيد قائمة فارغة
 * مع سبب واضح بدل اختراع ترتيب.
 */
export async function fetchProviderPopular(providerId, fetchImpl = fetch) {
  const provider = safeProvider(providerId);
  if (!provider) throw new Error("مصدر الرواج غير معروف.");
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
      const entries = parsePopularWidget(html);
      if (entries.length) {
        return {
          providerId,
          providerName: provider.name,
          source: origin,
          entries,
          fetchedAt: new Date().toISOString(),
          error: null,
        };
      }
      errors.push(origin + " no popular list on homepage");
    } catch (error) {
      errors.push(origin + " " + (error && error.name === "TimeoutError" ? "timeout" : "unreachable"));
    }
  }
  return {
    providerId,
    providerName: provider.name,
    entries: [],
    fetchedAt: new Date().toISOString(),
    error: errors.join("; ") || "لا توجد قائمة رواج في هذا المصدر.",
  };
}

/**
 * سلَغ المسلسل من رابط صفحة مسلسل.
 * أمثلة: /anime/martial-master/ ← martial-master، /anime/naruto ← naruto.
 * أخطاء إملائية معروفة في سلَغات المصدر تُطبَّع على الصحيح حتى يحسب
 * الرابط الصحيح والرابط المخطئ المعرّف القانوني نفسه (AnimXin يكتب
 * "shrounding-the-heavens" في روابطه بينما الاسم الصحيح Shrouding).
 */
const SERIES_SLUG_ALIASES = {
  "shrounding-the-heavens": "shrouding-the-heavens",
};

export function seriesSlugFromUrl(providerId, seriesUrl) {
  let path = "";
  try { path = new URL(seriesUrl).pathname; } catch { return ""; }
  const decoded = (() => { try { return decodeURIComponent(path); } catch { return path; } })();
  const parts = decoded.split("/").filter(Boolean);
  if (!parts.length) return "";
  let slug = "";
  // مقطع "anime" في المسار قد يأتي بأحرف كبيرة (روابط التصفح القديمة
  // /Anime/<slug>/) — يُطابَق بلا حساسية لحالة الأحرف حتى لا يضيع السلَغ.
  if (parts[0].toLowerCase() === "anime" && parts.length >= 2) slug = parts[1];
  else if (parts.length === 1) slug = parts[0];
  return SERIES_SLUG_ALIASES[slug] || slug;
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
    if (match) return match[1];
    // مرآة ووردبريس witanime.onl:
    // /episode/<slug>-الحلقة-<n>-مترجمة/.
    const wpMatch = decoded.match(/^\/episode\/(?:انمي-)?(.+?)-(?:الحلقة|episode)-/i);
    return wpMatch ? wpMatch[1] : "";
  }
  const match = decoded.match(/^\/([^/]+?)-episode-\d+/i);
  if (match) return match[1];
  const animeMatch = decoded.match(/^\/anime\/([^/]+?)-episode-\d+/i);
  return animeMatch ? animeMatch[1] : "";
}

/**
 * رابط صفحة المسلسل مشتقاً من رابط حلقة (2026-12-13): بطاقات
 * "أحدث الحلقات" من WIT/AnimXin بلا seriesUrl، فيحتاجه
 * تسخين كاش صفحة المسلسل وبوستر البطاقة الاحتياطي.
 */
export function deriveSeriesUrlFromEpisode(providerId, episodeUrl) {
  const slug = seriesSlugFromEpisodeUrl(providerId, episodeUrl);
  if (!slug) return "";
  let origin = "";
  try { origin = new URL(episodeUrl).origin; } catch { return ""; }
  const encoded = encodeURIComponent(slug);
  return origin + "/anime/" + encoded + "/";
}

/**
 * روابط صفحات مسلسل مرشحة من رابط حلقة (لبطاقات أحدث الحلقات): تُجرَّب
 * بالترتيب حتى ينجح أحدها. AnimXin قد يضع المسلسل في /<slug>/ أو
 * /anime/<slug>/، وWIT في /anime/<slug>.
 */
export function deriveSeriesUrlCandidates(providerId, episodeUrl) {
  let origin = "";
  try { origin = new URL(episodeUrl).origin; } catch { return []; }
  const slug = seriesSlugFromEpisodeUrl(providerId, episodeUrl);
  if (!slug) return [];
  const encoded = encodeURIComponent(slug);
  if (providerId === "witanime") return [origin + "/anime/" + encoded];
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

/**
 * حل رابط المسلسل من صفحة الحلقة نفسها: بعض المسلسلات لا يُشتق رابطها
 * من سلَغ الحلقة (مثلاً One Piece: رابط الحلقة يحمل "ون-بيس-one-piece"
 * بينما صفحة المسلسل الحقيقية /anime/one-piece-gfjgfh/). صفحة الحلقة
 * تحوي رابط "جميع حلقات <الاسم>" إلى صفحة المسلسل الصحيحة.
 * تُرجع رابط المسلسل أو null إن لم يوجد.
 */
export async function resolveSeriesUrlFromEpisodePage(providerId, episodeUrl, fetchImpl = fetch) {
  const provider = safeProvider(providerId);
  if (!provider) return null;
  let requested;
  try { requested = new URL(episodeUrl); } catch { return null; }
  const orderedMirrors = [
    requested.origin,
    ...provider.mirrors.filter((mirror) => new URL(mirror).hostname !== requested.hostname),
  ];
  for (const origin of orderedMirrors) {
    const candidate = new URL(decodedPathname(requested) + requested.search + requested.hash, origin);
    try {
      const response = await fetchImpl(candidate.toString(), catalogFetchOptions());
      if (!response.ok) continue;
      const finalUrl = response.url || candidate.toString();
      if (!isAllowedProviderHost(provider, new URL(finalUrl).hostname)) continue;
      const html = await response.text();
      // أولاً: رابط "جميع حلقات <الاسم>" مباشرة — صفحة الحلقة ضخمة
      // (آلاف الروابط) فالاستخراج العام قد يتوقف قبل بلوغه.
      const allEpisodesMatch = html.match(
        /<a\b[^>]*href\s*=\s*(?:"([^"]+)"|'([^']+)')[^>]*>\s*جميع حلقات[^<]*<\/a>/i
      );
      const allEpisodesHref = allEpisodesMatch && (allEpisodesMatch[1] || allEpisodesMatch[2] || "").trim();
      if (allEpisodesHref) {
        try {
          const resolved = new URL(allEpisodesHref, finalUrl);
          if (resolved.protocol === "https:" && isAllowedProviderHost(provider, resolved.hostname)) {
            return resolved.href;
          }
        } catch { /* نكمل إلى الاستخراج العام */ }
      }
      const links = parseCatalogLinks(html, finalUrl, providerId, "", 200);
      const allEpisodesLink = links.find(
        (link) => link.kind === "series" && isBrowseSeriesLink(providerId, link) && /جميع حلقات/.test(link.title)
      );
      if (allEpisodesLink) return allEpisodesLink.url;
      const firstSeries = links.find((link) => link.kind === "series" && isBrowseSeriesLink(providerId, link));
      if (firstSeries) return firstSeries.url;
    } catch {
      continue;
    }
  }
  return null;
}

const BROWSE_DENY_SLUGS = new Set([
  "anime", "genres", "genre", "blog", "release-date", "bookmark", "bookmark-2",
  "how-to-download", "help-information", "privacy-policy", "az-lists", "az-lists-2",
  "forum", "anime-type", "anime-show-dates", "register", "login", "contact", "big-brother",
  "search", "browse", "page", "list-mode", "text-mode",
  "series", "seasons", "episodes",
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
/**
 * تطبيع اسم مسلسل للمقارنة: أحرف صغيرة، فواصل موحّدة، بلا أقواس أو
 * علامات — يكشف أن صفحتين بسلَغين مختلفين هما العمل نفسه
 * (مثلاً صفحة بديلة أو لاحقة "-indonesia-english-sub").
 */
export function normalizeSeriesName(title) {
  return String(title || "")
    .toLowerCase()
    // توحيد الألف (أنمي/انمي، أحمد/احمد) حتى تتطابق العناوين عبر المصادر.
    .replace(/[أإآ]/g, "ا")
    .replace(/[^a-z0-9\u0600-\u06ff]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    // غلاف عربي حول العنوان الإنجليزي في صفحات المصادر القديمة
    // ("جميع حلقات انمي One Piece مترجمة اونلاين"، "مسلسل ONE PIECE
    // ون بيس مترجم") — ليس جزءاً من الاسم، وإبقاؤه يمنع دمج العمل
    // نفسه عبر المصادر.
    .replace(/^(?:جميع حلقات(?: انمي)?|انمي|مسلسل)\s+/i, "")
    .replace(/\s+(?:مترجم(?:ة)?(?: اون\s?لاين)?|اون\s?لاين)\s*$/i, "")
    .trim();
}

/**
 * عنوان مقروء من سلَغ مصدر (للفهرس العميق ونتائج الحلقات العارية):
 * "shinseiki-evangelion" ← "Shinseiki Evangelion"، و"yuu☆yuu☆hakusho"
 * ← "Yuu Yuu Hakusho". تُزال اللواحق العربية (مترجم/مدبلج) وعلامات
 * الفصل (شرطة/شرطة سفلية/☆) وتُكبَّر أوائل الكلمات اللاتينية.
 */
/**
 * لاحقة عشوائية في سلَغات المصدر القديم ("naruto-shippuuden-sgtfr" ←
 * "Naruto Shippuuden Sgtfr"، "one-piece-gfjgfh" ← "One Piece
 * Gfjgfh"): الكلمة الأخيرة لاتينية بلا أي حرف علّة (aeiouy) وطولها
 * ≥ 3 لا تكون كلمة إنجليزية حقيقية — تُحذف. لواحق فيها علّة
 * ("Naruto Uef") لا تُميَّز بهذه القاعدة وتبقى؛ إصلاحها الوحيد
 * عنوان الصفحة الحي (og:title) عند فتح المسلسل أو استيراده.
 */
export function stripSlugGibberishSuffix(title) {
  const words = String(title || "").split(" ").filter(Boolean);
  if (words.length < 2) return String(title || "");
  const last = words[words.length - 1];
  if (/^[a-z]+$/i.test(last) && last.length >= 3 && !/[aeiouy]/i.test(last)) {
    return words.slice(0, -1).join(" ");
  }
  return String(title || "");
}

export function humanizeSlug(slug) {
  let s = String(slug || "");
  try {
    s = decodeURIComponent(s);
  } catch {
    // يُبقي السلَغ المشفّر كما هو.
  }
  s = s
    .replace(/[-_☆★.]+/g, " ")
    // ملاحظة: \b في جافاسكريبت ASCII فقط فلا يطابق حدود الكلمات العربية —
    // تُزال الكلمات العربية بحدود بداية/نهاية نص أو مسافة صريحة.
    .replace(/(?:^|\s)(?:مترجم|مترجمة|مدبلج|مدبلجة|انمي|مسلسل|فيلم|اون\s?لاين|الموسم|الجزء)(?=\s|$)/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!s) return "";
  const titled = s
    .split(" ")
    .map((word) => (/[a-z]/i.test(word) ? word.charAt(0).toUpperCase() + word.slice(1) : word))
    .join(" ");
  return stripSlugGibberishSuffix(titled);
}

/**
 * نتائج حلقات بلا عنوان مسلسل ("الحلقة 1" وحدها في بحث WIT): يُشتق
 * اسم المسلسل من سلَغ رابط الحلقة فيُعرض "Shinseiki Evangelion —
 * الحلقة 24" بدل "الحلقة 24" عارية. تُطبَّق على نتائج البحث فقط،
 * لا على قوائم الحلقات في صفحات المسلسلات (أزرارها أرقام فقط).
 */
const BARE_EPISODE_TITLE = /^(?:الحلقة|episode|ep\.?)\s*\d+\s*$/i;

export function fixBareEpisodeTitles(results, providerId) {
  for (const item of Array.isArray(results) ? results : []) {
    if (!item || item.kind !== "episode" || typeof item.title !== "string") continue;
    if (!BARE_EPISODE_TITLE.test(item.title.trim())) continue;
    let slug = seriesSlugFromEpisodeUrl(providerId, item.url);
    if (!slug) {
      // روابط صفحات الأفلام/المسلسلات نفسها (/anime-movies/<slug>/
      // أو /anime/<slug>/) قد تحمل نص رابط "الحلقة 1" أيضاً —
      // يُشتق العنوان من آخر جزء في المسار.
      const pageMatch = String(item.url || "").match(/\/(?:anime-movies|anime)\/([^/?#]+)\/?$/);
      if (pageMatch) {
        try { slug = decodeURIComponent(pageMatch[1]); } catch { slug = pageMatch[1]; }
      }
    }
    if (!slug) continue;
    const name = humanizeSlug(slug);
    if (name) item.title = name + " — " + item.title.trim();
  }
  return results;
}

/**
 * إزالة تكرار عناصر كتالوج (مسلسلات أو حلقات) عبر المصادر: نفس الاسم
 * المطبَّع ونفس النوع — ونفس رقم الحلقة للحلقات — يُعرض مرة واحدة.
 * يُفضَّل الإدخال الذي يحمل بوستراً، ثم الأعلى حلقات، ثم الأقصر عنواناً
 * (العنوان بلا غلاف عربي أو زوائد — "One Piece" لا "جميع حلقات انمي
 * One Piece مترجمة اونلاين").
 */
function catalogItemRank(item) {
  return [
    item && item.providerId === "witanime" ? 1 : 0,
    item && item.thumbnail ? 1 : 0,
    typeof item.episodeCount === "number" ? item.episodeCount : -1,
    -String((item && item.title) || "").length,
  ];
}

function catalogItemBetter(candidate, current) {
  const a = catalogItemRank(candidate);
  const b = catalogItemRank(current);
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return false;
}

export function dedupeCatalogItems(items) {
  const list = Array.isArray(items) ? items : [];
  // أولاً: نفس الرابط بعنوانين مختلفين (عنوان حي مقابل عنوان مشتق من
  // سلَغ مشوَّش مثل "Naruto Uef" / "One Piece Gfjgfh" / "Naruto
  // Shippuuden Sgtfr"): تُدمج بالرابط قبل دمج العناوين حتى لا يظهر
  // العمل نفسه صفّين. يُبقى الأفضل (بوستر، ثم الأقصر عنواناً عادةً).
  const byUrl = new Map();
  const urlDeduped = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    if (item.kind === "series" && item.url) {
      const urlKey = String(item.url).toLowerCase().replace(/\/+$/, "");
      const prev = byUrl.get(urlKey);
      if (prev) {
        if (catalogItemBetter(item, prev)) {
          byUrl.set(urlKey, item);
          urlDeduped[urlDeduped.indexOf(prev)] = item;
        }
        continue;
      }
      byUrl.set(urlKey, item);
    }
    urlDeduped.push(item);
  }
  const seen = new Map();
  const out = [];
  for (const item of urlDeduped) {
    if (!item || typeof item !== "object") continue;
    // الحلقة تُقارن باسم مسلسلها لا بعنوانها الكامل: "One Piece
    // الحلقة 1158" و"One Piece Episode 1158" العمل نفسه.
    const name =
      item.kind === "episode"
        ? normalizeSeriesName(latestEpisodeSeriesTitle(item))
        : normalizeSeriesName(item.title);
    if (!name) {
      // بلا اسم قابل للمقارنة ("الحلقة 10" وحدها): لا تُدمج — تُحفظ.
      out.push(item);
      continue;
    }
    let key = (item.providerId || "") + "|" + name + "|" + (item.kind || "");
    if (item.kind === "episode") {
      // حلقة بلا رقم لا تُدمج عبر المصادر: رقمها هو دليل تطابقها،
      // وبدونه قد تكون أي حلقة من المسلسل نفسه.
      const episodeNumber =
        typeof item.episodeNumber === "number"
          ? item.episodeNumber
          : parseEpisodeNumber(item.title, item.url);
      key += "|" + (typeof episodeNumber === "number" ? episodeNumber : String(item.url || ""));
    }
    const prev = seen.get(key);
    if (!prev) {
      seen.set(key, item);
      out.push(item);
      continue;
    }
    if (catalogItemBetter(item, prev)) {
      seen.set(key, item);
      out[out.indexOf(prev)] = item;
    }
  }
  return out;
}

/**
 * مفتاح عنوان صارم للمقارنة التامة: أحرف صغيرة ومسافات موحّدة فقط —
 * بلا إزالة الغلاف العربي (على عكس normalizeSeriesName) حتى لا يُعاد
 * عنوان مغلَّف أُدمج عمداً مع عنوانه العاري (Batch 1: "جميع حلقات
 * انمي One Piece مترجمة اونلاين" يُدمج مع "One Piece" ولا يُستعاد).
 */
function strictTitleKey(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9\u0600-\u06ff]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * مفتاح عنوان مطويّ الحروف المكررة لشبكتي أمان العنوان التام:
 * رومنة المصادر تختلف عن كتابة المستخدم ("Naruto Shippuuden" عند
 * المصدر القديم مقابل بحث "naruto shippuden") والمقارنة الحرفية كانت
 * تُسقط المسلسل من الشبكتين فيختفي من نتائج "كل المصادر" رغم
 * وجوده حياً وفهرسياً (فحص 2026-12-13: 3 نتائج المصدر القديم فقط).
 * تُطوى الحروف اللاتينية المكررة فقط — الأرقام لا تُطوى حتى لا
 * يتطابق "Season 11" مع "Season 1"، والغلاف العربي ("جميع حلقات
 * انمي ... مترجمة") لا يُجرَّد هنا: تجريده يجعل العنوان المغلّف
 * "تاماً" فيُستعاد بعد الدمج ويظهر العمل صفّين (Batch 1).
 */
function foldedTitleKey(value) {
  return strictTitleKey(value).replace(/([a-z])\1+/g, "$1");
}

/**
 * بقاء المسلسل ذي العنوان التام بعد الدمج (Batch F، 2026-12-09):
 * دمج الأسماء في dedupeCatalogItems يبقي صفاً واحداً لكل عمل عبر
 * المصادر — فإن كان لإدخال WIT الحي بوسترٌ بينما إدخال المصدر القديم
 * من الفهرس بلا بوستر، يفوز WIT ويختفي مسلسل المصدر القديم من النتائج
 * رغم أن المستخدم كتب عنوانه حرفياً (فحص 2026-12-09: بحث
 * "dragon ball z" أرجع 41 نتيجة بلا مسلسل المصدر القديم بينما الـ API
 * يرجعه عادةً). العنوان التام الذي كتبه المستخدم يجب ألا يسقط
 * أبداً: أي مسلسل عنوانه الصارم يطابق الاستعلام الصارم ولم يبقَ
 * في القائمة المدمجة (برابطه) يُعاد إلحاقه — فيظهر العمل من كل
 * مصدر يقدّمه بدل أن يحجبه مصدر واحد. لا يمسّ غير المسلسلات ولا
 * يكرّر رابطاً موجوداً أصلاً.
 */
/**
 * ترشيح صلة خفيف لنتائج البحث الحي (2026-12-13): بحث المصدر القديم الحي
 * يرجع نتائج لا علاقة لها بالاستعلام ("Futsutsuka na Akujo…" لبحث
 * "naruto shippuden"). استعلام لاتيني من كلمتين فأكثر + عنوان لاتيني
 * بلا أي رمز مشترك (بعد طيّ الحروف المضاعفة) = خردة تُسقط.
 * العناوين العربية والاستعلامات العربية/الأحادية لا تُمس
 * (اختصارات مثل "dbz" تبقى).
 */
export function filterIrrelevantLiveResults(results, query) {
  const items = Array.isArray(results) ? results : [];
  const queryTokens = normalizeSeriesName(query).split(" ").filter(Boolean);
  const latinQuery = queryTokens.length >= 2 && queryTokens.every((t) => /^[a-z0-9]+$/.test(t));
  if (!latinQuery) return items;
  const fold = (t) => t.replace(/(.)\1+/g, "$1");
  const foldedQuery = queryTokens.map(fold);
  return items.filter((item) => {
    const title = String((item && item.title) || "");
    // عنوان عربي خالص يبقى؛ أما لاتيني بلفافة عربية ("… مترجم")
    // فيُحكم على رموزه اللاتينية وحدها.
    const latinPart = title.replace(/[\u0600-\u06FF]+/g, " ");
    if (!/[a-z]/i.test(latinPart)) return true;
    const titleTokens = normalizeSeriesName(latinPart).split(" ").filter(Boolean).map(fold);
    return foldedQuery.some((qt) =>
      titleTokens.some(
        (tt) => tt === qt || (qt.length >= 3 && tt.length >= 3 && (tt.startsWith(qt) || qt.startsWith(tt)))
      )
    );
  });
}

export function ensureExactTitleSeries(allItems, merged, query) {
  const exactTitle = foldedTitleKey(query);
  const out = Array.isArray(merged) ? merged : [];
  if (!exactTitle) return out;
  const seenUrls = new Set(
    out.map((item) => String((item && item.url) || "").toLowerCase().replace(/\/+$/, ""))
  );
  // صف واحد بالعنوان التام لكل مصدر يكفي: المصدر نفسه قد يحمل
  // صفحتين للعمل نفسه (AnimXin: /shrouding-the-heavens/ و
  // /anime/shrounding-the-heavens/ بعنوان واحد) فاستعادة الاثنتين
  // تُظهر العمل مكرراً (فحص 2026-12-13). الاستعادة لتمثيل مصدر
  // غائب، لا لتكرار مصدر حاضر.
  const representedProviders = new Set();
  for (const item of out) {
    if (
      item &&
      typeof item === "object" &&
      item.kind === "series" &&
      item.providerId &&
      foldedTitleKey(item.title) === exactTitle
    ) {
      representedProviders.add(item.providerId);
    }
  }
  const extra = [];
  for (const item of Array.isArray(allItems) ? allItems : []) {
    if (!item || typeof item !== "object" || item.kind !== "series" || !item.url) continue;
    if (foldedTitleKey(item.title) !== exactTitle) continue;
    if (item.providerId && representedProviders.has(item.providerId)) continue;
    const urlKey = String(item.url).toLowerCase().replace(/\/+$/, "");
    if (!urlKey || seenUrls.has(urlKey)) continue;
    seenUrls.add(urlKey);
    if (item.providerId) representedProviders.add(item.providerId);
    extra.push(item);
  }
  return extra.length ? [...out, ...extra] : out;
}

/**
 * أسماء ملفات معروفة كشعارات/بدائل عامة للموقع لا بوسترات أعمال:
 * og:image لبعض صفحات المصدر القديم هو شعار الموقع نفسه (images.png
 * 225×225) فيظهر شعارٌ مكان بوستر المسلسل — يُسقط حتى لا يضلّل.
 */
const GENERIC_PLACEHOLDER_IMAGE_NAMES = new Set([
  "images.png",
  "logo.png",
  "logo.jpg",
  "default.png",
  "default.jpg",
  "no-image.png",
  "noimage.png",
  "placeholder.png",
    "site-logo.png",
]);

export function isGenericPlaceholderImage(url) {
  if (!url) return false;
  const clean = String(url).split("?")[0].split("#")[0];
  const name = clean.split("/").pop().toLowerCase();
  return GENERIC_PLACEHOLDER_IMAGE_NAMES.has(name);
}

/**
 * بوستر المسلسل من جسم صفحة المصدر: قالب المصدر القديم يضعه في
 * <div class="anime-thumbnail"><img src="..."> — وهو البوستر
 * الحقيقي للعمل، بينما og:image قد يكون شعار الموقع (انظر أعلاه).
 * يُرجع "" إن غابت الكتلة أو كان الرابط غير https.
 */
export function extractSeriesBodyPoster(html) {
  if (!html) return "";
  const match = String(html).match(
    /<div[^>]*class=["'][^"']*anime-thumbnail[^"']*["'][^>]*>\s*<img[^>]+src=["']([^"']+)/i
  );
  if (match && match[1]) {
    try {
      const resolved = new URL(match[1].trim());
      if (resolved.protocol === "https:") return resolved.href;
    } catch { /* يُجرَّب الاحتياطي أدناه */ }
  }
  // قالب WIT (witanime.onl): لا og:image ولا <img> للبوستر — الصورة
  // background-image في الستايل (touch-92-215x300.webp)، فكانت
  // بطاقات WIT بلا بوستر دائماً (بلاغ المالك 2026-12-13). أول
  // background-image https بصيغة صورة وليس شعاراً.
  for (const bg of String(html).matchAll(/background-image\s*:\s*url\(['"]?(https:\/\/[^'")]+)['"]?\)/gi)) {
    const candidate = bg[1].trim();
    if (!/\.(?:avif|gif|jpe?g|png|webp)(?:[?#]|$)/i.test(candidate)) continue;
    if (/logo|icon|favicon|placeholder/i.test(candidate)) continue;
    if (isGenericPlaceholderImage(candidate)) continue;
    try {
      const resolved = new URL(candidate);
      if (resolved.protocol === "https:") return resolved.href;
    } catch { /* التالي */ }
  }
  return "";
}

/**
 * Batch G (2026-12-09) — شبكة أمان أخيرة للعنوان التام في البحث:
 * ensureExactTitleSeries يستعيد المسلسل من allItems فقط، فإن فشل
 * البحث الحي وأخطأت تعبئة الفهرس (أو فشلت قراءة KV لحظياً) يختفي
 * المسلسل من النتائج رغم وجوده في الفهرس — كما رُصد في فحص المتصفح
 * 2026-12-09 (41 نتيجة بلا مسلسل المصدر القديم بينما الـ API يرجعه
 * عادةً وبه المسلسل). هنا يُفحص فهرس كل مصدر مفهرس غاب عنه صف
 * بالعنوان التام مباشرةً ويُلحق المسلسل إن وُجد، مع إعادة محاولة
 * واحدة لقراءة الفهرس عند فشلها (قراءة KV رخيصة). مصدر ظهر منه
 * صف بالعنوان التام لا يُفحص فهرسه أصلاً، فلا قراءة إضافية في
 * الحالة العادية.
 * loadIndexFn(providerId) => entries object (key -> {title, url}).
 */
export async function ensureExactTitleFromIndex(loadIndexFn, providerIds, query, results) {
  const exactTitle = foldedTitleKey(query);
  const out = Array.isArray(results) ? results : [];
  if (!exactTitle) return out;
  const queryNorm = normalizeSeriesName(query);
  const seenUrls = new Set(
    out.map((item) => String((item && item.url) || "").toLowerCase().replace(/\/+$/, ""))
  );
  // مصدر يُعدّ مُمثَّلاً إن ظهر منه صف بالعنوان التام أصلاً — يُفحص
  // فقط من غاب من المصادر المفهرسة (في فحص 2026-12-09 ظهر المسلسل
  // من WIT والمصدر القديم وغاب من المصدر القديم، فالفحص هنا يطال المصدر القديم
  // وحده لا كل المصادر).
  const represented = new Set();
  for (const item of out) {
    if (
      item &&
      typeof item === "object" &&
      item.kind === "series" &&
      item.providerId &&
      foldedTitleKey(item.title) === exactTitle
    ) {
      represented.add(item.providerId);
    }
  }
  const toCheck = (Array.isArray(providerIds) ? providerIds : []).filter(
    (providerId) => !represented.has(providerId)
  );
  if (!toCheck.length) return out;
  const loaded = await Promise.all(
    toCheck.map(async (providerId) => {
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          return { providerId, entries: await loadIndexFn(providerId) };
        } catch {
          if (attempt < 2) {
            try {
              await new Promise((res) => setTimeout(res, 200 * (attempt + 1)));
            } catch {
              /* لا شيء */
            }
          }
        }
      }
      return { providerId, entries: null };
    })
  );
  const appended = [];
  for (const { providerId, entries } of loaded) {
    if (!entries || typeof entries !== "object") continue;
    for (const [key, entry] of Object.entries(entries)) {
      if (!entry || typeof entry !== "object" || !entry.url) continue;
      const title = stripSlugGibberishSuffix(entry.title || "");
      const keyMatches = queryNorm && normalizeSeriesName(key) === queryNorm;
      if (foldedTitleKey(title) !== exactTitle && !keyMatches) continue;
      const urlKey = String(entry.url).toLowerCase().replace(/\/+$/, "");
      if (!urlKey || seenUrls.has(urlKey)) continue;
      seenUrls.add(urlKey);
      appended.push({
        title: title || String(key || ""),
        url: entry.url,
        kind: "series",
        providerId,
        fromIndex: true,
        thumbnail: "",
      });
    }
  }
  return appended.length ? [...out, ...appended] : out;
}

/**
 * اسم المسلسل من بطاقة حلقة في "أحدث الحلقات": بطاقات المصدر القديم تحمله
 * صراحة (seriesTitle)، أما غيرها فيُشتق بحذف جزء "الحلقة N" من العنوان.
 * عنوان بلا اسم مسلسل ("الحلقة 10" وحدها) يُرجع "" — لا يجوز دمجها مع
 * حلقة أخرى تحمل الرقم نفسه لمجرد تشابه الرقم.
 */
export function latestEpisodeSeriesTitle(episode) {
  if (episode && typeof episode.seriesTitle === "string" && episode.seriesTitle.trim()) {
    return episode.seriesTitle.trim();
  }
  let series = String((episode && episode.title) || "")
    .replace(/\s*(?:episode|ep|الحلقة|حلقة)\s*[-#:–—]?\s*\d{1,4}.*$/i, "")
    .trim();
  series = series
    .replace(/^(?:episode|ep|الحلقة|حلقة)\s*[-#:–—]?\s*\d{1,4}\s*[-–—:]?\s*/i, "")
    .trim();
  // "Touch — الحلقة 69" تترك "Touch —" بعد قص رقم الحلقة، فلا
  // تطابق عنوان المسلسل ولا تُدمج الحلقة الأحدث في قائمته
  // (Touch 69 غير قابلة للوصول — فحص 2026-12-13).
  series = series.replace(/[\s\-–—:|]+$/, "").trim();
  return series;
}


/**
 * إزالة تكرار فهرس المكتبة (series:index) عبر المصادر: العمل نفسه تحت
 * معرّفين من مصدرين مختلفين إدخال واحد، ويُفضَّل الأعلى حلقات ثم صاحب
 * البوستر. قراءة فقط — لا تحذف مفاتيح KV، فالاستيراد ينظّفها أصلاً.
 */
export function dedupeSeriesIndexEntries(entries) {
  const seen = new Map();
  const out = [];
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!entry || typeof entry !== "object") continue;
    const key = normalizeSeriesName(entry.title);
    if (!key) {
      out.push(entry);
      continue;
    }
    const prev = seen.get(key);
    if (!prev) {
      seen.set(key, entry);
      out.push(entry);
      continue;
    }
    const prevCount = typeof prev.episodeCount === "number" ? prev.episodeCount : 0;
    const nextCount = typeof entry.episodeCount === "number" ? entry.episodeCount : 0;
    const prevWit = prev.providerId === "witanime";
    const nextWit = entry.providerId === "witanime";
    const better =
      (nextWit && !prevWit) ||
      (prevWit === nextWit && (nextCount > prevCount ||
        (nextCount === prevCount && entry.thumbnail && !prev.thumbnail)));
    if (better) {
      seen.set(key, entry);
      out[out.indexOf(prev)] = entry;
    }
  }
  return out;
}

/**
 * بوستر مسلسل من صفحته نفسها (og:image): صفحة القائمة (/anime/) نصية
 * بلا صور، فتُجلب الصورة من صفحة المسلسل للإدخالات بلا بوستر فقط.
 * تُرجع "" عند أي فشل — البوستر تحسين، لا يُفشل التصفح.
 */
export async function fetchSeriesPoster(providerId, seriesUrl, fetchImpl = fetch) {
  const meta = await fetchSeriesMeta(providerId, seriesUrl, fetchImpl);
  return meta.thumbnail || "";
}

/**
 * بيانات صفحة مسلسل واحدة (بوستر + عدد الحلقات) من المصدر نفسه:
 * تُستخدم لملء بطاقات قوائم التصفح التي لا تحمل بوستراً ولا عدد
 * حلقات. تُرجع { thumbnail, episodeCount } مع 0/"" عند أي فشل.
 */
export async function fetchSeriesMeta(providerId, seriesUrl, fetchImpl = fetch) {
  const provider = safeProvider(providerId);
  if (!provider) return { thumbnail: "", episodeCount: 0 };
  let requested;
  try { requested = new URL(seriesUrl); } catch { return { thumbnail: "", episodeCount: 0 }; }
  if (requested.protocol !== "https:" || !isAllowedProviderHost(provider, requested.hostname)) {
    return { thumbnail: "", episodeCount: 0 };
  }
  const orderedMirrors = [
    requested.origin,
    ...provider.mirrors.filter((mirror) => new URL(mirror).hostname !== requested.hostname),
  ];
  const candidatePaths = [requested.pathname + requested.search + requested.hash];
  let bestEpisodeCount = 0;
  for (const path of candidatePaths) {
    for (const origin of orderedMirrors) {
      const candidate = new URL(path, origin);
      try {
        const response = await fetchImpl(candidate.toString(), catalogFetchOptions());
        if (!response.ok) continue;
        const finalUrl = response.url || candidate.toString();
        if (!isAllowedProviderHost(provider, new URL(finalUrl).hostname)) continue;
        const html = await response.text();
        const imageMatch =
          html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)/i) ||
          html.match(/<meta[^>]+property=["']twitter:image["'][^>]+content=["']([^"']+)/i);
        const raw = decodeEntities(imageMatch && imageMatch[1] || "").trim();
        let thumbnail = "";
        if (raw) {
          try {
            const resolved = new URL(raw, finalUrl);
            if (resolved.protocol === "https:") thumbnail = resolved.href;
          } catch { /* بلا بوستر */ }
        }
        if (!thumbnail) {
          // WIT .onl: صفحة المسلسل بلا og:image — البوستر خلفية CSS على
          // <div class="image"> داخل بطاقة <div class="anime-card"> في
          // الشريط الجانبي (215×300)، بينما صور الحلقات بانر 270×165.
          const cardBg = html.match(/<div[^>]*class=["'][^"']*anime-card[^"']*["'][\s\S]{0,800}?background-image\s*:\s*url\(\s*['"]?(https?:[^'")]+)['"]?\s*\)/i);
          const bgRaw = decodeEntities(cardBg ? cardBg[1] : "").trim();
          if (bgRaw) {
            try {
              const resolved = new URL(bgRaw, finalUrl);
              if (resolved.protocol === "https:") thumbnail = resolved.href;
            } catch { /* بلا بوستر */ }
          }
        }
        if (!thumbnail) {
          // ملاذ أخير: أول خلفية CSS بمقاس بورتريه (الارتفاع أكبر من
          // العرض) في الصفحة — بوستر المسلسل لا بانر الحلقات.
          const bgAll = [...html.matchAll(/background-image\s*:\s*url\(\s*['"]?(https?:[^'")]+)['"]?\s*\)/gi)];
          for (const bg of bgAll) {
            const size = String(bg[1] || "").match(/-(\d+)x(\d+)\.(?:webp|jpe?g|png|gif)(?:[?#]|$)/i);
            if (size && Number(size[2]) > Number(size[1])) {
              try {
                const resolved = new URL(bg[1], finalUrl);
                if (resolved.protocol === "https:") { thumbnail = resolved.href; break; }
              } catch { /* التالي */ }
            }
          }
        }
        const episodeCount = extractSeriesEpisodes(html, finalUrl, providerId).length;
        if (episodeCount > bestEpisodeCount) bestEpisodeCount = episodeCount;
        if (thumbnail) return { thumbnail, episodeCount };
      } catch {
        continue;
      }
    }
  }
  return { thumbnail: "", episodeCount: bestEpisodeCount };
}

export async function fetchProviderBrowse(providerId, fetchImpl = fetch) {
  const provider = safeProvider(providerId);
  if (!provider) throw new Error("مصدر التصفح غير معروف.");
  const errors = [];
  // إزالة التكرار بالسلَغ لا بالرابط الكامل: المسلسل نفسه يظهر بصيغ
  // مختلفة (/slug/ و /anime/slug/ وعلى مرايا مختلفة) فتتكرر بطاقته.
  // عند الدمج يُفضَّل الإدخال الذي يحمل بوستراً، ثم الأطول عنواناً.
  const seriesBySlug = new Map();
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
          errors.push(origin + browsePath + " redirected outside configured mirrors (" + finalHost + ")");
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
          const slug = seriesSlugFromUrl(providerId, link.url) || link.url;
          const existing = seriesBySlug.get(slug);
          if (!existing) {
            seriesBySlug.set(slug, {
              providerId,
              title: link.title,
              url: link.url,
              thumbnail: link.thumbnail || "",
              kind: "series",
            });
          } else if (!existing.thumbnail && link.thumbnail) {
            seriesBySlug.set(slug, {
              providerId,
              title: link.title,
              url: link.url,
              thumbnail: link.thumbnail,
              kind: "series",
            });
          } else if (!existing.thumbnail && !link.thumbnail && link.title.length > existing.title.length) {
            existing.title = link.title;
          }
        }
        if (foundOnPage > 0) break;
      } catch (error) {
        errors.push(origin + browsePath + " " + (error && error.name === "TimeoutError" ? "timeout" : "unreachable"));
      }
    }
  }
  const series = [...seriesBySlug.values()].map((item) => {
    if (!item.thumbnail) {
      const slug = seriesSlugFromUrl(providerId, item.url);
      if (slug && thumbBySlug.has(slug)) item.thumbnail = thumbBySlug.get(slug);
    }
    return item;
  });
  // إزالة التكرار بالاسم المطبَّع: المسلسل نفسه قد يظهر بسلَغين مختلفين
  // (صفحة بديلة، أو لاحقة "-indonesia-english-sub") فيتكرر عنوانه.
  // يُبقي الإدخال الذي يحمل بوستراً، ثم الأطول عنواناً. وإدخالات الموسم
  // المنفصلة ("Black Clover 2nd Season" بجانب "Black Clover") تُدمج
  // بالاسم الأساسي، ويُبقي عنوان القاعدة لا عنوان الموسم.
  const byName = new Map();
  const seasonsByKey = new Map();
  for (const item of series) {
    // الاسم الأساسي من العنوان نفسه لا من السلَغ: سلَغ المصدر قد يختلف
    // إملائياً عن العنوان ("mortals" مقابل "mortal's") فيفكّ دمجاً
    // صحيحاً، بينما لاحقة الموسم في العنوان نفسه دليل دمج آمن.
    const base = baseSeriesTitle(item.title, "");
    const key = normalizeSeriesName(base || item.title);
    if (!key) continue;
    // المواسم تُحفظ جانباً لتُرفق ببطاقة العمل الواحدة (منتقي مواسم)
    // بدل ضياع روابطها في الدمج — المفتاح بالعنوان لا بالسلَغ.
    const list = seasonsByKey.get(key) || [];
    const entry = seasonEntryFromItem(item);
    if (!list.some((s) => s.season === entry.season && s.url === entry.url)) list.push(entry);
    seasonsByKey.set(key, list);
    const existing = byName.get(key);
    if (!existing) {
      byName.set(key, item);
      continue;
    }
    const itemIsBase = normalizeSeriesName(item.title) === key;
    const existingIsBase = normalizeSeriesName(existing.title) === key;
    if (itemIsBase && !existingIsBase) {
      // عنوان القاعدة وصل بعد عنوان موسم: يُبقي القاعدة ويورث البوستر.
      byName.set(key, { ...item, thumbnail: item.thumbnail || existing.thumbnail });
    } else if (!existingIsBase && !itemIsBase) {
      // موسمان مختلفان بلا عنوان قاعدة: يُفضَّل صاحب البوستر.
      if (!existing.thumbnail && item.thumbnail) byName.set(key, item);
      else if (!existing.thumbnail && !item.thumbnail && item.title.length > existing.title.length) {
        existing.title = item.title;
      }
    } else if (!existing.thumbnail && item.thumbnail) {
      // عنوان القاعدة موجود أصلاً: يُكمل البوستر فقط دون تغيير العنوان.
      existing.thumbnail = item.thumbnail;
    }
  }
  let deduped = [...byName.values()];
  // إرفاق المواسم المحفوظة جانباً ببطاقة العمل الواحدة: تُرفق فقط
  // عندما تحوي المجموعة رقم موسم واحداً على الأقل وإدخالين أو أكثر —
  // إدخالان بلا أرقام مواسم (تهجئتان لنفس العنوان) يبقيان بطاقة واحدة
  // بلا منتقي مواسم، لا منتقياً بوهمي "الصفحة الأساسية" مرتين.
  for (const [key, kept] of byName) {
    const list = seasonsByKey.get(key) || [];
    if (!list.some((s) => s.season !== null) || list.length < 2) continue;
    const unique = new Map();
    for (const s of list) {
      const ukey = (s.season === null ? "base" : "s" + s.season) + "|" + s.url;
      const prev = unique.get(ukey);
      if (!prev || (!prev.thumbnail && s.thumbnail)) unique.set(ukey, s);
    }
    const seasons = sortSeasonEntries([...unique.values()]);
    if (seasons.length >= 2) kept.seasons = seasons;
  }
  // دمج أخير بالعنوان المُجذَّر (لا بالسلَغ): موسم واحد بتهجئتين
  // ("Mortals" مقابل "Mortal's") بطاقة واحدة بمنتقي مواسم موحّد.
  deduped = groupSeasonEntries(deduped);
  // البوسترات وعدد الحلقات المفقودة: صفحة القائمة (/anime/) نصية بلا
  // صور ولا أعداد — تُجلب من صفحة المسلسل نفسه للإدخالات الناقصة
  // (متوازٍ، ومخزَّن ساعة عبر كاش التصفح فلا يتكرر مع كل فتح).
  // بطاقة عمل بمواسم مرفقة (Martial Universe) كان عددها عدد الموسم
  // الممثل وحده (12) — يُجمع عدد كل موسم حتى يعكس العدد العمل كله.
  const missingMeta = deduped.filter((item) => !item.thumbnail || typeof item.episodeCount !== "number" || (Array.isArray(item.seasons) && item.seasons.length >= 2));
  if (missingMeta.length) {
    const filled = await Promise.all(
      missingMeta.map(async (item) => {
        const meta = await fetchSeriesMeta(providerId, item.url, fetchImpl);
        let total = meta.episodeCount || 0;
        if (Array.isArray(item.seasons) && item.seasons.length >= 2) {
          const seasonMetas = await Promise.all(
            item.seasons
              .filter((s) => s && s.url && s.url !== item.url)
              .map((s) => fetchSeriesMeta(providerId, s.url, fetchImpl).catch(() => ({ thumbnail: "", episodeCount: 0 })))
          );
          for (const sm of seasonMetas) total += sm.episodeCount || 0;
        }
        return { url: item.url, meta: { thumbnail: meta.thumbnail, episodeCount: total } };
      })
    );
    const metaByUrl = new Map(filled.map((f) => [f.url, f.meta]));
    deduped = deduped.map((item) => {
      const meta = metaByUrl.get(item.url);
      if (!meta) return item;
      const hasSeasons = Array.isArray(item.seasons) && item.seasons.length >= 2;
      return {
        ...item,
        thumbnail: item.thumbnail || meta.thumbnail || "",
        episodeCount: hasSeasons
          ? (meta.episodeCount > 0 ? meta.episodeCount : (typeof item.episodeCount === "number" ? item.episodeCount : meta.episodeCount))
          : (typeof item.episodeCount === "number" ? item.episodeCount : meta.episodeCount),
      };
    });
  }
  const finalSeries = deduped.slice(0, 60);
  return {
    providerId,
    providerName: provider.name,
    kind: provider.kind || null,
    series: finalSeries,
    fetchedAt: new Date().toISOString(),
    error: finalSeries.length ? null : (errors.join("; ") || "لا توجد مسلسلات في قوائم المصدر."),
  };
}

/**
 * لغات الترجمة المتاحة لفيديو Dailymotion عبر واجهة Dailymotion العامة
 * (بلا مفتاح): GET /video/<id>/subtitles?fields=language — تُعيد قائمة
 * اللغات (مثلاً ar للعربية). أي فشل (شبكة/حجب/فيديو بلا ترجمة) يرجع
 * قائمة فارغة — عدم وجود معلومة لا يعني عدم وجود ترجمة، فيُعامل
 * المشغل كغير معروف لا كمرفوض.
 */
export async function fetchDmSubtitleLanguages(dailymotionVideoId, fetchImpl = fetch) {
  if (!dailymotionVideoId || typeof dailymotionVideoId !== "string") return [];
  try {
    const response = await fetchImpl(
      "https://www.dailymotion.com/player/metadata/video/" + encodeURIComponent(dailymotionVideoId),
      { method: "GET", redirect: "follow", signal: AbortSignal.timeout(4000) }
    );
    if (!response.ok) return [];
    const data = await response.json();
    const tracks = data && data.subtitles && data.subtitles.data ? data.subtitles.data : {};
    return Object.keys(tracks).map((key) => key.split("-")[0]);
  } catch {
    return [];
  }
}

/**
 * التحقق من المشغلات المستخرجة قبل عرضها:
 * - فيديو Dailymotion يُفحص عبر oEmbed العام: 404 تعني أن الفيديو محذوف
 *   فيُحذف من القائمة؛ أي خطأ شبكي آخر يُبقي المشغل (قد يكون الحجب مؤقتاً).
 * - فيديو Dailymotion يُفحص أيضاً عبر واجهة Dailymotion العامة
 *   (?fields=private,status): فيديو خاص (private) لا يعمل في التضمين
 *   إطلاقاً — المشغّل يفتح لكنه يرد "Unable to play media" — وفيديو
 *   محذوف/مقيّد (404/403 أو status غير published) يُحذف كذلك. oEmbed
 *   وحدها لا تكفي: ترجع 200 حتى للفيديوهات الخاصة. أي خطأ شبكي في هذا
 *   الفحص يُبقي المشغل (قد يكون الحجب مؤقتاً).
 * - لكل فيديو Dailymotion تُفحص لغات ترجمته عبر واجهة Dailymotion العامة:
 *   المشغل الذي يحمل مساراً عربياً (hasArabicTrack) يُقدَّم على غيره،
 *   لأن ترجمته التلقائية مضبوطة على الفيديو نفسه (لا إزاحة توقيت).
 * - Videa لا يوفر نقطة تحقق عامة، فيُقبل كما هو ويُترك للتبديل اليدوي.
 * - الترتيب: المتحقَّق منها أولاً، ثم من يحمل عربياً، فالمشغل الافتراضي
 *   هو الأرجح للعمل وللترجمة معاً.
 */
/**
 * مشغّلات iframe العامة (Ok.ru / Rumble / Share4Max): لا واجهة تحقق
 * لها، فيُفحص رابط التضمين نفسه بـ HEAD (ثم GET عند 405/501):
 * 404/410/403 تعني أن الفيديو محذوف/منتهٍ فيُحذف المشغل حتماً
 * (Rumble يعيد 410 للفيديو المحذوف، كما في Shrouding 150)، وأي خطأ
 * شبكي أو حالة أخرى تُبقي المشغل (fail-open — قد يكون الحجب مؤقتاً).
 */
const GENERIC_IFRAME_PLAYER_TYPES = ["okru", "rumble", "odysee", "embed", "videa"];

export function isGenericIframePlayerType(playerType) {
  return GENERIC_IFRAME_PLAYER_TYPES.includes(playerType);
}

/**
 * مشغل محظور نهائياً بأمر المالك (2026-12-14): Share4Max (صفحة
 * مصادر داخلية بايظة تخطف النقرة لإعلانات) وMp4upload (يمنع
 * التضمين). لا يُستخرج ولا يُحلّ ولا يُعرض من أي مصدر — الحظر في
 * الاستخراج نفسه، لا في الدمج وحده، حتى لا يستهلك خانة حلّ سيرفر
 * ويزاحم Ok.ru/Videa.
 */
export function isBannedPlayer(player) {
  if (!player || typeof player !== "object") return true;
  const hay = [
    player.playerType,
    player.label,
    player.serverName,
    player.sourceServerName,
    player.embedUrl,
  ].join(" ").toLowerCase();
  return /share4max|mp4upload|\.shop(?:\/|$)/.test(hay);
}

/**
 * مشغل لا يصلح افتراضياً على هاتف المالك أبداً: Mega/MegaMax لا
 * يعملان أصلاً، وOk.ru محظور من المؤلف في حلقات WIT، وأي مشغل
 * ثبت حجبه بفحص التضمين (blocked). تبقى اختيارات يدوية لاحقة
 * فقط — الصفحة لا تفتح عليها تلقائياً.
 */
export function isBadDefaultPlayer(player) {
  if (!player || typeof player !== "object") return true;
  if (isBannedPlayer(player)) return true;
  if (player.blocked === true) return true;
  const server = String(player.serverName || "").trim().toLowerCase();
  const label = String(player.label || "").trim().toLowerCase();
  const embed = String(player.embedUrl || "").toLowerCase();
  if (/megamax/.test(server + " " + label + " " + embed)) return true;
  if (embed.includes("mega" + ".nz") || /^mega(\s*\d*)?$/.test(server) || label === "mega") return true;
  if (player.playerType === "okru") return true;
  return false;
}

const DROPPED_REASON_LABELS = {
  private: "خاص (private)",
  deleted: "محذوف (404)",
  unpublished: "غير منشور",
  gone: "محذوف (410)",
  forbidden: "محظور (403)",
  blocked: "محظور (حقوق نشر أو تحدي تحقق)",
};

// علامات في جسم صفحة التضمين تدل أن الفيديو محظور رغم أن HTTP يعيد
// 200 (Ok.ru يعيد 200 مع stub "محظور بسبب حقوق النشر"، وصفحة تحدي
// Cloudflare تعيد 200/403 مع "Just a moment" — كلاهما لا يُشغَّل).
const GENERIC_EMBED_BLOCK_MARKERS = [
  "copyrightsRestricted",
  "Видео заблокировано",
  "Video has been blocked",
  "blocked due to author",
  "has not been found or is blocked",
  "author of this video",
  "This content is blocked",
  "content is blocked. Contact the site owner",
];
const GENERIC_EMBED_CHALLENGE_MARKERS = [
  "challenges.cloudflare.com",
  "Just a moment",
];

// قراءة مقيّدة من جسم الرد (128KB تكفي لعلامات الحظر) حتى لا يُقرأ
// كامل صفحة تضمين ثقيلة بحثاً عن سطر واحد.
async function readBoundedBody(response, maxBytes = 128 * 1024) {
  try {
    if (response && response.body && typeof response.body.getReader === "function") {
      const reader = response.body.getReader();
      const chunks = [];
      let total = 0;
      while (total < maxBytes) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) { chunks.push(value); total += value.length; }
      }
      try { await reader.cancel(); } catch { /* يُتجاهل */ }
      const out = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.length; }
      return new TextDecoder().decode(out);
    }
  } catch { /* يقع للبديل النصي */ }
  try {
    const text = await response.text();
    return String(text || "").slice(0, maxBytes);
  } catch { return ""; }
}

async function probeGenericEmbed(embedUrl, fetchImpl, player = null) {
  let response;
  try {
    response = await fetchImpl(embedUrl, {
      method: "GET",
      redirect: "follow",
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    return { keep: true, verified: false };
  }
  const status = typeof response.status === "number" ? response.status : 0;
  // مشغلات embed العامة (Voe/Uqload/Dood/Sendvid...) لم تكن تُفحص
  // أصلاً فكانت تفتح افتراضياً وهي 404/تحدي Cloudflare (Voe في
  // One Piece 1180 وDood في Tensei — فحص حي 2026-12-17). تُفحص
  // الآن، لكن نتيجتها السلبية لا تحذفها: قد تعمل في متصفح الهاتف
  // رغم حجب فحص السيرفر، فتبقى اختياراً يدوياً أخيراً موسوماً
  // blocked ولا تكون افتراضية أبداً. Ok.ru/Rumble/Odysee المحظورة
  // تُسقط كما كانت — حظرها مثبت على الهاتف نفسه.
  const keepBlocked = player && player.playerType === "embed";
  const blockedDecision = (reason) => keepBlocked
    ? { keep: true, verified: false, blocked: true, reason }
    : { keep: false, reason };
  if (status === 404) return blockedDecision("deleted");
  if (status === 410) return blockedDecision("gone");
  // تضمين محظور يعيد 200 بجسم يحمل علامة الحظر — فحص الحالة وحده
  // كان يمرّره "متحقَّقاً" فيُعرض أول مشغل بلا فيديو (Cyberpunk ep 1
  // على Ok.ru: "Video has been blocked due to author's rights").
  const xfo = String(response.headers && response.headers.get ? response.headers.get("x-frame-options") || "" : "").toLowerCase();
  const csp = String(response.headers && response.headers.get ? response.headers.get("content-security-policy") || "" : "").toLowerCase();
  if (xfo.includes("deny") || xfo.includes("sameorigin") || /frame-ancestors\s+(?:'none'|'self')/.test(csp)) {
    return blockedDecision("blocked");
  }
  const body = await readBoundedBody(response);
  if (GENERIC_EMBED_BLOCK_MARKERS.some((m) => body.includes(m))) return blockedDecision("blocked");
  if (GENERIC_EMBED_CHALLENGE_MARKERS.some((m) => body.includes(m))) {
    return blockedDecision("blocked");
  }
  if (response.ok) return { keep: true, verified: true };
  // 403 على رابط تضمين عام ليست دليل حذف — غالباً جدار بوت يمنع
  // فحص GET من IP السيرفر بينما الفيديو يعمل في المتصفح (Rumble
  // أعاد 403 من الـ Worker لفيديو يعيد 200 من المتصفح، 2026-12-08).
  // يُبقى المشغل غير متحقَّق منه بدل إسقاطه؛ الحذف الحقيقي 404/410،
  // والمحظور يُكشف من جسم الرد أعلاه لا من الحالة.
  return { keep: true, verified: false };
}

/**
 * التحقق من المشغلات المستخرجة قبل عرضها (نسخة مفصّلة):
 * تُرجع { players, dropped } حيث dropped سجل لكل مشغل أُسقط
 * { playerType, videoId, reason, reasonLabel } حتى تُقال أسباب
 * الفشل بصراحة في رسالة الخطأ بدل "لا يوجد مشغل".
 * - فيديو Dailymotion يُفحص عبر oEmbed العام: 404 تعني أن الفيديو محذوف
 *   فيُحذف من القائمة؛ أي خطأ شبكي آخر يُبقي المشغل (قد يكون الحجب مؤقتاً).
 * - فيديو Dailymotion يُفحص أيضاً عبر واجهة Dailymotion العامة
 *   (?fields=private,status): فيديو خاص (private) لا يعمل في التضمين
 *   إطلاقاً — المشغّل يفتح لكنه يرد "Unable to play media" — وفيديو
 *   محذوف/مقيّد (404/403 أو status غير published) يُحذف كذلك. oEmbed
 *   وحدها لا تكفي: ترجع 200 حتى للفيديوهات الخاصة. أي خطأ شبكي في هذا
 *   الفحص يُبقي المشغل (قد يكون الحجب مؤقتاً).
 * - لكل فيديو Dailymotion تُفحص لغات ترجمته عبر واجهة Dailymotion العامة:
 *   المشغل الذي يحمل مساراً عربياً (hasArabicTrack) يُقدَّم على غيره،
 *   لأن ترجمته التلقائية مضبوطة على الفيديو نفسه (لا إزاحة توقيت).
 * - مشغّلات iframe العامة (Ok.ru / Rumble / Share4Max) تُفحص برابط
 *   التضمين نفسه (انظر probeGenericEmbed أعلاه): جسم الرد يُفحص
 *   بحثاً عن علامات الحظر (Ok.ru محظور حقوق نشر يعيد 200) وعن
 *   صفحة تحدي Cloudflare (Rumble متحدٍّ يعيد 403/200 بلا فيديو) —
 *   كلاهما يُسقط المشغل بدل عرضه أولاً بلا فيديو.
 * - Videa لا يوفر نقطة تحقق عامة، فيُقبل كما هو ويُترك للتبديل اليدوي.
 * - الترتيب: المتحقَّق منها أولاً، ثم من يحمل عربياً، ثم موثوقية نوع
 *   المشغل (Ok.ru ثم Videa ثم Dailymotion ثم Rumble ثم Odysee ثم
 *   Share4Max — Odysee ثبت عدم تشغيله فيلم Imperial Path بينما
 *   Ok.ru 2 شغّله، 2026-12-08)، فالمشغل الافتراضي هو الأرجح للعمل
 *   وللترجمة معاً.
 */
export async function validatePlayersDetailed(players, fetchImpl = fetch) {
  const dropped = [];
  const drop = (player, reason) => {
    dropped.push({
      playerType: player.playerType,
      videoId: playerVideoKey(player).split(":").slice(1).join(":"),
      reason,
      reasonLabel: DROPPED_REASON_LABELS[reason] || reason,
    });
    return null;
  };
  const checked = await Promise.all(
    (Array.isArray(players) ? players : []).map(async (player) => {
      if (!player || typeof player !== "object") return null;
      if (isBannedPlayer(player)) return drop(player, "blocked");
      if (player.playerType === "dailymotion" && player.dailymotionVideoId) {
        const [oembed, languages, dmAccess] = await Promise.all([
          (async () => {
            try {
              const response = await fetchImpl(
                "https://www.dailymotion.com/services/oembed?url=" +
                  encodeURIComponent("https://www.dailymotion.com/video/" + player.dailymotionVideoId),
                { method: "GET", redirect: "follow", signal: AbortSignal.timeout(4000) }
              );
              if (response.status === 404) return null;
              return { verified: response.ok };
            } catch {
              return { verified: false };
            }
          })(),
          fetchDmSubtitleLanguages(player.dailymotionVideoId, fetchImpl),
          // واجهة الفيديو العامة: خاص/محذوف/مقيّد يُحذف حتماً؛ خطأ شبكي
          // يُبقي المشغل (fail-open) كما في فحص oEmbed.
          (async () => {
            try {
              const response = await fetchImpl(
                "https://api.dailymotion.com/video/" + encodeURIComponent(player.dailymotionVideoId) + "?fields=private,status",
                { method: "GET", redirect: "follow", signal: AbortSignal.timeout(4000) }
              );
              if (response.status === 404) return { dropReason: "deleted" };
              if (response.status === 403) return { dropReason: "forbidden" };
              if (!response.ok) return { restricted: false };
              let data = {};
              try { data = await response.json(); } catch { data = {}; }
              if (data && data.private === true) return { dropReason: "private" };
              if (data && typeof data.status === "string" && data.status !== "published") return { dropReason: "unpublished" };
              return { restricted: false };
            } catch {
              return { restricted: false };
            }
          })(),
        ]);
        if (oembed === null) return drop(player, "deleted");
        const isMultisub = languages.includes("ar");
        if (dmAccess && dmAccess.dropReason && !(dmAccess.dropReason === "private" && isMultisub)) {
          return drop(player, dmAccess.dropReason);
        }
        return {
          ...player,
          verified: oembed.verified,
          subtitleLanguages: languages,
          hasArabicTrack: isMultisub,
          label: isMultisub ? "Dailymotion MultiSub" : player.label,
        };
      }
      if (isGenericIframePlayerType(player.playerType) && player.embedUrl) {
        const decision = await probeGenericEmbed(player.embedUrl, fetchImpl, player);
        if (!decision.keep) return drop(player, decision.reason);
        return {
          ...player,
          // Mega يرد 200 على فحص السيرفر لكنه لا يعمل على
          // الهاتف — لا علامة تحقق مضللة.
          verified: decision.verified === true &&
            !/megamax|mega\.nz/i.test(String(player.serverName || "") + " " + String(player.label || "") + " " + String(player.embedUrl || "")),
          blocked: decision.blocked === true,
          subtitleLanguages: [],
          hasArabicTrack: false,
        };
      }
      if (player.playerType === "yandex" && player.embedUrl) {
        // يُعرض فقط عند نجاح فحص Range في resolveYandexPlayer؛ هنا
        // يُحفَظ التحقق كما هو بلا إعادة فحص، وغير المتحقَّق يُسقط.
        if (player.verified === true) {
          return { ...player, verified: true, subtitleLanguages: [], hasArabicTrack: false };
        }
        return drop(player, "gone");
      }
      return { ...player, verified: false, blocked: false, subtitleLanguages: [], hasArabicTrack: false };
    })
  );
  const kept = checked.filter(Boolean);
  // موثوقية نوع المشغل عند تساوي التحقق والعربي (Batch C Push 3):
  // Odysee أسفل Ok.ru — ثبت عدم تشغيله فيلم Imperial Path بينما
  // Ok.ru 2 شغّله؛ Rumble أسفل Dailymotion — تحدي Cloudflare جمّد
  // Shrouding ep 192 عند 0:00 في فحص المتصفح.
  const PLAYER_TYPE_RANK = {
    okru: 0,
    videa: 1,
    yandex: 1,
    dailymotion: 2,
    embed: 3,
    rumble: 4,
    odysee: 5,
  };
  kept.sort(
    (a, b) =>
      (a.blocked === true ? 1 : 0) - (b.blocked === true ? 1 : 0) ||
      (b.verified === true ? 1 : 0) - (a.verified === true ? 1 : 0) ||
      (b.hasArabicTrack ? 1 : 0) - (a.hasArabicTrack ? 1 : 0) ||
      (PLAYER_TYPE_RANK[a.playerType] ?? 5) - (PLAYER_TYPE_RANK[b.playerType] ?? 5)
  );
  return { players: kept, dropped };
}

export async function validatePlayers(players, fetchImpl = fetch) {
  const detailed = await validatePlayersDetailed(players, fetchImpl);
  return detailed.players;
}

/**
 * فك قيمة خيار مرآة (mirror <select>): قد تكون مقطع HTML مشفّر base64
 * يحوي <iframe>، أو رابطاً مباشراً، أو مقطع HTML خاماً. تُرجع روابط
 * الـ src المستخرجة (أو الرابط نفسه) أو [].
 */
function decodeMirrorOptionValue(rawValue) {
  const value = String(rawValue || "").trim();
  if (!value) return [];
  const srcsFromHtml = (html) => {
    const out = [];
    const pattern = /<iframe\b[^>]*?src\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))[^>]*>/gi;
    let m;
    while ((m = pattern.exec(html))) {
      const src = decodeEntities(m[1] || m[2] || m[3] || "").trim();
      if (src) out.push(src);
    }
    return out;
  };
  if (/<iframe/i.test(value)) return srcsFromHtml(value);
  if (/^https?:\/\//i.test(value)) return [value];
  // base64 لقطعة HTML (كما في صفحات AnimXin القديمة) أو لرابط.
  try {
    const decoded = atob(value.replace(/\s+/g, ""));
    if (/<iframe/i.test(decoded)) return srcsFromHtml(decoded);
    if (/^https?:\/\//i.test(decoded.trim())) return [decoded.trim()];
  } catch {
    // ليست base64 صالحة — تُتجاهل.
  }
  return [];
}

/**
 * مفتاح إزالة تكرار موحّد للمشغّل: نفس النوع ونفس معرّف الفيديو
 * مشغّل واحد، مهما اختلف معرّف المشغّل (playerId) أو مصدره.
 */
export function playerVideoKey(player) {
  if (!player || typeof player !== "object") return "";
  // MegaMax يعرض الفيديو نفسه بصيغتين (/iframe/<id> و/e/<id>) —
  // مفتاح واحد بالمعرّف حتى لا يظهر شيبان لنفس المشغل البايظ.
  const embedUrl = String(player.embedUrl || "");
  const megamax = embedUrl.match(/^https:\/\/megamax\.me\/(?:iframe|e)\/([A-Za-z0-9_-]+)/i);
  return (
    player.playerType +
    ":" +
    (player.dailymotionVideoId ||
      player.videaVideoId ||
      player.okruVideoId ||
      player.rumbleVideoId ||
      player.odyseeVideoId ||
      player.yandexVideoId ||
      (megamax ? "megamax:" + megamax[1] : "") ||
      embedUrl ||
      "")
  );
}

/**
 * بناء مشغّل Dailymotion/Videa/Ok.ru/Rumble من رابط، أو null إن لم يكن
 * مدعوماً. روابط dailymotion.com/embed/video/<id> تُحوَّل إلى رابط
 * مشغّل geo بمعرّف المشغّل المستخرج من الصفحة (أو "xhojl" افتراضياً).
 * Ok.ru وRumble مشغّلا iframe عامان: نفس صفحات AnimXin التي
 * خصخصت فيديوهات Dailymotion فيها (2026-12-08) تحويهما كبدائل
 * تعمل — Ok.ru بصيغة //ok.ru/videoembed/<رقم>، وRumble بصيغة
 * https://rumble.com/embed/v<id>/ — فيُستخرجان كمشغّلين عاديين.
 */
function playerFromEmbedUrl(src, finalUrl, playerIdFallback) {
  let embed;
  try { embed = new URL(src, finalUrl); } catch { return null; }
  if (embed.protocol !== "https:" || embed.username || embed.password) return null;
  if (embed.hostname === "videa.hu" && embed.pathname === "/player") {
    const videaVideoId = embed.searchParams.get("v");
    if (/^[A-Za-z0-9_-]{16}$/.test(videaVideoId || "")) {
      return { playerType: "videa", videaVideoId, embedUrl: embed.toString(), label: "Videa" };
    }
    return null;
  }
  if (embed.hostname === "ok.ru" || embed.hostname.endsWith(".ok.ru")) {
    const okruMatch = embed.pathname.match(/^\/videoembed\/(\d{6,})$/);
    if (okruMatch) {
      return { playerType: "okru", okruVideoId: okruMatch[1], embedUrl: embed.toString(), label: "Ok.ru" };
    }
    return null;
  }
  if (embed.hostname === "rumble.com" || embed.hostname.endsWith(".rumble.com")) {
    const rumbleMatch = embed.pathname.match(/^\/embed\/(v[A-Za-z0-9]{5,12})\/?$/);
    if (rumbleMatch) {
      return { playerType: "rumble", rumbleVideoId: rumbleMatch[1], embedUrl: embed.toString(), label: "Rumble" };
    }
    return null;
  }
  // Share4Max/Mp4upload محظوران نهائياً (2026-12-14): لا مشغل
  // يُبنى منهما أصلاً، بما فيه صيغة /e/<id> خلف سيرفر Leech.
  if (/(^|\.)share4max\.(?:com|org)$/.test(embed.hostname) ||
      /(^|\.)mp4upload\.com$/.test(embed.hostname)) {
    return null;
  }
  // Odysee: تضمين فيديو حقيقي بصيغة https://odysee.com/$/embed/<claim>
  // — بديل يعمل لحلقات AnimXin بعد تخصيص كل فيديوهات Dailymotion
  // (Shrouding 193: الثلاثة DM خاصة، وOdysee يعمل — 2026-12-08).
  // المسار قد يأتي مشفّراً بالمئة (/$/ ← /%24/) في صفحات AnimXin.
  if (embed.hostname === "odysee.com" || embed.hostname.endsWith(".odysee.com")) {
    let odyseePath = embed.pathname;
    try { odyseePath = decodeURIComponent(odyseePath); } catch { /* يُستخدم المشفّر */ }
    const odyseeMatch = odyseePath.match(/^\/\$\/embed\/(.+)$/);
    if (odyseeMatch) {
      const odyseeVideoId = odyseeMatch[1].trim();
      if (odyseeVideoId.length >= 4) {
        return { playerType: "odysee", odyseeVideoId, embedUrl: embed.toString(), label: "Odysee" };
      }
    }
    return null;
  }
  if (embed.hostname === "geo.dailymotion.com") {
    const playerMatch = embed.pathname.match(/^\/player\/([A-Za-z0-9_-]+)\.html$/);
    const dailymotionVideoId = embed.searchParams.get("video");
    if (playerMatch && dailymotionVideoId && /^[A-Za-z0-9_-]{5,40}$/.test(dailymotionVideoId)) {
      return {
        playerType: "dailymotion",
        playerId: playerMatch[1],
        dailymotionVideoId,
        embedUrl: embed.toString(),
        label: "Dailymotion",
      };
    }
    return null;
  }
  // سيرفرات مشاهدة إضافية (طلب المالك 2026-12-13): مضيفات تضمين
  // معروفة تُعرض iframe عاماً داخل AniDoa.
  const GENERIC_EMBED_HOSTS = [
    ["megamax.me", "MegaMax"],
    ["uqload.vc", "Uqload"],
    ["uqload.io", "Uqload"],
    // مضيفات مرصودة حياً 2026-12-17 وكانت تُسقط "unsupported
    // host" فتضيع بدائل نفس الحلقة — كلها في CSP frame-src أيضاً.
    ["uqload.is", "Uqload"],
    ["vkvideo.ru", "VK"],
    ["voe.sx", "Voe"],
    ["doodstream.com", "Doodstream"],
    ["dood.la", "Doodstream"],
    ["dood.to", "Doodstream"],
    ["playmogo.com", "Doodstream"],
    ["sendvid.com", "Sendvid"],
    ["vidmoly.net", "Vidmoly"],
    ["rubyvidhub.com", "Streamruby"],
    ["mixdrop.co", "Mixdrop"],
    ["mixdrop.ag", "Mixdrop"],
    ["lulustream.com", "Lulustream"],
    ["streamtape.com", "Streamtape"],
    ["filemoon.sx", "Filemoon"],
    ["vidhide.com", "Vidhide"],
    ["mega.nz", "Mega"],
    ["vik1ngfile.site", "Vik1ngfile"],
  ];
  for (const [host, label] of GENERIC_EMBED_HOSTS) {
    if (embed.hostname === host || embed.hostname.endsWith("." + host)) {
      return { playerType: "embed", embedUrl: embed.toString(), label };
    }
  }
  const embedMatch = embed.hostname.endsWith("dailymotion.com")
    ? embed.pathname.match(/^\/embed\/video\/([A-Za-z0-9_-]{5,40})$/)
    : null;
  if (embedMatch) {
    const dailymotionVideoId = embedMatch[1];
    return {
      playerType: "dailymotion",
      playerId: playerIdFallback,
      dailymotionVideoId,
      embedUrl: "https://geo.dailymotion.com/player/" + playerIdFallback + ".html?video=" + dailymotionVideoId,
      label: "Dailymotion",
    };
  }
  return null;
}

/**
 * استخراج مشغّلات من قائمة المرايا <select name="mirror"> في صفحة حلقة.
 * صفحات AnimXin القديمة لا تحوي <iframe> مباشراً (الافتراضي يوتيوب —
 * نتجاهله) لكن خيارات المرايا تحوي مشغّلات Dailymotion مشفّرة base64.
 * تُفضَّل خيارات "All Sub" لأنها تحوي كل الترجمات. تُرجع المشغّلات
 * مرتبة بالأفضلية، دون تكرار، وبحد أقصى maxPlayers.
 */
export function extractMirrorSelectPlayers(html, finalUrl, maxPlayers = 8) {
  const playerIdMatch = String(html || "").match(/geo\.dailymotion\.com\/player\/([A-Za-z0-9_-]+)\.html/);
  const playerIdFallback = playerIdMatch ? playerIdMatch[1] : "xhojl";
  const players = [];
  const seen = new Set();
  const selectPattern = /<select\b[^>]*\bname\s*=\s*(?:"mirror"|'mirror'|mirror)[^>]*>([\s\S]*?)<\/select>/gi;
  let selectMatch;
  while ((selectMatch = selectPattern.exec(html))) {
    const optionPattern = /<option\b[^>]*\bvalue\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>([^<]*)<\/option>/gi;
    let optionMatch;
    while ((optionMatch = optionPattern.exec(selectMatch[1]))) {
      const label = decodeEntities(optionMatch[3] || "").trim();
      const srcs = decodeMirrorOptionValue(optionMatch[1] || optionMatch[2] || "");
      for (const src of srcs) {
        const player = playerFromEmbedUrl(src, finalUrl, playerIdFallback);
        if (!player) continue;
        const videoKey = playerVideoKey(player);
        if (seen.has(videoKey)) continue;
        seen.add(videoKey);
        players.push({ ...player, mirrorLabel: label, allSub: /all\s*sub/i.test(label) });
      }
    }
  }
  players.sort((a, b) => (b.allSub === true ? 1 : 0) - (a.allSub === true ? 1 : 0));
  return players.slice(0, maxPlayers);
}

/**
 * استخراج مشغّلات من قائمة خوادم <a data-url="…"> في صفحة حلقة.
 * قالب ووردبريس الأنمي (مرآة WIT ‏witanime.onl): لا <iframe> مباشراً
 * ولا قائمة مرايا <select>، بل <ul class="server-list"> فيه روابط
 * data-url إلى مشغّلات مدعومة (Videa). تُزال كتل <script> أولاً حتى
 * لا تُلتقط قوالب JS تحمل data-url وهمية. أي رابط لا يطابق مشغّلاً
 * مدعوماً في playerFromEmbedUrl يُتجاهل — لا مشغّلات مخترعة.
 */
export function extractServerListPlayers(html, finalUrl, maxPlayers = 8) {
  const clean = stripNonContentBlocks(String(html || ""));
  const playerIdMatch = clean.match(/geo\.dailymotion\.com\/player\/([A-Za-z0-9_-]+)\.html/);
  const playerIdFallback = playerIdMatch ? playerIdMatch[1] : "xhojl";
  const players = [];
  const seen = new Set();
  const pattern = /data-url\s*=\s*(?:"([^"]+)"|'([^']+)')/gi;
  let match;
  while ((match = pattern.exec(clean)) && players.length < maxPlayers) {
    const src = decodeEntities(match[1] || match[2] || "").trim();
    if (!src) continue;
    const player = playerFromEmbedUrl(src, finalUrl, playerIdFallback);
    if (!player) continue;
    const videoKey = playerVideoKey(player);
    if (seen.has(videoKey)) continue;
    seen.add(videoKey);
    players.push(player);
  }
  return players;
}

export async function fetchProviderEpisode(providerId, episodeUrl, fetchImpl = fetch, yandexCache = null) {
  const provider = safeProvider(providerId);
  if (!provider) throw new Error("مصدر الحلقة غير معروف.");
  let requested;
  try { requested = new URL(episodeUrl); } catch { throw new Error("رابط الحلقة غير صالح."); }
  if (requested.protocol !== "https:" || !isAllowedProviderHost(provider, requested.hostname)) {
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
    const candidate = new URL(decodedPathname(requested) + requested.search + requested.hash, origin);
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
      const playerIdMatch = String(html || "").match(/geo\.dailymotion\.com\/player\/([A-Za-z0-9_-]+)\.html/);
      const playerIdFallback = playerIdMatch ? playerIdMatch[1] : "xhojl";
      const iframePattern = /<iframe\b[^>]*?src\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))[^>]*>/gi;
      const players = [];
      const seen = new Set();
      let match;
      while ((match = iframePattern.exec(html)) && players.length < 8) {
        const src = decodeEntities(match[1] || match[2] || match[3] || "").trim();
        // نفس منطق playerFromEmbedUrl: Dailymotion/Videa وiframe العام
        // (Ok.ru/Rumble/Share4Max) — لا منطق مكرر هنا حتى لا ينسى
        // نوع جديد في أحد المسارين.
        const player = playerFromEmbedUrl(src, finalUrl, playerIdFallback);
        // نفس الفيديو عبر playerId مختلف هو نفس المشغل — لا نعرضه مرتين.
        if (player) {
          const videoKey = playerVideoKey(player);
          if (seen.has(videoKey)) continue;
          seen.add(videoKey);
          players.push(player);
        }
      }
      // صفحات AnimXin القديمة: لا <iframe> مباشراً (الافتراضي يوتيوب —
      // نتجاهله) لكن قائمة المرايا <select name="mirror"> تحوي مشغّلات
      // Dailymotion مشفّرة base64. تُلحق بعد مشغّلات الـ iframe المباشرة.
      if (players.length < 8) {
        for (const mirrorPlayer of extractMirrorSelectPlayers(html, finalUrl, 8 - players.length)) {
          const videoKey = playerVideoKey(mirrorPlayer);
          if (seen.has(videoKey)) continue;
          seen.add(videoKey);
          players.push(mirrorPlayer);
        }
      }
      // قوائم خوادم data-url (قالب ووردبريس الأنمي — مرآة WIT
      // ‏witanime.onl): <a data-url="https://videa.hu/player?v=…"> في
      // ‎.server-list — بلا <iframe> وبلا قائمة مرايا.
      if (players.length < 8) {
        for (const serverPlayer of extractServerListPlayers(html, finalUrl, 8 - players.length)) {
          const videoKey = playerVideoKey(serverPlayer);
          if (seen.has(videoKey)) continue;
          seen.add(videoKey);
          players.push(serverPlayer);
        }
      }
      const newDiagnostics = [];
      // Yandex Disk: إن حملت صفحة الحلقة رابطاً عاماً (yadi.sk/d/ ...)
      // يُحلّ إلى رابط مباشر ويُفحص — يُعرض فقط عند نجاح الفحص.
      // لا روابط مخترعة: لا رابط عام في الصفحة = لا مشغل Yandex.
      if (players.length < 8) {
        for (const publicUrl of extractYandexPublicLinks(html).slice(0, 2)) {
          try {
            const yandexPlayer = await resolveYandexPlayer(publicUrl, fetchImpl, yandexCache);
            if (yandexPlayer) {
              const videoKey = playerVideoKey(yandexPlayer);
              if (!seen.has(videoKey)) {
                seen.add(videoKey);
                players.push(yandexPlayer);
              }
            }
          } catch {
            // فشل Yandex لا يسقط باقي المشغلات.
          }
          if (players.length >= 8) break;
        }
      }
      if (players.length) {
        const detailed = await validatePlayersDetailed(players, fetchImpl);
        const validated = detailed.players;
        if (validated.length) {
          return {
            providerId,
            providerName: provider.name,
            episodeUrl: finalUrl,
            players: validated,
            ...validated[0],
          };
        }
        // 502 صادق: يُسمَّى سبب إسقاط المشغّلات وعددها — فيديوهات
        // Dailymotion الخاصة مثلاً (11 فيديو موثّق في 2026-12-08) لا
        // "لا يوجد مشغل" مبهمة. معرّفات الفيديو الميتة نفسها لا تُطبع
        // في الصفحة (اختبار Batch 1 يمنع ظهورها) — العدد والسبب يكفيان.
        const droppedGroups = new Map();
        for (const entry of detailed.dropped) {
          const key = entry.playerType + "|" + entry.reason;
          const group = droppedGroups.get(key) || { playerType: entry.playerType, reasonLabel: entry.reasonLabel, count: 0 };
          group.count++;
          droppedGroups.set(key, group);
        }
        const droppedNote = detailed.dropped.length
          ? " — المشغلات المحذوفة: " +
            [...droppedGroups.values()]
              .map((group) => group.count + " " + (group.playerType === "dailymotion" ? "فيديو Dailymotion" : "مشغل " + group.playerType) + " " + group.reasonLabel)
              .join("، ")
          : "";
        failures.push(origin + " all extracted players failed validation" + droppedNote + (newDiagnostics.length ? " [" + newDiagnostics.join("; ") + "]" : ""));
        continue;
      }
      failures.push(origin + " no supported public embed found" + (newDiagnostics.length ? " [" + newDiagnostics.join("; ") + "]" : ""));
    } catch (error) {
      failures.push(origin + " " + (error && error.name === "TimeoutError" ? "timeout" : "unreachable"));
    }
  }
  throw new Error(
    "تعذر الوصول إلى صفحة الحلقة أو لم يظهر مشغل مدعوم عبر مرايا المصدر المعلنة. " +
    (failures.length ? failures.join("; ") : "")
  );
}

/**
 * دمج قوائم مشغّلات (أساسية + بدائل) دون تكرار الفيديو نفسه: نفس
 * النوع ونفس معرّف الفيديو يُعرض مرة واحدة، والأولوية للقائمة الأولى.
 */
export function mergePlayerLists(primaryPlayers, alternativePlayers, episodeNumber = null) {
  const seen = new Set();
  const merged = [];
  for (const player of [...(primaryPlayers || []), ...(alternativePlayers || [])]) {
    if (!player || typeof player !== "object") continue;
    // Share4Max/Mp4upload محظوران نهائياً — لا يعودان من أي مصدر
    // ولا من كاش قديم.
    if (isBannedPlayer(player)) continue;
    if (typeof episodeNumber === "number") {
      const hay = [player.label, player.mirrorLabel, player.title, player.embedUrl].join(" ");
      const m = hay.match(/(?:\bEP\s*|episode\s+|الحلقة\s*)(\d{1,4})\b/i);
      if (m && Number(m[1]) !== episodeNumber) continue;
    }
    const videoKey = playerVideoKey(player);
    if (!videoKey || videoKey.endsWith(":")) continue;
    if (seen.has(videoKey)) continue;
    seen.add(videoKey);
    // شيبان بنفس الاسم (Odysee إندونيسي/إنجليزي) يبدوان مكررين:
    // نوضّح لغة الهاردسب في الاسم.
    const mirror = String(player.mirrorLabel || "");
    const lang = /indonesia/i.test(mirror) ? " (إندونيسي)" : /english/i.test(mirror) ? " (إنجليزي)" : "";
    merged.push(lang && !String(player.label || "").includes(lang) ? { ...player, label: String(player.label || "") + lang } : player);
  }
  // ترتيب المالك: الافتراضي أول مشغل شغال فعلاً — Daily العربي
  // للدونغهوا، ثم WIT السليم، ثم باقي الشغال، والمحجوب/المكسور
  // آخراً كاختيارات يدوية فقط. لا مصادر بديلة للأنمي بعد WIT.
  const rank = (player) => {
    const server = String(player.serverName || "").trim().toLowerCase();
    const label = String(player.label || "").trim().toLowerCase();
    const embed = String(player.embedUrl || "").toLowerCase();
    if (player.playerType === "dailymotion" && player.hasArabicTrack && player.sourceProviderId === "animxin") return -1;
    if (player.blocked === true) return 9;
    const fromWit = player.sourceProviderId === "witanime" || /WIT/i.test(player.sourceProviderName || "");
    const isMega = /megamax/.test(server + " " + label + " " + embed) || embed.includes("mega" + ".nz") || /^mega(\s*\d*)?$/.test(server) || label === "mega";
    if (isMega) return 7;
    if (player.playerType === "okru") return 8;
    const healthy = player.verified === true || player.playerType === "videa" || player.playerType === "dailymotion" || player.playerType === "yandex";
    if (fromWit) return healthy ? 1 : 2.5;
    return healthy ? 3 : 4;
  };
  return merged
    .map((player, index) => ({ player, index }))
    .sort((a, b) => rank(a.player) - rank(b.player) || a.index - b.index)
    .map((item) => item.player);
}

/**
 * استعلام بحث عن مسلسل من عنوانه المخزّن: يُجرَّد الغلاف العربي
 * ("جميع حلقات انمي X مترجمة اونلاين" ← "X") حتى يجده البحث في
 * مصدر آخر لا يستخدم الغلاف نفسه.
 */
export function seriesSearchQuery(title) {
  let text = cleanCatalogTitle(title || "");
  text = text
    .replace(/^(?:جميع حلقات(?: انمي)?|انمي)\s+/i, "")
    .replace(/\s+(?:مترجمة(?: اون\s?لاين)?|اون\s?لاين)\s*$/i, "")
    .replace(/\s*[\-–—]\s*(?:WIT Anime)\s*$/i, "")
    .replace(/^(?:أنمي|انمي)\s+/i, "")
    .replace(/\s+مترجم(?:ة)?(?=\s|$)/g, " ")
    .replace(/\s+الموسم\s+(?:الأول|الاول|الثاني|الثالث|الرابع|الخامس|السادس|السابع|الثامن|التاسع|العاشر|\d+)(?=\s|$)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return text;
}
