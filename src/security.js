/**
 * AniDoa — security.js
 * أدوات أمان نقية (Pure Helpers) قابلة للاختبار بدون Cloudflare Workers.
 *
 * تشمل: ترويسات الأمان، التحقق من صيغ المعرّفات،
 * مقارنة مقاومة للتوقيت، استخراج IP العميل، وأدوات حدود الطلبات (Rate Limit).
 */

const CSP_DIRECTIVES = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://geo.dailymotion.com https://videa.hu",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  // img-src: بوسترات WIT وAnimXin والمراجع الرسمية فقط، إضافة
  // إلى blob: لمسار إنقاذ البوستر وJetpack Photon عند ظهوره.
  "img-src 'self' data: blob: https://s4.anilist.co https://cdn.myanimelist.net https://*.dmcdn.net https://*.wp.com https://animxin.asia https://animexin.dev https://witanime.site https://images.witanime.site https://media.kitsu.app",
  // frame-src يغطي مضيفات مشغّلات WIT وAnimXin الفعلية فقط:
  // Dailymotion وVidea وOk.ru وRumble وOdysee ومضيفات embed
  // المعروفة. Share4Max وMp4upload محظوران ولا يظهران هنا.
  // youtube-nocookie للتريلر فقط بطلب صريح من المالك 2026-12-13 —
  // ليس مصدر حلقات ولا مشغل حلقات.
  "frame-src https://geo.dailymotion.com https://*.dailymotion.com https://videa.hu https://ok.ru https://*.ok.ru https://rumble.com https://*.rumble.com https://odysee.com https://*.odysee.com https://www.youtube-nocookie.com https://megamax.me https://uqload.vc https://uqload.io https://vkvideo.ru https://voe.sx https://doodstream.com https://dood.la https://mixdrop.co https://mixdrop.ag https://lulustream.com https://streamtape.com https://filemoon.sx https://vidhide.com https://mega.nz https://uqload.is https://dood.to https://playmogo.com https://sendvid.com https://vidmoly.net https://rubyvidhub.com https://vik1ngfile.site https://witanime.site https://streamruby.com",
  // media-src يغطي روابط التحميل المباشر من Yandex Disk (مشغل <video>
  // الأصلي) — default-src 'self' وحده كان سيحجبها.
  "media-src 'self' https://*.yandex.net https://*.yandex.com https://yadi.sk",
  "connect-src 'self' https://*.dailymotion.com https://*.dmcdn.net https://videa.hu https://witanime.site https://graphql.anilist.co",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

/**
 * ترويسات الأمان المطبقة على كل رد من الـ Worker.
 */
/**
 * مضيفات صور البوسترات المسموح لوكيل البوسترات (/poster) بجلبها:
 * نفس مضيفي img-src في CSP أعلاه — أي مضيف يُضاف هنا يجب أن يُضاف
 * إلى CSP أيضاً. يُستخدم كقائمة واحدة في index.js (الفحص) و ui.js
 * (بناء الرابط) فلا تنشأ قائمتان منفصلتان تتباعدان مع الوقت.
 */
export const POSTER_PROXY_HOSTS = [
  "animxin.asia",
  "animexin.dev",
  "witanime.site",
  "images.witanime.site",
  "i0.wp.com",
  "i1.wp.com",
  "i2.wp.com",
  "media.kitsu.app",
  "s4.anilist.co",
  "cdn.myanimelist.net",
];

/**
 * هل هذا المضيف مسموح كصورة بوستر (مطابق تماماً، أو نطاق فرعي من
 * dmcdn.net / wp.com)؟ يُستخدم في وكيل البوسترات وفي بناء
 * روابطه — لا يُجلب أي مضيف خارج هذه القائمة أبداً (لا SSRF).
 */
export function isPosterHost(hostname) {
  const host = String(hostname || "").toLowerCase();
  if (!host) return false;
  if (POSTER_PROXY_HOSTS.includes(host)) return true;
  return host.endsWith(".dmcdn.net") || host.endsWith(".wp.com");
}

export function securityHeaders() {
  return {
    "Content-Security-Policy": CSP_DIRECTIVES,
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  };
}

/**
 * إرجاع نسخة جديدة من Response مع دمج ترويسات الأمان.
 * ترويسات الرد الأصلية (مثل Content-Type) تُحفظ، و `extra` تتجاوز الكل عند التعارض.
 */
export function withSecurityHeaders(response, extra) {
  const headers = new Headers(securityHeaders());
  if (response && response.headers) {
    response.headers.forEach((value, key) => {
      headers.set(key, value);
    });
  }
  if (extra) {
    for (const key of Object.keys(extra)) {
      headers.set(key, extra[key]);
    }
  }
  return new Response(response ? response.body : null, {
    status: response ? response.status : 200,
    statusText: response ? response.statusText : "",
    headers,
  });
}

/**
 * معرّف حلقة مصدر صالح: DM_ + 24 خانة سداسية عشرية (معرّف داخلي مستقر
 * يُشتق من رابط الحلقة في المصدر). لا توجد أي معرّفات يوتيوب بعد الآن.
 */
export function isValidVideoId(id) {
  return typeof id === "string" && /^DM_[A-Fa-f0-9]{24}$/.test(id);
}

/**
 * معرّف مسلسل صالح: SRC_ + 24 خانة سداسية عشرية (معرّف داخلي مستقر
 * يُشتق من المصدر ورابط صفحة المسلسل). لا توجد أي قوائم يوتيوب بعد الآن.
 */
export function isValidPlaylistId(id) {
  return typeof id === "string" && /^SRC_[A-Fa-f0-9]{24}$/.test(id);
}

/**
 * مقارنة سلاسل مقاومة لتسريب التوقيت (Constant-Time).
 * تمر على أقصى طول للسلسلتين دائماً حتى عند اختلاف الطولين، حتى لا يكشف
 * زمن المقارنة عن طول كلمة السر الصحيحة.
 */
export function timingSafeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const maxLen = Math.max(a.length, b.length);
  let diff = a.length === b.length ? 0 : 1;
  for (let i = 0; i < maxLen; i++) {
    const ac = i < a.length ? a.charCodeAt(i) : 0;
    const bc = i < b.length ? b.charCodeAt(i) : 0;
    diff |= ac ^ bc;
  }
  return diff === 0;
}

/**
 * استخراج IP العميل الحقيقي خلف Cloudflare:
 * CF-Connecting-IP أولاً، ثم أول إدخال في X-Forwarded-For، ثم "unknown".
 */
export function getClientIp(request) {
  if (!request || !request.headers || typeof request.headers.get !== "function") {
    return "unknown";
  }
  const cfIp = request.headers.get("CF-Connecting-IP");
  if (cfIp && cfIp.trim()) return cfIp.trim();
  const forwarded = request.headers.get("X-Forwarded-For");
  if (forwarded && forwarded.trim()) {
    const first = forwarded.split(",")[0].trim();
    if (first) return first;
  }
  return "unknown";
}

/**
 * سلة الساعة الحالية بصيغة UTC: "YYYY-MM-DDTHH" (مثال: "2026-11-23T01").
 */
export function hourBucket(date) {
  const d = date instanceof Date ? date : new Date(date === undefined ? Date.now() : date);
  return d.toISOString().slice(0, 13);
}

/**
 * سلة اليوم الحالي بصيغة UTC: "YYYY-MM-DD" (مثال: "2026-11-23").
 */
export function dayBucket(date) {
  const d = date instanceof Date ? date : new Date(date === undefined ? Date.now() : date);
  return d.toISOString().slice(0, 10);
}

/**
 * بناء مفتاح عدّاد حدود الطلبات في KV: "prefix:id:bucket".
 */
export function rateLimitKey(prefix, id, bucket) {
  return prefix + ":" + id + ":" + bucket;
}
