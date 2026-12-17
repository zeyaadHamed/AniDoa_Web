/**
 * AniDoa — relations.js
 * علاقات المسلسل: اقتراحات، الموسم القادم، أفلام مرتبطة، وملخص القصة.
 *
 * المصادر عامّة وبدون مفتاح:
 *   1) AniList GraphQL (https://graphql.anilist.co) — الأفضل: علاقات مصنّفة
 *      (SEQUEL / PREQUEL / MOVIE) + توصيات.
 *   2) Jikan REST (https://api.jikan.moe/v4) — احتياطي عند حجب AniList.
 *   3) صفحة المسلسل نفسها في المصدر (ملخص og:description + مسلسلات
 *      أخرى مذكورة في الصفحة) — احتياطي أخير عندما يتعذّر الوصول إلى
 *      AniList وJikan من Cloudflare Workers. الملخص من صفحة المصدر نفسها
 *      فهو ملخص العمل فعلاً؛ أما "الأعمال المرتبطة" هنا فهي مسلسلات أخرى
 *      ظهرت في صفحة المصدر نفسها، لا علاقات مصنّفة.
 *
 * قاعدة صارمة: لا نخترع شيئاً أبداً. يُقبل أول تطابق عنوان بتشابه كافٍ فقط،
 * وإن لم يوجد تطابق واثق يُرجع { matched: false } فتعرض الواجهة لا شيء
 * في هذه الأقسام بدل بيانات مخترعة. كل الحقول اختيارية — يُعرض فقط ما
 * أعاده المصدر فعلاً.
 */

import { fetchProviderSeries, seriesSearchQuery } from "./catalog.js";

const ANILIST_URL = "https://graphql.anilist.co";
const JIKAN_URL = "https://api.jikan.moe/v4";
const REQUEST_TIMEOUT_MS = 8000;
const MIN_TITLE_SIMILARITY = 0.75;

/**
 * تطبيع عنوان للمقارنة: صغير، بلا تشكيل/علامات، بلا رموز.
 */
export function normalizeTitle(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\u0600-\u06ff]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * تشابه عنوانين بين 0 و1: تطابق تام = 1، احتواء = 0.9، وإلا Jaccard للكلمات.
 */
export function titleSimilarity(a, b) {
  const na = normalizeTitle(a);
  const nb = normalizeTitle(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  if (na.includes(nb) || nb.includes(na)) return 0.9;
  const tokensA = new Set(na.split(" "));
  const tokensB = new Set(nb.split(" "));
  let shared = 0;
  for (const token of tokensA) if (tokensB.has(token)) shared++;
  return shared / Math.max(tokensA.size, tokensB.size);
}

export function stripDescriptionHtml(value) {
  if (!value || typeof value !== "string") return null;
  const text = value
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();
  return text || null;
}

function cleanText(value) {
  const text = stripDescriptionHtml(value);
  return text && text.length > 3 ? text : null;
}

function cleanUrl(value) {
  return typeof value === "string" && /^https:\/\//.test(value) ? value : null;
}

function relatedEntry(id, title, format, status, episodes, coverImage) {
  return {
    id: id == null ? null : String(id),
    title: typeof title === "string" && title ? title : null,
    format: typeof format === "string" && format ? format : null,
    status: typeof status === "string" && status ? status : null,
    episodes: typeof episodes === "number" ? episodes : null,
    coverImage: cleanUrl(coverImage),
  };
}

const ANILIST_QUERY = `
query ($search: String) {
  Media(search: $search, type: ANIME) {
    id
    title { romaji english native }
    description(asHtml: false)
    format
    status
    episodes
    genres
    averageScore
    coverImage { large }
    relations {
      edges {
        relationType
        node {
          id
          title { romaji english }
          format
          status
          episodes
          coverImage { large }
        }
      }
    }
    recommendations(page: 1, perPage: 8) {
      nodes {
        mediaRecommendation {
          id
          title { romaji english }
          format
          episodes
          averageScore
          coverImage { large }
        }
      }
    }
  }
}`;

function anilistTitle(media) {
  const title = (media && media.title) || {};
  return title.english || title.romaji || title.native || "";
}

function parseAnilistMedia(media) {
  const edges = (((media || {}).relations || {}).edges) || [];
  const nextSeason = [];
  const previousSeason = [];
  const movies = [];
  const related = [];
  for (const edge of edges) {
    const node = (edge && edge.node) || {};
    const entry = relatedEntry(
      node.id,
      (node.title && (node.title.english || node.title.romaji)) || null,
      node.format,
      node.status,
      node.episodes,
      node.coverImage && node.coverImage.large
    );
    if (!entry.title) continue;
    const relationType = edge.relationType;
    if (relationType === "SEQUEL") nextSeason.push(entry);
    else if (relationType === "PREQUEL") previousSeason.push(entry);
    else if (node.format === "MOVIE") movies.push(entry);
    else related.push({ ...entry, relationType: typeof relationType === "string" ? relationType : null });
  }
  const recommendations = [];
  const recNodes = (((media || {}).recommendations || {}).nodes) || [];
  for (const node of recNodes) {
    const rec = (node && node.mediaRecommendation) || {};
    if (!rec.id) continue;
    recommendations.push(
      relatedEntry(
        rec.id,
        (rec.title && (rec.title.english || rec.title.romaji)) || null,
        rec.format,
        null,
        rec.episodes,
        rec.coverImage && rec.coverImage.large
      )
    );
  }
  return {
    matched: true,
    source: "anilist",
    matchedTitle: anilistTitle(media),
    synopsis: cleanText(media && media.description),
    format: (media && media.format) || null,
    status: (media && media.status) || null,
    episodes: typeof media.episodes === "number" ? media.episodes : null,
    genres: Array.isArray(media.genres) ? media.genres.filter((g) => typeof g === "string") : [],
    score:
      typeof media.averageScore === "number" ? Math.round(media.averageScore) / 10 : null,
    coverImage: cleanUrl(media && media.coverImage && media.coverImage.large),
    nextSeason: nextSeason.slice(0, 4),
    previousSeason: previousSeason.slice(0, 4),
    movies: movies.slice(0, 8),
    related: related.slice(0, 8),
    recommendations: recommendations.filter((entry) => entry.title).slice(0, 8),
  };
}

async function fetchFromAnilist(title, fetchImpl) {
  const response = await fetchImpl(ANILIST_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ query: ANILIST_QUERY, variables: { search: title } }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error("AniList HTTP " + response.status);
  }
  const data = await response.json();
  const media = data && data.data && data.data.Media;
  if (!media || !media.id) return { matched: false, source: "anilist", reason: "no-result" };
  const foundTitle = anilistTitle(media);
  if (titleSimilarity(title, foundTitle) < MIN_TITLE_SIMILARITY) {
    return { matched: false, source: "anilist", reason: "title-mismatch", foundTitle };
  }
  return parseAnilistMedia(media);
}

function jikanTitle(item) {
  return (item && (item.title_english || item.title)) || "";
}

function parseJikanFull(item, relations, recommendations) {
  const nextSeason = [];
  const previousSeason = [];
  const related = [];
  for (const rel of Array.isArray(relations) ? relations : []) {
    const relation = rel && rel.relation;
    const entries = Array.isArray(rel.entry) ? rel.entry : [];
    for (const entry of entries) {
      if (!entry || entry.type !== "anime" || !entry.name) continue;
      const item = relatedEntry(entry.mal_id, entry.name, null, null, null, null);
      if (relation === "Sequel") nextSeason.push(item);
      else if (relation === "Prequel") previousSeason.push(item);
      else related.push({ ...item, relationType: typeof relation === "string" ? relation : null });
    }
  }
  return {
    matched: true,
    source: "jikan",
    matchedTitle: jikanTitle(item),
    synopsis: cleanText(item && item.synopsis),
    format: (item && item.type) || null,
    status: (item && item.status) || null,
    episodes: typeof item.episodes === "number" ? item.episodes : null,
    genres: Array.isArray(item.genres)
      ? item.genres.map((genre) => genre && genre.name).filter((name) => typeof name === "string")
      : [],
    score: typeof item.score === "number" ? item.score : null,
    coverImage: cleanUrl(item && item.images && item.images.jpg && item.images.jpg.large_image_url),
    nextSeason: nextSeason.slice(0, 4),
    previousSeason: previousSeason.slice(0, 4),
    movies: [],
    related: related.slice(0, 8),
    recommendations: (Array.isArray(recommendations) ? recommendations : [])
      .map((rec) => {
        const entry = (rec && rec.entry) || {};
        return relatedEntry(
          entry.mal_id,
          entry.title,
          null,
          null,
          null,
          entry.images && entry.images.jpg && entry.images.jpg.image_url
        );
      })
      .filter((entry) => entry.title)
      .slice(0, 8),
  };
}

async function fetchFromJikan(title, fetchImpl) {
  const searchUrl =
    JIKAN_URL + "/anime?q=" + encodeURIComponent(title) + "&limit=5&order_by=members&sort=desc";
  const searchResponse = await fetchImpl(searchUrl, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!searchResponse.ok) {
    throw new Error("Jikan HTTP " + searchResponse.status);
  }
  const searchData = await searchResponse.json();
  const candidates = Array.isArray(searchData.data) ? searchData.data : [];
  let chosen = null;
  for (const candidate of candidates) {
    if (titleSimilarity(title, jikanTitle(candidate)) >= MIN_TITLE_SIMILARITY) {
      chosen = candidate;
      break;
    }
  }
  if (!chosen || !chosen.mal_id) {
    return { matched: false, source: "jikan", reason: "no-result" };
  }
  const [fullResponse, recResponse] = await Promise.all([
    fetchImpl(JIKAN_URL + "/anime/" + chosen.mal_id + "/full", {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    }),
    fetchImpl(JIKAN_URL + "/anime/" + chosen.mal_id + "/recommendations", {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    }),
  ]);
  if (!fullResponse.ok) {
    throw new Error("Jikan full HTTP " + fullResponse.status);
  }
  const fullData = await fullResponse.json();
  const item = (fullData && fullData.data) || chosen;
  let recommendations = [];
  if (recResponse.ok) {
    try {
      const recData = await recResponse.json();
      recommendations = Array.isArray(recData.data) ? recData.data : [];
    } catch {
      recommendations = [];
    }
  }
  return parseJikanFull(item, item.relations || [], recommendations);
}


/**
 * Kitsu: يعمل من مخرج الـ Worker بينما AniList/Jikan محجوبان.
 * علاقات حقيقية مصنّفة (prequel/sequel) مع بوسترات.
 */
async function fetchFromKitsu(title, fetchImpl) {
  const searchUrl =
    "https://kitsu.io/api/edge/anime?filter[text]=" + encodeURIComponent(title) + "&page[limit]=5";
  const searchResponse = await fetchImpl(searchUrl, {
    headers: { Accept: "application/vnd.api+json" },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!searchResponse.ok) throw new Error("Kitsu HTTP " + searchResponse.status);
  const searchData = await searchResponse.json();
  const candidates = Array.isArray(searchData.data) ? searchData.data : [];
  let chosen = null;
  for (const candidate of candidates) {
    const attrs = (candidate && candidate.attributes) || {};
    const names = [attrs.canonicalTitle, attrs.titles && attrs.titles.en_jp, attrs.titles && attrs.titles.en].filter(Boolean);
    if (names.some((name) => titleSimilarity(title, name) >= MIN_TITLE_SIMILARITY)) {
      chosen = candidate;
      break;
    }
  }
  if (!chosen || !chosen.id) return { matched: false, source: "kitsu", reason: "no-result" };
  const relResponse = await fetchImpl(
    "https://kitsu.io/api/edge/anime/" + chosen.id + "/media-relationships?include=destination&page[limit]=20",
    { headers: { Accept: "application/vnd.api+json" }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }
  );
  const nextSeason = [];
  const previousSeason = [];
  const movies = [];
  const related = [];
  if (relResponse.ok) {
    const relData = await relResponse.json();
    const included = new Map((Array.isArray(relData.included) ? relData.included : []).map((item) => [String(item.id), item]));
    for (const rel of Array.isArray(relData.data) ? relData.data : []) {
      const destRef = rel && rel.relationships && rel.relationships.destination && rel.relationships.destination.data;
      if (!destRef || destRef.type !== "anime") continue;
      const dest = included.get(String(destRef.id));
      const attrs = (dest && dest.attributes) || {};
      const entry = relatedEntry(
        destRef.id,
        attrs.canonicalTitle || null,
        attrs.subtype ? String(attrs.subtype).toUpperCase() : null,
        attrs.status || null,
        typeof attrs.episodeCount === "number" ? attrs.episodeCount : null,
        attrs.posterImage && (attrs.posterImage.small || attrs.posterImage.medium)
      );
      if (!entry.title) continue;
      const role = rel.attributes && rel.attributes.role;
      if (role === "sequel") nextSeason.push(entry);
      else if (role === "prequel") previousSeason.push(entry);
      else if (entry.format === "MOVIE") movies.push(entry);
      else related.push({ ...entry, relationType: typeof role === "string" ? role : null });
    }
  }
  const attrs = chosen.attributes || {};
  const rating = Number.parseFloat(attrs.averageRating);
  return {
    matched: true,
    source: "kitsu",
    matchedTitle: attrs.canonicalTitle || title,
    synopsis: cleanText(attrs.synopsis),
    format: attrs.subtype ? String(attrs.subtype).toUpperCase() : null,
    status: attrs.status || null,
    episodes: typeof attrs.episodeCount === "number" ? attrs.episodeCount : null,
    genres: [],
    score: Number.isFinite(rating) ? Math.round(rating) / 10 : null,
    coverImage: cleanUrl(attrs.posterImage && (attrs.posterImage.small || attrs.posterImage.medium)),
    nextSeason: nextSeason.slice(0, 4),
    previousSeason: previousSeason.slice(0, 4),
    movies: movies.slice(0, 8),
    related: related.slice(0, 8),
    recommendations: [],
  };
}

/**
 * احتياطي أخير: ملخص العمل ومسلسلات أخرى من صفحة المسلسل نفسها في المصدر.
 * يعمل حتى عندما يُحجب AniList وJikan من Cloudflare Workers، لأن المصادر
 * نفسها هي التي يقرأها AniDoa أصلاً.
 */
async function fetchFromProvider(title, providerId, sourceUrl, fetchImpl) {
  // WIT الأصلي من متصفح الزائر فقط — الخادم لا يجلبه أبداً.
  if (providerId !== "animxin" || !sourceUrl) return { matched: false, source: "provider", reason: "no-source" };
  const series = await fetchProviderSeries(providerId, sourceUrl, fetchImpl);
  const synopsis =
    typeof series.synopsis === "string" && series.synopsis.trim().length > 3
      ? series.synopsis.trim()
      : null;
  // لا "أعمال مرتبطة" من صفحة المصدر: ما يظهر فيها مسلسلات عشوائية
  // لا علاقات حقيقية (شكوى المالك 2026-12-13) — الملخص فقط.
  const related = [];
  if (!synopsis) return { matched: false, source: "provider", reason: "no-content" };
  return {
    matched: true,
    source: "provider",
    matchedTitle: series.title || title,
    synopsis,
    format: series.type || null,
    status: series.status || null,
    episodes: typeof series.episodeCount === "number" ? series.episodeCount : null,
    genres: [],
    score: null,
    coverImage: cleanUrl(series.thumbnail),
    nextSeason: [],
    previousSeason: [],
    movies: [],
    related,
    recommendations: [],
  };
}

/**
 * جلب علاقات مسلسل بالعنوان: AniList أولاً، ثم Jikan، ثم صفحة المصدر نفسها.
 * يُرجع { matched: false, reason } عند غياب تطابق واثق أو فشل المصادر كلها.
 * providerHint اختياري: { providerId, sourceUrl } لصفحة المسلسل في المصدر.
 */
export async function fetchSeriesRelations(title, fetchImpl = fetch, providerHint) {
  // نفس تجريد الغلاف العربي المستعمل في بحث البدائل: عنوان قديم
  // مخزّن "جميع حلقات انمي X مترجمة اون لاين" كان يفشل في مطابقة
  // Kitsu/AniList (تشابه منخفض) فتختفي المواسم السابقة/التالية كلها.
  const query = seriesSearchQuery(typeof title === "string" ? title.trim().slice(0, 200) : "");
  if (query.length < 2) return { matched: false, reason: "title-too-short" };
  let mismatch = null;
  try {
    const anilist = await fetchFromAnilist(query, fetchImpl);
    if (anilist.matched) return anilist;
    if (anilist.reason === "title-mismatch") {
      // AniList وجد عملاً آخر — لا نجرّب Jikan بعنوان قد يطابق الخطأ نفسه،
      // لكن صفحة المصدر نفسها آمنة لأنها صفحة العمل المطلوب بالذات.
      mismatch = anilist;
    }
  } catch (error) {
    console.error("[AniDoa] AniList relations failed:", error && error.message);
  }
  if (!mismatch) {
    try {
      const jikan = await fetchFromJikan(query, fetchImpl);
      if (jikan.matched) return jikan;
    } catch (error) {
      console.error("[AniDoa] Jikan relations failed:", error && error.message);
    }
  }
  try {
    const kitsu = await fetchFromKitsu(query, fetchImpl);
    if (kitsu.matched) return kitsu;
  } catch (error) {
    console.error("[AniDoa] Kitsu relations failed:", error && error.message);
  }
  if (providerHint && providerHint.providerId && providerHint.sourceUrl) {
    try {
      const provider = await fetchFromProvider(query, providerHint.providerId, providerHint.sourceUrl, fetchImpl);
      if (provider.matched) return provider;
    } catch (error) {
      console.error("[AniDoa] Provider relations failed:", error && error.message);
    }
  }
  if (mismatch) return mismatch;
  return { matched: false, reason: "sources-unavailable" };
}
