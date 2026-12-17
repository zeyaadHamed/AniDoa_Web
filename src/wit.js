/**
 * AniDoa — wit.js
 * جلب سيرفرات حلقة WIT الأصلي (witanime.site) من الخادم.
 *
 * بنية WIT الحالية (Laravel، لا WordPress): صفحة الحلقة لا تحتوي
 * iframe سيرفرات أصلاً؛ فيها csrf-token وsourcesUrl، والسيرفرات
 * توكنات تُفتح عبر POST /watch/stream-source/<token> ثم GET
 * /watch/stream-gate/<token> الذي يحوّل إلى رابط التضمين.
 * لذلك فشل الجلب القديم من المتصفح مرتين: CORS يمنع القراءة،
 * وحتى لو مرّت القراءة لا توجد iframes في HTML.
 *
 * هنا نحاول من الخادم (Vercel/Node أو Worker) بنفس خطوات متصفح
 * عادي. إن حجب WIT عنوان مركز البيانات (403 تحدي Cloudflare)
 * نرجع خطأ صريحاً، وواجهة المشاهدة تعرض صفحة الحلقة الأصلية
 * مضمّنة داخل AniDoa (iframe) فيعمل اختيار السيرفر داخلها.
 * لا مرآة ولا مصدر أنمي آخر إطلاقاً.
 */

const WIT_ORIGIN = "https://witanime.site";
const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

// مضيفات تضمين مسموحة (نفس قائمة المشاهدة) — المحظور لا يظهر أبداً.
export const WIT_EMBED_HOST_RE =
  /^(geo\.dailymotion\.com|[^.]+\.dailymotion\.com|videa\.hu|ok\.ru|[^.]+\.ok\.ru|rumble\.com|[^.]+\.rumble\.com|odysee\.com|[^.]+\.odysee\.com|uqload\.(vc|io|is)|vkvideo\.ru|voe\.sx|doodstream\.com|dood\.(la|to)|mixdrop\.(co|ag)|lulustream\.com|streamtape\.com|filemoon\.sx|vidhide\.com|playmogo\.com|sendvid\.com|vidmoly\.net|rubyvidhub\.com|streamruby\.com|vik1ngfile\.site)$/i;
const BANNED_HOST_RE = /share4max|mp4upload|megamax|mega\.nz|mega\.co\.nz/i;

export function isAllowedWitEmbed(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== "https:") return false;
    const host = u.hostname.toLowerCase();
    if (BANNED_HOST_RE.test(host)) return false;
    return WIT_EMBED_HOST_RE.test(host);
  } catch {
    return false;
  }
}

export function parseWitCsrf(html) {
  const text = String(html || "");
  const m =
    text.match(/name=['"]csrf-token['"]\s+content=['"]([^'"]+)['"]/i) ||
    text.match(/content=['"]([^'"]+)['"]\s+name=['"]csrf-token['"]/i) ||
    text.match(/data-csrf=['"]([^'"]+)['"]/i);
  return m ? m[1] : "";
}

export function parseWitSourcesUrl(html, watchUrl) {
  const m = String(html || "").match(/sourcesUrl\s*:\s*['"]([^'"]+)['"]/);
  const raw = m ? m[1].replace(/\\\//g, "/").trim() : "";
  try {
    const u = raw ? new URL(raw, WIT_ORIGIN) : new URL(String(watchUrl).replace(/\/?$/, "") + "/sources");
    if (u.protocol !== "https:" || u.hostname !== "witanime.site") return "";
    return u.toString();
  } catch {
    return "";
  }
}

/** سيرفرات البث فقط (لا تحميلات) من رد /sources. */
export function parseWitServerTokens(json) {
  const out = [];
  const seen = new Set();
  const groups = [];
  if (json && typeof json === "object") {
    if (json.players) groups.push(json.players);
    if (json.versions && typeof json.versions === "object") {
      for (const key of Object.keys(json.versions)) {
        const v = json.versions[key];
        if (v && v.players) groups.push(v.players);
      }
    }
  }
  for (const players of groups) {
    if (!players || typeof players !== "object") continue;
    for (const quality of Object.keys(players)) {
      const arr = Array.isArray(players[quality]) ? players[quality] : [];
      for (const item of arr) {
        if (!item || typeof item !== "object") continue;
        const token = String(item.token || "").trim();
        if (!token || seen.has(token)) continue;
        seen.add(token);
        out.push({
          quality: String(quality || ""),
          label: String(item.label || item.name || "WIT").slice(0, 80),
          token,
        });
      }
    }
  }
  return out;
}

function cookieHeaderFrom(jar) {
  return [...jar.entries()].map(([k, v]) => k + "=" + v).join("; ");
}
function absorbCookies(jar, response) {
  try {
    const list =
      response.headers && typeof response.headers.getSetCookie === "function"
        ? response.headers.getSetCookie()
        : [response.headers && response.headers.get("set-cookie")].filter(Boolean);
    for (const line of list) {
      const first = String(line).split(";")[0];
      const eq = first.indexOf("=");
      if (eq > 0) jar.set(first.slice(0, eq).trim(), first.slice(eq + 1).trim());
    }
  } catch { /* كوكيز اختيارية */ }
}

async function witFetch(jar, url, options, fetchImpl) {
  const headers = {
    "User-Agent": BROWSER_UA,
    "Accept-Language": "ar,en-US;q=0.9,en;q=0.8",
    ...(options.headers || {}),
  };
  const cookie = cookieHeaderFrom(jar);
  if (cookie) headers.Cookie = cookie;
  const response = await fetchImpl(url, { ...options, headers, redirect: options.redirect || "follow" });
  absorbCookies(jar, response);
  return response;
}

/**
 * محاولة خادمية كاملة: صفحة الحلقة ← sources ← فتح بوابة كل
 * سيرفر بث (حتى 6) ← رابط تضمين مسموح.
 * ترجع { ok, players:[{label,quality,embedUrl}], status, error }
 */
export async function fetchWitEpisodeServers(slug, episodeNumber, fetchImpl) {
  const doFetch = fetchImpl || fetch;
  const cleanSlug = String(slug || "").toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
  const ep = Number(episodeNumber);
  if (!cleanSlug || !Number.isInteger(ep) || ep < 1 || ep > 5000) {
    return { ok: false, players: [], status: 400, error: "bad_episode" };
  }
  const watchUrl = WIT_ORIGIN + "/watch/" + encodeURIComponent(cleanSlug) + "/" + ep;
  const jar = new Map();
  try {
    const pageRes = await witFetch(jar, watchUrl, {
      method: "GET",
      headers: {
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
        Referer: WIT_ORIGIN + "/",
        "Upgrade-Insecure-Requests": "1",
      },
    }, doFetch);
    const html = await pageRes.text();
    if (!pageRes.ok) {
      return { ok: false, players: [], status: pageRes.status, error: "wit_page_" + pageRes.status, watchUrl };
    }
    const csrf = parseWitCsrf(html);
    if (!csrf) return { ok: false, players: [], status: 502, error: "wit_no_csrf", watchUrl };
    const sourcesUrl = parseWitSourcesUrl(html, watchUrl);
    if (!sourcesUrl) return { ok: false, players: [], status: 502, error: "wit_no_sources_url", watchUrl };

    const postHeaders = {
      Accept: "application/json",
      "X-CSRF-TOKEN": csrf,
      Origin: WIT_ORIGIN,
      Referer: watchUrl,
      "X-Requested-With": "XMLHttpRequest",
    };
    const sourcesRes = await witFetch(jar, sourcesUrl, { method: "POST", headers: postHeaders }, doFetch);
    if (!sourcesRes.ok) {
      return { ok: false, players: [], status: sourcesRes.status, error: "wit_sources_" + sourcesRes.status, watchUrl };
    }
    const sourcesJson = await sourcesRes.json().catch(() => null);
    const servers = parseWitServerTokens(sourcesJson).slice(0, 6);
    if (!servers.length) return { ok: false, players: [], status: 502, error: "wit_no_servers", watchUrl };

    const players = [];
    for (const server of servers) {
      try {
        const token = encodeURIComponent(server.token);
        const srcRes = await witFetch(jar, WIT_ORIGIN + "/watch/stream-source/" + token, {
          method: "POST",
          headers: postHeaders,
        }, doFetch);
        let gatePath = "/watch/stream-gate/" + token;
        if (srcRes.ok) {
          const body = await srcRes.json().catch(() => null);
          if (body && typeof body.gateUrl === "string" && body.gateUrl) gatePath = body.gateUrl;
        }
        const gateUrl = new URL(gatePath, WIT_ORIGIN);
        if (gateUrl.hostname !== "witanime.site") continue;
        const gateRes = await witFetch(jar, gateUrl.toString(), {
          method: "GET",
          redirect: "manual",
          headers: {
            Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            Referer: WIT_ORIGIN + "/",
            "Upgrade-Insecure-Requests": "1",
          },
        }, doFetch);
        let embedUrl = gateRes.headers.get("location") || "";
        if (!embedUrl && gateRes.ok) {
          const gateHtml = await gateRes.text();
          const m =
            gateHtml.match(/<iframe[^>]+src=['"]([^'"]+)['"]/i) ||
            gateHtml.match(/url=['"](https?:\/\/[^'"]+)['"]/i);
          if (m) embedUrl = m[1];
        }
        if (embedUrl) {
          try { embedUrl = new URL(embedUrl, WIT_ORIGIN).toString(); } catch { embedUrl = ""; }
        }
        if (embedUrl && isAllowedWitEmbed(embedUrl) && !players.some((p) => p.embedUrl === embedUrl)) {
          players.push({ label: server.label, quality: server.quality, embedUrl });
        }
      } catch { /* سيرفر واحد فاشل لا يوقف الباقي */ }
    }
    // Ok.ru محظور المؤلف على هاتف المالك: أخيراً دائماً، لا افتراضي.
    players.sort((a, b) => (/ok\.ru/i.test(a.embedUrl) ? 1 : 0) - (/ok\.ru/i.test(b.embedUrl) ? 1 : 0));
    return { ok: players.length > 0, players, status: players.length ? 200 : 502, error: players.length ? null : "wit_no_embed", watchUrl };
  } catch (error) {
    return { ok: false, players: [], status: 502, error: "wit_fetch_failed", watchUrl };
  }
}
