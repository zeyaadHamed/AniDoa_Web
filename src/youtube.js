/**
 * AniDoa — youtube.js
 * جلب قوائم تشغيل يوتيوب بدون مفتاح YouTube Data API.
 *
 * لماذا: إضافة مسلسل من يوتيوب كانت تتطلب YOUTUBE_API_KEY، فكان مسار يوتيوب
 * كله ميتاً عند غياب المفتاح (لا مسلسلات يوتيوب، لا مشغلات يوتيوب).
 * الآن الترتيب:
 *   1) YouTube Data API إن كان المفتاح مضبوطاً (الأكثر موثوقية).
 *   2) Piped API — نقاط نهاية عامة /playlists/{id} بلا مفتاح، مع تدوير السيرفرات.
 *   3) YouTube Innertube browse — نفس المفتاح العام المضمّن في تطبيقات يوتيوب
 *      المستخدم في subtitles.js، مع بحث عميق عن عناصر الفيديو (لا يعتمد على
 *      بنية JSON محددة قد تتغير) وصفحات continuation.
 */

import { fetchWithTimeout } from "./subtitles.js";

const INNERTUBE_API_KEY = "AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8";
const INNERTUBE_BROWSE_URL = "https://www.youtube.com/youtubei/v1/browse?key=" + INNERTUBE_API_KEY;

const PIPED_SERVERS = [
  "https://pipedapi.kavin.rocks",
  "https://pipedapi-libre.kavin.rocks",
];

const MAX_EPISODES = 500;
const MAX_BROWSE_PAGES = 12;

/**
 * استخراج videoId من رابط مشاهدة يوتيوب (/watch?v=... أو youtu.be/...).
 */
export function extractVideoIdFromUrl(url) {
  if (!url || typeof url !== "string") return null;
  const watch = url.match(/[?&]v=([A-Za-z0-9_-]{11})/);
  if (watch) return watch[1];
  const short = url.match(/youtu\.be\/([A-Za-z0-9_-]{11})/);
  if (short) return short[1];
  return null;
}

/**
 * تحليل رد Piped /playlists/{id}.
 * يقبل videos أو relatedStreams، وكل عنصر قد يحمل videoId أو url.
 */
export function parsePipedPlaylist(data) {
  if (!data || typeof data !== "object") return null;
  const items = Array.isArray(data.videos)
    ? data.videos
    : Array.isArray(data.relatedStreams)
      ? data.relatedStreams
      : null;
  if (!items) return null;
  const episodes = [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const videoId =
      (typeof item.videoId === "string" && /^[A-Za-z0-9_-]{11}$/.test(item.videoId) ? item.videoId : null) ||
      extractVideoIdFromUrl(item.url || "");
    if (!videoId) continue;
    const thumb =
      (typeof item.thumbnail === "string" && item.thumbnail) ||
      (Array.isArray(item.thumbnails) && item.thumbnails.length
        ? item.thumbnails[item.thumbnails.length - 1].url || ""
        : "") ||
      "";
    episodes.push({
      videoId,
      title: typeof item.title === "string" && item.title ? item.title : "حلقة بدون عنوان",
      thumbnail: thumb,
      position: episodes.length,
      publishedAt: typeof item.uploadedDate === "string" ? item.uploadedDate : "",
    });
  }
  return {
    title: typeof data.name === "string" && data.name ? data.name : "مسلسل بدون عنوان",
    thumbnail: (episodes[0] && episodes[0].thumbnail) || "",
    episodes,
    totalAvailable: typeof data.videoCount === "number" ? data.videoCount : episodes.length,
  };
}

async function fetchPlaylistViaPiped(playlistId) {
  let lastError = null;
  for (const server of PIPED_SERVERS) {
    try {
      const response = await fetchWithTimeout(server + "/playlists/" + encodeURIComponent(playlistId), {}, 10000);
      if (!response.ok) {
        lastError = new Error("Piped " + server + " HTTP " + response.status);
        continue;
      }
      const data = await response.json();
      const parsed = parsePipedPlaylist(data);
      if (!parsed || parsed.episodes.length === 0) {
        lastError = new Error("Piped " + server + ": قائمة التشغيل فارغة أو بلا حلقات");
        continue;
      }
      return { ...parsed, source: "piped" };
    } catch (e) {
      lastError = e;
      console.error("[AniDoa] Piped playlist " + server + " failed:", e && e.message);
    }
  }
  throw lastError || new Error("فشلت كل سيرفرات Piped");
}

/**
 * استخراج نص العنوان من بنية runs الخاصة بيوتيوب.
 */
function runsText(node) {
  if (!node) return "";
  if (typeof node === "string") return node;
  if (Array.isArray(node.runs)) return node.runs.map((run) => (run && run.text) || "").join("");
  if (typeof node.simpleText === "string") return node.simpleText;
  return "";
}

/**
 * بحث عميق في JSON عن كل عناصر playlistVideoRenderer، مع جمع videoId
 * والعنوان وأفضل صورة مصغرة. لا يعتمد على مسار محدد داخل الرد.
 */
export function extractPlaylistVideos(root) {
  const episodes = [];
  const seen = new Set();
  const stack = [root];
  while (stack.length) {
    const node = stack.pop();
    if (!node || typeof node !== "object") continue;
    if (Array.isArray(node)) {
      for (let i = node.length - 1; i >= 0; i--) stack.push(node[i]);
      continue;
    }
    const renderer = node.playlistVideoRenderer;
    if (renderer && typeof renderer === "object") {
      const videoId = renderer.videoId;
      if (typeof videoId === "string" && /^[A-Za-z0-9_-]{11}$/.test(videoId) && !seen.has(videoId)) {
        seen.add(videoId);
        const thumbnails = (renderer.thumbnail && renderer.thumbnail.thumbnails) || [];
        const thumb = thumbnails.length ? thumbnails[thumbnails.length - 1].url || "" : "";
        episodes.push({
          videoId,
          title: runsText(renderer.title) || "حلقة بدون عنوان",
          thumbnail: thumb,
          position: episodes.length,
          publishedAt: "",
        });
      }
    }
    for (const key of Object.keys(node)) stack.push(node[key]);
  }
  return episodes;
}

/**
 * بحث عميق عن أول continuation token صالح للصفحات التالية.
 */
export function findContinuationToken(root) {
  const stack = [root];
  while (stack.length) {
    const node = stack.pop();
    if (!node || typeof node !== "object") continue;
    if (Array.isArray(node)) {
      for (let i = node.length - 1; i >= 0; i--) stack.push(node[i]);
      continue;
    }
    const command = node.continuationCommand;
    if (command && typeof command.token === "string" && command.token) {
      return command.token;
    }
    if (typeof node.token === "string" && node.token && node.continuationEndpoint) {
      return node.token;
    }
    for (const key of Object.keys(node)) stack.push(node[key]);
  }
  return null;
}

function extractBrowseTitle(root) {
  const stack = [root];
  while (stack.length) {
    const node = stack.pop();
    if (!node || typeof node !== "object") continue;
    if (Array.isArray(node)) {
      for (let i = node.length - 1; i >= 0; i--) stack.push(node[i]);
      continue;
    }
    const header = node.playlistHeaderRenderer;
    if (header && typeof header === "object") {
      const title = runsText(header.title);
      if (title) return title;
    }
    for (const key of Object.keys(node)) stack.push(node[key]);
  }
  return "";
}

async function postInnertubeBrowse(body) {
  const response = await fetchWithTimeout(
    INNERTUBE_BROWSE_URL,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "com.google.android.youtube/19.09.37 (Linux; U; Android 11) gzip",
        Accept: "application/json",
      },
      body: JSON.stringify(body),
    },
    10000
  );
  if (!response.ok) {
    throw new Error("Innertube browse HTTP " + response.status);
  }
  return response.json();
}

async function fetchPlaylistViaInnertube(playlistId) {
  const client = {
    clientName: "ANDROID",
    clientVersion: "19.09.37",
    androidSdkVersion: 30,
    hl: "en",
    gl: "US",
  };
  let data = await postInnertubeBrowse({
    context: { client },
    browseId: "VL" + playlistId,
  });
  const title = extractBrowseTitle(data) || "مسلسل بدون عنوان";
  const episodes = [];
  const seen = new Set();
  let pages = 0;
  while (data && pages < MAX_BROWSE_PAGES && episodes.length < MAX_EPISODES) {
    pages++;
    for (const episode of extractPlaylistVideos(data)) {
      if (seen.has(episode.videoId)) continue;
      seen.add(episode.videoId);
      episode.position = episodes.length;
      episodes.push(episode);
      if (episodes.length >= MAX_EPISODES) break;
    }
    if (episodes.length >= MAX_EPISODES) break;
    const token = findContinuationToken(data);
    if (!token) break;
    data = await postInnertubeBrowse({ context: { client }, continuation: token });
  }
  if (episodes.length === 0) {
    throw new Error("Innertube: لم أجد حلقات في قائمة التشغيل");
  }
  return {
    title,
    thumbnail: (episodes[0] && episodes[0].thumbnail) || "",
    episodes,
    totalAvailable: episodes.length,
    source: "innertube",
  };
}

/**
 * جلب قائمة تشغيل يوتيوب كاملة بدون مفتاح Data API.
 * الترتيب: Piped أولاً (أبسط)، ثم Innertube browse.
 * يُرجع {title, thumbnail, episodes, totalAvailable, totalFetched, source}.
 */
export async function fetchYouTubePlaylistKeyless(playlistId) {
  try {
    const piped = await fetchPlaylistViaPiped(playlistId);
    return { ...piped, totalFetched: piped.episodes.length };
  } catch (pipedError) {
    console.error("[AniDoa] Piped playlist failed:", pipedError && pipedError.message);
  }
  const innertube = await fetchPlaylistViaInnertube(playlistId);
  return { ...innertube, totalFetched: innertube.episodes.length };
}
