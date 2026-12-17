/**
 * AniDoa — indexer.js
 * قاعدة بيانات الكتالوج في KV (قرار 2026-12-17):
 * - الأنمي: WIT فقط. الدونغهوا: AnimXin فقط.
 * - كل عمل سجل واحد داخل مفتاح مجمّع لكل مصدر: slug/title/url/
 *   thumbnail/episodeCount/latestEpisode/status/year/type/
 *   signature/checkedAt/changedAt.
 * - التحديث يقارن العدد والحالة والتوقيع قبل أي كتابة؛ لا إعادة
 *   كتابة للفهرس لمجرد مرور الوقت، ولا جلب صفحة عمل إلا عند
 *   تغيّر مؤشر الأحدث/الفهرس أو فتح المستخدم للعمل.
 * - KV المجمّع يكفي هنا: كتابة واحدة عند تغيّر دفعة، بدل آلاف
 *   كتابات صفوف أو إنشاء/ربط D1 جديد ومخاطرة هجرة الحسابات.
 */

import {
  normalizeSeriesName,
  humanizeSlug,
  stripSlugGibberishSuffix,
  parseCatalogLinks,
  seriesSlugFromEpisodeUrl,
  normalizeProviderSeriesUrl,
  parseEpisodeNumber,
  normalizeWitOriginalUrl,
} from "./catalog.js";
import {
  guardedKvPut,
  budgetAllowsNonEssential,
  WRITE_KIND_NON_ESSENTIAL,
} from "./write-budget.js";

export const INDEX_KEY = (providerId) => "catalog:index:" + providerId;
export const INDEX_META_KEY = (providerId) => "catalog:index-meta:" + providerId;
export const DONGHUA_TITLES_KEY = "catalog:donghua-titles:v1";
// إعادة مشي الأرشيف كاملاً أسبوعياً لالتقاط الجديد وحذف الميت.
export const INDEX_REWALK_MS = 7 * 24 * 60 * 60 * 1000;

const FETCH_TIMEOUT_MS = 9000;
const INDEX_HEADERS = {
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "ar,en-US;q=0.9,en;q=0.8",
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
};

function indexFetchOptions() {
  return {
    method: "GET",
    redirect: "follow",
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    headers: INDEX_HEADERS,
  };
}

async function kvGetJsonLocal(env, key) {
  try {
    const raw = await env.ANIDOA_KV.get(key);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

async function kvPutJsonLocal(env, key, value) {
  // Free-tier (2026-12-09): كل كتابات الفهرس غير أساسية — تمر عبر
  // حارس الميزانية وتُتخطَّى عند نفاد ميزانية اليوم.
  return guardedKvPut(env, key, JSON.stringify(value), WRITE_KIND_NON_ESSENTIAL);
}

/**
 * مصادر المشي: chunk = كم وحدة (ملف خريطة/صفحة أرشيف) في خطوة واحدة.
 */
export const INDEX_SOURCES = {
  // WIT الأصلي فقط ومن متصفح الزائر: لا مشي خادمي ولا مرآة.
  // قاعدة الكتالوج تُبنى/تُحدَّث من إدخال المتصفح (ingestWitCatalog).
  witanime: {
    kind: "client-only",
    chunk: 0,
  },
  animxin: {
    kind: "sitemap",
    files: ["https://animxin.asia/anime-sitemap.xml"],
    chunk: 1,
    donghuaSet: true,
  },
};

export function parseSitemapLocs(xml) {
  const out = [];
  if (typeof xml !== "string") return out;
  const pattern = /<loc>\s*([^<]+?)\s*<\/loc>/g;
  let match;
  while ((match = pattern.exec(xml))) {
    const loc = (match[1] || "").trim();
    if (loc) out.push(loc);
  }
  return out;
}

function slugFromSeriesUrl(url) {
  try {
    const path = new URL(url).pathname;
    const decoded = (() => {
      try {
        return decodeURIComponent(path);
      } catch {
        return path;
      }
    })();
    const segments = decoded.split("/").filter(Boolean);
    return segments.length ? segments[segments.length - 1] : "";
  } catch {
    return "";
  }
}

function isGenericSlug(slug) {
  return !slug || /^(?:anime|series|seasons|episodes|page|category|tag)$/i.test(slug);
}

/**
 * إدخال فهرس من رابط صفحة مسلسل: العنوان يُشتق من السلَغ.
 */
export function seriesEntryFromUrl(providerId, url) {
  const slug = slugFromSeriesUrl(url);
  if (isGenericSlug(slug)) return null;
  const title = humanizeSlug(slug);
  if (!title) return null;
  return {
    providerId,
    slug,
    title,
    url: normalizeProviderSeriesUrl(String(url).split("#")[0]),
    thumbnail: "",
    kind: "series",
    episodeCount: null,
    latestEpisode: null,
    status: null,
    year: null,
    type: null,
    signature: "",
    checkedAt: null,
    changedAt: null,
    fromIndex: true,
  };
}

/**
 * إدخالات مسلسلات من خريطة حلقات WIT: رابط الحلقة يحمل سلَغ المسلسل.
 */
export function seriesEntriesFromEpisodeSitemap(providerId, xml, origin) {
  const bySlug = new Map();
  for (const loc of parseSitemapLocs(xml)) {
    if (!/\/episode\//i.test(loc)) continue;
    const slug = seriesSlugFromEpisodeUrl(providerId, loc);
    if (!slug) continue;
    const title = humanizeSlug(slug);
    if (!title) continue;
    const episodeNumber = parseEpisodeNumber("", loc);
    const prev = bySlug.get(slug);
    if (!prev) {
      bySlug.set(slug, {
        providerId,
        slug,
        title,
        url: origin + "/anime/" + encodeURIComponent(slug) + "/",
        thumbnail: "",
        kind: "series",
        episodeCount: typeof episodeNumber === "number" ? episodeNumber : null,
        latestEpisode: typeof episodeNumber === "number" ? episodeNumber : null,
        status: null,
        year: null,
        type: null,
        signature: "",
        checkedAt: null,
        changedAt: null,
        fromIndex: true,
      });
    } else if (typeof episodeNumber === "number") {
      prev.latestEpisode = Math.max(prev.latestEpisode || 0, episodeNumber);
      prev.episodeCount = Math.max(prev.episodeCount || 0, episodeNumber);
    }
  }
  return [...bySlug.values()];
}

function entryKey(entry) {
  return normalizeSeriesName(entry && entry.title ? entry.title : "");
}

async function loadIndexData(env, providerId) {
  const data = await kvGetJsonLocal(env, INDEX_KEY(providerId));
  if (data && typeof data === "object" && data.entries && typeof data.entries === "object") {
    if (providerId === "witanime") {
      // ترحيل قراءة: روابط المرآة المخزّنة قديماً تصبح أصلية،
      // وبوسترات المرآة تُسقط (لا طلب للمرآة أبداً). تُحفظ مرة
      // واحدة عند أول قراءة إن تغيّر شيء فعلاً.
      let migrated = false;
      for (const entry of Object.values(data.entries)) {
        if (!entry || typeof entry !== "object") continue;
        const url = normalizeWitOriginalUrl(entry.url || "");
        if (url !== entry.url) { entry.url = url; migrated = true; }
        if (String(entry.thumbnail || "").includes("witanime") && !/^https:\/\/(?:images\.)?witanime\.site\//i.test(String(entry.thumbnail || ""))) { entry.thumbnail = ""; migrated = true; }
      }
      if (migrated) await saveIndexData(env, providerId, data).catch(() => {});
    }
    return data;
  }
  return { version: 1, entries: {}, updatedAt: null };
}

async function saveIndexData(env, providerId, data) {
  await kvPutJsonLocal(env, INDEX_KEY(providerId), {
    ...data,
    updatedAt: new Date().toISOString(),
  });
}

function mergeEntries(existing, fresh) {
  let added = 0;
  let changed = false;
  for (const entry of fresh) {
    const key = entryKey(entry);
    if (!key) continue;
    const prev = existing[key];
    if (!prev) {
      existing[key] = entry;
      added++;
      changed = true;
      continue;
    }
    const next = { ...prev };
    let touched = false;
    for (const field of ["slug", "url", "thumbnail", "status", "year", "type", "signature"]) {
      if (entry[field] && entry[field] !== prev[field]) {
        next[field] = entry[field];
        touched = true;
      }
    }
    for (const field of ["episodeCount", "latestEpisode"]) {
      if (typeof entry[field] === "number" && (typeof prev[field] !== "number" || entry[field] > prev[field])) {
        next[field] = entry[field];
        touched = true;
      }
    }
    if (touched) {
      next.changedAt = new Date().toISOString();
      existing[key] = next;
      changed = true;
    }
  }
  return { added, changed };
}

function catalogSignature(found) {
  const episodes = Array.isArray(found && found.episodes) ? found.episodes : [];
  const urls = episodes.map((ep) => String((ep && (ep.url || ep.sourceUrl)) || "")).filter(Boolean);
  let hash = 2166136261;
  const text = urls.join("|") + "#" + episodes.length + "#" + (found.status || "") + "#" + (found.year || "") + "#" + (found.type || "");
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function slugFromCatalogUrl(url) {
  try {
    const parts = new URL(url).pathname.split("/").filter(Boolean);
    return parts.length ? decodeURIComponent(parts[parts.length - 1]).toLowerCase() : "";
  } catch {
    return "";
  }
}

/**
 * تسجيل نتيجة صفحة عمل في قاعدة الكتالوج بمقارنة فعلية:
 * لا كتابة إن لم يتغير العدد/الحالة/السنة/النوع/البوستر/توقيع
 * روابط الحلقات. checkedAt وحده لا يبرر كتابة KV.
 */
export async function recordCatalogSeries(env, providerId, found) {
  if (!env || !env.ANIDOA_KV || !found || !found.title || !found.sourceUrl) return false;
  if (providerId !== "witanime" && providerId !== "animxin") return false;
  const data = await loadIndexData(env, providerId);
  const entries = data.entries || {};
  const key = normalizeSeriesName(found.title);
  if (!key) return false;
  const episodes = Array.isArray(found.episodes) ? found.episodes : [];
  const latestEpisode = episodes.reduce(
    (max, ep) => typeof ep.episodeNumber === "number" ? Math.max(max, ep.episodeNumber) : max,
    0
  ) || null;
  const prev = entries[key] || {};
  const foundCount = typeof found.episodeCount === "number" ? found.episodeCount : episodes.length;
  const prevLatest = typeof prev.latestEpisode === "number" ? prev.latestEpisode : null;
  const mergedLatest = Math.max(prevLatest || 0, latestEpisode || 0) || null;
  // صفحة مقتطعة (أول 50 حلقة) لا تخفض عدداً/أحدث حلقة معروفين
  // من الفهرس؛ القائمة الأكمل وحدها تصحح العدد الفعلي.
  const truncated = typeof latestEpisode === "number" && typeof prevLatest === "number" && latestEpisode < prevLatest;
  const next = {
    ...prev,
    providerId,
    slug: slugFromCatalogUrl(found.sourceUrl),
    title: found.title,
    url: normalizeProviderSeriesUrl(found.sourceUrl),
    thumbnail: found.thumbnail || prev.thumbnail || "",
    kind: "series",
    episodeCount: truncated ? Math.max(prev.episodeCount || 0, foundCount) : foundCount,
    latestEpisode: mergedLatest,
    status: found.status || prev.status || null,
    year: typeof found.year === "number" ? found.year : (typeof prev.year === "number" ? prev.year : null),
    type: found.type || prev.type || null,
    signature: truncated && prev.signature ? prev.signature : catalogSignature(found),
    fromIndex: true,
  };
  const fields = ["providerId", "slug", "title", "url", "thumbnail", "kind", "episodeCount", "latestEpisode", "status", "year", "type", "signature"];
  if (fields.every((field) => prev[field] === next[field])) return false;
  const now = new Date().toISOString();
  entries[key] = { ...next, checkedAt: now, changedAt: now };
  data.entries = entries;
  await saveIndexData(env, providerId, data);
  return true;
}

/**
 * مقارنة أحدث الحلقات مع قاعدة الكتالوج في دفعة واحدة:
 * تُحدَّث latestEpisode/episodeCount فقط للأعمال التي ظهرت لها
 * حلقة أكبر من المخزّن، وبكتابة KV واحدة للمصدر كله.
 * تُرجع روابط الأعمال المتغيرة فعلاً لتسخينها/جلبها عند الحاجة.
 */
export async function recordCatalogLatest(env, providerId, episodes) {
  if (!env || !env.ANIDOA_KV || !Array.isArray(episodes) || !episodes.length) return [];
  if (providerId !== "witanime" && providerId !== "animxin") return [];
  const data = await loadIndexData(env, providerId);
  const entries = data.entries || {};
  const bySlug = new Map();
  for (const [key, entry] of Object.entries(entries)) {
    const slug = String((entry && entry.slug) || slugFromCatalogUrl(entry && entry.url) || "").toLowerCase();
    if (slug && !bySlug.has(slug)) bySlug.set(slug, key);
  }
  const changedUrls = [];
  let changed = false;
  for (const episode of episodes) {
    if (!episode || typeof episode.episodeNumber !== "number") continue;
    const seriesUrl = episode.seriesUrl || "";
    const slug = slugFromCatalogUrl(seriesUrl) || seriesSlugFromEpisodeUrl(providerId, episode.url || "");
    const key = (slug && bySlug.get(String(slug).toLowerCase())) || normalizeSeriesName(episode.seriesTitle || "");
    if (!key || !entries[key]) continue;
    const prev = entries[key];
    const knownLatest = Math.max(prev.latestEpisode || 0, prev.episodeCount || 0);
    if (episode.episodeNumber <= knownLatest) continue;
    entries[key] = {
      ...prev,
      slug: prev.slug || slug || "",
      latestEpisode: episode.episodeNumber,
      episodeCount: Math.max(prev.episodeCount || 0, episode.episodeNumber),
      checkedAt: new Date().toISOString(),
      changedAt: new Date().toISOString(),
    };
    changed = true;
    if (entries[key].url) changedUrls.push(entries[key].url);
  }
  if (changed) {
    data.entries = entries;
    await saveIndexData(env, providerId, data);
  }
  return [...new Set(changedUrls)];
}

/**
 * خطوة مشي واحدة لمصدر: تجلب الوحدة التالية (ملف خريطة/صفحات أرشيف)،
 * تدمج إدخالاتها في الفهرس، وتقدّم المؤشر. الفشل لا يقدّم المؤشر —
 * تُعاد المحاولة في الخطوة التالية. عند الاكتمال يُعاد المشي أسبوعياً.
 */
/**
 * خطوة مشي واحدة لمصدر: تجلب الوحدة التالية (ملف خريطة/صفحات أرشيف)،
 * تدمج إدخالاتها في الفهرس، وتقدّم المؤشر. الفشل لا يقدّم المؤشر —
 * تُعاد المحاولة في الخطوة التالية. عند الاكتمال يُعاد المشي أسبوعياً.
 *
 * Free-tier (2026-12-09): الخطوة كانت تكتب الفهرس كاملاً بعد كل ملف/
 * صفحة (WIT وحده: 130 كتابة فهرس + 26 كتابة ميتا لكل مشي كامل) —
 * الآن يُحمَّل الفهرس مرة واحدة لكل خطوة، تُدمج كل وحدات القطعة،
 * ويُكتب مرة واحدة فقط إن تغيّر فعلاً؛ وميتا الخطوة تُكتب فقط عند
 * تغيّر حقولها الجوهرية. والخطوة كلها تُتخطَّى عند نفاد ميزانية
 * كتابة اليوم، وتُستأنف في التشغيل التالي.
 */
export async function stepCatalogIndex(env, providerId, fetchImpl = fetch) {
  const source = INDEX_SOURCES[providerId];
  if (!source) throw new Error("مصدر فهرس غير معروف: " + providerId);
  if (source.kind === "client-only") {
    const data = await loadIndexData(env, providerId);
    return { providerId, added: 0, total: Object.keys(data.entries || {}).length, done: true, next: 0, skipped: "client-only" };
  }
  let meta = (await kvGetJsonLocal(env, INDEX_META_KEY(providerId))) || null;
  if (!meta || typeof meta !== "object") meta = { next: 0, done: false, total: 0 };
  if (meta.done && meta.completedAt) {
    const age = Date.now() - Date.parse(meta.completedAt);
    if (Number.isFinite(age) && age > INDEX_REWALK_MS) {
      meta = { next: 0, done: false, total: meta.total || 0 };
    } else if (source.donghuaSet) {
      // فهرس مسلسلات AnimXin أُضيف 2026-12-13 بعد اكتمال مشي مجموعة
      // الدونغهوا — إن كان فارغاً يُمشى مرة واحدة الآن بدل انتظار
      // إعادة المشي الأسبوعية، فتكتمل مكتبة الدونغهوا فوراً.
      const existing = await loadIndexData(env, providerId);
      if (Object.keys(existing.entries).length) {
        return { providerId, added: 0, total: meta.total || 0, done: true, next: meta.next || 0 };
      }
      meta = { next: 0, done: false, total: meta.total || 0 };
    } else {
      return { providerId, added: 0, total: meta.total || 0, done: true, next: meta.next || 0 };
    }
  }
  if (!(await budgetAllowsNonEssential(env))) {
    return { providerId, added: 0, total: meta.total || 0, done: false, next: meta.next || 0, skipped: "write-budget" };
  }
  const startedAt = Date.now();
  let added = 0;
  let error = null;
  let advanced = meta.next || 0;

  if (source.kind === "sitemap") {
    const files = source.files;
    const end = Math.min(files.length, (meta.next || 0) + source.chunk);
    if (source.donghuaSet) {
      const set = await loadDonghuaTitleSet(env);
      let grew = false;
      // فهرس مسلسلات كامل أيضاً (2026-12-13): مكتبة الدونغهوا كانت
      // تعرض 44 عملاً من التصفح وحده بينما الخريطة تحمل 307 — تُحفظ
      // الإدخالات بروابطها في فهرس الكتالوج كسائر المصادر، وتُدمج
      // في مكتبة الدونغهوا والبحث.
      const indexData = await loadIndexData(env, providerId);
      const freshEntries = [];
      for (let i = meta.next || 0; i < end; i++) {
        let xml = "";
        try {
          const response = await fetchImpl(files[i], indexFetchOptions());
          if (!response.ok) throw new Error("HTTP " + response.status);
          xml = await response.text();
        } catch (e) {
          error = files[i] + " " + (e && e.message ? e.message : "فشل الجلب");
          break;
        }
        for (const url of parseSitemapLocs(xml)) {
          const entry = seriesEntryFromUrl(providerId, url);
          if (entry) freshEntries.push(entry);
          const key = entry ? entryKey(entry) : "";
          if (key && !set.has(key)) {
            set.add(key);
            grew = true;
            added++;
          }
        }
        advanced = i + 1;
      }
      const mergedIndex = mergeEntries(indexData.entries, freshEntries);
      if (mergedIndex.changed) await saveIndexData(env, providerId, indexData);
      if (grew) {
        await kvPutJsonLocal(env, DONGHUA_TITLES_KEY, {
          titles: [...set].sort(),
          count: set.size,
          updatedAt: new Date().toISOString(),
        });
      }
      const done = advanced >= files.length;
      return saveIndexMeta(env, providerId, meta, {
        next: advanced,
        done,
        total: set.size,
        completedAt: done ? new Date().toISOString() : meta.completedAt || null,
        durationMs: Date.now() - startedAt,
      }, { providerId, added, total: set.size, done, next: advanced, error });
    }
    const data = await loadIndexData(env, providerId);
    let changed = false;
    for (let i = meta.next || 0; i < end; i++) {
      let xml = "";
      try {
        const response = await fetchImpl(files[i], indexFetchOptions());
        if (!response.ok) throw new Error("HTTP " + response.status);
        xml = await response.text();
      } catch (e) {
        error = files[i] + " " + (e && e.message ? e.message : "فشل الجلب");
        break;
      }
      const entries = [];
      for (const url of parseSitemapLocs(xml)) {
        const entry = seriesEntryFromUrl(providerId, url);
        if (entry) entries.push(entry);
      }
      const merged = mergeEntries(data.entries, entries);
      added += merged.added;
      if (merged.changed) changed = true;
      advanced = i + 1;
    }
    if (changed) await saveIndexData(env, providerId, data);
    const done = advanced >= files.length;
    const total = Object.keys(data.entries).length;
    return saveIndexMeta(env, providerId, meta, {
      next: advanced,
      done,
      total,
      completedAt: done ? new Date().toISOString() : meta.completedAt || null,
      durationMs: Date.now() - startedAt,
    }, { providerId, added, total, done, next: advanced, error });
  }

  if (source.kind === "episode-sitemap") {
    const start = (meta.next || 0) + 1;
    const end = Math.min(source.count, start + source.chunk - 1);
    let lastDone = meta.next || 0;
    let origin = "";
    try {
      origin = new URL(source.base).origin;
    } catch {
      origin = "https://witanime.site";
    }
    const data = await loadIndexData(env, providerId);
    let changed = false;
    for (let n = start; n <= end; n++) {
      const fileUrl = source.base + n + source.suffix;
      let xml = "";
      try {
        const response = await fetchImpl(fileUrl, indexFetchOptions());
        if (!response.ok) throw new Error("HTTP " + response.status);
        xml = await response.text();
      } catch (e) {
        error = fileUrl + " " + (e && e.message ? e.message : "فشل الجلب");
        break;
      }
      const entries = seriesEntriesFromEpisodeSitemap(providerId, xml, origin);
      const merged = mergeEntries(data.entries, entries);
      added += merged.added;
      if (merged.changed) changed = true;
      lastDone = n;
    }
    if (changed) await saveIndexData(env, providerId, data);
    const done = lastDone >= source.count;
    const total = Object.keys(data.entries).length;
    return saveIndexMeta(env, providerId, meta, {
      next: lastDone,
      done,
      total,
      completedAt: done ? new Date().toISOString() : meta.completedAt || null,
      durationMs: Date.now() - startedAt,
    }, { providerId, added, total, done, next: lastDone, error });
  }

  throw new Error("نوع مصدر فهرس غير مدعوم: " + providerId);
}

/**
 * حفظ ميتا الخطوة فقط عند تغيّر حقولها الجوهرية (next/done/total/
 * totalPages/completedAt) — updatedAt وdurationMs يتغيران كل تشغيل
 * ولا يبرران كتابة. يرجع كائن نتيجة الخطوة كما هو.
 */
async function saveIndexMeta(env, providerId, prevMeta, nextMeta, result) {
  const meaningful = (m) => JSON.stringify({
    next: (m && m.next) || 0,
    done: !!(m && m.done),
    total: (m && m.total) || 0,
    totalPages: (m && m.totalPages) || null,
    completedAt: (m && m.completedAt) || null,
  });
  if (meaningful(prevMeta) !== meaningful(nextMeta)) {
    await kvPutJsonLocal(env, INDEX_META_KEY(providerId), {
      ...nextMeta,
      updatedAt: new Date().toISOString(),
    });
  }
  return result;
}

/**
 * إدخال كتالوج WIT من متصفح الزائر (قرار المالك 2026-12-17):
 * المتصفح يطلب witanime.site الأصلي طلباً صغيراً ويبعث خلاصة
 * منظمة (أعمال/أحدث حلقات)؛ هنا تحقق صارم: روابط witanime.site
 * فقط، حدود حجم، ومقارنة قبل الكتابة — كتابة KV واحدة إن تغيّر
 * شيء فعلاً، وصفر إن لم يتغير. لا مرآة ولا مصدر آخر.
 */
export function sanitizeWitIngest(payload) {
  const series = [];
  const latest = [];
  const cleanTitle = (v) => String(v || "").replace(/\s+/g, " ").trim().slice(0, 200);
  const witUrl = (v, kind) => {
    try {
      const u = new URL(String(v || ""));
      if (u.protocol !== "https:" || u.hostname !== "witanime.site") return "";
      if (kind === "series" && !/^\/anime\/[^/]+\/?$/.test(u.pathname)) return "";
      if (kind === "episode" && !/^\/watch\/[^/]+\/\d+\/?$/.test(u.pathname)) return "";
      return u.origin + u.pathname.replace(/\/$/, "") + (kind === "series" ? "/" : "");
    } catch { return ""; }
  };
  for (const item of (Array.isArray(payload && payload.series) ? payload.series : []).slice(0, 200)) {
    const url = witUrl(item && item.url, "series");
    const title = cleanTitle(item && item.title);
    if (!url || title.length < 2) continue;
    const slug = slugFromCatalogUrl(url);
    if (!slug) continue;
    let thumbnail = "";
    try {
      const th = new URL(String((item && item.thumbnail) || ""));
      if (th.protocol === "https:" && (th.hostname === "images.witanime.site" || th.hostname === "witanime.site")) thumbnail = th.toString();
    } catch { /* بلا بوستر */ }
    const num = (v) => (Number.isInteger(v) && v > 0 && v <= 100000 ? v : null);
    series.push({
      providerId: "witanime", slug, title, url, thumbnail, kind: "series",
      episodeCount: num(item.episodeCount), latestEpisode: num(item.latestEpisode),
      status: item.status === "completed" || item.status === "airing" ? item.status : null,
      year: Number.isInteger(item.year) && item.year >= 1900 && item.year <= 2100 ? item.year : null,
      type: typeof item.type === "string" ? item.type.slice(0, 40) : null,
      signature: "", fromIndex: true,
    });
  }
  for (const item of (Array.isArray(payload && payload.latest) ? payload.latest : []).slice(0, 100)) {
    const url = witUrl(item && item.url, "episode");
    if (!url) continue;
    const slug = seriesSlugFromEpisodeUrl("witanime", url);
    const episodeNumber = parseEpisodeNumber("", url);
    if (!slug || typeof episodeNumber !== "number") continue;
    latest.push({
      providerId: "witanime", url, slug, episodeNumber,
      title: cleanTitle(item.title) || ("الحلقة " + episodeNumber),
      seriesTitle: cleanTitle(item.seriesTitle),
      seriesUrl: "https://witanime.site/anime/" + encodeURIComponent(slug) + "/",
      thumbnail: "", kind: "episode",
    });
  }
  return { series, latest };
}

export async function ingestWitCatalog(env, payload) {
  const { series, latest } = sanitizeWitIngest(payload);
  if (!series.length && !latest.length) return { ok: false, changed: false, series: 0, latest: 0 };
  const data = await loadIndexData(env, "witanime");
  const entries = data.entries || {};
  // أحدث الحلقات تخلق/تحدّث إدخال عملها حتى لو لم يصل في series.
  for (const ep of latest) {
    if (!series.some((s) => s.slug === ep.slug)) {
      series.push({
        providerId: "witanime", slug: ep.slug,
        title: ep.seriesTitle || humanizeSlug(ep.slug),
        url: ep.seriesUrl, thumbnail: "", kind: "series",
        episodeCount: ep.episodeNumber, latestEpisode: ep.episodeNumber,
        status: null, year: null, type: null, signature: "", fromIndex: true,
      });
    }
  }
  const merged = mergeEntries(entries, series);
  if (merged.changed) {
    data.entries = entries;
    await saveIndexData(env, "witanime", data);
  }
  return { ok: true, changed: merged.changed, added: merged.added, series: series.length, latest: latest.length, latestEpisodes: latest };
}


export async function loadCatalogIndex(env, providerId) {
  const data = await loadIndexData(env, providerId);
  return data.entries || {};
}

const ARABIC_SCRIPT = /[\u0600-\u06FF]/;

/**
 * تصحيح ذاتي لعناوين الفهرس من نتائج البحث الحي (2026-12-13):
 * عناوين الفهرس المشتقة من السلَغ قد لا تطابق العنوان
 * التام أبداً، ووقت خنق المصدر يختفي المسلسل من البحث رغم وجوده
 * في الفهرس. كل بحث حي ناجح يصحح عنوان الإدخال ذي الرابط نفسه
 * وبوستره إن غاب — كتابة واحدة عند التغيّر فقط، عبر حارس الميزانية.
 * لا يُستبدل عنوان لاتيني نظيف بعنوان عربي ملفوف
 * حتى لا تنكسر مطابقة العنوان التام.
 */
export async function healIndexTitles(env, providerId, liveItems) {
  const items = (Array.isArray(liveItems) ? liveItems : []).filter(
    (item) => item && item.kind === "series" && item.url && item.title
  );
  if (!items.length) return 0;
  const data = await loadIndexData(env, providerId);
  const entries = data.entries || {};
  const urlKeyOf = (url) => String(url || "").toLowerCase().replace(/\/+$/, "");
  const keyByUrl = new Map();
  for (const [key, entry] of Object.entries(entries)) {
    if (entry && entry.url) keyByUrl.set(urlKeyOf(entry.url), key);
  }
  let healed = 0;
  let changed = false;
  for (const item of items) {
    if (healed >= 30) break;
    const key = keyByUrl.get(urlKeyOf(item.url));
    if (!key) continue;
    const entry = entries[key];
    if (!entry) continue;
    let touched = false;
    if (!entry.thumbnail && item.thumbnail) {
      entry.thumbnail = item.thumbnail;
      touched = true;
    }
    const liveTitle = String(item.title).trim();
    if (normalizeSeriesName(entry.title) !== normalizeSeriesName(liveTitle)) {
      const liveArabic = ARABIC_SCRIPT.test(liveTitle);
      const entryArabic = ARABIC_SCRIPT.test(String(entry.title || ""));
      if (!(liveArabic && !entryArabic)) {
        const newKey = normalizeSeriesName(liveTitle);
        const clash = newKey && newKey !== key ? entries[newKey] : null;
        if (newKey && (!clash || urlKeyOf(clash.url) === urlKeyOf(item.url))) {
          delete entries[key];
          entry.title = liveTitle;
          entries[newKey] = entry;
          keyByUrl.set(urlKeyOf(item.url), newKey);
          touched = true;
        }
      }
    }
    if (touched) {
      healed++;
      changed = true;
    }
  }
  if (changed) await saveIndexData(env, providerId, data);
  return healed;
}

export async function loadDonghuaTitleSet(env) {
  const data = await kvGetJsonLocal(env, DONGHUA_TITLES_KEY);
  const titles = data && Array.isArray(data.titles) ? data.titles : [];
  return new Set(titles);
}

/**
 * طيّ الحروف المكررة ("shippuden" و"shippuuden" ← "shipuden"، "yuu" ←
 * "yu"): تهجئة المصادر غير ثابتة في الحروف المضاعفة، والمطابقة يجب
 * أن تتسامح معها بدل إخفاء المسلسل الحقيقي.
 */
function collapseDoubledLetters(token) {
  return String(token || "").replace(/(.)\1+/g, "$1");
}

/**
 * هل يطابق رمز عنوان رمز استعلام؟ القواعد (بعد طيّ المكرر):
 * - تطابق تام دائماً (يشمل رموز حرف واحد مثل "z" في "dragon ball z"
 *   و"yu"/"yuu" بعد الطيّ).
 * - بادئة في أي اتجاه بطول ≥ 3 للطرف الأقصر.
 * - احتواء بطول ≥ 4 للطرف الأقصر — رموز قصيرة مثل "t" و"na" و"den"
 *   كانت تطابق أي عنوان تقريباً فتُرجع خردة ("T P Bon" و"Futsutsuka
 *   na Akujo…" لبحث "naruto shippuden") وتُخفي المسلسل الحقيقي.
 */
function indexTokenMatches(titleToken, queryToken) {
  const tt = collapseDoubledLetters(titleToken);
  const qt = collapseDoubledLetters(queryToken);
  if (!tt || !qt) return false;
  if (tt === qt) return true;
  const shorter = Math.min(tt.length, qt.length);
  // بادئة بطول ≥ 3: رمز عنوان قصير مثل "na" كان يطابق "naruto"
  // فيُرجع خردة من الفهرس ("Futsutsuka na Akujo…" لبحث ناروتو،
  // 2026-12-13). "yu"/"yuu" تتطابق بعد الطيّ فلا تحتاج البادئة.
  if (shorter >= 3 && (tt.startsWith(qt) || qt.startsWith(tt))) return true;
  // احتواء بطول ≥ 4: "den" داخل "shipuden" ليست مطابقة.
  if (shorter >= 4 && (tt.includes(qt) || qt.includes(tt))) return true;
  return false;
}

/**
 * مطابقة استعلام في الفهرس: كل رمز في الاستعلام يجب أن يطابق رمزاً في
 * العنوان — "yu" تطابق "yuu"، و"hakusho" تطابق "hakusho"، و"shippuden"
 * تطابق "shippuuden" بعد طيّ المكرر. النتائج الأقصر والأدق أولاً.
 */
function indexMatchScore(key, queryTokens) {
  const titleTokens = key.split(" ").filter(Boolean);
  if (!titleTokens.length || !queryTokens.length) return -1;
  for (const qt of queryTokens) {
    const hit = titleTokens.some((tt) => indexTokenMatches(tt, qt));
    if (!hit) return -1;
  }
  return 0;
}

export function searchCatalogIndex(entries, query, limit) {
  const max = Number.isInteger(limit) && limit > 0 ? limit : 10;
  const qnorm = normalizeSeriesName(query);
  if (!qnorm || !entries || typeof entries !== "object") return [];
  const queryTokens = qnorm.split(" ").filter(Boolean);
  const scored = [];
  for (const [key, entry] of Object.entries(entries)) {
    if (!entry || typeof entry !== "object" || !entry.url) continue;
    const score = indexMatchScore(key, queryTokens);
    if (score < 0) continue;
    let rank = 2;
    if (key === qnorm) rank = 0;
    else if (key.startsWith(qnorm)) rank = 1;
    scored.push({ entry, rank, length: key.length });
  }
  scored.sort((a, b) => a.rank - b.rank || a.length - b.length);
  // نفس الرابط بعنوانين (حي/مشتق من سلَغ مشوَّش) يُعرض مرة واحدة:
  // الأول مرتبةً هو الأنظف عنواناً عادةً.
  const seenUrls = new Set();
  const out = [];
  for (const item of scored) {
    if (out.length >= max) break;
    // عنوان الفهرس المشتق من السلَغ قد يحمل لاحقة عشوائية
    // ("Naruto Shippuuden Sgtfr") — تُنظَّف عند العرض حتى قبل
    // إعادة بناء الفهرس (Batch C Push 3).
    const entry = { ...item.entry, title: stripSlugGibberishSuffix(item.entry.title), kind: "series", fromIndex: true };
    const urlKey = String(entry.url || "").toLowerCase().replace(/\/+$/, "");
    if (urlKey) {
      if (seenUrls.has(urlKey)) continue;
      seenUrls.add(urlKey);
    }
    out.push(entry);
  }
  return out;
}

// عناوين دونغهوا معروفة تظهر في مكتبات الأنمي بصيغ مختلفة عن خريطة
// AnimXin (بينيين مقابل الإنجليزية: Xian Wang مقابل Immortal King،
// Shiguang Dailiren مقابل Link Click) — احتياطي لمجموعة AnimXin.
const KNOWN_DONGHUA_KEYS = new Set(
  [
    "xian wang de richang shenghuo",
    "the daily life of the immortal king",
    "daily life of the immortal king",
    "tu bian yingxiong baba",
    "tu bian yingxiong",
    "to be hero",
    "shiguang dailiren",
    "shiguang dailiren iii",
    "link click",
    "soul land",
    "soul land 2",
    "douluo dalu",
    "battle through the heavens",
    "doupo cangqiong",
    "perfect world",
    "wanmei shijie",
    "martial universe",
    "wu dong qian kun",
    "swallowed star",
    "tunshi xingkong",
    "renegade immortal",
    "xian ni",
    "throne of seal",
    "shen yin wangzuo",
    "shrouding the heavens",
    "zhe tian",
    "against the sky supreme",
    "ni tian zhizun",
    "one hundred thousand years of qi refining",
    "lian qi shi wan nian",
    "supreme god emperor",
    "wushang shendi",
    "apotheosis",
    "bailian chengshen",
    "spirit sword sovereign",
    "ling jian zun",
    "tales of demons and gods",
    "yao shen ji",
    "martial god asura",
    "xiuluo wushen",
    "martial master",
    "wu shen zhu zai",
    "wonderland",
    "wan jie xian zong",
    "the kings avatar",
    "quanzhi gaoshou",
    "fog hill of five elements",
    "wuxing shanxia",
    "heaven official s blessing",
    "tian guan ci fu",
    "mo dao zu shi",
    "against the gods",
    "ni tian xie shen",
    "stellar transformation",
    "xing chen bian",
    "a will eternal",
    "yi nian yongheng",
  ].map((item) => normalizeSeriesName(item))
);

/**
 * هل هذا العنوان دونغهوا؟ مجموعة AnimXin أولاً، ثم القائمة الاحتياطية.
 */
export function isDonghuaTitle(title, donghuaSet) {
  const key = normalizeSeriesName(title);
  if (!key) return false;
  if (donghuaSet && donghuaSet.has(key)) return true;
  if (KNOWN_DONGHUA_KEYS.has(key)) return true;
  return false;
}
