/**
 * AniDoa — src/index.js
 * Cloudflare Worker الرئيسي: التوجيه، كتالوج المصادر، التخزين في KV، الترجمة.
 *
 * قرار المالك 2026-12-17: الأنمي من WIT فقط بلا بدائل، والدونغهوا
 * من AnimXin فقط. WIT الأصلي witanime.site فقط بلا أي مرآة:
 * بياناته من متصفح الزائر إلى قاعدة الكتالوج، والخادم يخدم من
 * القاعدة/الكاش ولا يطلبه بنفسه.
 * قاعدة الكتالوج مجمّعة في KV لكل مصدر وتقارن عدد الحلقات
 * والحالة وتوقيع الروابط قبل أي كتابة؛ D1 غير لازم لهذا الحجم
 * ولا يُخاطر بهجرة الحسابات/المكتبة الشخصية.
 *
 * KV: series:index، playlist:{id}، catalog:index:{provider}،
 * catalog:latest:{provider}، sub:{videoId}، حسابات وجلسات.
 * لا يوتيوب كمصدر/مشغل حلقات؛ تريلر صفحة العمل فقط بطلب المالك،
 * وبحث ترجمة يوتيوب ملاذ أخير للدونغهوا فقط.
 * المشاهدة لا تضيف للمكتبة؛ الإضافة صريحة فقط.
 */

import { getEnglishSubtitles, findYouTubeVideoForEpisode, NoSubtitlesError, parseSRT, parseVTT, createSubtitleDebug, filterGarbageCues, fetchDmArabicCues, fetchDmSubtitleCues, computeCaptionOffset, SUB_CACHE_VERSION, normalizeCueTimings } from "./subtitles.js";
import { checkProviderMirrors, publicProviderRegistry } from "./providers.js";
import { searchProviderCatalog, fetchProviderSeries, fetchProviderEpisode, fetchAllProviderLatest, sanitizeStoredEpisodes, fetchProviderBrowse, fetchProviderSeriesFromCandidates, deriveSeriesUrlCandidates, getProvider, fetchProviderPopular, resolveSeriesUrlFromEpisodePage, seriesSlugFromEpisodeUrl, seriesSlugFromUrl, normalizeSeriesName, normalizeProviderSeriesUrl, baseSeriesTitle, parseSeasonFromSeries, groupSeasonEntries, collectSiblingSeasons, parseEpisodeNumber, dedupeCatalogItems, dedupeSeriesIndexEntries, mergePlayerLists, isBadDefaultPlayer, latestEpisodeSeriesTitle, cleanCatalogTitle, seriesSearchQuery, stripSlugGibberishSuffix, ensureExactTitleSeries, ensureExactTitleFromIndex, filterIrrelevantLiveResults, deriveSeriesUrlFromEpisode, normalizeWitOriginalUrl } from "./catalog.js";
import { fetchSeriesRelations } from "./relations.js";
import { fetchWitEpisodeServers } from "./wit.js";
import { WIT_BRIDGE_USERSCRIPT } from "./wit-bridge.js";
import {
  stepCatalogIndex,
  loadCatalogIndex,
  healIndexTitles,
  loadDonghuaTitleSet,
  searchCatalogIndex,
  recordCatalogSeries,
  recordCatalogLatest,
  ingestWitCatalog,
  isDonghuaTitle,
  INDEX_META_KEY,
  DONGHUA_TITLES_KEY,
} from "./indexer.js";
import { translateSubtitles, getActiveModel } from "./translator.js";
import { renderHome, renderExternalWatchPage, renderErrorPage, renderLibraryPage, renderSeriesPage, renderAuthPage, renderAccountPage, logoSVG } from "./ui.js";
import { registerUser, verifyLogin, createSession, destroySession, getSessionUser, sessionCookieHeader, clearSessionCookieHeader, loadUserData, saveUserData, sanitizeSeriesRef, toggleSeriesRef, recordHistoryItem, countAccounts, bumpAccountCount } from "./accounts.js";
import {
  guardedKvPut,
  guardedKvDelete,
  budgetAllowsNonEssential,
  estimateWritesToday,
  WRITE_KIND_ESSENTIAL,
  WRITE_KIND_NON_ESSENTIAL,
} from "./write-budget.js";
import {
  withSecurityHeaders,
  isValidVideoId,
  isValidPlaylistId,
  getClientIp,
  isPosterHost,
} from "./security.js";

const MAX_MANUAL_TEXT_BYTES = 500 * 1024;
const MAX_EPISODES_PER_SERIES = 2000;
const RATE_LIMIT_PER_IP_PER_HOUR = 15;
const RATE_LIMIT_GLOBAL_PER_DAY = 500;
const MAX_JSON_REQUEST_BYTES = 16 * 1024;
const RATE_LIMITER_OBJECT_NAME = "anidoa-global-translation-budget-v1";
// كاش الترجمة يُحذف تلقائياً بعد 90 يوماً من KV (يُعاد ترجمته عندها) —
// بلا TTL كانت مفاتيح sub: تتراكم إلى الأبد وتقترب من حد التخزين 1GB.
const SUB_CACHE_TTL_SECONDS = 90 * 24 * 60 * 60;
// كاشات التصفح/البحث/العلاقات: TTL منطقي ساعة/7 أيام + TTL تخزين
// فعلي حتى تُحذف المفاتيح القديمة تلقائياً من KV.
const CACHE_TTL_SECONDS = 2 * 60 * 60;
// كاش صفحة المسلسل يعيش 30 يوماً (2026-12-13): الحداثة ساعة واحدة
// لإعادة التحقق، لكن النسخة القديمة هي الملاذ عند خنق الأصل —
// انتهاؤها بعد ساعتين كان يعيد صفحة الخطأ عند كل ضغطة بطاقة.
const SERIES_PAGE_CACHE_TTL_SECONDS = 30 * 24 * 60 * 60;
const RELATIONS_CACHE_TTL_SECONDS = 8 * 24 * 60 * 60;
const ANIME_PROVIDER_ID = "witanime";
const DONGHUA_PROVIDER_ID = "animxin";
const ACTIVE_PROVIDER_IDS = [ANIME_PROVIDER_ID, DONGHUA_PROVIDER_ID];
const REMOVED_ANIME_PROVIDER_IDS = new Set(["anime4up", "shahiid"]);
function isActiveProviderId(providerId) {
  return ACTIVE_PROVIDER_IDS.includes(providerId);
}
function isRemovedAnimeProviderId(providerId) {
  return REMOVED_ANIME_PROVIDER_IDS.has(providerId);
}

async function readJsonBody(request, maxBytes) {
  const limit = Number.isFinite(maxBytes) && maxBytes > 0 ? maxBytes : MAX_JSON_REQUEST_BYTES;
  const declaredLength = Number(request.headers.get("content-length") || 0);
  if (declaredLength > limit) {
    return { ok: false, status: 413, error: "حجم الطلب أكبر من الحد المسموح." };
  }
  const contentType = request.headers.get("content-type") || "";
  if (!contentType.toLowerCase().includes("application/json")) {
    return { ok: false, status: 415, error: "يجب إرسال البيانات بصيغة JSON." };
  }
  if (!request.body) return { ok: false, status: 400, error: "بيانات الطلب فارغة." };

  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      total += part.value.byteLength;
      if (total > limit) {
        await reader.cancel().catch(() => {});
        return { ok: false, status: 413, error: "حجم الطلب أكبر من الحد المسموح." };
      }
      chunks.push(part.value);
    }
  } catch (e) {
    return { ok: false, status: 400, error: "تعذّرت قراءة بيانات الطلب." };
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return { ok: true, value: JSON.parse(new TextDecoder().decode(bytes)) };
  } catch (e) {
    return { ok: false, status: 400, error: "بيانات JSON غير صالحة." };
  }
}

function jsonResponse(data, status, extraHeaders) {
  const response = new Response(JSON.stringify(data), {
    status: status || 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
  return withSecurityHeaders(response, extraHeaders);
}

function errorResponse(message, status, extra, extraHeaders) {
  const body = { error: message || "حدث خطأ غير متوقع" };
  if (extra) Object.assign(body, extra);
  return jsonResponse(body, status || 500, extraHeaders);
}

function htmlResponse(html, status) {
  const response = new Response(html, {
    status: status || 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-cache",
    },
  });
  return withSecurityHeaders(response);
}

/**
 * نوع الصورة من أول بايتاتها (توقيع الملف) — بعض مضيفي البوسترات
 * يردون بلا Content-Type أصلاً (ملفات .webp)، فلا يُعتمد
 * على الترويسة وحدها. null = ليس صورة معروفة.
 */
export function sniffImageContentType(bytes) {
  if (!bytes || bytes.length < 4) return null;
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return "image/gif";
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) return "image/webp";
  return null;
}

const POSTER_FETCH_TIMEOUT_MS = 20000;
// Batch E (2026-12-08): حد 2MB كان يقتل بوسترات صحيحة — ملف Black
// Clover في "أحدث الحلقات" 2,379,784 بايت PNG سليم يرد 200 من الأصل
// والوكيل يرد 404. 5MB يغطي بوسترات الأنمي الحقيقية ويبقي الحد.
const POSTER_MAX_BYTES = 5 * 1024 * 1024;

/**
 * وكيل بوسترات same-origin (GET /poster?u=<url>): متصفح الهاتف كان
 * يعرض البوسترات كبدائل رمادية رغم أن الروابط نفسها ترد
 * 200 عبر curl — المضيف يحمي من الـ hotlinking (يرفض طلبات بلا
 * Referer من نطاقه أو بهوية هاتف)، بينما طلب الخادم بهوية متصفح
 * كاملة ينجح. الوكيل يجلب الصورة من Cloudflare ويقدّمها من نطاق
 * AniDoa نفسه فلا يراها المتصفح طلباً عابراً للنطاقات أبداً.
 * حماية: https فقط، بلا بيانات اعتماد في الرابط، المضيف من قائمة
 * POSTER_PROXY_HOSTS فقط (يُفحص المضيف النهائي بعد إعادة التوجيه
 * أيضاً)، حد 2MB، ونوع الصورة يُتحقق من الترويسة أو من توقيع
 * الملف — أي فشل يرد 404 فيفعّل بديل الـ SVG في الصفحة.
 */
function posterPlaceholder() {
  const svg = "<svg xmlns='http://www.w3.org/2000/svg' width='300' height='450'><rect width='100%' height='100%' fill='#121E2E'/><text x='50%' y='52%' font-size='64' text-anchor='middle'>🎬</text></svg>";
  return withSecurityHeaders(new Response(svg, { status: 200, headers: { "Content-Type": "image/svg+xml", "Cache-Control": "no-store" } }));
}
export async function handlePoster(env, url) {
  const target = (url.searchParams.get("u") || "").trim();
  if (!target || target.length > 2048) return withSecurityHeaders(new Response("Not found", { status: 404 }));
  let parsed;
  try {
    parsed = new URL(target);
  } catch {
    return withSecurityHeaders(new Response("Not found", { status: 404 }));
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
    return withSecurityHeaders(new Response("Not found", { status: 404 }));
  }
  if (!isPosterHost(parsed.hostname)) {
    return withSecurityHeaders(new Response("Not found", { status: 404 }));
  }
  const cache = typeof caches !== "undefined" && caches.default ? caches.default : null;
  const cacheKey = new Request("https://anidoa.internal/poster?u=" + encodeURIComponent(target), { method: "GET" });
  if (cache) {
    try {
      const cached = await cache.match(cacheKey);
      if (cached) return withSecurityHeaders(cached);
    } catch { /* تجاهل فشل الكاش */ }
  }
  // كاش KV عالمي للبوسترات (2026-12-13): كاش الحافة لكل PoP على
  // حدة، وخنق الأصل يضرب PoP بلد المستخدم بينما ينجح من غيره
  // (بوسترات المصدر قد تفشل على هاتف المالك وتنجح عبر curl).
  // أول جلب ناجح من أي مكان يُخزَّن في KV فيخدم كل الـ PoPs بعدها
  // بلا لمس الأصل. كتابة غير أساسية عبر حارس الميزانية، وحد حجم
  // يحمي تخزين KV المجاني.
  const posterKvKey = "poster:img:v1:" + (await stableSourceId("", target));
  if (env && env.ANIDOA_KV) {
    try {
      const stored = await env.ANIDOA_KV.getWithMetadata(posterKvKey, { type: "arrayBuffer" });
      if (stored && stored.value && stored.value.byteLength > 0) {
        const contentType =
          (stored.metadata && stored.metadata.contentType) || sniffImageContentType(new Uint8Array(stored.value)) || "image/jpeg";
        const fromKv = new Response(stored.value, {
          status: 200,
          headers: {
            "Content-Type": contentType,
            "Cache-Control": "public, max-age=86400",
            "X-Content-Type-Options": "nosniff",
          },
        });
        if (cache) {
          try { await cache.put(cacheKey, fromKv.clone()); } catch { /* تجاهل */ }
        }
        return withSecurityHeaders(fromKv);
      }
    } catch { /* كاش KV تحسين فقط */ }
  }
  // محاولات للمصدر عند تعثّر عابر (مهلة/429): مضيف الصور بطيء
  // ويخنق أحياناً في ساعات الذروة، فطلب واحد فاشل كان يترك البوستر
  // بديلاً رغم أن إعادة المحاولة تنجح (تدقيق 2026-12-08).
  // Batch E: 3 محاولات بمهل 500م/2ث — محاولتان بفاصل 500م فقط لم
  // تكفيا خنق الذروة، والمتصفح كان يرى 0/20 بينما curl المتسلسل ينجح.
  async function fetchPosterWithRetries(fetchTarget, delays) {
    let lastResponse;
    for (let attempt = 0; attempt < delays.length; attempt++) {
      if (attempt > 0) {
        try { await new Promise((res) => setTimeout(res, delays[attempt])); } catch { /* لا شيء */ }
      }
      try {
        const attemptResponse = await fetch(fetchTarget, {
          method: "GET",
          redirect: "follow",
          signal: AbortSignal.timeout(POSTER_FETCH_TIMEOUT_MS),
          headers: {
            Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
            "Accept-Language": "ar,en-US;q=0.9,en;q=0.8",
            "User-Agent":
              "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
            Referer: "https://anidoa.zzeko339.workers.dev/",
          },
        });
        if (attemptResponse.ok) return attemptResponse;
        lastResponse = attemptResponse;
      } catch (error) {
        lastResponse = undefined;
      }
    }
    return lastResponse;
  }
  // Batch F (2026-12-09): محاولة رابعة بمهلة 5ث — الخنق العابر في
  // ساعات الذروة كان ينجو من 3 محاولات فيُعاد 404 للمتصفح بينما
  // curl المتأخر ينجح من الكاش الدافئ.
  let response = await fetchPosterWithRetries(target, [0, 500, 2000, 5000]);
  // متابعة Batch E (2026-12-08): رابط Photon بخيار ?fit=… يفشل
  // أحياناً من الوكيل (429/انقطاع عابر) رغم أن الأصل يرد 200 في
  // اللحظة نفسها — فشل واحد رُصد حياً (404 من الوكيل بينما الأصل
  // 200) وسط نجاحات متكررة لنفس الرابط، فالمشكلة خنق عابر لا ترميز
  // مزدوج: خطأ ترميز كان سيفشل في كل محاولة. معاملات Photon (?fit
  // و ?ssl و ?w …) مجرد تلميحات تحويل — الجلب بلا معاملات يرد
  // الصورة نفسها بايتاً ببايت (122,452 بايت في الحالتين هنا) — فإن
  // فشلت كل محاولات الرابط الكامل، يُعاد الجلب بلا معاملات قبل
  // الاستسلام. مقصور على ‎*.wp.com لأن معاملات غيره قد تكون موقَّعة
  // أو مبدِّلة للمحتوى.
  if ((!response || !response.ok) && parsed.search && parsed.hostname.toLowerCase().endsWith(".wp.com")) {
    const bareTarget = parsed.origin + parsed.pathname;
    if (bareTarget !== target) response = await fetchPosterWithRetries(bareTarget, [0, 1000]);
  }
  // Batch F (2026-12-09): فشل جلب المصدر بعد كل المحاولات عطلٌ
  // عابر لا "غير موجود" — يُعاد 503 بلا تخزين حتى لا يُخزَّن الفشل
  // ولا تُضلَّل المنارة (404 تعني الآن: رابط مرفوض/غير صورة فقط).
  if (!response || !response.ok) {
    return posterPlaceholder();
  }
  let finalHost = "";
  try { finalHost = new URL(response.url || target).hostname; } catch { finalHost = parsed.hostname; }
  // Batch G (2026-12-09): إعادة توجيه الأصل لمضيف خارج القائمة
  // تغيير بنية لا "غير موجود" — 503 بلا تخزين حتى تعيد المحاولات
  // والإنعاش لاحقاً حين تُحدَّث القائمة، وحتى تقرأ المنارة 503
  // كعطل أصل لا 404 كرابط مرفوض.
  if (!isPosterHost(finalHost)) {
    return posterPlaceholder();
  }
  let buffer;
  try {
    buffer = new Uint8Array(await response.arrayBuffer());
  } catch {
    return posterPlaceholder();
  }
  if (buffer.byteLength > POSTER_MAX_BYTES) return withSecurityHeaders(new Response("Not found", { status: 404 }));
  const headerType = (response.headers && typeof response.headers.get === "function"
    ? response.headers.get("content-type") || ""
    : "").split(";")[0].trim().toLowerCase();
  const sniffedType = sniffImageContentType(buffer);
  const contentType = sniffedType || (headerType.startsWith("image/") ? headerType : "");
  // Batch G (2026-12-09): صفحة خنق/تحدٍّ قد ترد 200 بنص HTML مع
  // Content-Type صورة كاذب — كانت تُخزَّن 24س كصورة فتفشل في
  // المتصفح للأبد. مستند HTML يُكتشف من أول 512 بايت (doctype/
  // html/head/body) بغضّ النظر عن الترويسة. SVG حقيقي يبدأ بـ
  // <svg فلا يُخلط به.
  const headText = new TextDecoder().decode(buffer.subarray(0, Math.min(512, buffer.byteLength))).toLowerCase();
  const looksLikeHtml = /<(?:!doctype|html|head|body)[\s>]/.test(headText);
  if (!contentType || looksLikeHtml) {
    // جسم غير صورة لرابط صورة = خنق/تحدٍّ عابر من الأصل (أو ملف
    // تالف) — 503 بلا تخزين حتى تعيد محاولات العميل والإنعاش
    // الجلب لاحقاً؛ رابط بلا امتداد صورة يبقى 404 (ليس بوستراً).
    if (/\.(?:avif|bmp|gif|ico|jpe?g|png|svg|webp)(?:[?#]|$)/i.test(parsed.pathname)) {
      return posterPlaceholder();
    }
    return withSecurityHeaders(new Response("Not found", { status: 404 }));
  }
  const proxied = new Response(buffer, {
    status: 200,
    headers: {
      "Content-Type": contentType,
      "Cache-Control": "public, max-age=86400",
      "X-Content-Type-Options": "nosniff",
    },
  });
  if (cache) {
    try { await cache.put(cacheKey, proxied.clone()); } catch { /* تجاهل فشل الكاش */ }
  }
  // تخزين KV العالمي (انظر أعلاه): بوسترات حتى 1.5MB فقط، و30 يوماً.
  if (env && env.ANIDOA_KV && buffer.byteLength <= 1536 * 1024) {
    try {
      await guardedKvPut(env, posterKvKey, buffer, WRITE_KIND_NON_ESSENTIAL, {
        expirationTtl: 30 * 24 * 60 * 60,
        metadata: { contentType },
      });
    } catch { /* كاش KV تحسين فقط */ }
  }
  return withSecurityHeaders(proxied);
}

/**
 * مزامنة عدد حلقات بطاقة المكتبة مع قائمة الحلقات المعروضة في صفحة
 * المسلسل: بطاقة Shrouding ظلت تقول 192 بينما الصفحة تقول 193 —
 * العدد كان يُحدَّث فقط عند دمج حلقات جديدة، فأي مسار يغيّر القائمة
 * دون دمج (مزامنة ساعية/قصّ) يتركه قديماً. تُستدعى عند كل عرض صفحة
 * مسلسل مخزّن؛ تكتب فقط عند الاختلاف.
 */
async function syncSeriesIndexCount(env, playlistId, episodeCount) {
  try {
    const index = await listSeriesIndex(env);
    const at = index.findIndex((item) => item.playlistId === playlistId);
    if (at < 0 || index[at].episodeCount === episodeCount) return false;
    // تحجير ضد سباق الحذف (إحياء مسلسل محذوف بكتابة قديمة من طلب
    // بدأ قبل الحذف): لا يُكتب الفهرس إن كان سجل قائمة التشغيل قد
    // حُذف — يُتحقق من وجود السجل طازجاً قبل الكتابة.
    const stillThere = await kvGetJson(env, "playlist:" + playlistId);
    if (!stillThere) return false;
    // D5: إعادة قراءة الفهرس طازجاً قبل الكتابة — القراءة الأولى قد
    // تكون قديمة بعد جلب صفحة المسلسل.
    const fresh = await listSeriesIndex(env);
    const freshAt = fresh.findIndex((item) => item.playlistId === playlistId);
    if (freshAt < 0 || fresh[freshAt].episodeCount === episodeCount) return false;
    fresh[freshAt] = { ...fresh[freshAt], episodeCount, fetchedAt: new Date().toISOString() };
    await saveSeriesIndex(env, fresh);
    return true;
  } catch (e) {
    console.error("[AniDoa] Sync index count failed:", playlistId, e && e.message);
    return false;
  }
}

async function kvGetJson(env, key) {
  if (!env || !env.ANIDOA_KV) return null;
  try {
    const raw = await env.ANIDOA_KV.get(key);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch (e) {
    console.error("[AniDoa] KV get failed for " + key + ":", e && e.message);
    return null;
  }
}

/**
 * Free-tier compliance (2026-12-09): كل كتابة KV غير أساسية تمر عبر
 * حارس الميزانية — تُتخطَّى عندما يقترب استهلاك اليوم من حد 1,000 كتابة
 * المجاني، وتُقدَّم نسخة قديمة/حية بدلها، ولا تفشل الصفحة أبداً.
 * الكتابات الأساسية (استيراد/حذف المكتبة + كاش الترجمة الذي يحمي رصيد
 * Gemini) تمر دائماً. راجع src/write-budget.js.
 */
async function kvPutNonEssential(env, key, value, options) {
  return guardedKvPut(env, key, JSON.stringify(value), WRITE_KIND_NON_ESSENTIAL, options);
}

async function kvPutEssential(env, key, value, options) {
  return guardedKvPut(env, key, JSON.stringify(value), WRITE_KIND_ESSENTIAL, options);
}

async function kvDeleteNonEssential(env, key) {
  return guardedKvDelete(env, key, WRITE_KIND_NON_ESSENTIAL);
}

/**
 * تخزين Yandex المؤقت (KV، 10 دقائق كحد أقصى — الانتهاء يُفحص زمنياً
 * داخل src/yandex.js عند القراءة). بلا ربط KV يعيد null فيُحلّ كل مرة.
 */
function yandexKvCache(env) {
  if (!env || !env.ANIDOA_KV) return null;
  return {
    get: (key) => kvGetJson(env, key),
    put: (key, value) => kvPutNonEssential(env, key, value),
  };
}

/**
 * سرعة المشاهدة (2026-12-14): صفحة المشاهدة كانت تنتظر جلب بدائل
 * كل المصادر الأخرى حياً (5-8 ثوانٍ) قبل أول رندر. الآن تُرندر
 * بالمشغل الأساسي فوراً، والبدائل تُجلب async من
 * /api/watch-alternatives وتُركَّب في الواجهة بترتيب الدمج نفسه
 * (WIT السليم أولاً؛ Share4Max/Mp4upload محذوفان). المشغلات الأساسية
 * تُكاشَج 15 دقيقة في KV (غير أساسية، تحترم ميزانية الكتابة) حتى
 * لا يعيد الـ endpoint جلب المصدر الأساسي من جديد؛ عند غياب
 * الكاش يُجلب حياً كاحتياطي.
 */
const PRIMARY_PLAYERS_CACHE_TTL_SECONDS = 15 * 60;
function primaryPlayersCacheKey(playlistId, videoId) {
  return "watchplayers:v3:" + playlistId + ":" + videoId;
}
const PUBLIC_PLAYER_FIELDS = [
  "playerType", "label", "serverName", "sourceServerName", "mirrorLabel",
  "embedUrl", "playerId", "dailymotionVideoId", "videaVideoId",
  "okruVideoId", "rumbleVideoId", "odyseeVideoId", "yandexVideoId",
  "verified", "blocked", "hasArabicTrack", "allSub", "alternative",
  "sourceProviderId", "sourceProviderName",
];
function publicPlayer(player) {
  const out = {};
  for (const field of PUBLIC_PLAYER_FIELDS) {
    if (player && player[field] !== undefined) out[field] = player[field];
  }
  return out;
}
async function cachePrimaryPlayers(env, playlistId, videoId, players) {
  try {
    await kvPutNonEssential(
      env,
      primaryPlayersCacheKey(playlistId, videoId),
      { players: (players || []).map(publicPlayer), at: Date.now() },
      { expirationTtl: PRIMARY_PLAYERS_CACHE_TTL_SECONDS }
    );
  } catch { /* الكاش تحسين فقط */ }
}
async function loadCachedPrimaryPlayers(env, playlistId, videoId) {
  const cached = await kvGetJson(env, primaryPlayersCacheKey(playlistId, videoId));
  if (!cached || !Array.isArray(cached.players) || !cached.players.length) return null;
  if (typeof cached.at === "number" && Date.now() - cached.at > PRIMARY_PLAYERS_CACHE_TTL_SECONDS * 1000) return null;
  return cached.players;
}

/**
 * الحد يتم داخل Durable Object واحد يستخدم SQLite ومعاملة ذرية:
 * 15 طلب ترجمة/ساعة لكل IP، و500 طلب/يوم للمنصة.
 * الترجمات المحفوظة في KV تتجاوز الحد لأنها لا تستدعي هذه الدالة.
 * إذا كان ربط DO غير متاح نوقف الترجمة حفاظًا على رصيد Gemini.
 */
async function checkRateLimit(env, request, videoId) {
  const namespace = env && env.ANIDOA_RATE_LIMITER;
  if (!namespace || typeof namespace.getByName !== "function") {
    return { allowed: false, scope: "storage", retryAfter: 60 };
  }

  try {
    const limiter = namespace.getByName(RATE_LIMITER_OBJECT_NAME);
    return await limiter.claimTranslation(
      getClientIp(request),
      videoId,
      new Date().toISOString(),
      RATE_LIMIT_PER_IP_PER_HOUR,
      RATE_LIMIT_GLOBAL_PER_DAY
    );
  } catch (e) {
    console.error("[AniDoa] Durable rate limiter unavailable:", e && e.message);
    return { allowed: false, scope: "storage", retryAfter: 60 };
  }
}

async function releaseRateLimit(env, videoId) {
  const namespace = env && env.ANIDOA_RATE_LIMITER;
  if (!namespace || typeof namespace.getByName !== "function") return;
  try {
    const limiter = namespace.getByName(RATE_LIMITER_OBJECT_NAME);
    await limiter.releaseTranslation(videoId);
  } catch (e) {
    console.error("[AniDoa] Failed to release translation reservation:", e && e.message);
  }
}

function rateLimitResponse(result) {
  const message =
    result.scope === "global"
      ? "تم تجاوز الحد اليومي العام للترجمة (500 طلب/يوم). حاول مجدداً غداً."
      : result.scope === "storage"
        ? "نظام حماية الترجمة غير متاح حاليًا. أوقفنا الطلب لحماية رصيد Gemini؛ حاول بعد دقيقة."
        : result.scope === "in_progress"
          ? "الترجمة لهذه الحلقة قيد التنفيذ بالفعل. انتظر قليلًا ثم حدّث الصفحة."
          : "تم تجاوز حد الترجمة المؤقت (15 طلب ترجمة/ساعة). حاول بعد قليل.";
  const status =
    result.scope === "storage" ? 503 : result.scope === "in_progress" ? 409 : 429;
  const code =
    result.scope === "storage"
      ? "STORAGE_UNAVAILABLE"
      : result.scope === "in_progress"
        ? "TRANSLATION_IN_PROGRESS"
        : "RATE_LIMITED";
  return errorResponse(
    message,
    status,
    { code, retryAfter: result.retryAfter },
    { "Retry-After": String(result.retryAfter) }
  );
}

/**
 * التحقق من عضوية حلقة في المكتبة.
 * يُرجع {series} عند النجاح أو {errorResponse} جاهزاً للإرجاع عند الفشل.
 */
async function requireLibraryEpisode(env, playlistId, videoId) {
  const series = await kvGetJson(env, "playlist:" + playlistId);
  if (!series) {
    return {
      errorResponse: errorResponse("المسلسل غير موجود في المكتبة.", 404, { code: "NOT_IN_LIBRARY" }),
    };
  }
  const episodes = Array.isArray(series.episodes) ? series.episodes : [];
  if (!episodes.some((ep) => ep.videoId === videoId)) {
    return {
      errorResponse: errorResponse("الحلقة غير موجودة في مكتبة AniDoa.", 404, { code: "NOT_IN_LIBRARY" }),
    };
  }
  return { series };
}

async function listSeriesIndex(env) {
  const index = await kvGetJson(env, "series:index");
  if (!Array.isArray(index)) return [];
  return index;
}

async function saveSeriesIndex(env, index, kind = WRITE_KIND_NON_ESSENTIAL) {
  return guardedKvPut(env, "series:index", JSON.stringify(index), kind);
}

/**
 * D5 (2026-12-08): حفظ الفهرس بعد إعادة قراءته طازجاً مباشرة قبل
 * الكتابة — قراءة قديمة ثم حفظ كانت تُحيي مسلسلاً محذوفاً (حذف ثم
 * استيراد فوري: القراءة القديمة تحوي المحذوف فتُكتب فوق الحذف).
 * ليست مقارنة-وتبديل ذرية (KV بلا CAS) لكنها تضيّق نافذة السباق من
 * ثوانٍ/دقائق إلى أجزاء من الثانية.
 */
async function saveSeriesIndexFresh(env, mutate, kind = WRITE_KIND_NON_ESSENTIAL) {
  const fresh = await listSeriesIndex(env);
  const next = mutate(fresh) || fresh;
  await saveSeriesIndex(env, next, kind);
  return next;
}

async function handleDeleteSeries(request, env, url, user) {
  const playlistId = url.searchParams.get("playlistId");
  if (!playlistId) return errorResponse("حدد playlistId للحذف.", 400);
  if (user) {
    const data = await loadUserData(env, user.username);
    data.library = data.library.filter((item) => item.playlistId !== playlistId);
    await saveUserData(env, user.username, data);
    return jsonResponse({ ok: true, message: "تمت إزالة المسلسل من مكتبتك." });
  }
  await guardedKvDelete(env, "playlist:" + playlistId, WRITE_KIND_ESSENTIAL);
  // D5: إعادة قراءة الفهرس طازجاً قبل الحفظ — استيراد بدأ قبل الحذف
  // وكتب بعده كان يُحيي المحذوف.
  await saveSeriesIndexFresh(env, (fresh) => fresh.filter((s) => s.playlistId !== playlistId), WRITE_KIND_ESSENTIAL);
  return jsonResponse({ ok: true, message: "تم حذف المسلسل." });
}

async function handleGetSubtitles(request, env, url) {
  const videoId = url.searchParams.get("videoId");
  const playlistId = url.searchParams.get("playlist");
  if (!isValidVideoId(videoId) || !isValidPlaylistId(playlistId)) {
    return errorResponse("معرّف الفيديو أو المسلسل غير صالح.", 400, { code: "INVALID_INPUT" });
  }
  const membership = await requireLibraryEpisode(env, playlistId, videoId);
  if (membership.errorResponse) return membership.errorResponse;
  // معرّف فيديو Dailymotion (اختياري): يمرّره المشغّل من قائمة المشغلات
  // عندما يحمل أحدها مساراً عربياً، لحساب إزاحة توقيت الترجمة مرة واحدة.
  const dmVideoIdParam = url.searchParams.get("dmVideoId") || "";
  const dmVideoId = /^[A-Za-z0-9_-]{5,40}$/.test(dmVideoIdParam) ? dmVideoIdParam : "";
  const dmVideoIds = (url.searchParams.get("dmVideoIds") || "")
    .split(",")
    .map((id) => id.trim())
    .filter((id) => /^[A-Za-z0-9_-]{5,40}$/.test(id))
    .slice(0, 6);
  if (dmVideoId && !dmVideoIds.includes(dmVideoId)) dmVideoIds.unshift(dmVideoId);
  // حساب إزاحة التوقيت بين ترجمة يوتيوب وفيديو Dailymotion الفعلي:
  // يُحسب مرة واحدة لكل حلقة ويُحفظ مع الترجمة. أي فشل هنا غير قاتل —
  // تُرجع الترجمة بإزاحة 0 كما قبل.
  async function resolveCaptionOffset(subtitles) {
    try {
      const reference = await fetchDmArabicCues(dmVideoId);
      const offset = computeCaptionOffset(subtitles, reference);
      if (offset === null) return 0;
      return offset;
    } catch (e) {
      console.error("[AniDoa] Caption offset failed:", e && e.message);
      return 0;
    }
  }
  const cached = await kvGetJson(env, "sub:" + videoId);
  // سجل الترجمة الآلية بلا إصدار حالي متقادم (تغيّر خط الترجمة: تقسيم
  // الجمل، قاموس جديد، تطبيع التوقيتات) فيُعاد ترجمته عند أول طلب.
  // الترجمات اليدوية مستثناة: يقدّمها المستخدم فلا تُعاد ترجمتها أبداً.
  const cacheIsCurrent =
    cached && Array.isArray(cached.subtitles) && cached.subtitles.length > 0 &&
    (cached.source === "manual" || cached.version === SUB_CACHE_VERSION);
  if (cacheIsCurrent) {
    const cleaned = normalizeCueTimings(filterGarbageCues(cached.subtitles));
    let offset = typeof cached.offset === "number" && Number.isFinite(cached.offset) ? cached.offset : null;
    if (offset === null && dmVideoId) {
      offset = await resolveCaptionOffset(cleaned);
      if (offset) {
        try {
          await kvPutEssential(env, "sub:" + videoId, { ...cached, subtitles: cleaned, offset, version: SUB_CACHE_VERSION }, { expirationTtl: SUB_CACHE_TTL_SECONDS });
        } catch (e) {
          console.error("[AniDoa] KV subtitle offset cache failed:", e && e.message);
        }
      } else {
        offset = 0;
      }
    }
    return jsonResponse({
      videoId,
      source: cached.source || "cache",
      cached: true,
      translatedAt: cached.translatedAt || null,
      offset: offset === null ? 0 : offset,
      subtitles: cleaned,
    });
  }
  const series = membership.series || {};
  const episode = (series.episodes || []).find((ep) => ep.videoId === videoId) || {};
  const providerId = series.providerId || episode.providerId || "";
  // WIT يوفر ترجمة عربية أصلية مدمجة في مشغله — لا ترجمة
  // ذكاء اصطناعي للأنمي؛ المسار العربي يُفعَّل من المشغل.
  if (providerId === "witanime") {
    return errorResponse("هذا المصدر يوفر ترجمة عربية مدمجة في مشغله — فعّل المسار العربي من المشغل. أو ارفع ملف SRT أو VTT لترجمته.", 404, { code: "NO_SUBTITLES", manual: true, providerArabic: true });
  }
  // AnimeXin فقط: عربيته آلية ومعظم حلقاته Hardsub إنجليزي/إندونيسي،
  // فنجلب ملف ترجمة إنجليزية بمطابقة الحلقة على يوتيوب (مصدر ترجمة فقط —
  // ليس مصدر فيديو ولا مشغلاً) ثم نترجمه بالذكاء الاصطناعي إلى عربية.
  if (providerId !== "animxin") {
    return errorResponse("لا توجد ترجمة عربية محفوظة لهذه الحلقة بعد. ارفع ملف SRT أو VTT لترجمته.", 404, { code: "NO_SUBTITLES", manual: true });
  }
  // الترجمة عند الضغط فقط (طلب المالك 2026-12-13): فتح الصفحة لا
  // يشغّل خط الترجمة؛ لو Daily فيه عربي لا نحتاجها أصلاً، ولو مفيش
  // يدوس المستخدم زر الترجمة فيُطلب ?translate=1 صراحة.
  if (url.searchParams.get("translate") !== "1") {
    return errorResponse("لا توجد ترجمة AniDoa محفوظة بعد — اضغط «ترجمة AniDoa» لترجمتها الآن.", 404, { code: "NEED_TRANSLATE", manual: true });
  }
  let english = null;
  // أولاً ملف ترجمة فيديو Dailymotion نفسه (نفس الحلقة المعروضة،
  // توقيت مضبوط) — لا بحث خارجي ولا مطابقة قد تخطئ.
  // لو الصفحة لم تمرّر معرفات Dailymotion (مشغلاتها العامة فقط)،
  // نستخرجها من صفحة الحلقة نفسها عند المصدر.
  if (!dmVideoIds.length && episode.sourceUrl) {
    try {
      const epResponse = await fetch(episode.sourceUrl, { headers: { "User-Agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(10000) });
      if (epResponse.ok) {
        const epHtml = await epResponse.text();
        for (const match of epHtml.matchAll(/dailymotion\.com\/(?:embed\/video|video)\/([A-Za-z0-9]{5,40})|geo\.dailymotion\.com\/player\/[A-Za-z0-9_-]+\.html\?video=([A-Za-z0-9]{5,40})/g)) {
          const id = match[1] || match[2];
          if (id && !dmVideoIds.includes(id)) dmVideoIds.push(id);
          if (dmVideoIds.length >= 6) break;
        }
      }
    } catch { /* بلا معرفات — يبقى بحث يوتيوب احتياطياً */ }
  }
  for (const dmId of dmVideoIds) {
    try {
      const dm = await fetchDmSubtitleCues(dmId);
      if (dm && dm.cues.length) { english = dm; break; }
    } catch { /* جرّب المشغل التالي */ }
  }
  // تشخيص خطوة بخطوة لمسار الترجمة (بحث الفيديو + سحب الترجمة):
  // يُعرض في الاستجابة عند طلب ?debug=1 فقط، ولا يظهر في واجهة الزائر.
  const subtitleDebug = createSubtitleDebug();
  const wantDebug = url.searchParams.get("debug") === "1";
  try {
    if (!english) {
    const match = await findYouTubeVideoForEpisode(
      series.title || "",
      episode.title || "",
      // رقم الحلقة الحقيقي (وليس موضعها في القائمة) لمطابقة يوتيوب.
      (typeof episode.episodeNumber === "number" ? episode.episodeNumber : (typeof episode.position === "number" ? episode.position + 1 : 1)) - 1,
      subtitleDebug
    );
    if (!match || !Array.isArray(match.candidates) || match.candidates.length === 0) {
      throw new NoSubtitlesError("لم نجد حلقة مطابقة لسحب ترجمتها.");
    }
    subtitleDebug.candidates = match.candidates.map((c) => ({ videoId: c.videoId, title: c.title, score: c.score }));
    let lastError = null;
    for (const candidate of match.candidates.slice(0, 5)) {
      try {
        english = await getEnglishSubtitles(candidate.videoId, env, subtitleDebug);
        break;
      } catch (e) {
        lastError = e;
      }
    }
    if (!english) throw lastError || new NoSubtitlesError("تعذّر سحب ترجمة الحلقة المطابقة.");
    }
  } catch (e) {
    console.error("[AniDoa] AnimeXin subtitle match failed:", e && e.message);
    return errorResponse(
      "تعذّر العثور على ترجمة إنجليزية لهذه الحلقة. يمكنك رفع ملف .srt أو لصق نص الترجمة ليترجمها السيرفر فوراً.",
      404,
      wantDebug
        ? { code: "NO_SUBTITLES", manual: true, debug: subtitleDebug }
        : { code: "NO_SUBTITLES", manual: true }
    );
  }
  const limit = await checkRateLimit(env, request, videoId);
  if (!limit.allowed) return rateLimitResponse(limit);

  try {
    const translated = normalizeCueTimings(filterGarbageCues(await translateSubtitles(english.cues, env)));
    const offset = dmVideoId ? await resolveCaptionOffset(translated) : 0;
    const record = {
      videoId,
      source: english.source,
      translatedAt: new Date().toISOString(),
      offset,
      version: SUB_CACHE_VERSION,
      subtitles: translated,
    };
    let cacheSaved = true;
    try {
      await kvPutEssential(env, "sub:" + videoId, record, { expirationTtl: SUB_CACHE_TTL_SECONDS });
    } catch (e) {
      cacheSaved = false;
      console.error("[AniDoa] KV subtitle cache failed:", e && e.message);
    }
    return jsonResponse({
      videoId,
      source: english.source,
      cached: false,
      cacheSaved,
      translatedAt: record.translatedAt,
      offset,
      subtitles: translated,
    });
  } catch (e) {
    console.error("[AniDoa] Translation failed:", e && e.message);
    subtitleDebug.translation = { status: "error", error: e.message || "فشلت ترجمة الحلقة." };
    return errorResponse(
      e.message || "فشلت ترجمة الحلقة. حاول مرة أخرى.",
      502,
      wantDebug ? { debug: subtitleDebug } : {}
    );
  } finally {
    // Keep the reservation until the translated subtitles are persisted.
    await releaseRateLimit(env, videoId);
  }
}

async function handleTranslateManual(request, env) {
  const parsed = await readJsonBody(request, MAX_MANUAL_TEXT_BYTES + 16 * 1024);
  if (!parsed.ok) return errorResponse(parsed.error, parsed.status);
  const body = parsed.value;
  const videoId = body && body.videoId;
  const playlistId = body && body.playlistId;
  const srtText = body && (body.srtText || body.text || "");
  if (!isValidVideoId(videoId) || !isValidPlaylistId(playlistId)) {
    return errorResponse("معرّف الفيديو أو المسلسل غير صالح.", 400, { code: "INVALID_INPUT" });
  }
  const membership = await requireLibraryEpisode(env, playlistId, videoId);
  if (membership.errorResponse) return membership.errorResponse;

  // Reuse a ready translation unless the caller explicitly forces a replacement.
  // (Manual translations are never invalidated by the auto cache version.)
  const existingTranslation = await kvGetJson(env, "sub:" + videoId);
  if (
    body.force !== true &&
    existingTranslation &&
    Array.isArray(existingTranslation.subtitles) &&
    existingTranslation.subtitles.length > 0
  ) {
    return jsonResponse({
      videoId,
      source: existingTranslation.source || "cache",
      cached: true,
      translatedAt: existingTranslation.translatedAt || null,
      subtitles: normalizeCueTimings(filterGarbageCues(existingTranslation.subtitles)),
    });
  }

  if (!srtText || typeof srtText !== "string" || srtText.trim().length < 10) {
    return errorResponse("نص الترجمة فارغ أو قصير جداً. الصق ملف ترجمة كاملاً.", 400);
  }
  if (new TextEncoder().encode(srtText).length > MAX_MANUAL_TEXT_BYTES) {
    return errorResponse("ملف الترجمة أكبر من الحد المسموح (500KB).", 413);
  }
  let cues = [];
  if (srtText.trim().startsWith("WEBVTT")) {
    cues = parseVTT(srtText);
  } else {
    cues = parseSRT(srtText);
    if (cues.length === 0) cues = parseVTT(srtText);
  }
  if (cues.length === 0) {
    return errorResponse("تعذّر فهم ملف الترجمة. تأكد أنه بصيغة SRT أو VTT صحيحة.", 400);
  }
  const limit = await checkRateLimit(env, request, videoId);
  if (!limit.allowed) return rateLimitResponse(limit);
  try {
    const translated = normalizeCueTimings(filterGarbageCues(await translateSubtitles(cues, env)));
    const record = {
      videoId,
      source: "manual",
      translatedAt: new Date().toISOString(),
      version: SUB_CACHE_VERSION,
      subtitles: translated,
    };
    let cacheSaved = true;
    try {
      await kvPutEssential(env, "sub:" + videoId, record, { expirationTtl: SUB_CACHE_TTL_SECONDS });
    } catch (e) {
      cacheSaved = false;
      console.error("[AniDoa] KV manual cache failed:", e && e.message);
    }
    return jsonResponse({
      videoId,
      source: "manual",
      cached: false,
      cacheSaved,
      translatedAt: record.translatedAt,
      subtitles: translated,
    });
  } catch (e) {
    console.error("[AniDoa] Manual translation failed:", e && e.message);
    return errorResponse(e.message || "فشلت ترجمة الملف المرفوع.", 502);
  } finally {
    // Keep the reservation until the translated subtitles are persisted.
    await releaseRateLimit(env, videoId);
  }
}

async function stableSourceId(prefix, value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(value)));
  const hex = Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return prefix + hex.slice(0, 24);
}

/**
 * معرّفات مستقلة عن المرآة: نفس المسلسل يُفتح من رابط مصدر على مرآة
 * مختلفة عن المرآة التي خُزّن تحتها، فكان يحسب playlistId مختلفاً
 * وتقود أزرار المشاهدة إلى 404. المعرّف الآن من سلَغ المسلسل (أو مسار
 * الحلقة) لا من النطاق الكامل. عند غياب السلَغ يُستخدم الرابط الكامل
 * كما كان (احتياطي آمن بلا تصادم).
 */
function canonicalPathname(url) {
  try {
    const parsed = new URL(url);
    let path = parsed.pathname || "";
    try { path = decodeURIComponent(path); } catch { /* keep raw */ }
    if (path.length > 1 && path.endsWith("/")) path = path.slice(0, -1);
    return path;
  } catch {
    return "";
  }
}

async function canonicalSeriesId(providerId, url) {
  const slug = seriesSlugFromUrl(providerId, url);
  if (slug) return stableSourceId("SRC_", providerId + ":slug:" + slug.toLowerCase());
  return stableSourceId("SRC_", providerId + ":" + String(url || ""));
}

async function canonicalVideoId(providerId, url) {
  const path = canonicalPathname(url);
  if (path) return stableSourceId("DM_", providerId + ":ep:" + path);
  return stableSourceId("DM_", providerId + ":" + String(url || ""));
}

/**
 * معرّفات الإرث لمسلسل: الإصدارات القديمة حسبت الـ id من الرابط الكامل
 * (النطاق + المسار)، فالمسلسل المخزّن قد يكون تحت أي مرآة وبأي من
 * صيغتي المسار (/<slug>/ أو /anime/<slug>/، بشرطة أخيرة أو بدونها).
 * تُفحص عند غياب المعرف القانوني لترحيل الإدخال القديم بدل تكراره.
 */
async function legacySeriesIds(providerId, url) {
  const provider = getProvider(providerId);
  if (!provider) return [];
  const slug = seriesSlugFromUrl(providerId, url);
  if (!slug) return [];
  const paths = ["/" + slug + "/", "/anime/" + slug + "/", "/" + slug, "/anime/" + slug];
  const ids = [];
  for (const mirror of provider.mirrors || []) {
    let origin = "";
    try { origin = new URL(mirror).origin; } catch { continue; }
    for (const path of paths) {
      ids.push(await stableSourceId("SRC_", providerId + ":" + origin + path));
    }
  }
  return [...new Set(ids)];
}

async function findSeriesByCanonicalOrLegacy(env, providerId, sourceUrl) {
  const canonicalId = await canonicalSeriesId(providerId, sourceUrl);
  let series = await kvGetJson(env, "playlist:" + canonicalId);
  if (series) return { series, playlistId: canonicalId, migrated: false };
  for (const legacyId of await legacySeriesIds(providerId, sourceUrl)) {
    if (legacyId === canonicalId) continue;
    series = await kvGetJson(env, "playlist:" + legacyId);
    if (series) {
      return { series, playlistId: legacyId, legacyPlaylistId: legacyId, canonicalPlaylistId: canonicalId, migrated: false };
    }
  }
  return { series: null, playlistId: canonicalId };
}

/**
 * مطابقة احتياطية بالعنوان: المسلسل نفسه قد يكون مخزّناً تحت سلَغ
 * مختلف كلياً (خطأ إملائي في سلَغ المصدر نفسه، مثل
 * "shrounding-the-heavens" مقابل "shrouding-the-heavens") فلا يطابق
 * المعرف القانوني ولا أي معرّف إرث. العنوان المطبَّع لنفس المصدر
 * يكفي للتعرف عليه — تُستخدم فقط عند فشل كل المطابقات بالمعرّف.
 */
async function findSeriesByTitle(env, providerId, title) {
  const wanted = normalizeSeriesName(title);
  if (!wanted) return null;
  const index = await listSeriesIndex(env);
  for (const entry of index) {
    if (!entry || entry.providerId !== providerId) continue;
    if (normalizeSeriesName(entry.title) !== wanted) continue;
    const series = await kvGetJson(env, "playlist:" + entry.playlistId);
    if (series) return { series, playlistId: entry.playlistId, titleMatched: true };
  }
  return null;
}

async function migrateSeriesPlaylistId(env, series, legacyPlaylistId, canonicalPlaylistId) {
  const migrated = { ...series, playlistId: canonicalPlaylistId };
  await kvPutNonEssential(env, "playlist:" + canonicalPlaylistId, migrated);
  await kvDeleteNonEssential(env, "playlist:" + legacyPlaylistId);
  // D5: إعادة قراءة الفهرس طازجاً قبل الكتابة.
  const fresh = await listSeriesIndex(env);
  const at = fresh.findIndex((item) => item.playlistId === legacyPlaylistId);
  if (at >= 0) {
    fresh[at] = { ...fresh[at], playlistId: canonicalPlaylistId };
    await saveSeriesIndex(env, fresh);
  }
  return migrated;
}

function importError(message, status) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function legacySlugCandidate(rawUrl) {
  try {
    const parts = new URL(rawUrl).pathname.split("/").filter(Boolean);
    let slug = parts.length ? decodeURIComponent(parts[parts.length - 1]).toLowerCase() : "";
    slug = slug
      .replace(/^(?:انمي|أنمي)-/, "")
      .replace(/-(?:الحلقة|episode|ep)-?\d+.*$/i, "")
      .replace(/-مترجمة?$/i, "")
      .replace(/^-+|-+$/g, "");
    return slug;
  } catch {
    return "";
  }
}

/**
 * ربط مرجع أنمي قديم من مصدر أُزيل بعمل WIT نفسه فقط:
 * مطابقة صارمة بالسلَغ أو العنوان الكامل في قاعدة WIT، ثم بحث
 * WIT الحي عند غياب الفهرس. لا يُجلب المصدر القديم أبداً، ولا
 * يُحذف سجل مكتبة المستخدم إن لم يوجد بديل WIT.
 */
async function findWitEquivalent(env, { title = "", url = "", episodeUrl = "" } = {}) {
  const wantedTitle = normalizeSeriesName(seriesSearchQuery(title || ""));
  const slugCandidates = [...new Set([legacySlugCandidate(url), legacySlugCandidate(episodeUrl)].filter(Boolean))];
  const slugTitle = slugCandidates.length ? normalizeSeriesName(slugCandidates[0].replace(/-/g, " ")) : "";
  try {
    const entries = await loadCatalogIndex(env, ANIME_PROVIDER_ID);
    for (const entry of Object.values(entries || {})) {
      if (!entry || entry.kind !== "series" || !entry.url) continue;
      const entrySlug = String(entry.slug || legacySlugCandidate(entry.url) || "").toLowerCase();
      const entryTitle = normalizeSeriesName(seriesSearchQuery(entry.title || ""));
      if (
        (entrySlug && slugCandidates.includes(entrySlug)) ||
        (wantedTitle && entryTitle === wantedTitle) ||
        (slugTitle && entryTitle === slugTitle)
      ) {
        return { providerId: ANIME_PROVIDER_ID, sourceUrl: entry.url, title: entry.title || title };
      }
    }
  } catch { /* بحث WIT الحي أدناه */ }
  const query = seriesSearchQuery(title || "") || slugCandidates[0]?.replace(/-/g, " ") || "";
  if (query.length < 2) return null;
  try {
    const search = await searchWithIndex(env, ANIME_PROVIDER_ID, query);
    const hit = (search.results || []).find((item) => {
      if (!item || item.kind !== "series" || !item.url) return false;
      const itemSlug = legacySlugCandidate(item.url);
      const itemTitle = normalizeSeriesName(seriesSearchQuery(item.title || ""));
      return (itemSlug && slugCandidates.includes(itemSlug)) ||
        (wantedTitle && itemTitle === wantedTitle) ||
        (slugTitle && itemTitle === slugTitle);
    });
    if (hit) return { providerId: ANIME_PROVIDER_ID, sourceUrl: hit.url, title: hit.title || title };
  } catch { /* لا بديل WIT مؤكد */ }
  return null;
}

/**
 * قلب الاستيراد: يجلب المسلسل من المصدر ويحفظه في المكتبة، ويُرجع
 * { entry, series }. يستعمله زر الإضافة (POST /api/catalog/import)
 * واسترجاع المشاهدة في handleWatch — مسار واحد لا مساران يتباعدان.
 * الأخطاء تُرمى مع status (422 إدخال/رفض، 502 فشل مصدر).
 */
async function importProviderSeries(env, providerId, sourceUrl, expectedTitle, options) {
  // طلب المالك 2026-12-13: المشاهدة لا تضيف للمكتبة أبداً — الإضافة
  // صريحة بزر فقط. addToLibrary=false (استرجاع المشاهدة) يحفظ سجل
  // الحلقات للتشغيل دون أي إدخال في أي مكتبة. ومع حساب مسجل تُحفظ
  // الإضافة في مكتبة الحساب لا الفهرس العام.
  const addToLibrary = !options || options.addToLibrary !== false;
  const accountUser = (options && options.user) || null;
  if (isRemovedAnimeProviderId(providerId)) {
    const equivalent = await findWitEquivalent(env, { title: expectedTitle, url: sourceUrl });
    if (!equivalent) {
      throw importError("المصدر القديم اتشال من AniDoa، والعمل ده مش موجود في WIT حالياً. سجل مكتبتك محفوظ زي ما هو.", 410);
    }
    providerId = equivalent.providerId;
    sourceUrl = equivalent.sourceUrl;
    expectedTitle = expectedTitle || equivalent.title;
  }
  if (!isActiveProviderId(providerId)) throw importError("مصدر المسلسل غير معروف.", 422);
  let found;
  try {
    found = providerId === ANIME_PROVIDER_ID
      ? await fetchProviderSeriesCached(env, providerId, sourceUrl)
      : await fetchProviderSeries(providerId, sourceUrl, fetch, true, { expectedTitle });
    // خنق الأصل يرجع صفحة بلا حلقات أحياناً (One Piece على هاتف
    // المالك 2026-12-14) — إعادة محاولة واحدة بعد مهلة قصيرة.
    if (!found.episodes.length && providerId !== ANIME_PROVIDER_ID) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      found = await fetchProviderSeries(providerId, sourceUrl, fetch, true, { expectedTitle });
    }
  } catch (error) {
    console.error("[AniDoa] Provider import failed:", error && error.message);
    throw importError(error && error.message ? error.message : "فشل استيراد المسلسل.", 502);
  }
  try {
    if (!found.episodes.length) throw importError("لم أجد حلقات قابلة للاستيراد في صفحة المسلسل.", 422);
    // قاعدة الكتالوج: مقارنة عدد/حالة/توقيع قبل الكتابة.
    await recordCatalogSeries(env, providerId, found).catch(() => false);
    const playlistId = await canonicalSeriesId(providerId, found.sourceUrl);
    // ترحيل إدخال إرث: نفس المسلسل مخزّن تحت معرّف مرآة قديم — يُحذف
    // المفتاح القديم من الفهرس حتى لا يتكرر المسلسل، ثم يُستورد من جديد
    // تحت المعرف القانوني المستقل عن المرآة.
    const legacy = addToLibrary ? await findSeriesByCanonicalOrLegacy(env, providerId, found.sourceUrl) : { series: null };
    if (legacy.series && legacy.legacyPlaylistId) {
      await kvDeleteNonEssential(env, "playlist:" + legacy.legacyPlaylistId);
      // D5: إعادة قراءة الفهرس طازجاً قبل الحفظ.
      await saveSeriesIndexFresh(env, (fresh) => {
        const at = fresh.findIndex((item) => item.playlistId === legacy.legacyPlaylistId);
        if (at >= 0) fresh.splice(at, 1);
        return fresh;
      });
    }
    // مطابقة بالعنوان كملاذ أخير (سلَغ المصدر نفسه مخطئ الإملاء):
    // إدخال مخزّن بالاسم نفسه تحت معرّف مختلف يُحذف حتى لا يتكرر
    // المسلسل بعد استيراده تحت المعرف القانوني.
    const titleEntry = addToLibrary ? await findSeriesByTitle(env, providerId, found.title) : null;
    if (titleEntry && titleEntry.playlistId !== playlistId) {
      await kvDeleteNonEssential(env, "playlist:" + titleEntry.playlistId);
      // D5: إعادة قراءة الفهرس طازجاً قبل الحفظ.
      await saveSeriesIndexFresh(env, (fresh) => {
        const at = fresh.findIndex((item) => item.playlistId === titleEntry.playlistId);
        if (at >= 0) fresh.splice(at, 1);
        return fresh;
      });
    }
    const episodes = await Promise.all(found.episodes.map(async (episode) => ({
      videoId: episode.videoId || await canonicalVideoId(providerId, episode.url || episode.sourceUrl),
      title: episode.title,
      thumbnail: "",
      position: episode.position,
      episodeNumber: typeof episode.episodeNumber === "number" ? episode.episodeNumber : null,
      publishedAt: "",
      providerId,
      sourceUrl: episode.url || episode.sourceUrl,
      sourceType: "provider",
      // موسم الحلقة إن صرّح به المصدر.
      ...(typeof episode.season === "number" ? { season: episode.season } : {}),
      ...(episode.seasonLabel ? { seasonLabel: episode.seasonLabel } : {}),
      ...(episode.unavailable ? { unavailable: true } : {}),
      ...(episode.eplister ? { eplister: true } : {}),
    })));
    const series = {
      playlistId,
      providerId,
      sourceType: "provider",
      sourceUrl: found.sourceUrl,
      title: found.title,
      thumbnail: found.thumbnail,
      status: found.status || null,
      year: typeof found.year === "number" ? found.year : null,
      type: found.type || null,
      episodes,
      fetchedAt: new Date().toISOString(),
      truncated: found.episodeCount >= 2000,
      totalFetched: episodes.length,
      totalAvailable: found.episodeCount,
    };
    try {
      await kvPutEssential(env, "playlist:" + playlistId, series);
    } catch (error) {
      // حد كتابة KV اليومي (2026-12-17): استرجاع المشاهدة لا يضيف
      // للمكتبة، ففشل حفظ سجل الحلقات لا يمنع تشغيل الحلقة من
      // البيانات المجلوبة في الذاكرة. الإضافة الصريحة للمكتبة
      // تظل تفشل بصوت عالٍ حتى لا يُظن أنها حُفظت.
      if (addToLibrary) throw error;
      console.error("[AniDoa] Watch-recovery playlist save skipped:", error && error.message);
    }
    if (!addToLibrary) {
      return {
        entry: {
          playlistId, providerId, sourceType: "provider", sourceUrl: found.sourceUrl,
          title: series.title, thumbnail: series.thumbnail,
          status: series.status, year: series.year, type: series.type,
          episodeCount: episodes.length, truncated: series.truncated,
          fetchedAt: series.fetchedAt, addedAt: new Date().toISOString(),
        },
        series,
      };
    }
    if (accountUser) {
      const data = await loadUserData(env, accountUser.username);
      const at = data.library.findIndex((item) => item.playlistId === playlistId);
      const userEntry = {
        playlistId, providerId, sourceType: "provider", sourceUrl: found.sourceUrl,
        title: series.title, thumbnail: series.thumbnail,
        status: series.status, year: series.year, type: series.type,
        episodeCount: episodes.length, truncated: series.truncated,
        fetchedAt: series.fetchedAt,
        addedAt: at >= 0 ? data.library[at].addedAt : new Date().toISOString(),
      };
      if (at >= 0) data.library[at] = userEntry;
      else data.library.unshift(userEntry);
      await saveUserData(env, accountUser.username, data);
      return { entry: userEntry, series };
    }
    // D5: إعادة قراءة الفهرس طازجاً قبل الحفظ — الجلب استغرق وقتاً
    // فالقراءة الأولى قديمة (انظر saveSeriesIndexFresh).
    const freshIndex = await listSeriesIndex(env);
    const existingAt = freshIndex.findIndex((item) => item.playlistId === playlistId);
    const entry = {
      playlistId,
      providerId,
      sourceType: "provider",
      sourceUrl: found.sourceUrl,
      title: series.title,
      thumbnail: series.thumbnail,
      status: series.status,
      year: series.year,
      type: series.type,
      episodeCount: episodes.length,
      truncated: series.truncated,
      fetchedAt: series.fetchedAt,
      addedAt: existingAt >= 0 ? freshIndex[existingAt].addedAt : new Date().toISOString(),
    };
    // Free-tier (2026-12-09): إعادة استيراد مسلسل موجود بنفس البيانات
    // لا تكتب الفهرس — الكتابة الواحدة المحفوظة هنا تساوي كتابة.
    const prevEntry = existingAt >= 0 ? freshIndex[existingAt] : null;
    const entryUnchanged = prevEntry &&
      prevEntry.title === entry.title &&
      prevEntry.thumbnail === entry.thumbnail &&
      prevEntry.episodeCount === entry.episodeCount &&
      prevEntry.sourceUrl === entry.sourceUrl &&
      prevEntry.status === entry.status &&
      prevEntry.year === entry.year &&
      prevEntry.type === entry.type &&
      prevEntry.truncated === entry.truncated;
    if (!entryUnchanged) {
      if (existingAt >= 0) freshIndex[existingAt] = entry;
      else freshIndex.unshift(entry);
      await saveSeriesIndex(env, freshIndex, WRITE_KIND_ESSENTIAL);
    }
    return { entry, series };
  } catch (error) {
    if (error && error.status) throw error;
    console.error("[AniDoa] Provider import failed:", error && error.message);
    throw importError(error && error.message ? error.message : "فشل استيراد المسلسل.", 502);
  }
}

async function handleImportProviderSeries(request, env, user) {
  const parsed = await readJsonBody(request, MAX_JSON_REQUEST_BYTES);
  if (!parsed.ok) return errorResponse(parsed.error, parsed.status);
  const body = parsed.value || {};
  const providerId = typeof body.providerId === "string" ? body.providerId : "";
  const sourceUrl = typeof body.url === "string" ? body.url : "";
  // العنوان كما ظهر في نتيجة البحث/الرابط القديم — يُستخدم
  // لربط مرجع مصدر محذوف ببديل WIT المطابق فقط.
  const expectedTitle = typeof body.expectedTitle === "string" ? body.expectedTitle : "";
  try {
    const { entry } = await importProviderSeries(env, providerId, sourceUrl, expectedTitle, { user });
    return jsonResponse({ ok: true, message: "تمت إضافة المسلسل إلى مكتبة AniDoa.", series: entry });
  } catch (error) {
    return errorResponse(error && error.message ? error.message : "فشل استيراد المسلسل.", (error && error.status) || 502);
  }
}

async function refreshProviderHealth(env) {
  const health = await checkProviderMirrors();
  // Free-tier (2026-12-09): صحة المرايا تتغير نادراً — لا تُكتب كل
  // ساعة، بل فقط عندما تتغير أعداد المرايا العاملة فعلاً.
  const prev = await kvGetJson(env, "providers:health");
  if (!healthChanged(prev, health)) return prev || health;
  await kvPutNonEssential(env, "providers:health", health);
  return health;
}

function healthChanged(prev, next) {
  if (!prev) return true;
  const prevList = Array.isArray(prev.providers) ? prev.providers : [];
  const nextList = Array.isArray(next.providers) ? next.providers : [];
  if (prevList.length !== nextList.length) return true;
  const byId = new Map(prevList.map((p) => [p.id, p]));
  for (const p of nextList) {
    const old = byId.get(p.id);
    if (!old) return true;
    const oldOnline = (old.mirrors || []).filter((m) => m.ok).length;
    const newOnline = (p.mirrors || []).filter((m) => m.ok).length;
    if (oldOnline !== newOnline || (old.mirrors || []).length !== (p.mirrors || []).length) return true;
  }
  return false;
}

async function refreshProviderCatalog(env) {
  const results = (await fetchAllProviderLatest()).filter((result) => isActiveProviderId(result.providerId));
  const changedSeries = [];
  for (const result of results) {
    const key = "catalog:latest:" + result.providerId;
    const prev = await kvGetJson(env, key);
    const episodes = (result.episodes || []).map((episode) => ({
      ...episode,
      episodeNumber: typeof episode.episodeNumber === "number" ? episode.episodeNumber : parseEpisodeNumber(episode.title, episode.url),
      seriesUrl: episode.seriesUrl || deriveSeriesUrlFromEpisode(result.providerId, episode.url),
      seriesTitle: episode.seriesTitle || latestEpisodeSeriesTitle(episode),
    }));
    result.episodes = episodes;
    if (result.clientOnly || !episodes.length) {
      // WIT من متصفح الزائر: لا نتيجة خادمية تمسح أحدث مخزّن.
      if (prev && Array.isArray(prev.episodes) && prev.episodes.length) {
        result.episodes = prev.episodes.map((ep) => ({
          ...ep,
          url: normalizeWitOriginalUrl(ep.url || ""),
          seriesUrl: ep.seriesUrl ? normalizeWitOriginalUrl(ep.seriesUrl) : ep.seriesUrl,
          thumbnail: String(ep.thumbnail || "").includes("witanime") && !/^https:\/\/(?:images\.)?witanime\.site\//i.test(String(ep.thumbnail || "")) ? "" : ep.thumbnail,
        }));
        continue;
      }
      continue;
    }
    // مقارنة قاعدة الكتالوج قبل التسخين: لا تُجلب صفحة عمل إلا
    // إن ظهرت حلقة أكبر من العدد/الأحدث المخزّن فعلاً.
    const changedUrls = await recordCatalogLatest(env, result.providerId, episodes).catch(() => []);
    for (const seriesUrl of changedUrls) changedSeries.push({ providerId: result.providerId, seriesUrl });
    if (latestChanged(prev, result)) {
      await kvPutNonEssential(env, key, result);
    }
  }
  try {
    const thumbs = [];
    for (const result of results) {
      for (const ep of (result.episodes || []).slice(0, 15)) {
        if (ep && ep.thumbnail) thumbs.push(ep.thumbnail);
      }
    }
    await Promise.all(thumbs.slice(0, 30).map((thumb) =>
      handlePoster(env, new URL("https://anidoa.internal/poster?u=" + encodeURIComponent(thumb))).catch(() => null)
    ));
  } catch { /* التسخين تحسين فقط */ }
  return { results, changedSeries };
}

function latestChanged(prev, next) {
  if (!prev) return true;
  const prevUrls = (prev.episodes || []).map((e) => e.sourceUrl || e.url || "").join("|");
  const nextUrls = (next.episodes || []).map((e) => e.sourceUrl || e.url || "").join("|");
  return prevUrls !== nextUrls || (prev.error || null) !== (next.error || null);
}

const SYNC_STATE_KEY = "catalog:sync-state";
// Free-tier (2026-12-09): SYNC_CURSOR_KEY ("catalog:refresh-cursor")
// أُلغي — الدوران الساعي بالساعة بدل مؤشر محفوظ في KV.
const RELATIONS_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * حالة آخر مزامنة مجدولة — تُقرأ من /api/catalog/latest وتعرضها الرئيسية،
 * حتى يرى صاحب الموقع متى حدث آخر تحديث وأي مصدر فشل ولماذا، بدل
 * "في انتظار أول تحديث مجدول" إلى الأبد.
 */
async function recordSyncState(env, state) {
  try {
    // Free-tier (2026-12-09): حالة المزامنة متطابقة معظم الساعات —
    // تُكتب فقط عندما يتغير مضمونها (لا الطوابع الزمنية).
    const prev = sanitizeSyncState(await kvGetJson(env, SYNC_STATE_KEY));
    if (prev && !syncStateChanged(prev, state)) return;
    await kvPutNonEssential(env, SYNC_STATE_KEY, { ...state, recordedAt: new Date().toISOString() });
  } catch (e) {
    console.error("[AniDoa] Sync state save failed:", e && e.message);
  }
}

function syncStateChanged(prev, next) {
  const pick = (s) => JSON.stringify({
    health: s.health || null,
    catalog: s.catalog || null,
    index: (s.index || []).map((i) => ({ providerId: i.providerId, added: i.added, total: i.total, done: i.done, error: i.error || null })),
    series: s.series || null,
  });
  return pick(prev) !== pick(next);
}

function sanitizeSyncState(state) {
  if (!state || typeof state !== "object") return null;
  const clean = { ...state };
  if (clean.health && Array.isArray(clean.health.providers)) {
    clean.health = {
      ...clean.health,
      providers: clean.health.providers.filter((provider) => provider && isActiveProviderId(provider.id)),
    };
  }
  for (const key of ["catalog", "index"]) {
    if (Array.isArray(clean[key])) {
      clean[key] = clean[key].filter((entry) => entry && (!entry.providerId || isActiveProviderId(entry.providerId)));
    }
  }
  if (Array.isArray(clean.series)) {
    clean.series = clean.series.filter((entry) =>
      !entry || !/anime4up|animee4up|shahiid/i.test(String(entry.error || ""))
    );
  }
  return clean;
}

async function getSyncState(env) {
  return sanitizeSyncState(await kvGetJson(env, SYNC_STATE_KEY));
}

/**
 * تحديث أحدث الحلقات + صحة المرايا + حلقات المسلسلات المستوردة، مع عزل
 * الأخطاء: فشل جزء لا يمنع الأجزاء الأخرى ولا يخفي سبب الفشل.
 * يُرجع ملخصاً يُحفظ في KV ويُعرض في الواجهة.
 */
async function runCatalogSync(env) {
  const summary = { ranAt: new Date().toISOString(), health: null, catalog: [], series: [] };
  // Free-tier (2026-12-09): إن نفدت ميزانية كتابة اليوم، لا تُنفَّذ
  // المزامنة أصلاً — لا كتابات إطلاقاً، والقراءة الحية تُبقي الموقع
  // يعمل. تُستأنف تلقائياً بعد تصفير الحد 00:00 UTC.
  if (!(await budgetAllowsNonEssential(env))) {
    return { ...summary, skipped: "write-budget" };
  }
  try {
    const health = await refreshProviderHealth(env);
    summary.health = {
      ok: true,
      providers: (health.providers || []).map((p) => ({
        id: p.id,
        online: (p.mirrors || []).filter((m) => m.ok).length,
        total: (p.mirrors || []).length,
      })),
    };
  } catch (e) {
    summary.health = { ok: false, error: (e && e.message) || "فشل فحص المرايا" };
  }
  try {
    const { results, changedSeries } = await refreshProviderCatalog(env);
    summary.catalog = results.map((r) => ({
      providerId: r.providerId,
      episodes: (r.episodes || []).length,
      error: r.error || null,
    }));
    // تسخين صفحات الأعمال التي تغيّرت فعلاً بمقارنة قاعدة
    // الكتالوج فقط — لا إعادة جلب كل أحدث الحلقات كل ساعة.
    try {
      let warmed = 0;
      for (const target of changedSeries.slice(0, 4)) {
        try {
          await fetchProviderSeriesCached(env, target.providerId, target.seriesUrl);
          warmed++;
        } catch { /* التسخين تحسين فقط */ }
      }
      summary.warmedSeriesPages = warmed;
      summary.changedSeries = changedSeries.length;
    } catch { /* التسخين تحسين فقط */ }
  } catch (e) {
    summary.catalog = [{ error: (e && e.message) || "فشل تحديث الكتالوج" }];
  }
  // تسخين تدريجي لمكتبة الأنمي/الدونغهوا (2026-12-13): بطاقات
  // المكتبة (3370 عملاً) كانت باردة كلها — بوسترها وصفحة مسلسلها
  // يُجلبان حياً من أصل مخنوق فيفشلان على هاتف المالك. كل تشغيل
  // يسخّن شريحة دوّارة (25 مسلسلاً: صفحة + بوستر) حتى تُغطى
  // المكتبة كلها خلال أيام، ثم تُبقى دافئة. يتوقف التسخين إن
  // اقتربت كتابات اليوم من الحد حتى لا يزاحم الأساسيات.
  try {
    const estimated = await estimateWritesToday(env);
    if (estimated < 100) {
      const pool = [];
      for (const providerId of ACTIVE_PROVIDER_IDS) {
        const entries = await loadCatalogIndex(env, providerId).catch(() => ({}));
        for (const entry of Object.values(entries || {})) {
          if (
            entry && entry.url && entry.kind === "series" &&
            (!entry.status || typeof entry.episodeCount !== "number" ||
              (typeof entry.latestEpisode === "number" && entry.latestEpisode > entry.episodeCount))
          ) {
            pool.push({ providerId, url: entry.url, thumbnail: entry.thumbnail || "" });
          }
        }
      }
      if (pool.length) {
        const now = new Date();
        const slot = Math.floor(now.getTime() / (60 * 60 * 1000));
        const start = (slot * 2) % pool.length;
        let warmed = 0;
        for (let i = 0; i < Math.min(2, pool.length); i++) {
          const item = pool[(start + i) % pool.length];
          try {
            const found = await fetchProviderSeriesCached(env, item.providerId, item.url);
            const thumb = item.thumbnail || (found && found.thumbnail) || "";
            if (thumb) {
              const posterUrl = new URL("https://anidoa.internal/poster?u=" + encodeURIComponent(thumb));
              await handlePoster(env, posterUrl).catch(() => null);
            }
            warmed++;
          } catch { /* التسخين تحسين فقط */ }
        }
        summary.warmedLibrary = warmed;
      }
    }
  } catch { /* التسخين تحسين فقط */ }
  // تسخين أنواع دوّار: نوعان كل ساعة حتى لا يدفع أول زائر جلب Kitsu.
  try {
    const slot = Math.floor(Date.now() / (60 * 60 * 1000));
    await fetchGenreTitles(env, GENRE_LIST[slot % GENRE_LIST.length]);
  } catch { /* التسخين تحسين فقط */ }
  // تسخين HTML المكتبة في cron حتى لا يدفع أول زائر 5.7s بعد انتهاء الكاش.
  try {
    await handleLibrary("anime", env, 1, null, {});
    await handleLibrary("donghua", env, 1, null, {});
    summary.warmedLibraryPages = true;
  } catch { /* التسخين تحسين فقط */ }
  // الفهرس العميق: خطوة مشي واحدة لكل مصدر في كل تشغيل مجدول —
  // الأرشيف الكامل يُبنى تدريجياً خلال يومين تقريباً ثم يُعاد أسبوعياً.
  try {
    const steps = [];
    for (const providerId of ACTIVE_PROVIDER_IDS) {
      try {
        steps.push(await stepCatalogIndex(env, providerId));
      } catch (e) {
        steps.push({ providerId, error: (e && e.message) || "فشل خطوة الفهرس" });
      }
    }
    summary.index = steps;
  } catch (e) {
    summary.index = [{ error: (e && e.message) || "فشل مشي الفهرس" }];
  }
  try {
    summary.series = await refreshImportedProviderSeries(env);
  } catch (e) {
    summary.series = [{ error: (e && e.message) || "فشل تحديث المسلسلات المستوردة" }];
  }
  await recordSyncState(env, summary);
  return summary;
}

async function refreshImportedProviderSeries(env) {
  const index = await listSeriesIndex(env);
  const imported = index.filter((entry) => entry && entry.sourceType === "provider" && isActiveProviderId(entry.providerId));
  if (imported.length === 0) return [];
  // نافذة دوّارة: كل تشغيل يحدّث مسلسلين تاليين حسب الأقدم، فيدور
  // التحديث على كل المكتبة بدل تحديث نفس الأقدم فقط إلى الأبد.
  // Free-tier (2026-12-09): مسلسلان لا 5 — بمكتبة 4 مسلسلات يُفحص
  // كل مسلسل كل ساعتين تقريباً، وهذا كافٍ لالتقاط حلقات جديدة (تنزل
  // يومياً/أسبوعياً). والدوران بالساعة بدل مفتاح مؤشر في KV يوفّر
  // كتابة المؤشر كل تشغيل.
  const ordered = [...imported].sort((a, b) =>
    String(a.fetchedAt || a.addedAt || "").localeCompare(String(b.fetchedAt || b.addedAt || ""))
  );
  const start = ordered.length ? new Date().getUTCHours() % ordered.length : 0;
  const candidates = [];
  for (let i = 0; i < Math.min(2, ordered.length); i++) {
    candidates.push(ordered[(start + i) % ordered.length]);
  }
  // D5: تحديثات الفهرس تُجمع هنا وتُطبَّق على قراءة طازجة في النهاية
  // (لا على قراءة بداية التشغيل — التحديث الساعي طويل فهي قديمة).
  const indexPatches = new Map();
  const latestByProvider = new Map();
  for (const providerId of ACTIVE_PROVIDER_IDS) {
    const latest = await kvGetJson(env, "catalog:latest:" + providerId).catch(() => null);
    latestByProvider.set(providerId, Array.isArray(latest && latest.episodes) ? latest.episodes : []);
  }
  const outcomes = await Promise.all(candidates.map(async (entry) => {
    const existing = await kvGetJson(env, "playlist:" + entry.playlistId);
    if (!existing || !existing.sourceUrl || !isActiveProviderId(existing.providerId)) return { playlistId: entry.playlistId, skipped: true };
    // مقارنة قبل الجلب: عمل مكتمل لا يُعاد جلبه، وعمل لم تظهر
    // له حلقة أحدث في تغذية المصدر وفحصه حديث لا يُعاد جلبه.
    if (existing.status === "completed" || entry.status === "completed") {
      return { playlistId: entry.playlistId, episodeCount: (existing.episodes || []).length, unchanged: true, completed: true };
    }
    const knownLatest = (existing.episodes || []).reduce(
      (max, ep) => typeof ep.episodeNumber === "number" ? Math.max(max, ep.episodeNumber) : max,
      0
    );
    const feedLatest = (latestByProvider.get(existing.providerId) || [])
      .filter((ep) => normalizeSeriesName(latestEpisodeSeriesTitle(ep)) === normalizeSeriesName(existing.title || ""))
      .reduce((max, ep) => Math.max(max, parseEpisodeNumber(ep.title, ep.url) || 0), 0);
    const fetchedAge = existing.fetchedAt ? Date.now() - Date.parse(existing.fetchedAt) : Infinity;
    if (feedLatest <= knownLatest && fetchedAge < 12 * 60 * 60 * 1000) {
      return { playlistId: entry.playlistId, episodeCount: (existing.episodes || []).length, unchanged: true };
    }
    try {
      const fresh = existing.providerId === ANIME_PROVIDER_ID
        ? await fetchProviderSeriesCached(env, existing.providerId, existing.sourceUrl)
        : await fetchProviderSeries(existing.providerId, existing.sourceUrl);
      if (!fresh.episodes.length) return { playlistId: entry.playlistId, skipped: true };
      await recordCatalogSeries(env, existing.providerId, fresh).catch(() => false);
      const oldByUrl = new Map((existing.episodes || []).map((episode) => [episode.sourceUrl, episode]));
      const episodes = await Promise.all(fresh.episodes.map(async (episode) => {
        const old = oldByUrl.get(episode.url);
        return {
          ...(old || {}),
          videoId: old ? old.videoId : await canonicalVideoId(existing.providerId, episode.url),
          title: episode.title,
          thumbnail: old && old.thumbnail || "",
          position: episode.position,
          episodeNumber: typeof episode.episodeNumber === "number" ? episode.episodeNumber : (old && old.episodeNumber) || null,
          publishedAt: old && old.publishedAt || "",
          providerId: existing.providerId,
          sourceUrl: episode.url || episode.sourceUrl,
          sourceType: "provider",
          // موسم الحلقة الطازج من دمج المواسم يقدَّم على المحفوظ (2026-12-08).
          ...(typeof episode.season === "number" ? { season: episode.season } : {}),
          ...(episode.seasonLabel ? { seasonLabel: episode.seasonLabel } : {}),
          ...(episode.unavailable ? { unavailable: true } : {}),
          ...(episode.eplister ? { eplister: true } : {}),
        };
      }));
      const updated = {
        ...existing,
        title: fresh.title || existing.title,
        thumbnail: fresh.thumbnail || existing.thumbnail || "",
        status: fresh.status || existing.status || null,
        year: typeof fresh.year === "number" ? fresh.year : existing.year || null,
        type: fresh.type || existing.type || null,
        episodes,
        fetchedAt: new Date().toISOString(),
        truncated: fresh.episodeCount >= 2000,
        totalFetched: episodes.length,
        totalAvailable: fresh.episodeCount,
      };
      // Free-tier (2026-12-09): تُكتب قائمة التشغيل فقط عند تغيّر
      // مادي (حلقات جديدة/محذوفة أو عنوان/بوستر مختلف) — لا عند كل
      // تشغيل ساعي لمجرد طابع fetchedAt جديد. بلا حلقات جديدة لا كتابة.
      const episodesUnchanged =
        (existing.episodes || []).length === episodes.length &&
        (existing.episodes || []).every((ep, i) => ep && ep.videoId === episodes[i].videoId && ep.title === episodes[i].title) &&
        (existing.title || "") === (updated.title || "") &&
        (existing.thumbnail || "") === (updated.thumbnail || "") &&
        (existing.status || null) === (updated.status || null);
      if (episodesUnchanged) {
        return { playlistId: entry.playlistId, episodeCount: episodes.length, unchanged: true };
      }
      await kvPutNonEssential(env, "playlist:" + entry.playlistId, updated);
      indexPatches.set(entry.playlistId, { title: updated.title, thumbnail: updated.thumbnail, status: updated.status, year: updated.year, type: updated.type, episodeCount: episodes.length, truncated: updated.truncated, fetchedAt: updated.fetchedAt });
      return { playlistId: entry.playlistId, episodeCount: episodes.length };
    } catch (error) {
      console.error("[AniDoa] Provider series refresh failed:", entry.playlistId, error && error.message);
      return { playlistId: entry.playlistId, error: error && error.message };
    }
  }));
  // D5: تُطبَّق تحديثات الفهرس على قراءة طازجة قبل الحفظ — التحديث
  // الساعي طويل (جلب 5 مسلسلات) فقراءته الأولى قديمة حتماً، وكتابتها
  // كانت تُحيي مسلسلاً حُذف أثناء التشغيل.
  if (indexPatches.size) {
    const fresh = await listSeriesIndex(env);
    for (const [playlistId, patch] of indexPatches) {
      const at = fresh.findIndex((item) => item.playlistId === playlistId);
      if (at >= 0) fresh[at] = { ...fresh[at], ...patch };
    }
    await saveSeriesIndex(env, fresh);
  }
  // Free-tier (2026-12-09): مفتاح المؤشر SYNC_CURSOR_KEY أُلغي — الدوران
  // بالساعة الآن، فلا كتابة مؤشر كل تشغيل.
  return outcomes;
}

/**
 * علاقات مسلسل: تُجلب من AniList/Jikan وتُحفظ 7 أيام في KV.
 * إن لم يوجد تطابق واثق يُرجع { matched: false } فتعرض الواجهة لا شيء.
 */

/**
 * هل تحمل العلاقات توصيات فعلية في قسم "اقتراحات مشابهة"؟ أعمال
 * مرتبطة وحدها لا تكفي — قسم التوصيات نفسه يجب أن يظهر دائماً
 * (Batch 2)، فإن غابت التوصيات يُملأ القسم من رواج/تصفح المصدر
 * نفسه بدل تركه فارغاً، حتى لو وُجدت أعمال مرتبطة.
 */
function relationsHaveRecommendations(data) {
  if (!data || !data.matched) return false;
  return Array.isArray(data.recommendations) && data.recommendations.length > 0;
}

function isSameSeriesTitle(a, b) {
  const na = normalizeSeriesName(a);
  const nb = normalizeSeriesName(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  const baseA = normalizeSeriesName(baseSeriesTitle(a, "") || a);
  const baseB = normalizeSeriesName(baseSeriesTitle(b, "") || b);
  if (baseA && baseA === baseB) return true;
  // "Martial Universe" مقابل "Martial Universe Season 7": العمل نفسه.
  return na.startsWith(nb) || nb.startsWith(na);
}

/**
 * توصيات احتياطية من المصدر نفسه: رواج AnimXin أولاً (مرتبة من
 * المصدر)، وإلا قائمة تصفح المصدر — مخزّنة ساعة في KV عبر
 * getPopularData/getBrowseData فلا تكلّف جلباً حياً مع كل صفحة.
 * المسلسل نفسه ومواسمه تُستبعد من القائمة.
 */
async function fetchFallbackRecommendations(env, providerId, seriesTitle) {
  let entries = [];
  let source = "browse";
  if (providerId === "animxin") {
    try {
      const popular = await getPopularData(env, providerId, false);
      if (Array.isArray(popular.entries) && popular.entries.length) {
        entries = popular.entries;
        source = "popular";
      }
    } catch {
      entries = [];
    }
  }
  if (!entries.length) {
    try {
      const browse = await getBrowseData(env, providerId, false);
      entries = Array.isArray(browse.series) ? browse.series : [];
      source = "browse";
    } catch {
      entries = [];
    }
  }
  const recommendations = [];
  for (const entry of entries) {
    if (!entry || !entry.title) continue;
    if (isSameSeriesTitle(entry.title, seriesTitle)) continue;
    recommendations.push({
      id: null,
      title: entry.title,
      format: null,
      status: null,
      episodes: typeof entry.episodeCount === "number" ? entry.episodeCount : null,
      coverImage:
        typeof entry.thumbnail === "string" && entry.thumbnail.startsWith("https://")
          ? entry.thumbnail
          : null,
    });
    if (recommendations.length >= 8) break;
  }
  return { source, recommendations };
}

/**
 * يضمن قسم توصيات غير فارغ: علاقات AniList/Jikan/المصدر أولاً،
 * فإن غابت التوصيات يُملأ القسم من المصدر نفسه (رواجه أو تصفحه).
 * لا يُخزَّن الاحتياطي في كاش العلاقات (7 أيام) حتى لا يحجب علاقات
 * حقيقية لاحقاً — رواج/تصفح المصدر مخزّن ساعة أصلاً.
 */
async function withRecommendationsFallback(env, relations, providerId, seriesTitle) {
  if (relationsHaveRecommendations(relations)) return relations;
  if (!providerId || !seriesTitle) return relations;
  const fallback = await fetchFallbackRecommendations(env, providerId, seriesTitle);
  if (!fallback.recommendations.length) return relations;
  const base = relations && relations.matched
    ? relations
    : {
        matchedTitle: seriesTitle,
        synopsis: null,
        format: null,
        status: null,
        episodes: null,
        genres: [],
        score: null,
        coverImage: null,
        nextSeason: [],
        previousSeason: [],
        movies: [],
        related: [],
      };
  return {
    ...base,
    matched: true,
    source: fallback.source,
    fallback: true,
    recommendations: fallback.recommendations,
  };
}

/** رقم نطاق الحلقات المطلوب من ?range= (1 افتراضياً، بلا حد أعلى هنا — الواجهة تقصّه). */
function parseRangeParam(value) {
  const n = Number.parseInt(String(value || ""), 10);
  return Number.isFinite(n) && n >= 1 ? n : 1;
}

/**
 * مواسم شقيقة لمسلسل في المكتبة: من فهرس المكتبة نفسه (بلا شبكة) —
 * إدخالات أخرى لنفس المصدر وبنفس مفتاح العنوان (مواسم أخرى مستوردة).
 */
async function findLibrarySiblingSeasons(env, series) {
  const index = await listSeriesIndex(env);
  const items = index
    .filter((entry) => entry && entry.providerId === series.providerId && entry.playlistId !== series.playlistId)
    .map((entry) => ({
      title: entry.title,
      url: entry.sourceUrl,
      providerId: entry.providerId,
      thumbnail: entry.thumbnail || "",
      episodeCount: typeof entry.episodeCount === "number" ? entry.episodeCount : null,
    }));
  return collectSiblingSeasons(series, items);
}

/**
 * مواسم شقيقة لمسلسل من المصدر: من "أعمال مرتبطة" في صفحته أولاً،
 * فإن لم تكفِ (أقل من موسمين) وكان عنوانه أو سلَغ رابطه يحمل رقم
 * موسم (صفحات AnimXin تعنون صفحة الموسم بالاسم الأساسي وحده)،
 * يُبحث في المصدر نفسه بالاسم الأساسي. أي فشل يُرجع ما وُجد — بلا
 */
async function findProviderSiblingSeasons(providerId, found, env) {
  const current = { title: found.title, url: found.sourceUrl, providerId };
  let seasons = collectSiblingSeasons(current, found.related || []);
  if (seasons.length < 2) {
    // الصفحة الأساسية بلا لاحقة موسم (\"Martial Universe\" وحده) كانت
    // تتخطى بحث المواسم تماماً لأن parsed null — فيُبحث بالاسم الأساسي
    // من العنوان نفسه حتى تظهر رقائق المواسم على الصفحة الرئيسية أيضاً،
    // لا على صفحات المواسم فقط. نتيجة البحث تُخزَّن ساعة واحدة في KV
    // حتى لا يُضرب المصدر ببحث إضافي مع كل تحميل لصفحة المسلسل.
    const parsed = parseSeasonFromSeries(found.title, found.sourceUrl);
    const baseTitle = (parsed && parsed.baseTitle) || baseSeriesTitle(found.title, found.sourceUrl) || cleanCatalogTitle(found.title || "");
    if (baseTitle) {
      let searchResults = null;
      const cacheKey = env
        ? "seasonsearch:v1:" + providerId + ":" + baseTitle.toLowerCase().replace(/[^a-z0-9\u0600-\u06ff]+/gi, "-").replace(/^-+|-+$/g, "").slice(0, 80)
        : null;
      if (cacheKey) {
        try {
          const cached = await kvGetJson(env, cacheKey);
          if (cached && cached.fetchedAt && Date.now() - Date.parse(cached.fetchedAt) < 3600_000 && Array.isArray(cached.results)) {
            searchResults = cached.results;
          }
        } catch {}
      }
      if (!searchResults) {
        try {
          const search = await searchProviderCatalog(providerId, baseTitle);
          searchResults = (search && search.results) || [];
          if (cacheKey) {
            try { await kvPutNonEssential(env, cacheKey, { fetchedAt: new Date().toISOString(), results: searchResults }, { expirationTtl: CACHE_TTL_SECONDS }); } catch {}
          }
        } catch {
          // تُستخدم المواسم من الصفحة نفسها فقط.
          searchResults = null;
        }
      }
      if (searchResults) {
        seasons = collectSiblingSeasons(current, [...(found.related || []), ...searchResults]);
      }
    }
  }
  return seasons;
}

/**
 * روابط مباشرة لبطاقات المواسم/العلاقات: الضغط يفتح صفحة العمل
 * نفسه لا بحثاً (طلب المالك 2026-12-14). يُطابَق العنوان تماماً
 * مع فهرس المصادر؛ عند غياب تطابق يبقى رابط البحث احتياطياً.
 */
async function enrichRelationsLinks(env, data, providerId) {
  if (!data || !data.matched) return data;
  const groups = ["previousSeason", "nextSeason", "movies", "related", "recommendations"];
  const entries = groups.flatMap((group) => (Array.isArray(data[group]) ? data[group] : []));
  if (!entries.length) return data;
  const targetProviderId = providerId === DONGHUA_PROVIDER_ID ? DONGHUA_PROVIDER_ID : ANIME_PROVIDER_ID;
  const index = await loadCatalogIndex(env, targetProviderId).catch(() => ({}));
  const byTitle = new Map();
  const bySlug = new Map();
  for (const entry of Object.values(index || {})) {
    if (!entry || !entry.url || entry.kind !== "series" || !entry.title) continue;
    const key = normalizeSeriesName(seriesSearchQuery(entry.title));
    if (key && !byTitle.has(key)) byTitle.set(key, entry.url);
    const slug = String(entry.slug || legacySlugCandidate(entry.url) || "").toLowerCase();
    if (slug && !bySlug.has(slug)) bySlug.set(slug, entry.url);
  }
  for (const entry of entries) {
    const titleKey = normalizeSeriesName(entry.title || "");
    const titleSlug = titleKey.replace(/\s+/g, "-");
    const url = byTitle.get(titleKey) || bySlug.get(titleSlug) || "";
    if (url) {
      entry.href = "/series?provider=" + encodeURIComponent(targetProviderId) + "&url=" + encodeURIComponent(url);
    } else {
      delete entry.href;
    }
  }
  return data;
}

async function getSeriesRelations(env, playlistId) {
  const series = await kvGetJson(env, "playlist:" + playlistId);
  if (!series) return { matched: false, reason: "not-in-library" };
  // v13: بطاقات الأنمي تودّي WIT فقط والدونغهوا AnimXin فقط.
  const cacheKey = "relations:v13:" + playlistId;
  const cached = await kvGetJson(env, cacheKey);
  if (cached && cached.fetchedAt) {
    const age = Date.now() - Date.parse(cached.fetchedAt);
    if (Number.isFinite(age) && age < RELATIONS_TTL_MS && cached.data) {
      return cached.data;
    }
  }
  const data = await enrichRelationsLinks(env, await fetchSeriesRelations(series.title || "", fetch, {
    providerId: series.providerId || "",
    sourceUrl: series.sourceUrl || "",
  }), series.providerId || "");
  // لا تُخزَّن نتيجة سلبية 7 أيام: فشل عابر للمصدر كان يسمّم الصفحة
  // لأسبوع كامل (كما حدث مع Renegade Immortal) — تُعاد المحاولة لاحقاً.
  if (data && data.matched) {
    try {
      await kvPutNonEssential(env, cacheKey, { fetchedAt: new Date().toISOString(), data }, { expirationTtl: RELATIONS_CACHE_TTL_SECONDS });
    } catch (e) {
      console.error("[AniDoa] Relations cache save failed:", e && e.message);
    }
  }
  return data;
}

async function handleHome(env, user) {
  if (user) {
    const data = await loadUserData(env, user.username);
    return htmlResponse(renderHome(dedupeSeriesIndexEntries(data.library), {
      user,
      favorites: data.favorites,
      watchLater: data.watchLater,
      history: data.history,
    }));
  }
  const seriesList = await listSeriesIndex(env);
  // العمل نفسه من مصدرين بطاقة واحدة في الرئيسية (يُفضَّل الأعلى حلقات).
  return htmlResponse(renderHome(dedupeSeriesIndexEntries(seriesList), { user: null }));
}

const BROWSE_TTL_MS = 6 * 60 * 60 * 1000; // 6 ساعات: تقليل جلب/كتابات (شكوى بطء وKV 2026-12-13)
const POPULAR_TTL_MS = 60 * 60 * 1000;

/**
 * قوائم الرواج (الأكثر شهرة / الأعلى تقييماً): تُحفظ في KV ساعة كاملة،
 * وتُحدَّث من المصدر عند انتهاء الصلاحية أو بطلب صريح — نفس نمط التصفح.
 */
async function getPopularData(env, providerId, forceRefresh) {
  const key = "popular:v2:" + providerId;
  const cached = await kvGetJson(env, key);
  if (!forceRefresh && cached && cached.fetchedAt && Array.isArray(cached.entries)) {
    const age = Date.now() - Date.parse(cached.fetchedAt);
    if (Number.isFinite(age) && age < POPULAR_TTL_MS) return cached;
  }
  try {
    const fresh = await fetchProviderPopular(providerId);
    try {
      // Free-tier (2026-12-09): تُكتب فقط عند تغيّر القائمة فعلاً.
      if (!sameCatalogUrls((cached && cached.entries) || [], fresh.entries || [])) {
        await kvPutNonEssential(env, key, fresh, { expirationTtl: CACHE_TTL_SECONDS });
      }
    } catch (e) {
      console.error("[AniDoa] Popular cache save failed:", e && e.message);
    }
    return fresh;
  } catch (error) {
    if (cached && Array.isArray(cached.entries)) return { ...cached, error: (error && error.message) || "فشل التحديث" };
    throw error;
  }
}

/**
 * دمج إدخالات الفهرس العميق في قائمة تصفح مصدر: القائمة المجلوبة من
 * الصفحة الرئيسية للمصدر تحوي 20–60 عنواناً فقط؛ الفهرس يكملها بكل
 * الأرشيف. تُدمج عند القراءة لا عند الحفظ، فيظهر نمو الفهرس فوراً.
 * إدخالات بلا بوستر تُعرض ببطاقة بديلة حتى تُثري لاحقاً.
 */
async function mergeIndexIntoBrowse(env, providerId, data) {
  if (!isActiveProviderId(providerId)) return data;
  try {
    const entries = await loadCatalogIndex(env, providerId);
    const keys = Object.keys(entries || {});
    if (!keys.length) return { ...data, indexTotal: 0 };
    const existing = new Set(
      (Array.isArray(data.series) ? data.series : []).map((item) => normalizeSeriesName(item.title))
    );
    const dbByTitle = new Map(Object.entries(entries || {}));
    data = {
      ...data,
      series: (Array.isArray(data.series) ? data.series : []).map((item) => {
        const db = dbByTitle.get(normalizeSeriesName(item.title));
        if (!db) return item;
        return {
          ...item,
          slug: item.slug || db.slug || legacySlugCandidate(item.url),
          thumbnail: item.thumbnail || db.thumbnail || "",
          episodeCount: typeof item.episodeCount === "number" ? item.episodeCount : db.episodeCount,
          latestEpisode: typeof item.latestEpisode === "number" ? item.latestEpisode : db.latestEpisode,
          status: item.status || db.status || null,
          year: typeof item.year === "number" ? item.year : db.year,
          type: item.type || db.type || null,
        };
      }),
    };
    const extra = [];
    for (const key of keys) {
      if (existing.has(key)) continue;
      const entry = entries[key];
      if (!entry || !entry.url) continue;
      extra.push({
        providerId,
        slug: entry.slug || legacySlugCandidate(entry.url),
        title: stripSlugGibberishSuffix(entry.title),
        url: entry.url,
        thumbnail: entry.thumbnail || "",
        kind: "series",
        episodeCount: typeof entry.episodeCount === "number" ? entry.episodeCount : null,
        latestEpisode: typeof entry.latestEpisode === "number" ? entry.latestEpisode : null,
        status: entry.status || null,
        year: typeof entry.year === "number" ? entry.year : null,
        type: entry.type || null,
        fromIndex: true,
      });
    }
    extra.sort((a, b) => String(a.title).localeCompare(String(b.title)));
    return { ...data, series: [...(data.series || []), ...extra], indexTotal: keys.length };
  } catch {
    return data;
  }
}

/**
 * قوائم تصفح المكتبات: تُحفظ في KV ساعة كاملة حتى تفتح صفحات المكتبة
 * فوراً، وتُحدَّث من المصدر عند انتهاء الصلاحية أو بطلب صريح.
 */
async function getBrowseData(env, providerId, forceRefresh) {
  const key = "browse:v2:" + providerId;
  const cached = await kvGetJson(env, key);
  if (!forceRefresh && cached && cached.fetchedAt && Array.isArray(cached.series)) {
    const age = Date.now() - Date.parse(cached.fetchedAt);
    if (Number.isFinite(age) && age < BROWSE_TTL_MS) return mergeIndexIntoBrowse(env, providerId, cached);
  }
  try {
    const fresh = await fetchProviderBrowse(providerId);
    // لا تُستبدل قائمة محفوظة صالحة بنتيجة فارغة: إن فشل التصفح الكامل
    // (كل المسارات 404) كانت
    // النتيجة الفارغة تُحفظ فوق القائمة الجيدة فتفرغ المكتبة حتى إصلاح
    // المصدر. تُعرض آخر نسخة محفوظة مع ملاحظة الخطأ بدل صفحة فارغة.
    if ((!fresh.series || fresh.series.length === 0) && cached && Array.isArray(cached.series) && cached.series.length > 0) {
      return mergeIndexIntoBrowse(env, providerId, { ...cached, error: (fresh && fresh.error) || "تعذر تحديث القائمة — تُعرض آخر نسخة محفوظة." });
    }
    try {
      // Free-tier (2026-12-09): تُكتب فقط عند تغيّر القائمة فعلاً.
      if (!sameCatalogUrls((cached && cached.series) || [], fresh.series || [])) {
        await kvPutNonEssential(env, key, fresh, { expirationTtl: CACHE_TTL_SECONDS });
      }
    } catch (e) {
      console.error("[AniDoa] Browse cache save failed:", e && e.message);
    }
    return mergeIndexIntoBrowse(env, providerId, fresh);
  } catch (error) {
    if (cached && Array.isArray(cached.series)) return mergeIndexIntoBrowse(env, providerId, { ...cached, error: (error && error.message) || "فشل التحديث" });
    throw error;
  }
}

/**
 * قراءة فهرس مع إعادة محاولة واحدة: قراءة KV عابرة فاشلة كانت تُسقط
 * تعبئة الفهرس وشبكة الأمان معاً فيختفي المسلسل المطلوب من البحث
 * رغم وجوده (فحص متصفح 2026-12-13: "dragon ball z" بلا مسلسل
 * المصدر بينما الـ API يرجعه). قراءة KV رخيصة (100 ألف/يوم).
 */
async function loadCatalogIndexWithRetry(env, providerId) {
  try {
    return await loadCatalogIndex(env, providerId);
  } catch {
    await new Promise((res) => setTimeout(res, 200));
    return loadCatalogIndex(env, providerId);
  }
}

/**
 * بحث المصدر الوحيد لنوعه مع استشارة قاعدة كتالوجه: البحث الحي
 * أولاً، ثم نتائج القاعدة التي فاتها (عناوين قديمة يفشل بحث
 * المصدر نفسه في إيجادها، مثل "dragon-ball-z" على WIT).
 */
async function searchWithIndex(env, providerId, query) {
  let live;
  try {
    live = await searchProviderCatalog(providerId, query);
  } catch (error) {
    live = {
      providerId,
      providerName: providerId,
      query,
      results: [],
      error: error && error.message ? error.message : "تعذر البحث",
    };
  }
  // ترشيح صلة خفيف لنتائج البحث الحي — انظر filterIrrelevantLiveResults.
  if (live.results && live.results.length) {
    live = { ...live, results: filterIrrelevantLiveResults(live.results, query) };
  }
  if (isActiveProviderId(providerId)) {
    // تصحيح عناوين الفهرس المشوَّشة من هذا البحث الحي الناجح قبل
    // قراءة الفهرس — فشله لا يُفشل البحث أبداً.
    try {
      await healIndexTitles(env, providerId, live.results || []);
    } catch {
      /* الفهرس تحسين فقط */
    }
    try {
      const entries = await loadCatalogIndexWithRetry(env, providerId);
      const found = searchCatalogIndex(entries, query, 30);
      const have = new Set(
        (live.results || []).map((item) => normalizeSeriesName(item.title) + "|" + (item.kind || ""))
      );
      // نفس الرابط بعنوانين (حي/مشتق من سلَغ مشوَّش) يُدمج بالرابط أيضاً.
      const haveUrls = new Set(
        (live.results || []).map((item) => String(item.url || "").toLowerCase().replace(/\/+$/, ""))
      );
      const exactTitle = normalizeSeriesName(query);
      const extra = found.filter((item) => {
        const urlKey = String(item.url || "").toLowerCase().replace(/\/+$/, "");
        if (haveUrls.has(urlKey)) return false;
        // تطابق تام للعنوان مع الاستعلام يُضاف دائماً: عنوان حي
        // بالاسم نفسه برابط مختلف لا يجوز أن يحجب المسلسل المطلوب
        // (دمج الأسماء لاحقاً في dedupeCatalogItems يبقي صفاً واحداً).
        if (exactTitle && normalizeSeriesName(item.title) === exactTitle) return true;
        return !have.has(normalizeSeriesName(item.title) + "|series");
      });
      if (extra.length) {
        // إدخالات قديمة في الفهرس قد تفتقد providerId — يُختم بمصدر
        // البحث الحالي حتى لا تظهر نتائج بلا مصدر في الواجهة.
        // وترشيح الصلة نفسه يمر على إضافات الفهرس حتى لا تتسلل
        // خردة الفهرس من باب آخر.
        const relevantExtra = filterIrrelevantLiveResults(extra, query);
        live = { ...live, results: [...(live.results || []), ...relevantExtra.map((item) => ({ ...item, providerId: item.providerId || providerId }))] };
      }
    } catch {
      // الفهرس تحسين فقط — فشله لا يُفشل البحث الحي.
    }
  }
  return live;
}

const LIBRARY_PAGE_SIZE = 60;

const GENRE_LIST = ["Action", "Adventure", "Comedy", "Drama", "Fantasy", "Horror", "Mecha", "Music", "Mystery", "Psychological", "Romance", "Sci-Fi", "Slice of Life", "Sports", "Supernatural", "Thriller", "Isekai", "Harem", "Martial Arts", "Magic", "Super Power", "School", "Historical", "Military", "Space", "Demons", "Vampires", "Game", "Parody", "Police", "Samurai", "Shounen", "Shoujo", "Seinen", "Josei"];

/**
 * عناوين تصنيف من AniList (API عام مجاني بلا مفتاح) تُطابَق مع
 * فهرسنا بالاسم المطبَّع. تُكاشَج 24 ساعة. عند حجب AniList من
 * مخرج الـ Worker تُرجع مجموعة فارغة فيعرض الفلتر لا نتائج
 * بصدق بدل تصنيفات مخترعة.
 */
async function fetchGenreTitles(env, genre, kind) {
  if (!GENRE_LIST.includes(genre)) return new Set();
  // الدونغهوا تصنيفاتها من أرشيف AnimXin نفسه (مبذورة في KV) —
  // عناوين AniList لا تطابق عناوين الدونغهوا فكانت تصفّر مكتبتها.
  if (kind === "donghua") {
    const cachedDonghua = await kvGetJson(env, "genre:donghua:v5:" + genre.toLowerCase().replace(/[^a-z]+/g, "-"));
    return new Set(cachedDonghua && Array.isArray(cachedDonghua.titles) ? cachedDonghua.titles : []);
  }
  const key = "genre:titles:v5:" + genre.toLowerCase().replace(/[^a-z]+/g, "-");
  const cached = await kvGetJson(env, key);
  if (cached && Array.isArray(cached.titles) && cached.titles.length) return new Set(cached.titles);
  const titles = new Set();
  const addTitle = (title, slug = "") => {
    if (title) titles.add(normalizeSeriesName(title));
    if (slug) {
      titles.add("slug:" + String(slug).toLowerCase());
      titles.add(normalizeSeriesName(String(slug).replace(/-/g, " ")));
    }
  };
  // AniList أولاً للبيانات الوصفية/التصنيفات، بلا تخمين.
  try {
    for (let page = 1; page <= 2 && titles.size < 100; page++) {
      const response = await fetch("https://graphql.anilist.co", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          query: "query($genre:String,$page:Int){Page(page:$page,perPage:50){media(genre_in:[$genre],type:ANIME,sort:POPULARITY_DESC){title{romaji english}}}}",
          variables: { genre, page },
        }),
        signal: AbortSignal.timeout(6000),
      });
      if (!response.ok) break;
      const data = await response.json();
      const media = data && data.data && data.data.Page && data.data.Page.media;
      if (!Array.isArray(media) || !media.length) break;
      for (const item of media) {
        const t = (item && item.title) || {};
        addTitle(t.romaji, normalizeSeriesName(t.romaji || "").replace(/\s+/g, "-"));
        addTitle(t.english);
      }
    }
  } catch { /* بديل Kitsu أدناه */ }
  // Kitsu عند حجب AniList من مخرج الـ Worker.
  if (titles.size < 20) {
    const slug = genre.toLowerCase().replace(/[^a-z]+/g, "-");
    const kitsuPage = async (offset) => {
      try {
        const response = await fetch(
          "https://kitsu.io/api/edge/anime?filter[categories]=" + slug +
            "&sort=-userCount&page[limit]=20&page[offset]=" + offset,
          { headers: { Accept: "application/vnd.api+json" }, signal: AbortSignal.timeout(8000) }
        );
        if (!response.ok) return [];
        const data = await response.json();
        return Array.isArray(data.data) ? data.data : [];
      } catch { return []; }
    };
    for (let base = 0; base < 200 && titles.size < 100; base += 100) {
      const pages = await Promise.all([0, 20, 40, 60, 80].map((o) => kitsuPage(base + o)));
      for (const items of pages) {
        for (const item of items) {
          const attrs = (item && item.attributes) || {};
          addTitle(attrs.canonicalTitle, attrs.slug);
          const names = attrs.titles || {};
          addTitle(names.en);
          addTitle(names.en_jp);
        }
      }
    }
  }
  // Jikan/MyAnimeList ملاذ أخير.
  if (titles.size < 20) {
    const genreIds = { Action: 1, Adventure: 2, Comedy: 4, Drama: 8, Fantasy: 10, Horror: 14, Mecha: 18, Music: 19, Mystery: 7, Psychological: 40, Romance: 22, "Sci-Fi": 24, "Slice of Life": 36, Sports: 30, Supernatural: 37, Thriller: 41, "Martial Arts": 17, Shounen: 27, Shoujo: 25, Seinen: 42, Josei: 43, Harem: 35, School: 23, Historical: 13, Military: 38, Space: 29, Demons: 6, Vampires: 32, Game: 11, Parody: 20, Police: 39, Samurai: 21, "Super Power": 31, Magic: 16, Isekai: 62 };
    const genreId = genreIds[genre];
    if (genreId) {
      for (let page = 1; page <= 4 && titles.size < 100; page++) {
        try {
          const response = await fetch(
            "https://api.jikan.moe/v4/anime?genres=" + genreId + "&order_by=popularity&sort=asc&limit=25&page=" + page,
            { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(6000) }
          );
          if (!response.ok) break;
          const data = await response.json();
          const items = data && Array.isArray(data.data) ? data.data : [];
          if (!items.length) break;
          for (const item of items) {
            addTitle(item.title);
            addTitle(item.title_english);
            for (const synonym of item.title_synonyms || []) addTitle(synonym);
          }
        } catch { break; }
      }
    }
  }
  if (titles.size) {
    await kvPutNonEssential(env, key, { titles: [...titles] }, { expirationTtl: 7 * 24 * 60 * 60 }).catch(() => {});
  }
  return titles;
}

/**
 * بيانات وصفية للمسلسل (قصة/تصنيفات/تقييم/تريلر) من AniList
 * بالعنوان — التريلر بطلب صريح من المالك 2026-12-13 وهو عرض
 * دعائي فقط، لا مصدر حلقات. تُكاشَج 6 ساعات فقط لأن معاد
 * الحلقة القادمة وآخر حلقة نزلت (طلب المالك 2026-12-14)
 * بيانات متحركة — كاش 30 يوماً كان هيجمّد المعاد بعد ما يعدي.
 * عند غياب نتيجة تُرجع null بصدق.
 */
const KNOWN_GENRES = new Set(["Action","Adventure","Avant Garde","Award Winning","Boys Love","Comedy","Drama","Ecchi","Erotica","Fantasy","Girls Love","Gourmet","Horror","Mystery","Romance","Sci-Fi","Slice of Life","Sports","Supernatural","Suspense","Magic","Martial Arts","Mecha","Music","Psychological","School","Historical","Military","Space","Super Power","Vampire","Demons","Game","Harem","Josei","Kids","Parody","Police","Samurai","Seinen","Shoujo","Shounen","Thriller"]);
async function fetchSeriesMeta(env, title) {
  // تجريد الغلاف العربي ولاحقة المصدر قبل البحث، ومطابقة عنوان
  // صارمة: أول نتيجة بلا تحقق جلبت قصة عمل آخر تماماً (Remi 1996
  // بدل Tensei Kizoku — شكوى المالك 2026-12-13).
  const clean = seriesSearchQuery(String(title || "").trim().slice(0, 200));
  const metaTitleMatches = (found) => {
    const wanted = normalizeSeriesName(clean);
    const got = normalizeSeriesName(found || "");
    if (!wanted || !got) return false;
    if (wanted === got || wanted.startsWith(got) || got.startsWith(wanted)) return true;
    const wantedTokens = new Set(wanted.split(" ").filter(Boolean));
    const gotTokens = new Set(got.split(" ").filter(Boolean));
    let shared = 0;
    for (const token of wantedTokens) if (gotTokens.has(token)) shared++;
    return shared / Math.max(wantedTokens.size, gotTokens.size) >= 0.75;
  };
  if (!clean) return null;
  const key = "seriesmeta:v9:" + (await stableSourceId("", clean.toLowerCase()));
  const cached = await kvGetJson(env, key);
  if (cached && typeof cached === "object") return cached.meta || null;
  // المراجع الثلاثة بالتوازي لا بالتسلسل: المحجوب منها كان يستهلك
  // مهلته كاملة قبل تجربة التالي (null بعد 8.7 ثانية في التدقيق).
  // الأولوية عند الاختيار كما كانت: AniList ثم Jikan ثم Kitsu.
  const metaFromAniList = async () => {
    let meta = null;
  try {
    const response = await fetch("https://graphql.anilist.co", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        query: "query($s:String){Media(search:$s,type:ANIME){title{romaji english} genres averageScore seasonYear status episodes description(asHtml:false) trailer{id site} nextAiringEpisode{airingAt episode} startDate{year month day} endDate{year month day}}}",
        variables: { s: clean },
      }),
      signal: AbortSignal.timeout(4500),
    });
    if (response.ok) {
      const data = await response.json();
      const media = data && data.data && data.data.Media;
      if (media && metaTitleMatches(media.title && (media.title.romaji || media.title.english))) {
        meta = {
          title: (media.title && (media.title.english || media.title.romaji)) || clean,
          genres: Array.isArray(media.genres) ? media.genres : [],
          score: typeof media.averageScore === "number" ? media.averageScore : null,
          year: typeof media.seasonYear === "number" ? media.seasonYear : null,
          status: media.status || "",
          description: String(media.description || "").replace(/<[^>]+>/g, "").slice(0, 1200),
          trailerId: media.trailer && media.trailer.site === "youtube" ? String(media.trailer.id || "") : "",
          nextEpisode: media.nextAiringEpisode ? { episode: media.nextAiringEpisode.episode, airingAt: media.nextAiringEpisode.airingAt * 1000 } : null,
        };
      }
    }
  } catch {
    meta = null;
  }
    return meta;
  };
  const metaFromJikan = async () => {
    let meta = null;
    try {
      const response = await fetch(
        "https://api.jikan.moe/v4/anime?q=" + encodeURIComponent(clean) + "&limit=1",
        { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(4500) }
      );
      if (response.ok) {
        const data = await response.json();
        const item = data && Array.isArray(data.data) ? data.data[0] : null;
        if (item && metaTitleMatches(item.title || item.title_english)) {
          meta = {
            title: item.title_english || item.title || clean,
            genres: (item.genres || []).map((g) => g.name).filter(Boolean),
            score: typeof item.score === "number" ? Math.round(item.score * 10) : null,
            year: typeof item.year === "number" ? item.year : null,
            status: item.status || "",
            description: String(item.synopsis || "").slice(0, 1200),
            trailerId: item.trailer && item.trailer.youtube_id ? String(item.trailer.youtube_id) : "",
          };
        }
      }
    } catch {
      meta = null;
    }
    return meta;
  };
  const metaFromKitsu = async () => {
    let meta = null;
    let kitsuId = null;
    // Kitsu يعمل من مخرج الـ Worker بينما AniList/Jikan محجوبان.
    try {
      const response = await fetch(
        "https://kitsu.io/api/edge/anime?filter[text]=" + encodeURIComponent(clean) +
          "&page[limit]=1&include=categories",
        { headers: { Accept: "application/vnd.api+json" }, signal: AbortSignal.timeout(4500) }
      );
      if (response.ok) {
        const data = await response.json();
        const item = data && Array.isArray(data.data) ? data.data[0] : null;
        const attrs = (item && item.attributes) || null;
        if (attrs && metaTitleMatches(attrs.canonicalTitle || (attrs.titles && (attrs.titles.en_jp || attrs.titles.en)))) {
          kitsuId = item.id || null;
          const rating = Number.parseFloat(attrs.averageRating);
          meta = {
            title: attrs.canonicalTitle || clean,
            genres: (data.included || [])
              .map((c) => c && c.attributes && c.attributes.title)
              .filter((g) => g && KNOWN_GENRES.has(g))
              .slice(0, 8),
            score: Number.isFinite(rating) ? Math.round(rating) : null,
            year: attrs.startDate ? Number.parseInt(String(attrs.startDate).slice(0, 4), 10) || null : null,
            status: attrs.status || "",
            description: String(attrs.synopsis || "").slice(0, 1200),
            trailerId: attrs.youtubeVideoId ? String(attrs.youtubeVideoId) : "",
            nextEpisode: attrs.nextRelease ? { episode: null, airingAt: Date.parse(attrs.nextRelease) } : null,
            endDate: attrs.endDate || null,
          };
        }
      }
    } catch {
      meta = null;
    }
    return { meta, kitsuId };
  };
  const [anilistMeta, jikanMeta, kitsuResult] = await Promise.all([
    metaFromAniList().catch(() => null),
    metaFromJikan().catch(() => null),
    metaFromKitsu().catch(() => ({ meta: null, kitsuId: null })),
  ]);
  let meta = anilistMeta || jikanMeta || kitsuResult.meta || null;
  let kitsuId = kitsuResult.kitsuId || null;
  if (meta) {
    // معاد قادم عدّى خلاص = بيانات قديمة، لا يُعرض كأنه قادم.
    if (meta.nextEpisode && !(meta.nextEpisode.airingAt > Date.now())) meta.nextEpisode = null;
    // آخر حلقة نزلت + الحلقة القادمة برقمها من حلقات Kitsu
    // (airdate لكل حلقة): AniList/Jikan محجوبان من مخرج الـ
    // Worker أغلب الوقت وKitsu هو اللي بيرد فعلياً، وnextRelease
    // عنده بلا رقم حلقة وأحياناً قديم. بلا تخمين: ما لا يعرفه
    // المرجع لا يظهر.
    // إثراء المواعيد (Kitsu + TVmaze) بالتوازي وبمهلات قصيرة —
    // التسلسل كان يضيف ثواني فوق جلب البيانات الوصفية نفسه.
    const enrichFromKitsuEpisodes = async () => {
      try {
        if (!kitsuId) {
          const search = await fetch(
            "https://kitsu.io/api/edge/anime?filter[text]=" + encodeURIComponent(clean) + "&page[limit]=1",
            { headers: { Accept: "application/vnd.api+json" }, signal: AbortSignal.timeout(4000) }
          );
          if (search.ok) {
            const found = await search.json();
            const item = found && Array.isArray(found.data) ? found.data[0] : null;
            const attrs = (item && item.attributes) || null;
            if (item && attrs && metaTitleMatches(attrs.canonicalTitle || (attrs.titles && (attrs.titles.en_jp || attrs.titles.en)))) {
              kitsuId = item.id || null;
            }
          }
        }
        if (kitsuId) {
          // sort=-number يُتجاهل عند Kitsu فترجع أول 10 حلقات؛
          // نطلب آخر صفحة بإزاحة من العدد الكلي.
          let epsData = null;
          const firstRes = await fetch(
            "https://kitsu.io/api/edge/anime/" + encodeURIComponent(kitsuId) +
              "/episodes?page[limit]=10",
            { headers: { Accept: "application/vnd.api+json" }, signal: AbortSignal.timeout(4000) }
          );
          if (firstRes.ok) {
            epsData = await firstRes.json();
            const total = epsData && epsData.meta && typeof epsData.meta.count === "number" ? epsData.meta.count : 0;
            if (total > 10) {
              // الأنميات الطويلة (One Piece/Conan): آخر صفحة قد
              // تحمل حلقات بلا airdate أو مستقبلية؛ نرجع صفحات
              // للخلف حتى نجد حلقة مؤرخة نزلت فعلاً (3 محاولات).
              const today0 = new Date().toISOString().slice(0, 10);
              for (let back = 0; back < 4; back++) {
                const offset = Math.max(0, total - 10 - back * 10);
                const lastRes = await fetch(
                  "https://kitsu.io/api/edge/anime/" + encodeURIComponent(kitsuId) +
                    "/episodes?page[limit]=10&page[offset]=" + offset,
                  { headers: { Accept: "application/vnd.api+json" }, signal: AbortSignal.timeout(4000) }
                );
                if (!lastRes.ok) break;
                const page = await lastRes.json();
                epsData = page;
                const hasAired = (Array.isArray(page.data) ? page.data : []).some((ep) => {
                  const a = ep && ep.attributes;
                  return a && /^\d{4}-\d{2}-\d{2}/.test(String(a.airdate || "")) && String(a.airdate).slice(0, 10) <= today0;
                });
                if (hasAired || offset === 0) break;
              }
            }
          }
          if (epsData) {
            const dated = (Array.isArray(epsData.data) ? epsData.data : [])
              .map((ep) => ep && ep.attributes)
              .filter((a) => a && typeof a.number === "number" && /^\d{4}-\d{2}-\d{2}/.test(String(a.airdate || "")))
              .map((a) => ({
                episode: a.number,
                airdate: String(a.airdate).slice(0, 10),
                airingAt: Date.parse(String(a.airdate).slice(0, 10) + "T12:00:00Z"),
                dateOnly: true,
              }))
              .filter((a) => Number.isFinite(a.airingAt));
            const today = new Date().toISOString().slice(0, 10);
            const aired = dated.filter((a) => a.airdate <= today).sort((x, y) => y.episode - x.episode);
            const upcoming = dated.filter((a) => a.airdate > today).sort((x, y) => x.episode - y.episode);
            if (!meta.lastEpisode && aired.length) meta.lastEpisode = aired[0];
            if (!meta.nextEpisode && upcoming.length) meta.nextEpisode = upcoming[0];
          }
        }
      } catch {
        // المواعيد إضافة، فشلها لا يقتل باقي البيانات.
      }
    };
    const enrichFromTvmaze = async () => {
      // TVmaze (مجاني بلا مفتاح، CC BY-SA — النسبة في الواجهة):
      // ملاذ أخير لتاريخ آخر/قادم حلقة حين لا يعرف Kitsu تاريخاً
      // (One Piece وConan: أحدث حلقاتهما بلا airdate عنده،
      // وAniList/Jikan محجوبان من مخرج الـ Worker). مطابقة صارمة:
      // عنوان تام + Animation + Japanese + تصنيف Anime، ومرشح
      // واحد فقط وإلا لا شيء — بحث One Piece المفرد يرجع النسخة
      // الحية (Scripted/English) فلا يُستخدم singlesearch أبداً.
      // ترقيم TVmaze موسمي/سنوي (Conan: موسم 2026 حلقة 37) وليس
      // الترقيم المطلق، فلا يُعرض رقم أبداً — التاريخ فقط.
      // ملحوظة صدق: نجاح TVmaze من بيئة التطوير لا يثبت أنه
      // يرد من مخرج الـ Worker؛ يُتحقق حياً بعد النشر.
      try {
        const wanted = normalizeSeriesName(clean);
        const searchRes = await fetch(
          "https://api.tvmaze.com/search/shows?q=" + encodeURIComponent(clean),
          { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(4000) }
        );
        if (searchRes.ok) {
          const results = await searchRes.json();
          const candidates = (Array.isArray(results) ? results : [])
            .map((entry) => entry && entry.show)
            .filter((show) =>
              show && typeof show.id === "number" &&
              normalizeSeriesName(show.name || "") === wanted &&
              show.type === "Animation" &&
              show.language === "Japanese" &&
              Array.isArray(show.genres) && show.genres.includes("Anime")
            );
          if (candidates.length === 1) {
            const showRes = await fetch(
              "https://api.tvmaze.com/shows/" + candidates[0].id +
                "?embed[]=previousepisode&embed[]=nextepisode",
              { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(4000) }
            );
            if (showRes.ok) {
              const show = await showRes.json();
              const embedded = (show && show._embedded) || {};
              const today = new Date().toISOString().slice(0, 10);
              const toDateOnly = (ep) => {
                const airdate = ep && typeof ep.airdate === "string" ? ep.airdate.slice(0, 10) : "";
                if (!/^\d{4}-\d{2}-\d{2}$/.test(airdate)) return null;
                const airingAt = Date.parse(airdate + "T12:00:00Z");
                if (!Number.isFinite(airingAt)) return null;
                return { episode: null, airdate, airingAt, dateOnly: true, source: "TVmaze" };
              };
              const previous = toDateOnly(embedded.previousepisode);
              const next = toDateOnly(embedded.nextepisode);
              if (!meta.lastEpisode && previous && previous.airdate <= today) {
                meta.lastEpisode = previous;
              }
              if (!meta.nextEpisode && next && next.airdate > today) {
                meta.nextEpisode = next;
              }
            }
          }
        }
      } catch {
        // المواعيد إضافة، فشلها لا يقتل باقي البيانات.
      }
    };
    if (!meta.lastEpisode || !meta.nextEpisode) {
      await Promise.allSettled([enrichFromKitsuEpisodes(), enrichFromTvmaze()]);
    }
    if (!meta.lastEpisode && meta.endDate && /^\d{4}-\d{2}-\d{2}/.test(String(meta.endDate))) {
      meta.lastEpisode = {
        episode: null,
        airingAt: Date.parse(String(meta.endDate).slice(0, 10) + "T12:00:00Z"),
        dateOnly: true,
      };
    }
  }
  // لا يُكاشَج الفشل طويلاً: حجب مؤقت لا يقتل التريلر.
  await kvPutNonEssential(env, key, { meta }, { expirationTtl: meta ? 6 * 60 * 60 : 60 * 60 }).catch(() => {});
  return meta;
}

async function fillAnimePosters(env, items) {
  const missing = items.filter((i) => i && !i.thumbnail && i.title);
  for (let i = 0; i < missing.length; i += 10) {
    await Promise.all(missing.slice(i, i + 10).map(async (item) => {
      const clean = seriesSearchQuery(String(item.title).trim().slice(0, 200));
      if (!clean) return;
      const key = "poster:title:v1:" + (await stableSourceId("", clean.toLowerCase()));
      const cached = await kvGetJson(env, key).catch(() => null);
      if (cached && cached.url) { item.thumbnail = cached.url; return; }
      if (cached && cached.url === "") return;
      try {
        const res = await fetch("https://kitsu.io/api/edge/anime?filter[text]=" + encodeURIComponent(clean) + "&page[limit]=5&fields[anime]=canonicalTitle,titles,posterImage", { headers: { Accept: "application/vnd.api+json" }, signal: AbortSignal.timeout(5000) });
        let url = "";
        if (res.ok) {
          const data = await res.json();
          const wanted = normalizeSeriesName(clean);
          for (const entry of (data.data || [])) {
            const a = entry.attributes || {};
            const names = [a.canonicalTitle, a.titles && a.titles.en_jp, a.titles && a.titles.en].filter(Boolean);
            if (names.some((n) => normalizeSeriesName(n) === wanted)) {
              url = (a.posterImage && (a.posterImage.large || a.posterImage.medium || a.posterImage.original)) || "";
              break;
            }
          }
        }
        if (url) item.thumbnail = url;
        await kvPutNonEssential(env, key, { url }, { expirationTtl: url ? 30*24*3600 : 24*3600 }).catch(() => {});
      } catch {}
    }));
  }
}
async function handleLibrary(kind, env, page, user, filters) {
  // كاش HTML للمكتبة (شكوى بطء 2026-12-13: 6.8 ثانية): بناء
  // الصفحة يقرأ فهارس آلاف العناوين ويدمجها كل زيارة. الصفحة
  // نفسها لكل الزوار عدا أفاتار الهيدر، فتُكاشَج 30 دقيقة لكل
  // حالة مستخدم — قراءة KV واحدة بدل عشرات وحساب ثقيل.
  const cacheFilters = filters || {};
  const cacheKey = "libpage:v7:" + kind + ":" + (page || 1) + ":" +
    (Array.isArray(cacheFilters.genre) ? cacheFilters.genre.join(",") : cacheFilters.genre || "") + ":" +
    (cacheFilters.source || "") + ":" + (cacheFilters.order || "") + ":" +
    (user ? user.username : "guest");
  try {
    const cachedHtml = await env.ANIDOA_KV.get(cacheKey);
    if (cachedHtml && !cachedHtml.includes("المكتبة: 0 عمل")) return htmlResponse(cachedHtml);
  } catch { /* يُبنى حياً */ }
  const providerIds = kind === "donghua" ? [DONGHUA_PROVIDER_ID] : [ANIME_PROVIDER_ID];
  const results = await Promise.all(providerIds.map(async (id) => {
    try {
      return await getBrowseData(env, id, false);
    } catch (error) {
      const provider = getProvider(id);
      return { providerId: id, providerName: (provider && provider.name) || id, series: [], error: (error && error.message) || "تعذر جلب القائمة." };
    }
  }));
  // P10d — مكتبة الأنمي أنمي فقط: تُستبعد عناوين الدونغهوا التي تتسرب
  // من WIT أساساً (Shiguang Dailiren وXian Wang وTu Bian Yingxiong
  // Baba) بمطابقتها مع مجموعة عناوين AnimXin + قائمة احتياطية.
  let donghuaSet = null;
  if (kind === "anime") {
    try {
      donghuaSet = await loadDonghuaTitleSet(env);
    } catch {
      donghuaSet = new Set();
    }
  }
  const allSeries = results.flatMap((result) => Array.isArray(result.series) ? result.series : []);
  const filtered = kind === "anime"
    ? allSeries.filter((item) => !isDonghuaTitle(item.title, donghuaSet))
    : allSeries;
  // إزالة تكرار العمل نفسه داخل مصدره الوحيد قبل العرض.
  const deduped = dedupeCatalogItems(filtered).filter((item) => {
    // إدخالات خردة من فهارس المصادر (روابط wp-cron وعناوين تنقّل
    // مثل «&laquo;») كانت تظهر كبطاقات تضرب 404 عند الضغط.
    const title = String(item.title || "").trim();
    const itemUrl = String(item.url || "");
    if (!title || title.length < 2) return false;
    if (/^(&[a-z]+;|«|»|‹|›)+$/i.test(title)) return false;
    if (/doing_wp_cron|wp-admin|wp-login/i.test(itemUrl)) return false;
    return true;
  });
  const providerNameById = new Map(
    results.map((result) => [result.providerId, result.providerName || result.providerId])
  );
  // البطاقات المجلوبة (بوسترات) أولاً بترتيبها، ثم إدخالات الفهرس
  // أبجدياً — حتى لا تدفن البطاقات الغنية تحت آلاف العناوين.
  const scraped = deduped.filter((item) => !item.fromIndex);
  const indexed = deduped
    .filter((item) => item.fromIndex)
    .sort((a, b) => String(a.title).localeCompare(String(b.title)));
  const indexedByCount = [...indexed].sort((a,b)=>((b.latestEpisode||b.episodeCount||0)-(a.latestEpisode||a.episodeCount||0))||((b.year||0)-(a.year||0))||String(a.title).localeCompare(String(b.title)));
  const ordered = [...scraped, ...indexedByCount].map((item) => ({
    ...item,
    providerName: providerNameById.get(item.providerId) || item.providerName || "",
  }));
  // P10b — أعداد أحدث الحلقات تُدمج في البطاقات قبل الترقيم.
  const withCounts = await mergeLatestCountsIntoLibrary(env, providerIds, ordered);
  // فلاتر المكتبة (طلب المالك 2026-12-13): مصدر وترتيب وتصنيف.
  // التصنيف من AniList يُطابَق بالعنوان مع فهرسنا (انظر
  // fetchGenreTitles) — بلا بيانات تصنيف حقيقية لا يُخترع تصنيف.
  const activeFilters = filters || {};
  let filteredItems = withCounts;
  if (activeFilters.source && providerIds.includes(activeFilters.source)) {
    filteredItems = filteredItems.filter((item) => item.providerId === activeFilters.source);
  }
  const genreList = (Array.isArray(activeFilters.genre) ? activeFilters.genre : [activeFilters.genre])
    .filter((g) => GENRE_LIST.includes(g));
  if (genreList.length) {
    // اختيار متعدد (طلب المالك 2026-12-13): العمل لازم ينتمي لكل
    // التصنيفات المختارة — تقاطع مجموعات العناوين.
    const rawSets = await Promise.all(genreList.map((g) => fetchGenreTitles(env, g, kind).catch(() => null)));
    // أنمي: مرجع تصنيف محجوب/فارغ لا يعني «لا أعمال» — كان يصفّر
    // المكتبة كلها على Vercel، فنفلتر بالمتاح فقط. دونغهوا: مجموعة
    // فارغة تعني أن AnimXin لا يحمل التصنيف أصلاً، فالصفر صادق.
    const sets = kind === "donghua"
      ? rawSets.map((set) => set || new Set())
      : rawSets.filter((set) => set && set.size);
    if (sets.length) {
      filteredItems = filteredItems.filter((item) => {
        const itemSlug = item.slug || (String(item.url || "").match(/\/(?:anime|seasons|series)\/([^/?#]+)/i) || [])[1] ||
          (String(item.url || "").replace(/\/+$/, "").split("/").pop() || "");
        let decodedSlug = itemSlug;
        try { decodedSlug = decodeURIComponent(itemSlug); } catch {}
        return sets.every((set) =>
          set.has(normalizeSeriesName(item.title)) ||
          (decodedSlug && set.has("slug:" + decodedSlug.toLowerCase()))
        );
      });
    }
  }
  if (activeFilters.order === "alpha") {
    filteredItems = [...filteredItems].sort((a, b) => String(a.title).localeCompare(String(b.title)));
  } else if (activeFilters.order === "episodes") {
    filteredItems = [...filteredItems].sort((a, b) => (b.episodeCount || 0) - (a.episodeCount || 0));
  }
  const totalCount = filteredItems.length;
  const totalPages = Math.max(1, Math.ceil(totalCount / LIBRARY_PAGE_SIZE));
  const currentPage = Math.max(1, Math.min(Number.isInteger(page) ? page : 1, totalPages));
  const start = (currentPage - 1) * LIBRARY_PAGE_SIZE;
  const pageItems = filteredItems.slice(start, start + LIBRARY_PAGE_SIZE);
  if (kind === "anime") await fillAnimePosters(env, pageItems).catch(() => {});
  const libraryHtml = renderLibraryPage(kind, results, {
    page: currentPage,
    totalPages,
    totalCount,
    pageItems,
    basePath: kind === "donghua" ? "/library/donghua" : "/library/anime",
    user: user || null,
    filters: activeFilters,
  });
  // كتابة واحدة لكل صفحة/فلتر كل 30 دقيقة — أرخص بكثير من إعادة
  // البناء، وتُحسب ضمن ميزانية الكتابات غير الأساسية.
  // HTML خام لا JSON: kvPutNonEssential يرمّز JSON فيظهر النص
  // مهرباً بعلامات اقتباس و\n حرفية (صفحة بيضاء 2026-12-14).
  if (totalCount > 0) await guardedKvPut(env, cacheKey, libraryHtml, WRITE_KIND_NON_ESSENTIAL, { expirationTtl: 6 * 60 * 60 }).catch(() => {});
  return htmlResponse(libraryHtml);
}

/**
 * صفحة مسلسل: من المكتبة (playlist) أو مباشرة من المصدر (provider+url)
 * أو من رابط حلقة (provider+episodeUrl — يُشتق رابط المسلسل منه).
 * المسلسلات غير المضافة بعد تُعرض بمعرّفها المحسوب نفسه الذي يستخدمه
 * الاستيراد، فتعمل أزرار الحلقات بعد الاستيراد دون تغيير الروابط.
 */
const SERIES_PAGE_TTL_MS = 60 * 60 * 1000; // Free-tier (2026-12-09): ساعة لا 10 دقائق — قوائم الحلقات تتغير ببطء، وإعادة الكتابة كل 10 دقائق كانت من أكبر مستهلكي الكتابات.

/**
 * صفحة مسلسل من المصدر مع كاش KV قصير (10 دقائق): فتحات صفحة المسلسل
 * المتكررة لا تعيد جلب المصدر البطيء كل مرة، وعند فشل الجلب تُقدَّم
 * نسخة قديمة بدل صفحة خطأ — الفشل العابر للمصدر كان يفشل الصفحة
 * كاملة (3/3 في فحص المتصفح مقابل 3/3 نجاح curl).
 */
/**
 * Free-tier (2026-12-09): مقارنة محتوى قبل الكتابة — الكاشات تُكتب
 * فقط عند تغيّر المحتوى فعلاً، لا عند كل انتهاء TTL لمجرد طابع جديد.
 */
function sameCatalogUrls(prevList, nextList) {
  const prev = (prevList || []).map((e) => (e && (e.sourceUrl || e.url || "")) || "");
  const next = (nextList || []).map((e) => (e && (e.sourceUrl || e.url || "")) || "");
  if (prev.length !== next.length) return false;
  return prev.every((u, i) => u === next[i]);
}

function sameSeriesPage(prev, next) {
  if (!prev || !next) return false;
  if ((prev.title || "") !== (next.title || "")) return false;
  // البوستر جزء من المقارنة: كاش بلا بوستر (قبل استخراج
  // background-image لـ WIT) كان يبقى فارغاً للأبد ما دامت
  // الحلقات ثابتة (2026-12-13).
  if ((prev.thumbnail || "") !== (next.thumbnail || "")) return false;
  if ((prev.status || null) !== (next.status || null)) return false;
  if ((prev.year || null) !== (next.year || null)) return false;
  if ((prev.type || null) !== (next.type || null)) return false;
  const prevEps = Array.isArray(prev.episodes) ? prev.episodes : [];
  const nextEps = Array.isArray(next.episodes) ? next.episodes : [];
  if (prevEps.length !== nextEps.length) return false;
  return prevEps.every((ep, i) =>
    ep && ep.sourceUrl === nextEps[i].sourceUrl && ep.title === nextEps[i].title);
}

async function witSeriesFromCatalogDb(env, sourceUrl) {
  const normalized = normalizeProviderSeriesUrl(sourceUrl);
  const slug = seriesSlugFromUrl(ANIME_PROVIDER_ID, normalized);
  const entries = await loadCatalogIndex(env, ANIME_PROVIDER_ID).catch(() => ({}));
  const list = Object.values(entries || {});
  const entry = list.find((e) => e && e.slug && slug && String(e.slug).toLowerCase() === String(slug).toLowerCase())
    || list.find((e) => e && normalizeProviderSeriesUrl(e.url || "") === normalized);
  if (!entry) return null;
  const count = Math.min(2000, Math.max(
    typeof entry.latestEpisode === "number" ? entry.latestEpisode : 0,
    typeof entry.episodeCount === "number" ? entry.episodeCount : 0
  ));
  const entrySlug = entry.slug || slug;
  const episodes = [];
  for (let n = 1; n <= count; n++) {
    episodes.push({
      url: "https://witanime.site/watch/" + encodeURIComponent(entrySlug) + "/" + n,
      sourceUrl: "https://witanime.site/watch/" + encodeURIComponent(entrySlug) + "/" + n,
      title: "الحلقة " + n,
      episodeNumber: n,
      position: n - 1,
      kind: "episode",
    });
  }
  return {
    providerId: ANIME_PROVIDER_ID,
    providerName: "WIT",
    title: entry.title,
    thumbnail: /witanime\.onl/i.test(String(entry.thumbnail || "")) ? "" : (entry.thumbnail || ""),
    synopsis: "",
    status: entry.status || null,
    year: typeof entry.year === "number" ? entry.year : null,
    type: entry.type || null,
    related: [],
    sourceUrl: normalizeProviderSeriesUrl(entry.url || normalized),
    episodes,
    episodeCount: count,
    fetchedAt: entry.changedAt || entry.checkedAt || null,
    fromCatalogDb: true,
    clientOnly: true,
  };
}

async function fetchProviderSeriesCached(env, providerId, sourceUrl) {
  if (!isActiveProviderId(providerId)) throw new Error("مصدر المسلسل غير معروف.");
  if (providerId === ANIME_PROVIDER_ID) {
    // WIT الأصلي فقط من متصفح الزائر؛ الخادم يخدم من قاعدة الكتالوج.
    const fromDb = await witSeriesFromCatalogDb(env, sourceUrl);
    if (fromDb && fromDb.episodes.length) return fromDb;
    if (fromDb) return fromDb;
    throw new Error("العمل ده لسه مش في قاعدة كتالوج WIT عندنا. افتح الرئيسية أو مكتبة الأنمي عشان متصفحك يحدّثها من WIT الأصلي، وبعدين جرّب تاني.");
  }
  // مفتاح الكاش يستخدم الرابط المطبَّع (انظر normalizeProviderSeriesUrl)
  // حتى لا ينشئ /Anime/ و/anime/ إدخالين منفصلين لنفس الصفحة.
  const normalizedUrl = normalizeProviderSeriesUrl(sourceUrl);
  const key = "seriespage:v4:" + (await stableSourceId("", providerId + ":" + normalizedUrl));
  const cached = await kvGetJson(env, key);
  const cacheTtl = cached && cached.found && cached.found.status === "completed"
    ? 7 * 24 * 60 * 60 * 1000
    : SERIES_PAGE_TTL_MS;
  const fresh = cached && cached.fetchedAt && Array.isArray(cached.found && cached.found.episodes) && cached.found.episodes.length > 0 &&
    Number.isFinite(Date.now() - Date.parse(cached.fetchedAt)) && (Date.now() - Date.parse(cached.fetchedAt)) < cacheTtl;
  if (fresh) return cached.found;
  try {
    const found = await fetchProviderSeries(providerId, sourceUrl);
    // D1 (تدقيق 2026-12-08): تحليل فارغ/خاطئ لا يُكاشَج أبداً — كان
    // يُكتب فوق إدخال صالح فيُسمّم الكاش 10 دقائق، فيرى المتصفح
    // «تعذر قراءة» عند كل إعادة تحميل بينما curl ينجح من كاش نظيف.
    // بدلاً من ذلك يُقدَّم الإدخال القديم الصالح، أو يُرمى الخطأ.
    if (!found || !Array.isArray(found.episodes) || found.episodes.length === 0) {
      if (cached && cached.found && Array.isArray(cached.found.episodes) && cached.found.episodes.length > 0) {
        return cached.found;
      }
      throw new Error("تعذر قراءة حلقات المسلسل");
    }
    await recordCatalogSeries(env, providerId, found).catch(() => false);
    try {
      // تُكتب فقط عند تغيّر المحتوى فعلاً (عدد/عناوين الحلقات
      // أو الحالة/السنة/النوع) — لا لمجرد طابع جديد.
      if (!sameSeriesPage(cached && cached.found, found)) {
        await kvPutNonEssential(env, key, { fetchedAt: new Date().toISOString(), found }, { expirationTtl: SERIES_PAGE_CACHE_TTL_SECONDS });
      }
    } catch (e) {
      console.error("[AniDoa] Series page cache save failed:", e && e.message);
    }
    return found;
  } catch (error) {
    if (cached && cached.found && Array.isArray(cached.found.episodes) && cached.found.episodes.length > 0) {
      return cached.found;
    }
    throw error;
  }
}

/**
 * D1 (تدقيق 2026-12-08): الجزء الإنجليزي الأخير من سلَغ مختلط
 * (\"ون-بيس-one-piece\" ← \"one-piece\") — السلَغ العربي نفسه ميت عند
 * الأصل (404 نهائي)، لكن الجزء الإنجليزي يطابق السلَغ القانوني.
 */
function englishTailOfSlug(slug) {
  const tail = slug ? (String(slug).match(/[a-z0-9]+(?:-[a-z0-9]+)*$/i) || [null])[0] : null;
  return tail || "";
}

/**
 * D1: الرابط القانوني لمسلسل من فهرس KV المحلي، من سلَغه. يُبحث عن
 * الجزء الإنجليزي من السلَغ في فهرس المصدر (catalog:index:<provider>)
 * ويُفضَّل إدخال سلَغ رابطه يبدأ بذلك الجزء (one-piece-gfjgfh ←
 * one-piece). يعمل حتى عندما تكون مرايا المصدر والبحث الحي معطّلتين،
 * لأن الفهرس محلي في KV. يُرجع null إن لم يوجد إدخال أو كان هو الرابط
 * نفسه المطلوب أصلاً.
 */
async function findCanonicalSeriesUrlBySlug(env, providerId, slug) {
  try {
    const tail = englishTailOfSlug(slug);
    if (!tail) return null;
    const query = tail.replace(/-/g, " ");
    const entries = await loadCatalogIndex(env, providerId);
    const hits = searchCatalogIndex(entries, query, 10).filter((hit) => hit && hit.kind === "series" && hit.url);
    if (!hits.length) return null;
    const bySlug = hits.find((hit) => {
      try {
        const hitParts = new URL(hit.url).pathname.split("/").filter(Boolean);
        const hitSlug = hitParts.length ? decodeURIComponent(hitParts[hitParts.length - 1]) : "";
        return hitSlug.toLowerCase().startsWith(tail.toLowerCase());
      } catch {
        return false;
      }
    });
    const hit = bySlug || hits[0];
    return hit && hit.url ? hit.url : null;
  } catch {
    return null;
  }
}

/**
 * D1: الرابط القانوني لمسلسل من فهرس KV المحلي، من رابط مسلسل مطلوب
 * قد يكون ميتاً (سلَغ عربي 404). يُرجع null إن لم يوجد بديل قانوني.
 */
async function findCanonicalSeriesUrlFromIndex(env, providerId, sourceUrl) {
  try {
    let slug = "";
    try {
      const parts = new URL(sourceUrl).pathname.split("/").filter(Boolean);
      slug = parts.length ? decodeURIComponent(parts[parts.length - 1]) : "";
    } catch {
      return null;
    }
    const canonical = await findCanonicalSeriesUrlBySlug(env, providerId, slug);
    if (!canonical) return null;
    const normalizedRequested = normalizeProviderSeriesUrl(sourceUrl).replace(/\/+$/, "");
    if (normalizeProviderSeriesUrl(canonical).replace(/\/+$/, "") === normalizedRequested) return null;
    return canonical;
  } catch {
    return null;
  }
}

/**
 * اتحاد قائمتي مواسم دون تكرار (نفس الرقم ونفس الرابط مرة واحدة)،
 * مرتبة (القاعدة أولاً ثم بالأرقام) — أو [] عندما لا يوجد موسمان.
 */
function mergeSeasonLists(a, b) {
  const unique = new Map();
  for (const entry of [...(a || []), ...(b || [])]) {
    if (!entry || !entry.url) continue;
    const key = (entry.season === null || entry.season === undefined ? "base" : "s" + entry.season) + "|" + entry.url;
    const prev = unique.get(key);
    if (!prev || (!prev.thumbnail && entry.thumbnail)) unique.set(key, entry);
  }
  const seasons = [...unique.values()].sort((x, y) => {
    if (x.season === null && y.season === null) return 0;
    if (x.season === null) return -1;
    if (y.season === null) return 1;
    return x.season - y.season;
  });
  return seasons.length >= 2 ? seasons : [];
}

/**
 * دمج حلقات أحدث من تغذية "أحدث الحلقات" المخزّنة في KV: صفحة مسلسل
 * المصدر نفسها قد تتأخر عن أحدث حلقة (Shrouding 193 موجودة في
 * التغذية بينما صفحة المسلسل على AnimXin ما زالت عند 192 —
 * 2026-12-08). تُدمج الحلقات المطابقة للعنوان برقم أكبر من الأقصى
 * الحالي فقط، بمعرّف فيديو قانوني من الرابط. تُرجع { episodes, added }.
 * تعمل على حلقات مخزّنة أو حلقات مصدر (بلا videoId) معاً.
 */
/**
 * P10b — دمج أعداد أحدث الحلقات في بطاقات المكتبة: البطاقة قد تتأخر
 * حلقة أو حلقتين عن أحدث خلاصة؛ يُرفع عدد حلقاتها إلى أقصى رقم حلقة
 * ظهر في الخلاصة لنفس العنوان. يشمل إدخالات الفهرس التي بلا عدد.
 */
async function mergeLatestCountsIntoLibrary(env, providerIds, items) {
  const feedItems = [];
  for (const id of providerIds) {
    try {
      const latest = await kvGetJson(env, "catalog:latest:" + id);
      if (latest && Array.isArray(latest.episodes)) feedItems.push(...latest.episodes);
    } catch {
      // خلاصة غائبة/تالفة لا تكسر المكتبة.
    }
  }
  if (!feedItems.length) return items;
  const maxByTitle = new Map();
  const slugOf = (u) => {
    const m = String(u || "").match(/\/(?:anime|seasons|series)\/([^/?#]+)/i);
    if (!m) return "";
    try { return decodeURIComponent(m[1]).toLowerCase(); } catch { return m[1].toLowerCase(); }
  };
  for (const item of feedItems) {
    if (!item || typeof item !== "object") continue;
    const num = typeof item.episodeNumber === "number" ? item.episodeNumber : parseEpisodeNumber(item.title, item.url);
    if (typeof num !== "number") continue;
    // عنوان + سلَغ: اختلاف لاحقة موسم كان يمنع الدمج فيتأخر العدد.
    const key = normalizeSeriesName(cleanCatalogTitle(latestEpisodeSeriesTitle(item)));
    if (key) maxByTitle.set(key, Math.max(maxByTitle.get(key) || 0, num));
    const slug = slugOf(item.seriesUrl) || slugOf(item.url);
    if (slug) maxByTitle.set("slug:" + slug, Math.max(maxByTitle.get("slug:" + slug) || 0, num));
  }
  return items.map((item) => {
    const byTitle = maxByTitle.get(normalizeSeriesName(item.title));
    const bySlug = maxByTitle.get("slug:" + String(item.slug || slugOf(item.url)).toLowerCase());
    const max = Math.max(byTitle || 0, bySlug || 0) || undefined;
    if (typeof max === "number" && (typeof item.episodeCount !== "number" || max > item.episodeCount)) {
      return { ...item, episodeCount: max };
    }
    return item;
  });
}

async function mergeLatestEpisodesIntoSeries(env, providerId, seriesTitle, episodes) {
  const normalized = [];
  const seenVideoIds = new Set();
  for (const ep of Array.isArray(episodes) ? episodes : []) {
    if (!ep || typeof ep !== "object") continue;
    const url = ep.sourceUrl || ep.url || "";
    if (!url && !ep.videoId) continue;
    let videoId = ep.videoId || (await canonicalVideoId(providerId, url));
    // سجل مخزّن قد يحمل نفس videoId لعدة حلقات (Touch 65-70):
    // يُعاد حسابه من رابط الحلقة حتى يفتح كل زر حلقته فعلاً.
    if (seenVideoIds.has(videoId)) {
      videoId = await canonicalVideoId(providerId, url);
    }
    seenVideoIds.add(videoId);
    normalized.push({ ...ep, videoId, sourceUrl: url });
  }
  const base = sanitizeStoredEpisodes(normalized);
  if (!providerId || !seriesTitle) return { episodes: base, added: 0 };
  let latest = null;
  try {
    latest = await kvGetJson(env, "catalog:latest:" + providerId);
  } catch {
    latest = null;
  }
  const feed = latest && Array.isArray(latest.episodes) ? latest.episodes : [];
  if (!feed.length) return { episodes: base, added: 0 };
  const wanted = cleanCatalogTitle(seriesTitle).toLocaleLowerCase();
  const maxNumber = base.reduce(
    (m, e) => (typeof e.episodeNumber === "number" ? Math.max(m, e.episodeNumber) : m),
    0
  );
  const seenUrls = new Set(base.map((e) => e.sourceUrl || e.url || ""));
  const fresh = [];
  for (const item of feed) {
    if (!item || !item.url) continue;
    if (cleanCatalogTitle(latestEpisodeSeriesTitle(item)).toLocaleLowerCase() !== wanted) continue;
    const num = parseEpisodeNumber(item.title, item.url);
    if (typeof num !== "number" || num <= maxNumber) continue;
    if (seenUrls.has(item.url)) continue;
    seenUrls.add(item.url);
    fresh.push({
      videoId: await canonicalVideoId(providerId, item.url),
      title: item.title,
      thumbnail: "",
      position: 0,
      episodeNumber: num,
      publishedAt: "",
      providerId,
      sourceUrl: item.url,
      sourceType: "provider",
    });
  }
  if (!fresh.length) return { episodes: base, added: 0 };
  return { episodes: sanitizeStoredEpisodes([...base, ...fresh]), added: fresh.length };
}

/**
 * دمج حلقات أحدث جُلبت حياً من صفحة مسلسل المصدر (بما فيها حلقة
 * فحص الحلقة التالية في fetchProviderSeries) في قائمة مسلسل مخزّن
 * في المكتبة. صفحة المسلسل من المصدر كانت تجلب القائمة الطازجة ثم
 * تعرض المخزّنة وحدها إن كان العمل في المكتبة، فتُرمى الحلقة
 * الجديدة التي وجدها الفحص ولا تظهر إلا بعد دمج تغذية «أحدث
 * الحلقات» أو دوران التحديث الساعي (Shrouding 194، 2026-12-15).
 * نفس قاعدة دمج التغذية: رقم أكبر من أقصى رقم مخزّن ورابط غير
 * موجود — لا تُستبدل حلقات مخزّنة ولا تُخترع حلقات.
 */
async function mergeFoundEpisodesIntoStored(providerId, storedEpisodes, foundEpisodes) {
  const base = sanitizeStoredEpisodes(Array.isArray(storedEpisodes) ? storedEpisodes : []);
  // سجل مخزّن بلا حلقات قابلة للتشغيل لا يُحيا بالدمج: مسار العنوان
  // يعتمد على فراغه للسقوط إلى صفحة «غير مضاف» بدل ترحيل إدخال ميت.
  if (!providerId || !base.length || !Array.isArray(foundEpisodes) || !foundEpisodes.length) {
    return { episodes: base, added: 0 };
  }
  const maxNumber = base.reduce(
    (m, e) => (typeof e.episodeNumber === "number" ? Math.max(m, e.episodeNumber) : m),
    0
  );
  const seenUrls = new Set(base.map((e) => e.sourceUrl || e.url || ""));
  const fresh = [];
  for (const item of foundEpisodes) {
    if (!item || typeof item !== "object") continue;
    const url = item.url || item.sourceUrl || "";
    if (!url || seenUrls.has(url)) continue;
    const num = typeof item.episodeNumber === "number"
      ? item.episodeNumber
      : parseEpisodeNumber(item.title, url);
    if (typeof num !== "number" || num <= maxNumber) continue;
    seenUrls.add(url);
    fresh.push({
      videoId: item.videoId || await canonicalVideoId(providerId, url),
      title: item.title || ("الحلقة " + num),
      thumbnail: "",
      position: 0,
      episodeNumber: num,
      publishedAt: "",
      providerId,
      sourceUrl: url,
      sourceType: "provider",
      ...(typeof item.season === "number" ? { season: item.season } : {}),
      ...(item.seasonLabel ? { seasonLabel: item.seasonLabel } : {}),
      ...(item.unavailable ? { unavailable: true } : {}),
      ...(item.eplister ? { eplister: true } : {}),
    });
  }
  if (!fresh.length) return { episodes: base, added: 0 };
  return { episodes: sanitizeStoredEpisodes([...base, ...fresh]), added: fresh.length };
}

/**
 * حفظ قائمة حلقات مسلسل مخزّن بعد دمج حلقات أحدث فيها (وتحديث عدّاد
 * الحلقات في الفهرس) حتى يبقى العدد الجديد بعد تحديث الصفحة.
 */
async function persistMergedSeriesEpisodes(env, series, episodes) {
  // تحجير ضد سباق الحذف (إحياء مسلسل محذوف بكتابة قديمة من طلب بدأ
  // قبل الحذف): لا تُكتب قائمة الحلقات ولا الفهرس إن كان سجل قائمة
  // التشغيل قد حُذف — يُتحقق من وجود السجل طازجاً قبل الكتابة.
  const stillThere = await kvGetJson(env, "playlist:" + series.playlistId);
  if (!stillThere) return series;
  // Free-tier (2026-12-09): كانت هذه الدالة تُعيد كتابة قائمة التشغيل
  // والفهرس عند كل عرض صفحة مسلسل من المكتبة — حتى بلا أي تغيير.
  // الآن تُكتب فقط عند تغيّر الحلقات فعلاً؛ الصفحة تعرض القائمة
  // المدمجة الطازجة في الذاكرة أصلاً، فتخطي الكتابة لا يكسر شيئاً.
  const storedEpisodes = Array.isArray(stillThere.episodes) ? stillThere.episodes : [];
  const episodesUnchanged =
    storedEpisodes.length === episodes.length &&
    storedEpisodes.every((ep, i) => ep && ep.videoId === episodes[i].videoId && ep.title === episodes[i].title) &&
    (stillThere.title || "") === (series.title || "");
  if (episodesUnchanged) return stillThere;
  const updated = { ...series, episodes, fetchedAt: new Date().toISOString() };
  await kvPutNonEssential(env, "playlist:" + series.playlistId, updated);
  // D5: إعادة قراءة الفهرس طازجاً قبل الكتابة.
  const fresh = await listSeriesIndex(env);
  const at = fresh.findIndex((item) => item.playlistId === series.playlistId);
  if (at >= 0) {
    fresh[at] = { ...fresh[at], episodeCount: episodes.length, fetchedAt: updated.fetchedAt };
    await saveSeriesIndex(env, fresh);
  }
  return updated;
}

/**
 * حالة المسلسل عند المستخدم الحالي: في مكتبته؟ مفضلته؟ لاحقاً؟
 * للزائر: المكتبة العامة هي المرجع (inLibrary كما حددها المستدعي).
 */
async function seriesUserState(env, user, series, guestInLibrary) {
  if (!user) return { user: null, inLibrary: Boolean(guestInLibrary), isFavorite: false, isWatchLater: false };
  const data = await loadUserData(env, user.username);
  const ref = { providerId: series.providerId || "", url: series.sourceUrl || "" };
  const inList = (list) => list.some((item) => item && item.providerId === ref.providerId && item.url === ref.url);
  return {
    user,
    inLibrary: data.library.some((item) => item.playlistId === series.playlistId),
    isFavorite: inList(data.favorites),
    isWatchLater: inList(data.watchLater),
  };
}


/**
 * مرجع مصدر مسلسل بمعرفه: فهرس المكتبة العامة ثم مكتبة الحساب
 * وسجل مشاهدته. سجل الحلقات (playlist:<id>) قد يغيب من KV رغم أن
 * العمل موجود فعلاً — حد كتابة KV اليومي منع حفظه عند استرجاع
 * المشاهدة (2026-12-17) أو فشلت القراءة — فالمرجع يعيد بناء
 * الصفحة من المصدر بدل صفحة «غير مضاف» الكاذبة.
 */
async function findSeriesRefByPlaylistId(env, playlistId, user) {
  try {
    const index = await listSeriesIndex(env);
    const entry = index.find((item) => item && item.playlistId === playlistId && item.providerId && item.sourceUrl);
    if (entry) return { providerId: entry.providerId, sourceUrl: entry.sourceUrl };
  } catch { /* الفهرس غير متاح — جرّب بيانات الحساب */ }
  if (user) {
    try {
      const data = await loadUserData(env, user.username);
      const lib = data.library.find((item) => item && item.playlistId === playlistId && item.providerId && item.sourceUrl);
      if (lib) return { providerId: lib.providerId, sourceUrl: lib.sourceUrl };
      const hist = data.history.find((item) => item && item.playlistId === playlistId && item.providerId && item.sourceUrl);
      if (hist) return { providerId: hist.providerId, sourceUrl: hist.sourceUrl };
    } catch { /* بيانات الحساب غير متاحة */ }
  }
  // ملاذ أخير: فهرس كتالوج المصادر نفسه — عمل موجود في المصدر
  // لكنه ليس في أي مكتبة وسجل حلقاته لم يُحفظ (حد كتابة KV) كان
  // رابطه العاري 404 رغم وجوده (Battle Through حياً 2026-12-17).
  // المعرف القانوني من السلَغ، فيُحسب لإدخالات الفهرس ويُطابَق.
  for (const providerId of ACTIVE_PROVIDER_IDS) {
    try {
      const entries = await loadCatalogIndexWithRetry(env, providerId);
      const seriesEntries = Object.values(entries || {}).filter((e) => e && e.kind === "series" && e.url);
      for (let i = 0; i < seriesEntries.length; i += 200) {
        const batch = seriesEntries.slice(i, i + 200);
        const ids = await Promise.all(batch.map((e) => canonicalSeriesId(providerId, e.url)));
        const at = ids.indexOf(playlistId);
        if (at >= 0) return { providerId, sourceUrl: batch[at].url };
      }
    } catch { /* فهرس مصدر غير متاح — جرّب التالي */ }
  }
  return null;
}

/** إعادة بناء سجل حلقات مسلسل من مصدره دون إضافته لأي مكتبة. */
async function recoverSeriesRecord(env, providerId, sourceUrl) {
  const imported = await importProviderSeries(env, providerId, sourceUrl, "", { addToLibrary: false });
  return imported.series;
}

async function handleSeries(env, url, user) {
  const playlistId = url.searchParams.get("playlist") || "";
  const providerId = url.searchParams.get("provider") || "";
  const sourceUrl = url.searchParams.get("url") || "";
  const episodeUrl = url.searchParams.get("episodeUrl") || "";
  if (playlistId) {
    if (!isValidPlaylistId(playlistId)) {
      return htmlResponse(renderErrorPage("المسلسل غير موجود", "رابط المسلسل غير صالح.", user), 404);
    }
    const series = await kvGetJson(env, "playlist:" + playlistId);
    if (!series) {
      // سجل الحلقات غائب من KV (حد الكتابة/قراءة فاشلة) لا يعني أن
      // العمل غير موجود: مرجعه في الفهرس/حساب المستخدم يعيد فتح
      // صفحته من المصدر مباشرة (سكرين المالك 2026-12-17).
      const ref = await findSeriesRefByPlaylistId(env, playlistId, user);
      if (ref) {
        return new Response(null, {
          status: 302,
          headers: { Location: "/series?provider=" + encodeURIComponent(ref.providerId) + "&url=" + encodeURIComponent(ref.sourceUrl) },
        });
      }
      return htmlResponse(
        renderErrorPage("تعذر فتح المسلسل", "الرابط ده مش مربوط بعمل معروف عندنا. ابحث عن المسلسل في مكتبة الأنمي أو الدونغهوا وافتحه من هناك.", user),
        404
      );
    }
    if (isRemovedAnimeProviderId(series.providerId)) {
      const equivalent = await findWitEquivalent(env, {
        title: series.title,
        url: series.sourceUrl,
        episodeUrl: Array.isArray(series.episodes) && series.episodes[0] ? series.episodes[0].sourceUrl : "",
      }).catch(() => null);
      if (equivalent) {
        const range = url.searchParams.get("range");
        return new Response(null, {
          status: 302,
          headers: { Location: "/series?provider=witanime&url=" + encodeURIComponent(equivalent.url) + (range ? "&range=" + encodeURIComponent(range) : "") },
        });
      }
      return htmlResponse(renderErrorPage(
        "المصدر القديم اتشال",
        "العمل ده محفوظ في مكتبتك، لكن مصدره القديم اتشال نهائياً ومفيش نسخة مؤكدة منه على WIT. سجل مكتبتك زي ما هو وماتمسحش.",
        user
      ), 410);
    }
    if (series.providerId && !isActiveProviderId(series.providerId)) {
      return htmlResponse(renderErrorPage("تعذر فتح المسلسل", "مصدر العمل ده غير معروف حالياً، وسجل مكتبتك محفوظ زي ما هو.", user), 410);
    }
    const merged = await mergeLatestEpisodesIntoSeries(env, series.providerId, series.title, series.episodes);
    const episodes = merged.episodes;
    if (episodes.length === 0) {
      return htmlResponse(renderErrorPage("المسلسل بلا حلقات صالحة", "قائمة الحلقات لا تحوي أي حلقة قابلة للتشغيل حالياً. جرّب فتح صفحة المسلسل من المكتبة.", user), 404);
    }
    let seriesForPage = series;
    if (merged.added > 0) {
      try {
        seriesForPage = await persistMergedSeriesEpisodes(env, series, episodes);
      } catch (e) {
        console.error("[AniDoa] Persist merged episodes failed:", e && e.message);
      }
    }
    // عدد بطاقة المكتبة يُزامَن مع قائمة الحلقات المعروضة حتى لو لم
    // يُدمج شيء جديد — الصفحة قد تعرض 193 بينما البطاقة عند 192.
    await syncSeriesIndexCount(env, playlistId, episodes.length);
    const parsedSeason = parseSeasonFromSeries(seriesForPage.title || "", seriesForPage.sourceUrl || "");
    const seasons = await findLibrarySiblingSeasons(env, seriesForPage).catch(() => []);
    return htmlResponse(renderSeriesPage(seriesForPage, episodes, {
      ...(await seriesUserState(env, user, seriesForPage, true)),
      seasons,
      currentSeason: parsedSeason ? parsedSeason.season : null,
      seasonKind: parsedSeason ? parsedSeason.kind : null,
      range: parseRangeParam(url.searchParams.get("range")),
      rangeBaseUrl: "/series?playlist=" + encodeURIComponent(playlistId),
    }));
  }
  if (!providerId) {
    return htmlResponse(renderErrorPage("لم يتم تحديد المسلسل", "ارجع إلى الرئيسية واختر مسلسلاً.", user), 400);
  }
  if (isRemovedAnimeProviderId(providerId)) {
    const equivalent = await findWitEquivalent(env, { url: sourceUrl, episodeUrl }).catch(() => null);
    if (equivalent) {
      const range = url.searchParams.get("range");
      return new Response(null, {
        status: 302,
        headers: { Location: "/series?provider=witanime&url=" + encodeURIComponent(equivalent.url) + (range ? "&range=" + encodeURIComponent(range) : "") },
      });
    }
    return htmlResponse(renderErrorPage(
      "المصدر القديم اتشال",
      "الرابط ده من مصدر قديم اتشال نهائياً، ومفيش نسخة مؤكدة من نفس العمل على WIT. ابحث عنه في مكتبة الأنمي.",
      user
    ), 410);
  }
  if (!isActiveProviderId(providerId)) {
    return htmlResponse(renderErrorPage("مصدر غير معروف", "ارجع إلى الرئيسية واختر مسلسلاً.", user), 400);
  }
  try {
    let found = null;
    if (sourceUrl) {
      try {
        found = await fetchProviderSeriesCached(env, providerId, sourceUrl);
      } catch (sourceError) {
        // D1: الرابط المطلوب ميت (404 نهائي من الأصل — سلَغ عربي مثل
        // ون-بيس-one-piece): جرّب الرابط القانوني من فهرس KV قبل 502.
        const canonicalUrl = await findCanonicalSeriesUrlFromIndex(env, providerId, sourceUrl);
        if (canonicalUrl) {
          found = await fetchProviderSeriesCached(env, providerId, canonicalUrl);
        } else if (episodeUrl) {
          // مرشحات مشتقة من سلَغ الحلقة عند موت رابط المسلسل.
          for (const candidate of deriveSeriesUrlCandidates(providerId, episodeUrl)) {
            if (normalizeProviderSeriesUrl(candidate) === normalizeProviderSeriesUrl(sourceUrl)) continue;
            try {
              const attempt = await fetchProviderSeriesCached(env, providerId, candidate);
              if (attempt && Array.isArray(attempt.episodes) && attempt.episodes.length) { found = attempt; break; }
            } catch { /* المرشح التالي */ }
          }
          if (!found) {
            const resolvedUrl = await resolveSeriesUrlFromEpisodePage(providerId, episodeUrl);
            if (!resolvedUrl) throw sourceError;
            found = await fetchProviderSeriesCached(env, providerId, resolvedUrl);
          }
        } else {
          throw sourceError;
        }
      }
    } else if (episodeUrl) {
      const candidates = deriveSeriesUrlCandidates(providerId, episodeUrl);
      try {
        // المرشحات عبر الكاش أولاً (2026-12-13): ضغطة بطاقة السويبر
        // كانت تجلب حياً دائماً متجاوزة كاش التسخين، فتضرب خطأً عند
        // خنق الأصل رغم أن الصفحة مسخّنة في KV.
        let candidateFound = null;
        let lastCandidateError = null;
        for (const candidate of candidates) {
          try {
            const attempt = await fetchProviderSeriesCached(env, providerId, candidate);
            if (attempt && Array.isArray(attempt.episodes) && attempt.episodes.length) {
              candidateFound = attempt;
              break;
            }
          } catch (e) {
            lastCandidateError = e;
          }
        }
        if (!candidateFound) {
          throw lastCandidateError || new Error("تعذر فتح صفحة المسلسل من الروابط المرشحة.");
        }
        found = candidateFound;
      } catch (candidateError) {
        // سلَغ الحلقة قد لا يطابق سلَغ المسلسل (One Piece: الحلقة
        // "ون-بيس-one-piece" بينما صفحة المسلسل "one-piece-gfjgfh"):
        // D1: أولاً فهرس KV المحلي (يعمل حتى عندما تكون w1 والبحث
        // الحي معطّلين)، ثم صفحة الحلقة نفسها ("جميع حلقات ...")،
        // فإن تعذّر يُبحث عن الجزء الإنجليزي من السلَغ في المصدر.
        const epSlug = seriesSlugFromEpisodeUrl(providerId, episodeUrl);
        const indexUrl = epSlug ? await findCanonicalSeriesUrlBySlug(env, providerId, epSlug) : null;
        const firstCandidate = deriveSeriesUrlCandidates(providerId, episodeUrl)[0] || "";
        const firstCandidateNorm = firstCandidate ? normalizeProviderSeriesUrl(firstCandidate).replace(/\/+$/, "") : "";
        if (indexUrl && normalizeProviderSeriesUrl(indexUrl).replace(/\/+$/, "") !== firstCandidateNorm) {
          found = await fetchProviderSeriesCached(env, providerId, indexUrl);
        } else {
          const resolvedUrl = await resolveSeriesUrlFromEpisodePage(providerId, episodeUrl);
          if (resolvedUrl) {
            found = await fetchProviderSeriesCached(env, providerId, resolvedUrl);
          } else {
            const slug = epSlug;
            const englishPart = slug ? (slug.match(/[a-z0-9]+(?:-[a-z0-9]+)*$/i) || [null])[0] : null;
            const searchQuery = englishPart ? englishPart.replace(/-/g, " ") : "";
            if (!searchQuery) throw candidateError;
            const search = await searchProviderCatalog(providerId, searchQuery);
            const seriesHit = (search.results || []).find((item) => item && item.kind === "series" && item.url);
            if (!seriesHit) throw candidateError;
            found = await fetchProviderSeriesCached(env, providerId, seriesHit.url);
          }
        }
      }
    } else {
      return htmlResponse(renderErrorPage("لم يتم تحديد المسلسل", "ارجع إلى الرئيسية واختر مسلسلاً.", user), 400);
    }
    // حلقات أحدث من تغذية "أحدث الحلقات" قد تسبق صفحة المسلسل نفسها
    // (صفحة AnimXin عند 192 بينما التغذية عند 193) — تُدمج قبل العرض.
    const foundMerged = await mergeLatestEpisodesIntoSeries(env, providerId, found.title, found.episodes);
    found.episodes = foundMerged.episodes;
    found.episodeCount = foundMerged.episodes.length;
    if (!found.episodes.length && providerId !== ANIME_PROVIDER_ID) {
      return htmlResponse(renderErrorPage("تعذر قراءة حلقات المسلسل", "لم نجد حلقات قابلة للعرض في صفحة المصدر.", user), 502);
    }
    // WIT: صفحة العمل تفتح من القاعدة حتى لو العدد لسه صفراً،
    // وجلب المتصفح من الأصلي يعبّي العدد ويعيد التحميل مرة.
    // المواسم والنطاق: تُحسب مرة واحدة لكل مسارات عرض صفحة المسلسل
    // من المصدر (مخزّن أو جديد) — مواسم الصفحة الحية + مواسم المكتبة.
    const providerParsedSeason = parseSeasonFromSeries(found.title || "", found.sourceUrl || "");
    const providerSeasons = await findProviderSiblingSeasons(providerId, found, env);
    const providerRangeBaseUrl = "/series?provider=" + encodeURIComponent(providerId) + "&url=" + encodeURIComponent(found.sourceUrl);
    const providerRequestedRange = parseRangeParam(url.searchParams.get("range"));
    const storedSeasonsFor = async (storedSeries) =>
      mergeSeasonLists(providerSeasons, await findLibrarySiblingSeasons(env, storedSeries).catch(() => []));
    const computedPlaylistId = await canonicalSeriesId(providerId, found.sourceUrl);
    const foundEntry = await findSeriesByCanonicalOrLegacy(env, providerId, found.sourceUrl);
    if (foundEntry.series) {
      let storedSeries = {
        ...foundEntry.series,
        status: foundEntry.series.status || found.status || null,
        year: typeof foundEntry.series.year === "number" ? foundEntry.series.year : found.year,
        type: foundEntry.series.type || found.type || null,
      };
      if (foundEntry.legacyPlaylistId) {
        storedSeries = await migrateSeriesPlaylistId(env, storedSeries, foundEntry.legacyPlaylistId, computedPlaylistId);
      }
      const storedMerged = await mergeLatestEpisodesIntoSeries(env, providerId, storedSeries.title, storedSeries.episodes);
      // الحلقات الطازجة المجلوبة تواً من المصدر (وفحص الحلقة التالية
      // معها) تُدمج أيضاً — عرض المخزّنة وحدها كان يرمي الحلقة
      // الجديدة رغم أن الصفحة جلبتها فعلاً (Shrouding 194).
      const foundMergedIntoStored = await mergeFoundEpisodesIntoStored(providerId, storedMerged.episodes, found.episodes);
      const storedEpisodes = foundMergedIntoStored.episodes;
      if (storedMerged.added > 0 || foundMergedIntoStored.added > 0) {
        try {
          storedSeries = await persistMergedSeriesEpisodes(env, storedSeries, storedEpisodes);
        } catch (e) {
          console.error("[AniDoa] Persist merged episodes failed:", e && e.message);
        }
      }
      await syncSeriesIndexCount(env, storedSeries.playlistId, storedEpisodes.length);
      if (storedEpisodes.length) return htmlResponse(renderSeriesPage(storedSeries, storedEpisodes, {
        ...(await seriesUserState(env, user, storedSeries, true)),
        seasons: await storedSeasonsFor(storedSeries),
        currentSeason: (parseSeasonFromSeries(storedSeries.title || "", storedSeries.sourceUrl || "") || providerParsedSeason || {}).season ?? null,
        seasonKind: (parseSeasonFromSeries(storedSeries.title || "", storedSeries.sourceUrl || "") || providerParsedSeason || {}).kind || null,
        range: providerRequestedRange,
        rangeBaseUrl: providerRangeBaseUrl,
      }));
    }
    // مطابقة بالعنوان كملاذ أخير (سلَغ المصدر نفسه مخطئ الإملاء):
    // يُرحَّل الإدخال المخزّن إلى المعرف القانوني بدل عرضه كغير مضاف.
    // لا يُرحَّل إلا إدخال له حلقات صالحة فعلاً، ولا يُرحَّل إدخال
    // هو نفسه تحت المعرف القانوني — الترحيل على النفس يحذف السجل
    // (حفظ ثم حذف للمفتاح نفسه) ويترك فهرساً يشير إلى سجل محذوف.
    const titleEntry = await findSeriesByTitle(env, providerId, found.title);
    if (titleEntry && titleEntry.series) {
      const titleMerged = await mergeLatestEpisodesIntoSeries(env, providerId, titleEntry.series.title, titleEntry.series.episodes);
      const foundMergedIntoTitle = await mergeFoundEpisodesIntoStored(providerId, titleMerged.episodes, found.episodes);
      const storedEpisodes = foundMergedIntoTitle.episodes;
      if (storedEpisodes.length) {
        let storedSeries = titleEntry.playlistId === computedPlaylistId
          ? titleEntry.series
          : await migrateSeriesPlaylistId(env, titleEntry.series, titleEntry.playlistId, computedPlaylistId);
        if (titleMerged.added > 0 || foundMergedIntoTitle.added > 0) {
          try {
            storedSeries = await persistMergedSeriesEpisodes(env, storedSeries, storedEpisodes);
          } catch (e) {
            console.error("[AniDoa] Persist merged episodes failed:", e && e.message);
          }
        }
        await syncSeriesIndexCount(env, storedSeries.playlistId, storedEpisodes.length);
        return htmlResponse(renderSeriesPage(storedSeries, storedEpisodes, {
          ...(await seriesUserState(env, user, storedSeries, true)),
          seasons: await storedSeasonsFor(storedSeries),
          currentSeason: (parseSeasonFromSeries(storedSeries.title || "", storedSeries.sourceUrl || "") || providerParsedSeason || {}).season ?? null,
          seasonKind: (parseSeasonFromSeries(storedSeries.title || "", storedSeries.sourceUrl || "") || providerParsedSeason || {}).kind || null,
          range: providerRequestedRange,
          rangeBaseUrl: providerRangeBaseUrl,
        }));
      }
    }
    const episodes = await Promise.all(found.episodes.map(async (episode) => ({
      videoId: episode.videoId || await canonicalVideoId(providerId, episode.url || episode.sourceUrl),
      title: episode.title,
      thumbnail: "",
      position: episode.position,
      episodeNumber: typeof episode.episodeNumber === "number" ? episode.episodeNumber : null,
      publishedAt: "",
      providerId,
      sourceUrl: episode.url || episode.sourceUrl,
      sourceType: "provider",
      // موسم الحلقة إن صرّح به المصدر.
      ...(typeof episode.season === "number" ? { season: episode.season } : {}),
      ...(episode.seasonLabel ? { seasonLabel: episode.seasonLabel } : {}),
      ...(episode.unavailable ? { unavailable: true } : {}),
      ...(episode.eplister ? { eplister: true } : {}),
    })));
    const series = {
      playlistId: computedPlaylistId,
      providerId,
      sourceType: "provider",
      sourceUrl: found.sourceUrl,
      title: found.title,
      thumbnail: found.thumbnail,
      status: found.status || null,
      year: typeof found.year === "number" ? found.year : null,
      type: found.type || null,
      episodes,
      fetchedAt: new Date().toISOString(),
      truncated: found.episodeCount >= 2000,
      totalFetched: episodes.length,
      totalAvailable: found.episodeCount,
    };
    return htmlResponse(renderSeriesPage(series, episodes, {
      ...(await seriesUserState(env, user, series, false)),
      seasons: providerSeasons,
      currentSeason: providerParsedSeason ? providerParsedSeason.season : null,
      seasonKind: providerParsedSeason ? providerParsedSeason.kind : null,
      range: providerRequestedRange,
      rangeBaseUrl: providerRangeBaseUrl,
    }));
  } catch (error) {
    console.error("[AniDoa] Series page failed:", error && error.message);
    // صفحة المصدر ميتة: لا بديل من مصدر آخر. للأنمي WIT وحده،
    // وللدونغهوا AnimXin وحده؛ تطابق تام فقط إن وُجد رابط قانوني.
    try {
      const rawUrl = sourceUrl || episodeUrl;
      const parts = new URL(rawUrl).pathname.split("/").filter(Boolean);
      const slug = parts.length ? decodeURIComponent(parts[parts.length - 1]) : "";
      const slugTitle = stripSlugGibberishSuffix(slug.replace(/-\d+$/, "").replace(/-/g, " ").trim());
      let hit = null;
      if (providerId === ANIME_PROVIDER_ID) {
        hit = await findWitEquivalent(env, { title: slugTitle, url: sourceUrl, episodeUrl }).catch(() => null);
      } else if (providerId === DONGHUA_PROVIDER_ID && slugTitle) {
        const results = await searchWithIndex(env, DONGHUA_PROVIDER_ID, slugTitle).catch(() => []);
        hit = (results || []).find((entry) =>
          entry && entry.kind === "series" && entry.url &&
          normalizeSeriesName(entry.title) === normalizeSeriesName(slugTitle)) || null;
      }
      if (hit && hit.url && normalizeProviderSeriesUrl(hit.url).replace(/\/+$/, "") !==
          normalizeProviderSeriesUrl(rawUrl).replace(/\/+$/, "")) {
        return new Response(null, {
          status: 302,
          headers: { Location: "/series?provider=" + providerId + "&url=" + encodeURIComponent(hit.url) },
        });
      }
    } catch {
      // يُعرض الخطأ الأصلي أدناه.
    }
    return htmlResponse(renderErrorPage(
      "تعذر فتح صفحة المسلسل",
      "صفحة المسلسل عند مصدره الوحيد مش متاحة دلوقتي. دوس «إعادة المحاولة» بعد شوية أو ابحث عنه في المكتبة.",
      user
    ), 502);
  }
}


/**
 * بدائل مشاهدة async: نفس دمج وترتيب المسار المتزامن القديم، لكن
 * بعد رندر الصفحة بالمشغل الأساسي. الأساسي من كاش KV القصير إن
 * وُجد (لا إعادة جلب للمصدر)، وإلا يُجلب حياً. الرد مشغلات
 * مُصفّاة بحقول عامة فقط — لا مفاتيح ولا بيانات داخلية.
 */
async function handleWatchAlternatives(env, url, user) {
  // توافق خلفي لروابط/صفحات قديمة: لا بدائل من مصادر أخرى.
  // الرد سيرفرات المصدر الوحيد للعمل فقط (WIT للأنمي، AnimXin
  // للدونغهوا)، من كاش الأساسي أو جلب حي عند الحاجة.
  const playlistId = url.searchParams.get("playlist") || "";
  const videoId = url.searchParams.get("episode") || "";
  if (!isValidPlaylistId(playlistId) || !isValidVideoId(videoId)) {
    return errorResponse("رابط الحلقة غير صالح.", 400, { code: "INVALID_INPUT" });
  }
  let series = await kvGetJson(env, "playlist:" + playlistId);
  if (!series) {
    const ref = await findSeriesRefByPlaylistId(env, playlistId, user);
    if (ref && isActiveProviderId(ref.providerId)) {
      try { series = await recoverSeriesRecord(env, ref.providerId, ref.sourceUrl); } catch { series = null; }
    }
  }
  if (!series) return errorResponse("تعذر فتح المسلسل حالياً — جرّب تحديث الصفحة.", 404);
  if (!isActiveProviderId(series.providerId)) {
    return errorResponse("المصدر القديم اتشال ومفيش بديل من مصدر آخر.", 410);
  }
  const mergedForWatch = await mergeLatestEpisodesIntoSeries(env, series.providerId, series.title, series.episodes);
  const episode = (mergedForWatch.episodes || []).find((ep) => ep.videoId === videoId) || null;
  if (!episode) return errorResponse("الحلقة غير موجودة.", 404);
  const providerId = series.providerId || episode.providerId;
  const providerName = (getProvider(providerId) && getProvider(providerId).name) || providerId || "المصدر";
  const episodeNumber = typeof episode.episodeNumber === "number"
    ? episode.episodeNumber
    : parseEpisodeNumber(episode.title, episode.sourceUrl);
  let primaryPlayers = await loadCachedPrimaryPlayers(env, playlistId, videoId).catch(() => null) || [];
  if (!primaryPlayers.length && episode.sourceUrl) {
    try {
      const player = await fetchProviderEpisode(providerId, episode.sourceUrl, fetch, yandexKvCache(env));
      primaryPlayers = (player.players || []).map((item) => ({
        ...item,
        sourceProviderId: providerId,
        sourceProviderName: player.providerName || providerName,
      }));
      await cachePrimaryPlayers(env, playlistId, videoId, primaryPlayers);
    } catch {
      primaryPlayers = [];
    }
  }
  const merged = mergePlayerLists(primaryPlayers, [], episodeNumber);
  if (!merged.length) {
    return errorResponse("تعذر إيجاد مشغل لهذه الحلقة عند مصدرها الوحيد.", 502, {
      sources: [{ providerId, providerName, status: "no-players", players: 0 }],
    });
  }
  return jsonResponse({
    players: merged.map(publicPlayer),
    sources: [{ providerId, providerName, status: "ok", players: merged.length }],
  });
}

async function handleWatch(env, url, user, ctx) {
  let playlistId = url.searchParams.get("playlist") || "";
  let videoId = url.searchParams.get("episode") || "";
  const pathParts = url.pathname.split("/").filter(Boolean);
  if (pathParts.length >= 2 && pathParts[0] === "watch") {
    playlistId = playlistId || pathParts[1] || "";
    videoId = videoId || pathParts[2] || "";
  }
  if (!playlistId) {
    return htmlResponse(renderErrorPage("لم يتم تحديد المسلسل", "ارجع إلى الرئيسية واختر مسلسلاً للمشاهدة.", user), 400);
  }
  if (!isValidPlaylistId(playlistId)) {
    return htmlResponse(
      renderErrorPage("رابط المسلسل غير صالح", "اختر مسلسلاً من مكتبة الأنمي أو الدونغهوا للمشاهدة.", user),
      404
    );
  }
  let series = await kvGetJson(env, "playlist:" + playlistId);
  let recoveredFromRemovedProvider = false;
  if (!series) {
    // استرجاع المشاهدة (فحص 2026-12-13): روابط حلقات صفحة مسلسل
    // غير مضاف تحمل provider+url — يُستورد المسلسل خادمياً ثم
    // تُعرض الحلقة، بدل صفحة 404 ميتة عند فتح الرابط مباشرة أو
    // بلا JavaScript (كان الاعتماد على اعتراض نقرة في المتصفح).
    // لا يُسترجع إلا رابط ولّده الموقع نفسه: المعرف المطلوب يجب
    // أن يساوي المعرف القانوني للمصدر والرابط معاً.
    const recoverProvider = url.searchParams.get("provider") || "";
    const recoverUrl = url.searchParams.get("url") || "";
    if (recoverProvider && recoverUrl) {
      const expectedId = await canonicalSeriesId(recoverProvider, recoverUrl).catch(() => "");
      if (expectedId && expectedId === playlistId) {
        try {
          const imported = await importProviderSeries(env, recoverProvider, recoverUrl, "", { addToLibrary: false });
          series = imported.series;
          playlistId = imported.entry.playlistId;
          recoveredFromRemovedProvider = isRemovedAnimeProviderId(recoverProvider);
        } catch (error) {
          return htmlResponse(
            renderErrorPage(
              "تعذر فتح المسلسل للمشاهدة",
              /limit exceeded/i.test(String(error && error.message)) ? "الموقع مشغول حالياً، جرّب بعد شوية." : (error && error.message) || "تعذر جلب المسلسل من المصدر.",
              user
            ),
            (error && error.status) || 502
          );
        }
      }
    }
    if (!series) {
      // الرابط بلا provider+url (حلقة تالية/سيرفر/سجل مشاهدة) وسجل
      // الحلقات غائب من KV — حد الكتابة منع حفظه يوم 2026-12-17
      // فكل ضغطة تالية كانت صفحة «غير مضاف» رغم أن العمل موجود.
      // مرجعه في الفهرس/حساب المستخدم يعيد بناءه من المصدر،
      // والمشاهدة لا تضيفه لأي مكتبة.
      const ref = await findSeriesRefByPlaylistId(env, playlistId, user);
      if (ref) {
        try {
          series = await recoverSeriesRecord(env, ref.providerId, ref.sourceUrl);
          playlistId = series.playlistId;
          recoveredFromRemovedProvider = isRemovedAnimeProviderId(ref.providerId);
        } catch (error) {
          return htmlResponse(
            renderErrorPage(
              "تعذر فتح المسلسل للمشاهدة",
              /limit exceeded/i.test(String(error && error.message)) ? "الموقع مشغول حالياً، جرّب بعد شوية." : (error && error.message) || "تعذر جلب المسلسل من المصدر.",
              user
            ),
            (error && error.status) || 502
          );
        }
      }
    }
  }
  if (!series) {
    return htmlResponse(
      renderErrorPage(
        "تعذر فتح المسلسل",
        "الرابط ده مش مربوط بعمل معروف عندنا. ابحث عن المسلسل في مكتبة الأنمي أو الدونغهوا وافتحه من هناك.",
        user
      ),
      404
    );
  }
  if (isRemovedAnimeProviderId(series.providerId)) {
    const oldEpisodes = Array.isArray(series.episodes) ? series.episodes : [];
    const oldEpisode = (videoId ? oldEpisodes.find((ep) => ep && ep.videoId === videoId) : null) ||
      oldEpisodes[oldEpisodes.length - 1] || null;
    const wantedNumber = oldEpisode
      ? (typeof oldEpisode.episodeNumber === "number"
        ? oldEpisode.episodeNumber
        : parseEpisodeNumber(oldEpisode.title, oldEpisode.sourceUrl))
      : null;
    const equivalent = await findWitEquivalent(env, {
      title: series.title,
      url: series.sourceUrl,
      episodeUrl: oldEpisode ? oldEpisode.sourceUrl : "",
    }).catch(() => null);
    if (equivalent) {
      try {
        const imported = await importProviderSeries(env, ANIME_PROVIDER_ID, equivalent.url, "", { addToLibrary: false });
        const witEpisodes = Array.isArray(imported.series.episodes) ? imported.series.episodes : [];
        const witEpisode = typeof wantedNumber === "number"
          ? witEpisodes.find((ep) => {
              const n = typeof ep.episodeNumber === "number" ? ep.episodeNumber : parseEpisodeNumber(ep.title, ep.sourceUrl);
              return n === wantedNumber;
            })
          : null;
        if (witEpisode) {
          return new Response(null, {
            status: 302,
            headers: { Location: "/watch?playlist=" + encodeURIComponent(imported.series.playlistId) + "&episode=" + encodeURIComponent(witEpisode.videoId) },
          });
        }
        return new Response(null, {
          status: 302,
          headers: { Location: "/series?provider=witanime&url=" + encodeURIComponent(equivalent.url) },
        });
      } catch {
        // يُعرض تنبيه المصدر القديم أدناه.
      }
    }
    return htmlResponse(renderErrorPage(
      "المصدر القديم اتشال",
      "الحلقة دي كانت من مصدر قديم اتشال نهائياً، ومفيش نسخة مؤكدة منها على WIT. سجل مكتبتك محفوظ زي ما هو وماتمسحش.",
      user
    ), 410);
  }
  if (series.providerId && !isActiveProviderId(series.providerId) && series.sourceType === "provider") {
    return htmlResponse(renderErrorPage("تعذر فتح المسلسل", "مصدر العمل ده غير معروف حالياً، وسجل مكتبتك محفوظ زي ما هو.", user), 410);
  }
  // حلقة أحدث من صفحة المصدر (Touch 69 بينما الصفحة عند 53):
  // تُدمج حلقات تغذية الأحدث قبل البحث حتى لا تضرب المشاهدة 404.
  const mergedForWatch = await mergeLatestEpisodesIntoSeries(env, series.providerId, series.title, series.episodes);
  const episodes = mergedForWatch.episodes;
  if (episodes.length === 0) {
    return htmlResponse(renderErrorPage("المسلسل بلا حلقات صالحة", "قائمة الحلقات لا تحوي أي حلقة قابلة للتشغيل حالياً. جرّب فتح صفحة المسلسل من المكتبة.", user), 404);
  }
  let episode = null;
  if (videoId) {
    if (!isValidVideoId(videoId)) {
      return htmlResponse(renderErrorPage("رابط الحلقة غير صالح", "اختر حلقة من قائمة حلقات المسلسل.", user), 400);
    }
    episode = episodes.find((ep) => ep.videoId === videoId) || null;
    if (!episode) {
      // رابط قديم من مصدر اتشال وسجل تشغيله غائب: معرف حلقته لا
      // يقابل معرف WIT، ولا نعرف رقمها من المعرف وحده. نفتح صفحة
      // العمل على WIT ليختار الحلقة بدل 404 ميت أو حلقة خاطئة.
      if (recoveredFromRemovedProvider && series.providerId === ANIME_PROVIDER_ID && series.sourceUrl) {
        return new Response(null, {
          status: 302,
          headers: { Location: "/series?provider=witanime&url=" + encodeURIComponent(series.sourceUrl) },
        });
      }
      return htmlResponse(
        renderErrorPage("الحلقة غير موجودة", "هذه الحلقة ليست ضمن حلقات المسلسل حالياً — افتح صفحة المسلسل واختر حلقة من الشبكة.", user),
        404
      );
    }
  } else {
    // بلا حلقة محددة: الأحدث، لا الأولى (زر «شاهد أحدث حلقة»).
    episode = episodes[episodes.length - 1];
  }
  // سجل آخر مشاهدة للحساب (طلب المالك 2026-12-13): يُحفظ عند فتح
  // الحلقة، ولا يضيف المسلسل للمكتبة — السجل شيء والمكتبة شيء.
  if (user) {
    try {
      const data = await loadUserData(env, user.username);
      const lastHistory = (data.history || [])[0];
      if (!lastHistory || lastHistory.playlistId !== series.playlistId || lastHistory.episodeId !== episode.videoId) {
      data.history = recordHistoryItem(data.history, {
        playlistId: series.playlistId,
        episodeId: episode.videoId,
        episodeNumber: typeof episode.episodeNumber === "number" ? episode.episodeNumber : null,
        title: series.title || "",
        thumbnail: series.thumbnail || "",
        providerId: series.providerId || "",
        sourceUrl: series.sourceUrl || "",
      });
      await saveUserData(env, user.username, data);
      }
    } catch (e) {
      console.error("[AniDoa] History save failed:", e && e.message);
    }
  }
  if (episode.unavailable) {
    return htmlResponse(
      renderErrorPage(
        "الحلقة غير متاحة في المصدر",
        "رابط هذه الحلقة معطّل عند المصدر نفسه — لا يمكن تشغيلها من AniDoa حتى يصلحها المصدر.",
        user
      ),
      410
    );
  }
  if (series.sourceType === "provider" || episode.sourceType === "provider") {
    const providerId = series.providerId || episode.providerId;
    const providerName = (getProvider(providerId) && getProvider(providerId).name) || providerId || "المصدر";
    const requestedPlayer = Number.parseInt(url.searchParams.get("player") || "0", 10);
    const rangeParam = url.searchParams.get("range");
    // غياب ?range= ليس range=1: بلا نطاق مطلوب يُعرض نطاق الحلقة الحالية.
    const requestedRange = rangeParam ? parseRangeParam(rangeParam) : null;
    const playerParam = url.searchParams.get("player");
    // أزرار ما قبل وصول البدائل تشير لقائمة الأساسي وحدها.
    const primaryOnly = url.searchParams.get("primary") === "1";
    // الدونغهوا مصدرها الوحيد AnimXin — لا بدائل من نوع آخر.
    const alternativesUrlFor = () => ""; // لا بدائل: مصدر واحد لكل نوع.
    const rememberPrimaryPlayers = (candidate, primary) => {
      if (!primary || !primary.ok) return;
      const players = (primary.player.players || []).map((item) => ({
        ...item,
        sourceProviderId: providerId,
        sourceProviderName: primary.player.providerName || providerName,
      }));
      const task = cachePrimaryPlayers(env, series.playlistId, candidate.videoId, players);
      if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(task);
      else task.catch(() => {});
    };
    const renderMergedWatch = (candidate, primary, alternatives, alternativesUrl) => {
      // نطاق الحلقات: المطلوب صراحةً إن كان صالحاً، وإلا نطاق الحلقة
      // الحالية حتى تبقى ظاهرة في الشبكة دون تمرير يدوي.
      const currentIndex = Math.max(0, episodes.findIndex((ep) => ep.videoId === candidate.videoId));
      const totalRanges = Math.max(1, Math.ceil(episodes.length / 100));
      const selectedRange = requestedRange && requestedRange >= 1 && requestedRange <= totalRanges
        ? requestedRange
        : Math.floor(currentIndex / 100) + 1;
      const watchRangeBaseUrl =
        "/watch?playlist=" + encodeURIComponent(series.playlistId) +
        "&episode=" + encodeURIComponent(candidate.videoId) +
        (playerParam ? "&player=" + encodeURIComponent(playerParam) : "");
      const primaryPlayers = primary && primary.ok
        ? (primary.player.players || []).map((item) => ({
          ...item,
          sourceProviderId: providerId,
          sourceProviderName: primary.player.providerName || providerName,
        }))
        : [];
      const merged = mergePlayerLists(primaryPlayers, (alternatives && alternatives.players) || [], episodeNumberOf(candidate));
      if (!merged.length) return null;
      // اختيار صريح (?player=N) يُحترم كما هو ولو كان Mega —
      // المستخدم اختاره بنفسه. بلا اختيار: الافتراضي أول شغال
      // فعلاً؛ إن كان كل المتاح محجوباً/بايظاً فلا افتراضي أصلاً
      // (-1) بدل فتح الصفحة على MegaMax (Tensei/Conan حياً).
      const explicitPlayer = !!playerParam;
      const playerIndex = explicitPlayer && Number.isInteger(requestedPlayer)
        ? Math.max(0, Math.min(requestedPlayer, merged.length - 1))
        : isBadDefaultPlayer(merged[0]) ? -1 : 0;
      const selectedPlayer = playerIndex >= 0 ? merged[playerIndex] : {};
      const deferPlayer = false;
      return htmlResponse(renderExternalWatchPage(series, candidate, episodes, {
        ...(primary && primary.player ? primary.player : {}),
        ...selectedPlayer,
        players: merged,
        selectedPlayerIndex: playerIndex,
        deferPlayer,
        primaryUnavailable: !(primary && primary.ok),
        primaryProviderName: providerName,
        alternativeSources: (alternatives && alternatives.sources) || [],
        apiKey: env && env.VIDEA_API_KEY || "",
      }, {
        range: selectedRange,
        rangeBaseUrl: watchRangeBaseUrl,
        user: user || null,
        alternativesUrl: alternativesUrl || "",
      }));
    };
    // المسار السريع: سيرفرات المصدر الوحيد فوراً، بلا انتظار
    // بدائل من مصادر أخرى. إن كان كل المتاح محجوباً افتراضياً
    // تبقى الأزرار للاختيار اليدوي ويجرّب متصفح الزائر WIT الأصلي.
    const renderFastOrFull = async (candidate, primary) =>
      renderMergedWatch(candidate, primary, { players: [], sources: [] }, "");
    const alternativesNote = () => "";
    const episodeNumberOf = (candidate) =>
      typeof candidate.episodeNumber === "number"
        ? candidate.episodeNumber
        : parseEpisodeNumber(candidate.title, candidate.sourceUrl);
    // لا مشغل شغال في أي مصدر: صفحة المشاهدة نفسها تفتح (200)
    // برسالة صادقة وشبكة الحلقات والتنقل، بدل صفحة خطأ 502
    // تكسر التجربة كلها (Battle Through ep1: فيديوها الوحيدان
    // محذوفان عند المصدر — فحص حي 2026-12-17).
    const renderNoPlayerWatch = (candidate, alternatives, detail) => {
      const currentIndex = Math.max(0, episodes.findIndex((ep) => ep.videoId === candidate.videoId));
      const totalRanges = Math.max(1, Math.ceil(episodes.length / 100));
      const selectedRange = requestedRange && requestedRange >= 1 && requestedRange <= totalRanges
        ? requestedRange
        : Math.floor(currentIndex / 100) + 1;
      return htmlResponse(renderExternalWatchPage(series, candidate, episodes, {
        players: [],
        selectedPlayerIndex: -1,
        primaryUnavailable: providerId !== ANIME_PROVIDER_ID,
        primaryProviderName: providerName,
        alternativeSources: (alternatives && alternatives.sources) || [],
        noPlayerMessage: providerId === ANIME_PROVIDER_ID
          ? "جارٍ جلب سيرفرات WIT الأصلي وتشغيل الحلقة داخل AniDoa..."
          : "لا يوجد سيرفر شغال لهذه الحلقة حالياً عند مصدرها الوحيد — المصدر مش بيرد أو مشغلات الحلقة محذوفة/محجوبة عنده." +
            " جرّب حلقة تانية من الشبكة أسفل، أو أعد المحاولة بعد شوية." +
            (detail ? " (" + detail + ")" : ""),
      }, {
        range: selectedRange,
        rangeBaseUrl: "/watch?playlist=" + encodeURIComponent(series.playlistId) +
          "&episode=" + encodeURIComponent(candidate.videoId),
        user: user || null,
        alternativesUrl: "",
      }));
    };
    if (videoId) {
      // مسار سريع (2026-12-14): بلا اختيار مشغل صريح تُرندر الصفحة
      // بالمشغل الأساسي فوراً والبدائل تصل async — الانتظار المتزامن
      // لجلب كل المصادر كان 5-8 ثوانٍ قبل أول صورة. اختيار صريح
      // (?player=N) يبقى متزامناً لأن الرقم يشير لقائمة الدمج الكاملة.
      // سقوط الأساسي يرجع للمسار المتزامن القديم حتى لا تموت الصفحة.
      if (!playerParam || primaryOnly) {
        const primary = await fetchProviderEpisode(providerId, episode.sourceUrl, fetch, yandexKvCache(env))
          .then((player) => ({ ok: true, player }))
          .catch((error) => ({ ok: false, error }));
        if (primary.ok) {
          rememberPrimaryPlayers(episode, primary);
          const fastRendered = await renderFastOrFull(episode, primary);
          if (fastRendered) return fastRendered;
        }
        // إعادة محاولة واحدة للأساسي، ثم كاش مشغلاته إن وجد.
        await new Promise((resolve) => setTimeout(resolve, 1200));
        const retryPrimary = await fetchProviderEpisode(providerId, episode.sourceUrl, fetch, yandexKvCache(env))
          .then((player) => ({ ok: true, player }))
          .catch((error) => ({ ok: false, error }));
        if (retryPrimary.ok) {
          rememberPrimaryPlayers(episode, retryPrimary);
          const retryRendered = await renderFastOrFull(episode, retryPrimary);
          if (retryRendered) return retryRendered;
        }
        const cachedPrimary = await loadCachedPrimaryPlayers(env, series.playlistId, episode.videoId).catch(() => null);
        const alternatives = { players: [], sources: [] };
        const cachedAsPrimary = cachedPrimary && cachedPrimary.length
          ? { ok: true, player: { players: cachedPrimary, providerName: providerName } }
          : primary;
        const rendered = renderMergedWatch(episode, cachedAsPrimary, alternatives);
        if (rendered) {
          // تشخيص سقوط الأساسي في تعليق HTML للفحص الحي.
          const diag = String((retryPrimary.error && retryPrimary.error.message) || (primary.error && primary.error.message) || "")
            .replace(/--/g, "-").slice(0, 600);
          if (diag && !(cachedAsPrimary && cachedAsPrimary.ok)) {
            const body = await rendered.text();
            return htmlResponse(body.replace("</body>", "<!-- primary-error: " + diag + " --></body>"));
          }
          return rendered;
        }
        const retryRendered = renderMergedWatch(episode, retryPrimary, alternatives);
        if (retryRendered) return retryRendered;
        return renderNoPlayerWatch(episode, alternatives);
      }
      const primary = await fetchProviderEpisode(providerId, episode.sourceUrl, fetch, yandexKvCache(env))
        .then((player) => ({ ok: true, player }))
        .catch((error) => ({ ok: false, error }));
      const alternatives = { players: [], sources: [] };
      if (primary.ok) rememberPrimaryPlayers(episode, primary);
      const rendered = renderMergedWatch(episode, primary, alternatives);
      if (rendered) return rendered;
      // فشل عابر من المصدر (سكرين المالك 2026-12-13: نفس الحلقات
      // اشتغلت بعدها من السحابة) — محاولة ثانية تلقائية قبل الخطأ.
      await new Promise((resolve) => setTimeout(resolve, 1200));
      const retryPrimary = await fetchProviderEpisode(providerId, episode.sourceUrl, fetch, yandexKvCache(env))
        .then((player) => ({ ok: true, player }))
        .catch((error) => ({ ok: false, error }));
      const retryRendered = renderMergedWatch(episode, retryPrimary, alternatives);
      if (retryRendered) return retryRendered;
      return renderNoPlayerWatch(episode, alternatives);
    }
    // بلا حلقة محددة: جرّب أحدث الحلقات الحقيقية أولاً — روابط الحلقات
    // القديمة المخزّنة قد تكون 404 (سلَغ قديمة ميتة) بينما الأحدث حيّ،
    // فلا يجوز أن تفشل الصفحة بسبب أول إدخال فقط.
    const candidates = episodes.slice(-3).reverse();
    const attempted = [];
    let lastError = null;
    for (const candidate of candidates) {
      try {
        const player = await fetchProviderEpisode(series.providerId || candidate.providerId, candidate.sourceUrl, fetch, yandexKvCache(env));
        rememberPrimaryPlayers(candidate, { ok: true, player });
        if (!playerParam || primaryOnly) {
          const fastRendered = await renderFastOrFull(candidate, { ok: true, player });
          if (fastRendered) return fastRendered;
        }
        const alternatives = { players: [], sources: [] };
        const rendered = renderMergedWatch(candidate, { ok: true, player }, alternatives);
        if (rendered) return rendered;
      } catch (error) {
        lastError = error;
        attempted.push((candidate.title || candidate.videoId) + " — " + (candidate.sourceUrl || "بلا رابط"));
      }
    }
    // كل الحلقات الأحدث فشلت عند المصدر الوحيد: رسالة صادقة.
    const newest = candidates[0] || episode;
    const fallbackAlternatives = { players: [], sources: [] };
    const fallbackRendered = renderMergedWatch(newest, { ok: false, error: lastError }, fallbackAlternatives);
    if (fallbackRendered) return fallbackRendered;
    return renderNoPlayerWatch(newest, fallbackAlternatives);
  }
  // مسلسلات يوتيوب القديمة (إن وُجدت في KV) غير مدعومة بعد الآن:
  // التشغيل داخل AniDoa من كتالوج المصادر فقط.
  return htmlResponse(
    renderErrorPage(
      "هذا المسلسل غير مدعوم بعد الآن",
      "هذا المسلسل أُضيف من يوتيوب، وتشغيل يوتيوب أُزيل من AniDoa. أعد إضافته من كتالوج المصادر (WIT للأنمي أو AnimXin للدونغهوا) لمشاهدته داخل الموقع.",
      user
    ),
    410
  );
}

export default {
  async fetch(request, env, ctx) {
    // HEAD must mirror GET (status/headers, no body) — monitors and
    // link checkers got 404 while GET was 200 (audit 2026-12-17).
    if (request.method.toUpperCase() === "HEAD") {
      const res = await this.fetch(new Request(request, { method: "GET" }), env, ctx);
      return new Response(null, { status: res.status, headers: res.headers });
    }
    try {
      const url = new URL(request.url);
      const path = url.pathname;
      const method = request.method.toUpperCase();
      const user = await getSessionUser(env, request).catch(() => null);

      if (path === "/account" && method === "GET") {
        if (!user) return new Response(null, { status: 302, headers: { Location: "/login" } });
        const data = await loadUserData(env, user.username);
        const account = await env.ANIDOA_KV.get("user:" + user.username, "json").catch(() => null);
        const createdAt = account && typeof account === "object" ? account.createdAt || "" : "";
        return htmlResponse(renderAccountPage(user, data, createdAt));
      }

      if ((path === "/login" || path === "/register") && method === "GET") {
        if (user) return new Response(null, { status: 302, headers: { Location: "/" } });
        return htmlResponse(renderAuthPage(path === "/register" ? "register" : "login"));
      }

      if (path === "/api/auth/register" && method === "POST") {
        const parsed = await readJsonBody(request, MAX_JSON_REQUEST_BYTES);
        if (!parsed.ok) return errorResponse(parsed.error, parsed.status);
        const body = parsed.value || {};
        try {
          // أول حساب يستلم نسخة من المكتبة العامة (مكتبة المالك).
          const firstAccount = (await countAccounts(env)) === 0;
          const claim = firstAccount ? dedupeSeriesIndexEntries(await listSeriesIndex(env)) : [];
          const created = await registerUser(env, body.username, body.password, claim);
          await bumpAccountCount(env);
          const token = await createSession(env, created.username);
          return jsonResponse(
            { ok: true, username: created.username, claimedLibrary: claim.length },
            200,
            { "Set-Cookie": sessionCookieHeader(token) }
          );
        } catch (error) {
          return errorResponse((error && error.message) || "تعذر إنشاء الحساب.", 400);
        }
      }

      if (path === "/api/auth/login" && method === "POST") {
        const parsed = await readJsonBody(request, MAX_JSON_REQUEST_BYTES);
        if (!parsed.ok) return errorResponse(parsed.error, parsed.status);
        const body = parsed.value || {};
        const verified = await verifyLogin(env, body.username, body.password);
        if (!verified) return errorResponse("اسم المستخدم أو كلمة المرور غير صحيحة.", 401);
        const token = await createSession(env, verified.username);
        return jsonResponse({ ok: true, username: verified.username }, 200, {
          "Set-Cookie": sessionCookieHeader(token),
        });
      }

      if (path === "/api/auth/logout" && method === "POST") {
        await destroySession(env, request).catch(() => {});
        return jsonResponse({ ok: true }, 200, { "Set-Cookie": clearSessionCookieHeader() });
      }

      if (path === "/api/auth/me" && method === "GET") {
        return jsonResponse({ user: user ? { username: user.username } : null });
      }

      if (path === "/api/user/list" && method === "POST") {
        if (!user) return errorResponse("سجّل دخولك أولاً.", 401);
        const parsed = await readJsonBody(request, MAX_JSON_REQUEST_BYTES);
        if (!parsed.ok) return errorResponse(parsed.error, parsed.status);
        const body = parsed.value || {};
        const listName = body.list === "favorites" ? "favorites" : body.list === "watchLater" ? "watchLater" : "";
        if (!listName) return errorResponse("قائمة غير معروفة.", 400);
        let ref = sanitizeSeriesRef(body.ref);
        const data = await loadUserData(env, user.username);
        if (!ref && body.action === "remove" && body.ref && typeof body.ref === "object") {
          // إزالة مرجع قديم من مصدر اتشال: مطابقة تامة مع المحفوظ
          // فقط، بلا إضافة جديدة وبلا جلب من المصدر القديم.
          const raw = body.ref;
          ref = (data[listName] || []).find((item) => item &&
            item.providerId === raw.providerId &&
            item.url === raw.url) || null;
        }
        if (!ref) return errorResponse("بيانات المسلسل غير صالحة.", 400);
        const result = toggleSeriesRef(data[listName], ref, body.action === "remove" ? "remove" : "add");
        data[listName] = result.list;
        await saveUserData(env, user.username, data);
        return jsonResponse({ ok: true, list: listName, present: result.present });
      }

      if (path === "/api/watch-alternatives" && method === "GET") {
        return await handleWatchAlternatives(env, url, user);
      }

      if (path === "/api/series-meta" && method === "GET") {
        const meta = await fetchSeriesMeta(env, url.searchParams.get("title") || "");
        return jsonResponse({ meta });
      }

      if (path === "/api/health" && method === "GET") {
        let kvStatus = "error";
        try {
          if (env && env.ANIDOA_KV) {
            await env.ANIDOA_KV.get("series:index");
            kvStatus = "ok";
          }
        } catch (e) {
          kvStatus = "error";
        }
        const configuration = {
          providerCatalog: true,
          dailymotionPlayer: true,
          videaSync: !!(env && env.VIDEA_API_KEY),
          gemini: !!(env && env.GEMINI_API_KEY),
          rateLimiter: !!(env && env.ANIDOA_RATE_LIMITER),
        };
        // Gemini/rate-limiter are optional capabilities (translation
        // only): health is ok when KV works, and configuration still
        // reports gemini:false honestly on hosts without the key
        // (e.g. Vercel) instead of failing the whole service 503.
        const ready = kvStatus === "ok";
        return jsonResponse(
          {
            ok: ready,
            service: "anidoa",
            kv: kvStatus,
            configuration,
            model: getActiveModel(env),
            time: new Date().toISOString(),
          },
          ready ? 200 : 503
        );
      }

      if (path === "/robots.txt" && method === "GET") {
        return withSecurityHeaders(
          new Response("User-agent: *\nDisallow: /api/\n", {
            headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "max-age=86400" },
          })
        );
      }

      if (path === "/favicon.svg" && method === "GET") {
        return withSecurityHeaders(
          new Response(logoSVG(64), {
            headers: { "Content-Type": "image/svg+xml", "Cache-Control": "max-age=86400" },
          })
        );
      }

      if (path === "/poster" && method === "GET") {
        return handlePoster(env, url);
      }

      // بوستر بطاقة بلا صورة (2026-12-13): بطاقات WIT في "أحدث
      // الحلقات" ونتائج فهرس بلا بوستر كانت تظهر 🎬 دائماً — يُجلب
      // بوستر صفحة المسلسل (مكاشَج) ويُقدَّم عبر وكيل البوسترات نفسه.
      if (path === "/poster-series" && method === "GET") {
        const providerId = url.searchParams.get("provider") || "";
        const seriesUrl = url.searchParams.get("url") || "";
        const provider = getProvider(providerId);
        let parsedSeries = null;
        try { parsedSeries = new URL(seriesUrl); } catch { parsedSeries = null; }
        if (
          !provider || !parsedSeries || parsedSeries.protocol !== "https:" ||
          !provider.mirrors.some((mirror) => new URL(mirror).hostname === parsedSeries.hostname)
        ) {
          return withSecurityHeaders(new Response("Not found", { status: 404 }));
        }
        try {
          const found = await fetchProviderSeriesCached(env, providerId, seriesUrl);
          if (found && found.thumbnail) {
            const posterUrl = new URL(url.toString());
            posterUrl.pathname = "/poster";
            posterUrl.search = "?u=" + encodeURIComponent(found.thumbnail);
            return handlePoster(env, posterUrl);
          }
        } catch { /* بديل 🎬 في الصفحة */ }
        return withSecurityHeaders(new Response("Not found", { status: 404 }), { "Cache-Control": "no-store" });
      }

      // Batch E (2026-12-08): تشخيص بوسترات من المتصفح — عند استنفاد
      // محاولات البوستر يرسل العميل (3 كحد أقصى للصفحة) مضيف الصورة
      // وحالة HTTP التي رد بها الوكيل، فلا يبقى فشل 0/20 بلا دليل
      // في الفحص التالي. يُخزَّن آخر 50 إدخالاً فقط في KV؛ GET يقرأها
      // للتدقيق (بلا بيانات شخصية: مضيف + حالة + وقت فقط).
      if (path === "/api/poster-diag" && method === "POST") {
        try {
          const body = await request.json().catch(() => null);
          const host = body && typeof body.host === "string" ? body.host.slice(0, 128) : "";
          const status = body && Number.isFinite(Number(body.status)) ? Number(body.status) : 0;
          const sample = body && typeof body.path === "string" ? body.path.slice(0, 256) : "";
          if (host) {
            const key = "poster:diag:v1";
            const prev = (await kvGetJson(env, key)) || {};
            const entries = Array.isArray(prev.entries) ? prev.entries : [];
            const at = (body && body.at) || new Date().toISOString();
            // Batch F (2026-12-09): التجميع بدل الإسقاط — إدخالات
            // مكررة (نفس المضيف+الحالة) كانت تُسقط فلا يفرّق المخزن
            // بين فشل واحد وعشرين فشلاً (منارة 404 واحدة في فحص
            // 02:05 رغم 0/20). الآن يُحسب العدد ويُحفظ أول مسار.
            const existing = entries.find((e) => e && e.host === host && e.status === status);
            if (existing) {
              existing.count = (typeof existing.count === "number" ? existing.count : 1) + 1;
              existing.lastAt = at;
              if (!existing.sample && sample) existing.sample = sample;
            } else {
              entries.push({ host, status, count: 1, at, lastAt: at, sample });
            }
            // Free-tier (2026-12-09): تشخيص فقط — لا يُكتب بعد نفاد الميزانية.
            await kvPutNonEssential(env, key, { entries: entries.slice(-50) });
          }
        } catch { /* تشخيص فقط — لا يفشل الطلب أبداً */ }
        return jsonResponse({ ok: true });
      }

      if (path === "/api/poster-diag" && method === "GET") {
        const stored = (await kvGetJson(env, "poster:diag:v1")) || {};
        return jsonResponse({ entries: Array.isArray(stored.entries) ? stored.entries : [] });
      }

      if (path === "/wit-bridge.user.js" && method === "GET") {
        return withSecurityHeaders(new Response(WIT_BRIDGE_USERSCRIPT, {
          status: 200,
          headers: { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-store" },
        }));
      }

      if (path === "/api/wit/servers" && method === "GET") {
        // سيرفرات حلقة WIT الأصلي من الخادم (2026-12-17): صفحة
        // الحلقة بلا iframes، السيرفرات بوابة توكن. كاش 6 ساعات
        // وكتابة عند التغيّر فقط عبر الحارس.
        const slug = String(url.searchParams.get("slug") || "").slice(0, 200);
        const ep = Number(url.searchParams.get("ep") || 0);
        const cacheKey = "wit:servers:v1:" + slug + ":" + ep;
        const cached = await kvGetJson(env, cacheKey).catch(() => null);
        if (cached && Array.isArray(cached.players) && cached.players.length &&
            Date.now() - Date.parse(cached.at || 0) < 6 * 3600 * 1000) {
          return jsonResponse({ ok: true, players: cached.players, cached: true });
        }
        const result = await fetchWitEpisodeServers(slug, ep);
        if (result.ok && result.players.length) {
          const record = { at: new Date().toISOString(), players: result.players };
          if (JSON.stringify((cached && cached.players) || []) !== JSON.stringify(result.players)) {
            await kvPutNonEssential(env, cacheKey, record).catch(() => {});
          }
        }
        return jsonResponse({ ok: result.ok, players: result.players, error: result.error, status: result.status });
      }

      if (path === "/api/wit/ingest" && method === "POST") {
        const body = await request.json().catch(() => null);
        if (!body || typeof body !== "object") return errorResponse("بيانات غير صالحة.", 400);
        const result = await ingestWitCatalog(env, body);
        if (result.ok && Array.isArray(result.latestEpisodes) && result.latestEpisodes.length) {
          const prev = await kvGetJson(env, "catalog:latest:" + ANIME_PROVIDER_ID);
          const record = {
            providerId: ANIME_PROVIDER_ID, providerName: "WIT",
            checkedAt: new Date().toISOString(), source: "https://witanime.site",
            episodes: result.latestEpisodes, error: null, clientOnly: true,
          };
          if (latestChanged(prev, record)) {
            await kvPutNonEssential(env, "catalog:latest:" + ANIME_PROVIDER_ID, record).catch(() => {});
          }
        }
        const { latestEpisodes, ...publicResult } = result;
        return jsonResponse(publicResult);
      }

      if (path === "/api/catalog/latest" && method === "GET") {
        const providers = [...ACTIVE_PROVIDER_IDS];
        let results = await Promise.all(providers.map((id) => kvGetJson(env, "catalog:latest:" + id)));
        let syncState = await getSyncState(env);
        // إن قَدُمت المزامنة عن 70 دقيقة نجلب الأحدث حياً من
        // المصدرين الوحيدين (WIT/AnimXin) ونعرضه فوراً،
        // والكتابة في KV محاولة عند التغيّر فقط عبر الحارس — فشلها
        // (حد اليوم) لا يحجب الحلقات الجديدة عن الرئيسية.
        const syncAgeMs = syncState && syncState.ranAt ? Date.now() - Date.parse(syncState.ranAt) : Infinity;
        if (!(syncAgeMs >= 0 && syncAgeMs < 70 * 60 * 1000)) {
          try {
            const live = await Promise.race([
              fetchAllProviderLatest(),
              new Promise((resolve) => setTimeout(() => resolve(null), 12000)),
            ]);
            if (Array.isArray(live) && live.some((r) => r && (r.episodes || []).length)) {
              const byId = new Map(results.filter(Boolean).map((r) => [r.providerId, r]));
              for (const record of live) {
                if (!record || !isActiveProviderId(record.providerId) || !(record.episodes || []).length) continue;
                await recordCatalogLatest(env, record.providerId, record.episodes).catch(() => []);
                if (latestChanged(byId.get(record.providerId), record)) {
                  kvPutNonEssential(env, "catalog:latest:" + record.providerId, record).catch(() => {});
                }
                byId.set(record.providerId, record);
              }
              results = providers.map((id) => byId.get(id) || null);
              syncState = { ...(syncState || {}), ranAt: new Date().toISOString(), live: true,
                catalog: live.map((r) => ({ providerId: r.providerId, episodes: (r.episodes || []).length, error: r.error || null })) };
            }
          } catch { /* الكاش القديم أفضل من لا شيء */ }
        }
        // سجلات مخزّنة قبل ترقيم الحلقات (2026-12-13) تفتقد
        // episodeNumber ولا تُعاد كتابتها ما دام المحتوى ثابتاً —
        // يُشتق الرقم وقت القراءة حتى تظهر شارة "الحلقة N" دائماً.
        for (const record of results) {
          if (!record || !Array.isArray(record.episodes)) continue;
          if (record.providerId === ANIME_PROVIDER_ID) record.source = "https://witanime.site";
          record.episodes = record.episodes.map((episode) => {
            let out = record.providerId === ANIME_PROVIDER_ID
              ? { ...episode, url: normalizeWitOriginalUrl(episode.url || ""), seriesUrl: episode.seriesUrl ? normalizeWitOriginalUrl(episode.seriesUrl) : episode.seriesUrl, thumbnail: /^(?:https:\/\/(?:images\.)?witanime\.site\/|https:\/\/anidoa\.)/i.test(String(episode.thumbnail || "")) || !String(episode.thumbnail || "").includes("witanime") ? episode.thumbnail : "" }
              : episode;
            if (typeof out.episodeNumber !== "number") {
              out = { ...out, episodeNumber: parseEpisodeNumber(out.title, out.url) };
            }
            if (!out.seriesUrl) {
              const derived = deriveSeriesUrlFromEpisode(record.providerId, out.url);
              if (derived) out = { ...out, seriesUrl: derived };
            }
            return out;
          });
        }
        const cleanSync = syncState ? { ...syncState,
          health: syncState.health && Array.isArray(syncState.health.providers)
            ? { ...syncState.health, providers: syncState.health.providers.filter((p) => isActiveProviderId(p.id)) } : syncState.health,
          index: Array.isArray(syncState.index)
            ? syncState.index.filter((p) => isActiveProviderId(p.providerId)).map((p) => p.providerId === ANIME_PROVIDER_ID ? { ...p, error: null } : p) : syncState.index,
        } : syncState;
        return jsonResponse({ providers: results.filter(Boolean), sync: cleanSync });
      }

      if (path === "/api/catalog/refresh-latest" && method === "POST") {
        const summary = await runCatalogSync(env);
        return jsonResponse({ ok: true, summary });
      }

      if (path === "/api/catalog/index-step" && method === "POST") {
        const only = url.searchParams.get("provider") || "";
        const targets = only ? (isActiveProviderId(only) ? [only] : []) : [...ACTIVE_PROVIDER_IDS];
        const steps = [];
        for (const providerId of targets) {
          try {
            steps.push(await stepCatalogIndex(env, providerId));
          } catch (error) {
            steps.push({ providerId, error: error && error.message ? error.message : "فشل خطوة الفهرس" });
          }
        }
        return jsonResponse({ ok: true, steps });
      }

      if (path === "/api/catalog/index-status" && method === "GET") {
        const providers = [...ACTIVE_PROVIDER_IDS];
        const metas = {};
        for (const providerId of providers) {
          metas[providerId] = (await kvGetJson(env, INDEX_META_KEY(providerId))) || null;
        }
        const donghua = await kvGetJson(env, DONGHUA_TITLES_KEY);
        return jsonResponse({ metas, donghuaTitles: (donghua && donghua.count) || 0 });
      }

      if (path === "/api/relations" && method === "GET") {
        const playlistId = url.searchParams.get("playlist") || "";
        const title = url.searchParams.get("title") || "";
        // صفحات المسلسلات غير المضافة بعد تجلب علاقاتها بالعنوان مباشرة،
        // مع تلميح لصفحة المصدر كاحتياطي أخير للملخص والعلاقات.
        if (title.trim().length >= 2) {
          const hintProvider = url.searchParams.get("provider") || "";
          const safeHintProvider = isActiveProviderId(hintProvider) ? hintProvider : "";
          const relations = await enrichRelationsLinks(env, await fetchSeriesRelations(title.trim().slice(0, 200), fetch, {
            providerId: safeHintProvider,
            sourceUrl: safeHintProvider ? (url.searchParams.get("url") || "") : "",
          }), safeHintProvider);
          // قسم التوصيات لا يبقى فارغاً أبداً: يُملأ من المصدر نفسه
          // عند غياب توصيات/أعمال مرتبطة (Batch 2).
          return jsonResponse(relations);
        }
        if (!isValidPlaylistId(playlistId)) {
          return errorResponse("معرّف المسلسل غير صالح.", 400, { code: "INVALID_INPUT" });
        }
        const relations = await getSeriesRelations(env, playlistId);
        return jsonResponse(relations);
      }

      if (path === "/api/catalog/browse" && method === "GET") {
        const provider = url.searchParams.get("provider") || "";
        const force = url.searchParams.get("refresh") === "1";
        if (!getProvider(provider)) {
          return errorResponse("مصدر التصفح غير معروف.", 400);
        }
        try {
          const data = await getBrowseData(env, provider, force);
          return jsonResponse(data);
        } catch (error) {
          return errorResponse((error && error.message) || "تعذر جلب قائمة المصدر.", 502);
        }
      }

      if (path === "/api/catalog/popular" && method === "GET") {
        const provider = url.searchParams.get("provider") || "";
        const force = url.searchParams.get("refresh") === "1";
        if (!getProvider(provider)) {
          return errorResponse("مصدر الرواج غير معروف.", 400);
        }
        try {
          const data = await getPopularData(env, provider, force);
          return jsonResponse(data);
        } catch (error) {
          return errorResponse((error && error.message) || "تعذر جلب قائمة الرواج.", 502);
        }
      }

      if (path === "/api/catalog/import" && method === "POST") {
        return await handleImportProviderSeries(request, env, user);
      }

      if (path === "/api/catalog/series" && method === "GET") {
        const provider = url.searchParams.get("provider") || "";
        const sourceUrl = url.searchParams.get("url") || "";
        try {
          if (isRemovedAnimeProviderId(provider)) {
            const equivalent = await findWitEquivalent(env, { url: sourceUrl });
            if (!equivalent) return errorResponse("المصدر القديم اتشال ومفيش نسخة مؤكدة على WIT.", 410);
            return jsonResponse(await fetchProviderSeriesCached(env, ANIME_PROVIDER_ID, equivalent.url));
          }
          if (!isActiveProviderId(provider)) return errorResponse("مصدر غير معروف.", 400);
          const series = await fetchProviderSeriesCached(env, provider, sourceUrl);
          return jsonResponse(series);
        } catch (error) {
          return errorResponse(error && error.message ? error.message : "تعذر جلب حلقات المسلسل.", 400);
        }
      }

      if (path === "/api/catalog/search" && method === "GET") {
        const provider = url.searchParams.get("provider") || "";
        const query = url.searchParams.get("q") || "";
        try {
          // بحث المكتبات: الأنمي WIT فقط، والدونغهوا AnimXin فقط.
          const scopedProviders =
            provider === "anime" ? [ANIME_PROVIDER_ID]
            : provider === "donghua" ? [DONGHUA_PROVIDER_ID]
            : provider === "all" ? [...ACTIVE_PROVIDER_IDS]
            : null;
          if (scopedProviders) {
            // provider=all يعني WIT + AnimXin فقط، مع إزالة التكرار.
            const batches = await Promise.all(
              scopedProviders.map(async (providerId) => {
                try {
                  return await searchWithIndex(env, providerId, query);
                } catch (error) {
                  return { providerId, providerName: providerId, query, results: [], error: error && error.message ? error.message : "تعذر البحث" };
                }
              })
            );
            const allItems = batches.flatMap((batch) => batch.results || []);
            const merged = dedupeCatalogItems(allItems);
            // العنوان التام يجب أن يبقى بعد دمج النتائج الحية والقاعدة.
            const restored = ensureExactTitleSeries(allItems, merged, query);
            // Batch G (2026-12-09): شبكة أمان أخيرة — إن غاب العنوان
            // التام حتى بعد الاستعادة (بحث حي جزئي + تعبئة فهرس
            // أخطأت) يُفحص الفهرس مباشرةً ويُلحق المسلسل.
            const withIndex = await ensureExactTitleFromIndex(
              (providerId) => loadCatalogIndex(env, providerId),
              scopedProviders,
              query,
              restored
            );
            // مواسم العمل نفسه بطاقة واحدة مع منتقي مواسم (Batch 2).
            return jsonResponse({ providerId: provider, providerName: provider === "anime" ? "WIT" : provider === "donghua" ? "AnimXin" : "WIT + AnimXin", query, results: groupSeasonEntries(withIndex) });
          }
          const result = await searchWithIndex(env, provider, query);
          // Batch E: نفس دمج الأسماء في مسار provider=all — إدخال
          // الفهرس ذو العنوان التام قد يطابق عنواناً حياً برابط
          // مختلف، فيُبقي صفاً واحداً لا صفين.
          // Batch F: ويُستعاد المسلسل التام إن أسقطه الدمج (كما في
          // مسار all تماماً).
          const singleItems = result.results || [];
          // Batch G (2026-12-09): شبكة أمان الفهرس كما في مسار all.
          const singleRestored = ensureExactTitleSeries(singleItems, dedupeCatalogItems(singleItems), query);
          const singleWithIndex = await ensureExactTitleFromIndex(
            (providerId) => loadCatalogIndex(env, providerId),
            isActiveProviderId(provider) ? [provider] : [],
            query,
            singleRestored
          );
          return jsonResponse({ ...result, results: groupSeasonEntries(singleWithIndex) });
        } catch (error) {
          return errorResponse(error && error.message ? error.message : "تعذر البحث في المصدر.", 400);
        }
      }

      if (path === "/api/providers" && method === "GET") {
        const health = await kvGetJson(env, "providers:health");
        return jsonResponse({ providers: publicProviderRegistry(health), checkedAt: health && health.checkedAt || null });
      }

      if (path === "/api/series" && method === "GET") {
        if (user) {
          const data = await loadUserData(env, user.username);
          return jsonResponse({ series: dedupeSeriesIndexEntries(data.library) });
        }
        const seriesList = await listSeriesIndex(env);
        return jsonResponse({ series: dedupeSeriesIndexEntries(seriesList) });
      }

      if (path === "/api/series" && method === "DELETE") {
        return await handleDeleteSeries(request, env, url, user);
      }

      if (path === "/api/subtitles" && method === "GET") {
        return await handleGetSubtitles(request, env, url);
      }

      if (path === "/api/translate-manual" && method === "POST") {
        return await handleTranslateManual(request, env);
      }

      if (path === "/" && method === "GET") {
        return await handleHome(env, user);
      }

      if ((path === "/library/donghua" || path === "/library/anime") && method === "GET") {
        const page = Number.parseInt(url.searchParams.get("page") || "1", 10);
        return await handleLibrary(path === "/library/donghua" ? "donghua" : "anime", env, page, user, {
          genre: url.searchParams.getAll("genre").flatMap((g) => g.split(",")).map((g) => g.trim()).filter(Boolean).slice(0, 4),
          source: url.searchParams.get("source") || "",
          order: url.searchParams.get("order") || "",
        });
      }

      if (path === "/series" && method === "GET") {
        return await handleSeries(env, url, user);
      }

      if ((path === "/watch" || path.startsWith("/watch/")) && method === "GET") {
        return await handleWatch(env, url, user, ctx);
      }

      if (path.startsWith("/api/")) {
        return errorResponse("المسار غير موجود.", 404);
      }

      return htmlResponse(renderErrorPage("الصفحة غير موجودة", "الرابط الذي فتحته غير صحيح.", user), 404);
    } catch (e) {
      console.error("[AniDoa] Unhandled error:", e && e.stack ? e.stack : e);
      if (request.url.includes("/api/")) {
        return errorResponse("حدث خطأ غير متوقع في السيرفر.", 500);
      }
      return htmlResponse(renderErrorPage("حدث خطأ غير متوقع", "حاول تحديث الصفحة."), 500);
    }
  },
  async scheduled(controller, env, ctx) {
    const task = runCatalogSync(env).catch((error) => {
      console.error("[AniDoa] Scheduled provider refresh failed:", error && error.message);
    });
    if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(task);
    else await task;
  },
};
