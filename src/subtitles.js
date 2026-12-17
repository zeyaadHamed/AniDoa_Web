/**
 * AniDoa — subtitles.js
 * سحب ملفات الترجمة الإنجليزية وتحويلها إلى cues، ومطابقة حلقة مع فيديو
 * يوتيوب لسحب ترجمته.
 *
 * قاعدة المصادر (قرار صاحب الموقع):
 * - WIT يوفر ترجمة عربية أصلية مدمجة في مشغل المصدر نفسه —
 *   تُفعَّل مباشرة من المشغل ولا تحتاج أي ترجمة ذكاء اصطناعي.
 * - AnimeXin وحدها تحتاج سحب ملف ترجمة وترجمته: عربيته آلية، ومعظم
 *   حلقاته Hardsub إنجليزي/إندونيسي بلا ملف ترجمة. لحلقات AnimeXin
 *   نطابق الحلقة مع فيديو يوتيوب (بالعنوان ورقم الحلقة) ونسحب ترجمته
 *   الإنجليزية عبر Innertube/Invidious/Supadata ثم تترجمها Gemini.
 *   هذا المسار مصدر ترجمة فقط — ليس مصدر فيديو ولا مشغلاً: يوتيوب أُزيل
 *   كمصدر فيديو وكمشغل من كل AniDoa.
 *
 * لا يوجد سحب تلقائي إلا لحلقات AnimeXin؛ باقي الحلقات تعتمد على الترجمة
 * المحفوظة في KV أو رفع ملف SRT/VTT يدوياً (POST /api/translate-manual).
 */

// مفتاح Innertube العام المضمّن في تطبيقات يوتيوب (ليس مفتاحاً سرياً خاصاً بالمستخدم)
const INNERTUBE_API_KEY = "AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8";
// يوتيوب قد يحجب طلبات Innertube من عناوين Cloudflare (مثبت بالتجربة
// الحية 2026-12-08: نفس الطلب ينجح من سيرفر عادي ويفشل من الـ Worker) —
// تُجرَّب مضيفات Innertube بالترتيب، ويُسجَّل أيها نجح في debug.
const INNERTUBE_HOSTS = ["https://www.youtube.com", "https://youtubei.googleapis.com"];
const INVIDIOUS_SERVERS = [
  "https://inv.nadeko.net",
  "https://invidious.privacyredirect.com",
  "https://iv.datura.network",
];

/**
 * حاوية تشخيص لمسار الترجمة: أي خطوة فشلت وأين — تُعرض في استجابة
 * /api/subtitles عند طلبها صراحة (?debug=1) فقط، ولا تظهر في واجهة الزائر.
 * الشكل: { search: [{query, source, status, count, error, host}], captions: [{level, status, error, host}] }
 */
export function createSubtitleDebug() {
  return { search: [], captions: [], candidates: [], translation: null };
}

function debugRecord(debug, section, entry) {
  if (!debug || !Array.isArray(debug[section])) return;
  debug[section].push(entry);
}

export class NoSubtitlesError extends Error {
  constructor(message) {
    super(message || "لا توجد ترجمة إنجليزية متاحة لهذه الحلقة");
    this.name = "NoSubtitlesError";
    this.code = "NO_SUBTITLES";
  }
}

/**
 * fetch مع مهلة زمنية (Timeout) عبر AbortController.
 */
export async function fetchWithTimeout(url, options, timeoutMs) {
  const timeout = timeoutMs || 8000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(url, { ...(options || {}), signal: controller.signal });
    return response;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * تحويل توقيت SRT/VTT مثل "00:01:23,456" أو "01:23.456" إلى ثوانٍ.
 */
export function srtTimeToSeconds(timeStr) {
  if (!timeStr || typeof timeStr !== "string") return 0;
  const cleaned = timeStr.trim().replace(",", ".");
  const parts = cleaned.split(":");
  let seconds = 0;
  if (parts.length === 3) {
    seconds = parseInt(parts[0], 10) * 3600 + parseInt(parts[1], 10) * 60 + parseFloat(parts[2]);
  } else if (parts.length === 2) {
    seconds = parseInt(parts[0], 10) * 60 + parseFloat(parts[1]);
  } else {
    seconds = parseFloat(parts[0]);
  }
  if (Number.isNaN(seconds) || seconds < 0) return 0;
  return Math.round(seconds * 1000) / 1000;
}

/**
 * تنظيف نص الترجمة: إزالة وسوم HTML، فك كيانات HTML، إزالة أسطر فارغة.
 */
export function cleanCueText(text) {
  if (!text || typeof text !== "string") return "";
  let out = text;
  out = out.replace(/<[^>]*>/g, "");
  out = out.replace(/&amp;/g, "&");
  out = out.replace(/&lt;/g, "<");
  out = out.replace(/&gt;/g, ">");
  out = out.replace(/&quot;/g, '"');
  out = out.replace(/&#39;/g, "'");
  out = out.replace(/&nbsp;/g, " ");
  out = out.replace(/\{\[^}]*\}/g, "");
  out = out.replace(/\s+/g, " ").trim();
  return out;
}

/**
 * دمج وحذف التكرار: حذف الأسطر الفارغة، دمج الأسطر بنفس التوقيت، ترتيب حسب البداية.
 */
export function dedupeAndSortCues(cues) {
  if (!Array.isArray(cues)) return [];
  const cleaned = [];
  for (const cue of cues) {
    if (!cue) continue;
    const start = Number(cue.start);
    const end = Number(cue.end);
    const text = cleanCueText(cue.text || "");
    if (!text) continue;
    if (Number.isNaN(start) || Number.isNaN(end)) continue;
    if (end <= start) continue;
    cleaned.push({ start: Math.round(start * 1000) / 1000, end: Math.round(end * 1000) / 1000, text });
  }
  cleaned.sort((a, b) => a.start - b.start);
  const merged = [];
  for (const cue of cleaned) {
    const last = merged[merged.length - 1];
    if (last && last.start === cue.start && last.end === cue.end) {
      if (!last.text.includes(cue.text)) {
        last.text = (last.text + " " + cue.text).trim();
      }
      continue;
    }
    if (last && last.text === cue.text && cue.start - last.end < 0.3) {
      last.end = cue.end;
      continue;
    }
    merged.push({ ...cue });
  }
  return merged;
}

/**
 * تحليل ملف SRT كامل إلى مصفوفة cues.
 */
export function parseSRT(text) {
  if (!text || typeof text !== "string") return [];
  const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const blocks = normalized.split(/\n\s*\n/);
  const cues = [];
  for (const block of blocks) {
    const lines = block.split("\n").map((l) => l.trim()).filter(Boolean);
    if (lines.length < 2) continue;
    let timeLineIndex = 0;
    if (/^\d+$/.test(lines[0])) {
      timeLineIndex = 1;
    }
    if (timeLineIndex >= lines.length) continue;
    const timeLine = lines[timeLineIndex];
    const match = timeLine.match(/(.+?)\s*-->\s*(.+)/);
    if (!match) continue;
    const start = srtTimeToSeconds(match[1].trim());
    const end = srtTimeToSeconds(match[2].trim().split(/\s+/)[0]);
    const textLines = lines.slice(timeLineIndex + 1);
    const cueText = cleanCueText(textLines.join(" "));
    if (!cueText) continue;
    cues.push({ start, end, text: cueText });
  }
  return dedupeAndSortCues(cues);
}

/**
 * تحليل ملف WebVTT إلى مصفوفة cues.
 */
export function parseVTT(text) {
  if (!text || typeof text !== "string") return [];
  const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = normalized.split("\n");
  const cues = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i].trim();
    if (!line || line === "WEBVTT" || line.startsWith("NOTE") || line.startsWith("STYLE") || line.startsWith("REGION")) {
      i++;
      continue;
    }
    let timeLine = line;
    if (!timeLine.includes("-->")) {
      i++;
      if (i >= lines.length) break;
      timeLine = lines[i].trim();
      if (!timeLine.includes("-->")) continue;
    }
    const match = timeLine.match(/(.+?)\s*-->\s*(.+)/);
    if (!match) {
      i++;
      continue;
    }
    const start = srtTimeToSeconds(match[1].trim());
    const end = srtTimeToSeconds(match[2].trim().split(/\s+/)[0]);
    i++;
    const textParts = [];
    while (i < lines.length && lines[i].trim() !== "") {
      textParts.push(lines[i].trim());
      i++;
    }
    const cueText = cleanCueText(textParts.join(" "));
    if (cueText && end > start) {
      cues.push({ start, end, text: cueText });
    }
    i++;
  }
  return dedupeAndSortCues(cues);
}

/**
 * تحليل XML بصيغة YouTube TimedText.
 * مثال: <transcript><text start="1.2" dur="2.3">Hello</text>...</transcript>
 */
export function parseTimedTextXML(xmlText) {
  if (!xmlText || typeof xmlText !== "string") return [];
  const cues = [];
  const textTagRegex = /<text[^>]*start="([\d.]+)"[^>]*dur="([\d.]+)"[^>]*>([\s\S]*?)<\/text>/g;
  let match;
  while ((match = textTagRegex.exec(xmlText)) !== null) {
    const start = parseFloat(match[1]);
    const dur = parseFloat(match[2]);
    const text = cleanCueText(match[3] || "");
    if (!text || Number.isNaN(start) || Number.isNaN(dur)) continue;
    cues.push({ start, end: Math.round((start + dur) * 1000) / 1000, text });
  }
  if (cues.length === 0) {
    const altRegex = /<p[^>]*begin="([\d:.]+)"[^>]*end="([\d:.]+)"[^>]*>([\s\S]*?)<\/p>/g;
    while ((match = altRegex.exec(xmlText)) !== null) {
      const start = srtTimeToSeconds(match[1]);
      const end = srtTimeToSeconds(match[2]);
      const text = cleanCueText(match[3] || "");
      if (!text) continue;
      cues.push({ start, end, text });
    }
  }
  return dedupeAndSortCues(cues);
}

/**
 * تحليل JSON3 من يوتيوب: { events: [{ tStartMs, dDurationMs, segs: [{ utf8 }] }] }
 */
export function parseJson3(json3) {
  if (!json3 || !Array.isArray(json3.events)) return [];
  const cues = [];
  for (const event of json3.events) {
    if (!event || !Array.isArray(event.segs)) continue;
    if (typeof event.tStartMs !== "number") continue;
    const text = cleanCueText(event.segs.map((s) => (s && s.utf8) || "").join(""));
    if (!text) continue;
    const start = event.tStartMs / 1000;
    const durationMs = typeof event.dDurationMs === "number" ? event.dDurationMs : 2000;
    const end = (event.tStartMs + durationMs) / 1000;
    cues.push({ start: Math.round(start * 1000) / 1000, end: Math.round(end * 1000) / 1000, text });
  }
  return dedupeAndSortCues(cues);
}

/**
 * اختيار أفضل مسار ترجمة إنجليزي من قائمة captionTracks.
 * الأفضلية: en اليدوية، ثم en-US / en-GB، ثم a.en التلقائية.
 */
function pickEnglishTrack(captionTracks) {
  if (!Array.isArray(captionTracks) || captionTracks.length === 0) return null;
  const byCode = (code) => captionTracks.find((t) => t && t.languageCode === code);
  const startsWithEn = captionTracks.filter((t) => t && typeof t.languageCode === "string" && t.languageCode.startsWith("en"));
  if (startsWithEn.length === 0) return null;
  return (
    byCode("en") ||
    byCode("en-US") ||
    byCode("en-GB") ||
    startsWithEn.find((t) => !t.languageCode.startsWith("a.")) ||
    byCode("a.en") ||
    startsWithEn[0]
  );
}

/**
 * جلب محتوى مسار ترجمة من baseUrl: جرّب json3 أولاً ثم XML.
 * يُرسل User-Agent أندرويد يوتيوب لأن روابط timedtext الموقّعة قد
 * تردّ فارغة بدونه (مُثبت بالتجربة الحية 2026-12-08).
 */
async function fetchCaptionTrack(baseUrl) {
  const separator = baseUrl.includes("?") ? "&" : "?";
  const captionHeaders = {
    "User-Agent": "com.google.android.youtube/20.10.38 (Linux; U; Android 11) gzip",
  };
  try {
    const json3Response = await fetchWithTimeout(baseUrl + separator + "fmt=json3", { headers: captionHeaders }, 8000);
    if (json3Response.ok) {
      const json3Text = await json3Response.text();
      try {
        const json3 = JSON.parse(json3Text);
        const cues = parseJson3(json3);
        if (cues.length > 0) return cues;
      } catch (e) {
        // ليس JSON3 صالحاً — نكمل إلى XML
      }
    }
  } catch (e) {
    console.error("[AniDoa] fetch json3 failed:", e && e.message);
  }
  const xmlResponse = await fetchWithTimeout(baseUrl, { headers: captionHeaders }, 8000);
  if (!xmlResponse.ok) {
    throw new Error("فشل جلب مسار الترجمة: HTTP " + xmlResponse.status);
  }
  const xmlText = await xmlResponse.text();
  const trimmed = xmlText.trim();
  if (trimmed.startsWith("{")) {
    try {
      const json3 = JSON.parse(trimmed);
      const cues = parseJson3(json3);
      if (cues.length > 0) return cues;
    } catch (e) {
      // نكمل إلى XML
    }
  }
  if (trimmed.startsWith("WEBVTT")) {
    return parseVTT(trimmed);
  }
  const cues = parseTimedTextXML(xmlText);
  if (cues.length === 0) {
    throw new Error("مسار الترجمة فارغ أو بصيغة غير مدعومة");
  }
  return cues;
}

/**
 * المستوى 1: Innertube — محاولة بعميل واحد (android أو ios)، مع تجربة
 * مضيفي Innertube بالترتيب (www.youtube.com ثم youtubei.googleapis.com).
 */
async function tryInnertubeClient(videoId, clientName, debug) {
  const isAndroid = clientName === "ANDROID";
  // نسخ العميل المُثبتة بالتجربة الحية (2026-12-08): الإصدارات القديمة
  // 19.09.37 / 19.09.3 تردّ HTTP 400 "Precondition check failed" من يوتيوب.
  const client = isAndroid
    ? {
        clientName: "ANDROID",
        clientVersion: "20.10.38",
        androidSdkVersion: 30,
        hl: "en",
        gl: "US",
      }
    : {
        clientName: "IOS",
        clientVersion: "20.09.3",
        deviceMake: "Apple",
        deviceModel: "iPhone14,3",
        hl: "en",
        gl: "US",
        osName: "iOS",
        osVersion: "17.4.1",
      };
  const userAgent = isAndroid
    ? "com.google.android.youtube/20.10.38 (Linux; U; Android 11) gzip"
    : "com.google.ios.youtube/20.09.3 (iPhone14,3; U; CPU iOS 17_4_1 like Mac OS X)";
  const clientHeaderName = isAndroid ? "3" : "5";
  const clientHeaderVersion = isAndroid ? "20.10.38" : "20.09.3";
  const level = "innertube-" + clientName.toLowerCase();

  let lastError = null;
  for (const host of INNERTUBE_HOSTS) {
    try {
      const response = await fetchWithTimeout(
        host + "/youtubei/v1/player?key=" + INNERTUBE_API_KEY,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "User-Agent": userAgent,
            "X-YouTube-Client-Name": clientHeaderName,
            "X-YouTube-Client-Version": clientHeaderVersion,
            Accept: "application/json",
          },
          body: JSON.stringify({
            context: { client },
            videoId,
            playbackContext: { contentPlaybackContext: { vis: 0, splay: false, lact: 0, signatureTimestamp: 0 } },
            racyCheckOk: true,
            contentCheckOk: true,
          }),
        },
        10000
      );
      if (!response.ok) {
        throw new Error("Innertube " + clientName + " HTTP " + response.status);
      }
      const data = await response.json();
      const renderer = data && data.captions && data.captions.playerCaptionsTracklistRenderer;
      if (!renderer || !Array.isArray(renderer.captionTracks) || renderer.captionTracks.length === 0) {
        // أرفق حالة التشغيل ووجود مفتاح الترجمة بالخطأ: غياب المسارات
        // قد يكون حجباً إقليمياً أو فيديو بلا ترجمة أصلاً — التشخيص
        // يفرّق بينهما عند تسجيل الخطأ في مستوى المضيف.
        const noTracks = new Error("Innertube " + clientName + ": لا توجد مسارات ترجمة");
        noTracks.playability = (data && data.playabilityStatus && data.playabilityStatus.status) || null;
        noTracks.hasCaptionsKey = !!(data && data.captions);
        throw noTracks;
      }
      const track = pickEnglishTrack(renderer.captionTracks);
      if (!track || !track.baseUrl) {
        throw new Error("Innertube " + clientName + ": لا يوجد مسار إنجليزي");
      }
      const cues = await fetchCaptionTrack(track.baseUrl);
      if (cues.length === 0) {
        throw new Error("Innertube " + clientName + ": مسار الترجمة فارغ");
      }
      debugRecord(debug, "captions", { level, host, status: "ok", cues: cues.length });
      return cues;
    } catch (e) {
      lastError = e;
      debugRecord(debug, "captions", {
        level,
        host,
        status: "error",
        error: (e && e.message) || String(e),
        ...(e && e.playability !== undefined ? { playability: e.playability, hasCaptionsKey: e.hasCaptionsKey } : {}),
      });
    }
  }
  throw lastError || new Error("Innertube " + clientName + " failed on all hosts");
}

/**
 * المستوى 1: Innertube — Android ثم iOS.
 */
async function fetchViaInnertube(videoId, debug) {
  try {
    const cues = await tryInnertubeClient(videoId, "ANDROID", debug);
    return { cues, source: "innertube" };
  } catch (androidError) {
    console.error("[AniDoa] Innertube Android failed:", androidError && androidError.message);
  }
  const cues = await tryInnertubeClient(videoId, "IOS", debug);
  return { cues, source: "innertube" };
}

/**
 * المستوى 1.5: TimedText المباشر — لا يحتاج Innertube ولا مفتاحاً، فقط
 * معرّف الفيديو. يُجرَّب المسار اليدوي ثم التلقائي (kind=asr). قد يردّ
 * فارغاً (200 مع 0 بايت) إن لم تتوفر ترجمة إنجليزية لهذا الفيديو.
 */
async function fetchViaTimedText(videoId, debug) {
  const variants = [
    "https://www.youtube.com/api/timedtext?v=" + encodeURIComponent(videoId) + "&lang=en",
    "https://www.youtube.com/api/timedtext?v=" + encodeURIComponent(videoId) + "&lang=en&kind=asr",
  ];
  let lastError = null;
  for (const baseUrl of variants) {
    try {
      const cues = await fetchCaptionTrack(baseUrl);
      if (!cues || cues.length === 0) {
        throw new Error("TimedText: مسار الترجمة فارغ");
      }
      debugRecord(debug, "captions", { level: "timedtext", status: "ok", cues: cues.length, variant: baseUrl.includes("kind=asr") ? "asr" : "manual" });
      return { cues, source: "timedtext" };
    } catch (e) {
      lastError = e;
      debugRecord(debug, "captions", { level: "timedtext", status: "error", error: (e && e.message) || String(e), variant: baseUrl.includes("kind=asr") ? "asr" : "manual" });
    }
  }
  throw lastError || new Error("TimedText failed");
}

/**
 * المستوى 2: Invidious — تدوير بين 3 سيرفرات.
 */
async function fetchViaInvidious(videoId, debug) {
  let lastError = null;
  for (const server of INVIDIOUS_SERVERS) {
    try {
      const response = await fetchWithTimeout(server + "/api/v1/videos/" + encodeURIComponent(videoId), {}, 8000);
      if (!response.ok) {
        lastError = new Error("Invidious " + server + " HTTP " + response.status);
        debugRecord(debug, "captions", { level: "invidious", host: server, status: "error", error: lastError.message });
        continue;
      }
      const data = await response.json();
      const captions = data && data.captions;
      if (!Array.isArray(captions) || captions.length === 0) {
        lastError = new Error("Invidious " + server + ": لا توجد ترجمات");
        debugRecord(debug, "captions", { level: "invidious", host: server, status: "error", error: lastError.message });
        continue;
      }
      const enCap =
        captions.find((c) => c && (c.languageCode === "en" || c.languageCode === "en-US")) ||
        captions.find((c) => c && typeof c.languageCode === "string" && c.languageCode.startsWith("en"));
      if (!enCap || !enCap.url) {
        lastError = new Error("Invidious " + server + ": لا توجد ترجمة إنجليزية");
        debugRecord(debug, "captions", { level: "invidious", host: server, status: "error", error: lastError.message });
        continue;
      }
      const captionUrl = enCap.url.startsWith("http") ? enCap.url : server + enCap.url;
      const subResponse = await fetchWithTimeout(captionUrl, {}, 8000);
      if (!subResponse.ok) {
        lastError = new Error("Invidious subtitle fetch HTTP " + subResponse.status);
        debugRecord(debug, "captions", { level: "invidious", host: server, status: "error", error: lastError.message });
        continue;
      }
      const subText = await subResponse.text();
      let cues = [];
      if (subText.trim().startsWith("WEBVTT")) {
        cues = parseVTT(subText);
      } else if (subText.includes("<transcript") || subText.includes("<text")) {
        cues = parseTimedTextXML(subText);
      } else if (subText.trim().startsWith("{")) {
        try {
          cues = parseJson3(JSON.parse(subText));
        } catch (e) {
          cues = parseSRT(subText);
        }
      } else {
        cues = parseSRT(subText);
      }
      if (cues.length === 0) {
        lastError = new Error("Invidious " + server + ": ملف الترجمة فارغ");
        debugRecord(debug, "captions", { level: "invidious", host: server, status: "error", error: lastError.message });
        continue;
      }
      debugRecord(debug, "captions", { level: "invidious", host: server, status: "ok", cues: cues.length });
      return { cues, source: "invidious" };
    } catch (e) {
      lastError = e;
      debugRecord(debug, "captions", { level: "invidious", host: server, status: "error", error: (e && e.message) || String(e) });
      console.error("[AniDoa] Invidious " + server + " failed:", e && e.message);
    }
  }
  throw lastError || new Error("فشلت كل سيرفرات Invidious");
}

/**
 * المستوى 3: Supadata API (يتطلب SUPADATA_API_KEY).
 */
async function fetchViaSupadata(videoId, env, debug) {
  const apiKey = env && env.SUPADATA_API_KEY;
  if (!apiKey) {
    debugRecord(debug, "captions", { level: "supadata", status: "error", error: "Supadata غير مفعّل — لا يوجد SUPADATA_API_KEY" });
    throw new Error("Supadata غير مفعّل — لا يوجد SUPADATA_API_KEY");
  }
  const url =
    "https://api.supadata.ai/v1/youtube/transcript?videoId=" + encodeURIComponent(videoId) + "&lang=en";
  const response = await fetchWithTimeout(
    url,
    { headers: { "x-api-key": apiKey, Accept: "application/json" } },
    15000
  );
  if (!response.ok) {
    debugRecord(debug, "captions", { level: "supadata", status: "error", error: "Supadata HTTP " + response.status });
    throw new Error("Supadata HTTP " + response.status);
  }
  const data = await response.json();
  const items = (data && (data.content || data.transcript || data.data)) || [];
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error("Supadata: لا يوجد نص مفرّغ");
  }
  const cues = [];
  for (const item of items) {
    if (!item) continue;
    const text = cleanCueText(item.text || "");
    if (!text) continue;
    const offset = Number(item.offset ?? item.start ?? item.startMs ?? 0);
    const duration = Number(item.duration ?? item.dur ?? item.durationMs ?? 0);
    let start = offset;
    let end;
    if (typeof item.startMs === "number") start = item.startMs / 1000;
    if (typeof item.durationMs === "number") {
      end = start + item.durationMs / 1000;
    } else if (duration > 0) {
      end = start + (duration > 1000 ? duration / 1000 : duration);
    } else {
      end = start + 2;
    }
    if (end <= start) end = start + 2;
    cues.push({ start: Math.round(start * 1000) / 1000, end: Math.round(end * 1000) / 1000, text });
  }
  const cleaned = dedupeAndSortCues(cues);
  if (cleaned.length === 0) {
    debugRecord(debug, "captions", { level: "supadata", status: "error", error: "Supadata: النص المفرّغ فارغ بعد التنظيف" });
    throw new Error("Supadata: النص المفرّغ فارغ بعد التنظيف");
  }
  debugRecord(debug, "captions", { level: "supadata", status: "ok", cues: cleaned.length });
  return { cues: cleaned, source: "supadata" };
}

/**
 * بحث Invidious عن فيديو حلقة — احتياطي لمطابقة الفيديو عندما يفشل بحث
 * Innertube (مثلاً حجب يوتيوب لعناوين الـ Worker): سيرفرات Invidious
 * تجلب من يوتيوب من جانبها، فتبقى المطابقة ممكنة حتى لو حُجب Innertube.
 */
export async function searchInvidiousForEpisode(query, debug) {
  let lastError = null;
  for (const server of INVIDIOUS_SERVERS) {
    try {
      const response = await fetchWithTimeout(
        server + "/api/v1/search?q=" + encodeURIComponent(query) + "&type=video",
        {},
        8000
      );
      if (!response.ok) {
        lastError = new Error("Invidious search " + server + " HTTP " + response.status);
        debugRecord(debug, "search", { query, source: "invidious", host: server, status: "error", error: lastError.message });
        continue;
      }
      const data = await response.json();
      const items = (Array.isArray(data) ? data : [])
        .filter((item) => item && typeof item.videoId === "string" && /^[A-Za-z0-9_-]{11}$/.test(item.videoId))
        .map((item) => ({ videoId: item.videoId, title: item.title || "", url: "/watch?v=" + item.videoId }));
      debugRecord(debug, "search", { query, source: "invidious", host: server, status: "ok", count: items.length });
      if (items.length) return items;
      lastError = new Error("Invidious search " + server + ": لا نتائج");
    } catch (e) {
      lastError = e;
      debugRecord(debug, "search", { query, source: "invidious", host: server, status: "error", error: (e && e.message) || String(e) });
    }
  }
  throw lastError || new Error("فشل بحث Invidious");
}

/**
 * الدالة الرئيسية: سحب الترجمة الإنجليزية لفيديو يوتيوب مع Fallback متدرج.
 * الترتيب: Innertube → TimedText المباشر → Invidious → Supadata.
 * تُستخدم كمصدر ترجمة فقط لحلقات AnimeXin (بعد مطابقتها مع فيديو يوتيوب) —
 * لا تُستخدم كمصدر فيديو ولا مشغل. لا تتوقف أبداً بخطأ شبكة عابر —
 * تجرّب كل المستويات ثم ترمي NoSubtitlesError.
 */
export async function getEnglishSubtitles(videoId, env, debug) {
  if (!videoId || typeof videoId !== "string") {
    throw new NoSubtitlesError("معرّف الفيديو غير صالح");
  }

  try {
    const result = await fetchViaInnertube(videoId, debug);
    console.log("[AniDoa] Subtitles via innertube, cues=" + result.cues.length);
    return result;
  } catch (e) {
    console.error("[AniDoa] Level 1 Innertube failed:", e && e.message);
  }

  try {
    const result = await fetchViaTimedText(videoId, debug);
    console.log("[AniDoa] Subtitles via timedtext, cues=" + result.cues.length);
    return result;
  } catch (e) {
    console.error("[AniDoa] Level 1.5 TimedText failed:", e && e.message);
  }

  try {
    const result = await fetchViaInvidious(videoId, debug);
    console.log("[AniDoa] Subtitles via invidious, cues=" + result.cues.length);
    return result;
  } catch (e) {
    console.error("[AniDoa] Level 2 Invidious failed:", e && e.message);
  }

  try {
    const result = await fetchViaSupadata(videoId, env, debug);
    console.log("[AniDoa] Subtitles via supadata, cues=" + result.cues.length);
    return result;
  } catch (e) {
    console.error("[AniDoa] Level 3 Supadata failed:", e && e.message);
  }

  throw new NoSubtitlesError(
    "تعذّر العثور على ترجمة إنجليزية لهذه الحلقة. قد تكون الحلقة بدون ترجمة (Hardsub) أو حظر يوتيوب كل السيرفرات مؤقتاً."
  );
}

// ---------------------------------------------------------------------------
// تنظيف أسطر الترجمة المترجمة: إسقاط ما هو بوضوح قمامة/تذييل لا حوار.
// - سطر مكوّن من علامات ترقيم/أقواس فقط (مثل ")").
// - سطر تذييل (شكر/إعداد الترجمة/تابع) — من لقطات النهاية لا من الحوار.
// - كلمة واحدة ممدودة أكثر من 8 ثوانٍ (قطعة توقيت خاطئة من المصدر).
// الفلتر محافظ عمداً: سطر حوار قصير حقيقي لا يُحذف.
// ---------------------------------------------------------------------------
const GARBAGE_CREDIT_PATTERN = /(written by|\(continued|يتبع|الترجمة من إعداد|شكراً لكم على المشاهدة|thanks for watching)/i;

export function filterGarbageCues(cues) {
  if (!Array.isArray(cues)) return [];
  return cues.filter((cue) => {
    if (!cue) return false;
    const text = String(cue.text || "").trim();
    if (!text) return false;
    if (/^[\)\]\(\[\.,!؟…\s]*$/.test(text)) return false;
    if (GARBAGE_CREDIT_PATTERN.test(text)) return false;
    const words = text.split(/\s+/).filter(Boolean);
    const duration = Number(cue.end) - Number(cue.start);
    if (words.length === 1 && Number.isFinite(duration) && duration > 8) return false;
    return true;
  });
}

/**
 * إصدار مخزن الترجمة العربية المحفوظة (KV: sub:{videoId}).
 * يُرفع عند تغيير خط الترجمة جذرياً (تقسيم الجمل، قاموس جديد، إصلاح
 * التوقيتات) فتُعتبَر سجلات الترجمة الآلية القديمة بلا هذا الإصدار
 * متقادمة وتُعاد ترجمتها تلقائياً عند أول طلب — بلا حاجة لمسح KV يدوياً.
 * الترجمات اليدوية (source === "manual") مستثناة: يقدّمها المستخدم
 * نفسه فلا تُعاد ترجمتها أبداً.
 * v2: تقسيم الجمل + تطبيع التوقيتات (2026-12-08). v3: قاموس Wangshan
 * (الترجمات الآلية تنطق "الجبل الأرجواني" باسمه الصوتي Wangshan).
 */
export const SUB_CACHE_VERSION = 3;

/**
 * تطبيع توقيتات الأسطر: ترتيب حسب البداية، وقصّ النهاية عند بداية
 * السطر التالي وبحد أقصى maxSeconds — سطر واحد لا يبقى معلّقاً على
 * الشاشة 21 ثانية. تُحذف الأسطر ذات المدة الصفرية أو السالبة.
 */
export function normalizeCueTimings(cues, maxSeconds = 8) {
  if (!Array.isArray(cues)) return [];
  const max = Number.isFinite(maxSeconds) && maxSeconds > 0 ? maxSeconds : 8;
  const sorted = cues
    .filter((cue) => cue && Number.isFinite(Number(cue.start)) && Number.isFinite(Number(cue.end)))
    .map((cue) => ({ start: Number(cue.start), end: Number(cue.end), text: String(cue.text || "").trim() }))
    .sort((a, b) => a.start - b.start);
  const out = [];
  for (let i = 0; i < sorted.length; i++) {
    const cue = sorted[i];
    let end = cue.end;
    if (i + 1 < sorted.length) end = Math.min(end, sorted[i + 1].start);
    end = Math.min(end, cue.start + max);
    if (end <= cue.start) continue;
    out.push({ start: cue.start, end, text: cue.text });
  }
  return out;
}

/**
 * سحب ملف الترجمة العربية الخاص بفيديو Dailymotion (مسار "multi sub"):
 * واجهة Dailymotion العامة تسرد مسارات الترجمة؛ إن وُجد مسار ar يُسحب
 * ملف SRT الخاص به ويُحلَّل إلى cues. توقيتاته مضبوطة على الفيديو نفسه
 * (لا إزاحة)، ويُستخدم مرجعاً لمحاذاة ترجمة يوتيوب وللاختيار الافتراضي.
 */
export async function fetchDmArabicCues(dailymotionVideoId) {
  if (!dailymotionVideoId || typeof dailymotionVideoId !== "string") {
    throw new Error("معرّف فيديو Dailymotion غير صالح");
  }
  const listResponse = await fetchWithTimeout(
    "https://api.dailymotion.com/video/" + encodeURIComponent(dailymotionVideoId) + "/subtitles?fields=language,url&limit=30",
    {},
    8000
  );
  if (!listResponse.ok) {
    throw new Error("فشل سرد مسارات ترجمة Dailymotion: HTTP " + listResponse.status);
  }
  const listData = await listResponse.json();
  const entries = (listData && listData.list) || [];
  const arabic = entries.find((entry) => entry && entry.language === "ar" && typeof entry.url === "string" && entry.url);
  if (!arabic) {
    throw new Error("لا يوجد مسار عربي في فيديو Dailymotion هذا");
  }
  const srtResponse = await fetchWithTimeout(arabic.url, {}, 10000);
  if (!srtResponse.ok) {
    throw new Error("فشل سحب ملف الترجمة العربية: HTTP " + srtResponse.status);
  }
  const cues = parseSRT(await srtResponse.text());
  if (!cues.length) {
    throw new Error("ملف الترجمة العربية فارغ");
  }
  return cues;
}

/**
 * ملف ترجمة فيديو Dailymotion نفسه (حل المالك 2026-12-13: "ملفات
 * الترجمة مش معانا"): بيانات الفيديو العامة تسرد مسارات الترجمة
 * (صيني/إنجليزي/إندونيسي آلية) مع روابط SRT مباشرة — نفس الفيديو
 * المعروض، فالتوقيت مضبوط أصلاً ولا مطابقة خارجية ولا عكّ.
 * يُفضَّل الإنجليزي ثم الإندونيسي ثم الصيني (لغة الحوار الأصلية).
 */
export async function fetchDmSubtitleCues(dailymotionVideoId) {
  if (!dailymotionVideoId || typeof dailymotionVideoId !== "string") return null;
  const metaResponse = await fetchWithTimeout(
    "https://www.dailymotion.com/player/metadata/video/" + encodeURIComponent(dailymotionVideoId),
    {},
    8000
  );
  if (!metaResponse.ok) return null;
  const meta = await metaResponse.json().catch(() => null);
  const tracks = meta && meta.subtitles && meta.subtitles.data ? meta.subtitles.data : null;
  if (!tracks || typeof tracks !== "object") return null;
  const preference = ["en", "id", "zh", "ms", "vi", "th"];
  const keys = Object.keys(tracks).filter((key) => !key.startsWith("ar"));
  keys.sort((a, b) => {
    const rank = (key) => {
      const base = key.split("-")[0];
      const index = preference.indexOf(base);
      return index === -1 ? preference.length : index;
    };
    return rank(a) - rank(b);
  });
  for (const key of keys) {
    const urls = tracks[key] && Array.isArray(tracks[key].urls) ? tracks[key].urls : [];
    const srtUrl = urls.find((url) => typeof url === "string" && url.startsWith("https://"));
    if (!srtUrl) continue;
    const srtResponse = await fetchWithTimeout(srtUrl, {}, 10000).catch(() => null);
    if (!srtResponse || !srtResponse.ok) continue;
    const cues = parseSRT(await srtResponse.text());
    if (cues.length >= 10) return { cues, language: key, source: "dailymotion-" + key };
  }
  return null;
}

function cueWords(text) {
  return new Set(
    String(text || "")
      .replace(/[^\p{L}\p{N}\s]/gu, " ")
      .split(/\s+/)
      .filter((word) => word.length > 2)
  );
}

/**
 * محاذاة ترجمة (مبنية على توقيتات فيديو يوتيوب) مع مرجع عربي مضبوط
 * على فيديو Dailymotion نفسه: لكل سطر مترجَم يُبحث عن أفضل سطر مرجعي
 * متداخل الكلمات، وتُجمع الإزاحات (مرجع − مترجَم)؛ تُؤخذ الإزاحة الوسيطة
 * لأكثف تجمّع (ضمن ±5 ثوانٍ) إن وُجد 3 تطابقات واثقة على الأقل.
 * تُرجع الإزاحة بالثواني (موجبة = الفيديو متأخر عن الترجمة، أي الترجمة
 * تظهر مبكراً) أو null إن لم توجد محاذاة واثقة.
 * مثال مثبت حياً (Shrouding ep 192): إزاحة ≈ +34.5s لأن نسخة Dailymotion
 * تحوي مقدمة/ملخصاً أطول بنحو 35 ثانية مما قصّته نسخة يوتيوب.
 */
export function computeCaptionOffset(translatedCues, referenceCues) {
  if (!Array.isArray(translatedCues) || !Array.isArray(referenceCues)) return null;
  if (translatedCues.length < 3 || referenceCues.length < 3) return null;
  const offsets = [];
  for (const translated of translatedCues) {
    const translatedWords = cueWords(translated.text);
    if (translatedWords.size < 2) continue;
    let best = null;
    for (const reference of referenceCues) {
      const referenceWords = cueWords(reference.text);
      if (referenceWords.size === 0) continue;
      let shared = 0;
      for (const word of translatedWords) if (referenceWords.has(word)) shared++;
      if (shared === 0) continue;
      const similarity = shared / Math.max(translatedWords.size, referenceWords.size);
      if (best === null || similarity > best.similarity) {
        best = { similarity, reference };
      }
    }
    if (best && best.similarity >= 0.25) {
      offsets.push(best.reference.start - translated.start);
    }
  }
  if (offsets.length < 3) return null;
  // أكثف تجمّع ضمن نافذة ±5 ثوانٍ.
  let bestCluster = [];
  for (const offset of offsets) {
    const cluster = offsets.filter((other) => Math.abs(other - offset) <= 5);
    if (cluster.length > bestCluster.length) bestCluster = cluster;
  }
  if (bestCluster.length < 3) return null;
  const sorted = [...bestCluster].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  if (!Number.isFinite(median) || Math.abs(median) > 120) return null;
  return Math.round(median * 10) / 10;
}

// ---------------------------------------------------------------------------
// مطابقة حلقة AnimeXin مع فيديو يوتيوب لسحب ترجمته الإنجليزية.
// الفيديو المطابَق مصدر ترجمة فقط — لا يُعرض ولا يُشغَّل أبداً في AniDoa.
// ---------------------------------------------------------------------------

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

function normalizeTitle(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * تقييم مرشح بحث: يجب أن يحتوي العنوان على اسم المسلسل (أو أغلب كلماته)،
 * ويُفضَّل من يذكر رقم الحلقة نفسه. أي مرشح بلا تطابق اسم يأخذ صفراً
 * ويُستبعد — ترجمة خاطئة أسوأ من لا ترجمة.
 */
export function scoreSearchCandidate(candidateTitle, seriesTitle, episodeNumber) {
  const title = normalizeTitle(candidateTitle);
  const series = normalizeTitle(seriesTitle);
  if (!title || !series) return 0;
  let score = 0;
  if (title.includes(series)) {
    score += 3;
  } else {
    const words = series.split(" ").filter((w) => w.length > 2);
    if (words.length === 0) return 0;
    const hits = words.filter((w) => title.includes(w)).length;
    if (hits / words.length < 0.5) return 0;
    score += 1;
  }
  const ep = String(episodeNumber);
  const epPattern = new RegExp("(episode|ep)\\s*0*" + ep + "(\\D|$)");
  // مطابقة صارمة (طلب المالك 2026-12-13: ترجمة حقيقية لا عكّ):
  // مرشح يذكر رقم حلقة مختلف يُرفض، ومرشح بلا رقم الحلقة أصلاً
  // يُرفض — ترجمة حلقة أخرى أسوأ من لا ترجمة.
  const mentioned = [...title.matchAll(/(?:episode|ep)\\s*0*(\\d{1,4})(\\D|$)/g)].map((m) => m[1]);
  if (mentioned.some((n) => n !== ep)) return 0;
  const standalone = new RegExp("(^|\\D)0*" + ep + "(\\D|$)");
  if (!epPattern.test(title) && !standalone.test(title)) return 0;
  if (epPattern.test(title)) score += 2;
  // فيديو معلَن بترجمة إنجليزية ("Eng sub") أرجح بكثير أن يحمل مسار
  // ترجمة قابلاً للسحب من فيديو خام بلا ترجمة — يُقدَّم في الترتيب.
  if (/(eng(\.|lish)?\s*sub|english\s*subtitles?|subbed)/.test(title)) score += 2;
  return score;
}

function runsText(node) {
  if (!node) return "";
  if (typeof node === "string") return node;
  if (Array.isArray(node.runs)) return node.runs.map((run) => (run && run.text) || "").join("");
  if (typeof node.simpleText === "string") return node.simpleText;
  return "";
}

/**
 * بحث عميق في JSON عن عناصر videoRenderer (نتائج بحث Innertube).
 */
export function extractSearchVideos(root) {
  const items = [];
  const seen = new Set();
  const stack = [root];
  while (stack.length) {
    const node = stack.pop();
    if (!node || typeof node !== "object") continue;
    if (Array.isArray(node)) {
      for (let i = node.length - 1; i >= 0; i--) stack.push(node[i]);
      continue;
    }
    const renderer = node.videoRenderer;
    if (renderer && typeof renderer === "object") {
      const videoId = renderer.videoId;
      if (typeof videoId === "string" && /^[A-Za-z0-9_-]{11}$/.test(videoId) && !seen.has(videoId)) {
        seen.add(videoId);
        items.push({ videoId, title: runsText(renderer.title) || "", url: "/watch?v=" + videoId });
      }
    }
    for (const key of Object.keys(node)) stack.push(node[key]);
  }
  return items;
}

/**
 * بحث Innertube بعميل WEB: عميلا ANDROID/iOS يردّان نتائج بحث بصيغة
 * compactVideoRenderer لا يلتقطها مستخرج النتائج، بينما WEB يردّ
 * videoRenderer (المدعوم). مُثبت بالتجربة الحية 2026-12-08.
 * تُجرَّب مضيفات Innertube بالترتيب عند الحجب.
 */
async function searchInnertubeForEpisode(query, debug) {
  let lastError = null;
  for (const host of INNERTUBE_HOSTS) {
    try {
      const response = await fetchWithTimeout(
        host + "/youtubei/v1/search?key=" + INNERTUBE_API_KEY,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
            "X-YouTube-Client-Name": "1",
            "X-YouTube-Client-Version": "2.20240111.09.00",
            Accept: "application/json",
          },
          body: JSON.stringify({
            context: {
              client: { clientName: "WEB", clientVersion: "2.20240111.09.00", hl: "en", gl: "US" },
              user: { lockedSafetyMode: false },
              request: { useSsl: true },
            },
            query,
          }),
        },
        10000
      );
      if (!response.ok) {
        throw new Error("Innertube search HTTP " + response.status);
      }
      const items = extractSearchVideos(await response.json());
      debugRecord(debug, "search", { query, source: "innertube", host, status: "ok", count: items.length });
      return items;
    } catch (e) {
      lastError = e;
      debugRecord(debug, "search", { query, source: "innertube", host, status: "error", error: (e && e.message) || String(e) });
    }
  }
  throw lastError || new Error("Innertube search failed on all hosts");
}

/**
 * مطابقة حلقة مع فيديو يوتيوب لسحب ترجمته الإنجليزية (حلقات AnimeXin فقط).
 * يُرجع { query, candidates: [{ videoId, title, score }] } مرتبة بالأفضل،
 * أو null إن لم يوجد أي مرشح واثق. جرّب "episode N" ثم "ep N".
 */
/**
 * إزالة لاحقة اسم المصدر من عنوان المسلسل قبل المطابقة ("Renegade
 * Immortal - AnimXin" ← "Renegade Immortal"): اللاحقة ليست جزءاً من
 * اسم العمل وتُضعف مطابقة البحث والتقييم.
 */
export function stripProviderSuffix(title) {
  return String(title || "")
    .replace(/\s*[-–—|]\s*(?:animexin|animxin|witanime|wit|anime4up|shahiid(?: anime)?)\b.*$/i, "")
    .replace(/\s+animxin\s*$/i, "")
    .trim();
}

export async function findYouTubeVideoForEpisode(seriesTitle, episodeTitle, episodeIndex, debug) {
  const episodeNumber = (Number.isInteger(episodeIndex) ? episodeIndex : 0) + 1;
  const queries = [];
  const base = stripProviderSuffix(seriesTitle);
  if (!base) return null;
  for (const form of ["episode " + episodeNumber, "ep " + episodeNumber]) {
    const query = base + " " + form;
    if (!queries.includes(query)) queries.push(query);
  }
  // Piped متوقف (سيرفراته لا ترد) فلا نعتمد عليه أبداً — بحث Innertube
  // مباشرة، وعند فشله يُجرَّب بحث Invidious (سيرفراته تجلب من يوتيوب).
  for (const query of queries) {
    let items = [];
    try {
      items = await searchInnertubeForEpisode(query, debug);
    } catch (e) {
      console.error("[AniDoa] Innertube search failed:", e && e.message);
      items = [];
    }
    if (!items.length) {
      try {
        items = await searchInvidiousForEpisode(query, debug);
      } catch (e) {
        console.error("[AniDoa] Invidious search failed:", e && e.message);
        items = [];
      }
    }
    const scored = items
      .map((item) => {
        const videoId =
          (typeof item.videoId === "string" && /^[A-Za-z0-9_-]{11}$/.test(item.videoId) ? item.videoId : null) ||
          extractVideoIdFromUrl(item.url || "");
        return {
          videoId,
          title: item.title || "",
          score: scoreSearchCandidate(item.title || "", base, episodeNumber),
        };
      })
      .filter((c) => c.videoId && c.score > 0)
      .sort((a, b) => b.score - a.score);
    if (scored.length) {
      return { query, candidates: scored.slice(0, 6) };
    }
  }
  return null;
}
