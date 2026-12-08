/**
 * Yandex Disk resolver — NOT a catalog provider.
 *
 * لا يوجد مصدر حي لروابط Yandex ("Yandex server" يظهر فقط في منشورات
 * فانسب 2016–2019، والتطبيق غير معرّف) — فلا تُخترع روابط. هذا الملف
 * موجود حتى إذا حملت صفحة حلقة من مصدرٍ ما رابط Yandex Disk عاماً،
 * يستطيع AniDoa تشغيله مباشرة داخل الموقع عبر رابط مباشر قابل للبحث
 * (seekable) ومفتوح CORS، بعد تحقّق ناجح فقط.
 *
 * الحقائق المثبتة (2026-12-08): واجهة Yandex Disk العامة بلا مصادقة،
 * وتعيد رابط تحميل مباشراً؛ فُحص حي برابط عام حقيقي (ملف 883MB،
 * Range 206 يعمل). Yandex مضيف ملفات لا بروكسي — لا يساعد مع WIT.
 */
const YANDEX_API_BASE = "https://cloud-api.yandex.net/v1/disk/public/resources/download";
const YANDEX_CACHE_TTL_MS = 10 * 60 * 1000; // 10 دقائق كحد أقصى

// روابط Yandex Disk العامة: yadi.sk/d/<id> وdisk.yandex.com/d/<id>
// وdisk.yandex.ru/d/<id> وyandex.ru/disk/public/<...>.
const YANDEX_PUBLIC_LINK_PATTERN =
  /https?:\/\/(?:yadi\.sk\/d\/[A-Za-z0-9_-]+|disk\.yandex\.(?:com|ru)\/d\/[A-Za-z0-9_-]+|yandex\.ru\/disk\/public\/[^\s"'<>]+)/gi;

/** يستخرج روابط Yandex Disk العامة من HTML صفحة الحلقة (بلا تكرار). */
export function extractYandexPublicLinks(html) {
  if (typeof html !== "string" || !html) return [];
  const found = [];
  const seen = new Set();
  for (const match of html.matchAll(YANDEX_PUBLIC_LINK_PATTERN)) {
    const url = match[0].replace(/[.,;!?]+$/, "");
    if (!seen.has(url)) {
      seen.add(url);
      found.push(url);
    }
  }
  return found;
}

/** مفتاح تخزين KV لرابط عام — الرابط نفسه مشفّراً، بلا تجزئة. */
export function yandexCacheKey(publicUrl) {
  return "yandex:" + encodeURIComponent(publicUrl);
}

/** معرّف قصير مستقر للاعب من الرابط العام (تجزئة djb2 سداسية). */
export function yandexVideoId(publicUrl) {
  let hash = 5381;
  for (let i = 0; i < publicUrl.length; i++) {
    hash = ((hash << 5) + hash + publicUrl.charCodeAt(i)) >>> 0;
  }
  return "yd" + hash.toString(16).padStart(8, "0");
}

/**
 * يحلّ رابط Yandex Disk العام إلى رابط تحميل مباشر عبر الواجهة العامة
 * (بلا مصادقة). يعيد { href } أو null عند أي فشل — لا يرمي أبداً.
 */
export async function resolveYandexDisk(publicUrl, fetchImpl = fetch) {
  try {
    const apiUrl = YANDEX_API_BASE + "?public_key=" + encodeURIComponent(publicUrl);
    const response = await fetchImpl(apiUrl, { method: "GET" });
    if (!response || !response.ok) return null;
    const data = await response.json();
    if (!data || typeof data.href !== "string" || !data.href.startsWith("http")) return null;
    return { href: data.href };
  } catch {
    return null;
  }
}

/**
 * يفحص رابط التحميل المباشر: طلب Range لأول كيلوبايت — ناجح على 200/206
 * فقط. عند 405/501 يُعاد الفحص بـ HEAD. أي نتيجة أخرى تعني لا مشغل.
 * لا يُقرأ جسم الرد أبداً (يُلغى فور ورود الترويسات).
 */
export async function probeYandexHref(href, fetchImpl = fetch) {
  try {
    const response = await fetchImpl(href, {
      method: "GET",
      headers: { Range: "bytes=0-1023" },
    });
    if (response && (response.status === 200 || response.status === 206)) {
      if (response.body && typeof response.body.cancel === "function") {
        try { await response.body.cancel(); } catch { /* يُتجاهل */ }
      }
      return true;
    }
    if (response && (response.status === 405 || response.status === 501)) {
      const head = await fetchImpl(href, { method: "HEAD" });
      return !!head && (head.status === 200 || head.status === 206);
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * يحلّ رابطاً عاماً إلى مشغل Yandex جاهز للعرض، أو null.
 * يُعرض المشغل فقط عند نجاح الفحص. التخزين المؤقت (KV، 10 دقائق)
 * اختياري: كائن { get(key), put(key, value) }؛ بلا تخزين يُحلّ كل مرة.
 */
export async function resolveYandexPlayer(publicUrl, fetchImpl = fetch, cache = null) {
  const key = yandexCacheKey(publicUrl);
  if (cache && typeof cache.get === "function") {
    try {
      const cached = await cache.get(key);
      if (cached && typeof cached.href === "string" && typeof cached.cachedAt === "number" &&
          Date.now() - cached.cachedAt <= YANDEX_CACHE_TTL_MS) {
        return {
          playerType: "yandex",
          yandexVideoId: yandexVideoId(publicUrl),
          embedUrl: cached.href,
          label: "Yandex Disk",
          verified: true,
        };
      }
    } catch {
      // فشل التخزين لا يمنع الحلّ المباشر.
    }
  }
  const resolved = await resolveYandexDisk(publicUrl, fetchImpl);
  if (!resolved) return null;
  const ok = await probeYandexHref(resolved.href, fetchImpl);
  if (!ok) return null;
  const player = {
    playerType: "yandex",
    yandexVideoId: yandexVideoId(publicUrl),
    embedUrl: resolved.href,
    label: "Yandex Disk",
    verified: true,
  };
  if (cache && typeof cache.put === "function") {
    try {
      await cache.put(key, { href: resolved.href, cachedAt: Date.now() });
    } catch {
      // فشل التخزين لا يمنع التشغيل.
    }
  }
  return player;
}
