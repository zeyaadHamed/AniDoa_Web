/**
 * AniDoa — translator.js
 * محرك الترجمة الذكي عبر Google Gemini 3.5 Flash-Lite.
 * (تمت الترقية من gemini-2.5-flash إلى gemini-3.5-flash-lite — نموذج تصفه
 * Google بأنه مناسب للترجمة ومعالجة النصوص بكميات كبيرة.)
 *
 * - تقسيم الترجمة إلى دفعات (Chunks) كل دفعة 50 سطراً
 * - Context Overlap: آخر سطرين من الدفعة السابقة كسياق فقط
 * - حل مشكلة تقطيع الجمل عبر توزيع المعنى الكامل على نفس التوقيتات
 * - قاموس مصطلحات دونغهوا صارم
 * - مخرجات JSON نظيفة فقط مع تحقق وإعادة محاولة
 * - إعادة محاولة تلقائية مع Exponential Backoff عند أخطاء Gemini المؤقتة
 *
 * ملاحظة نماذج Gemini 3.5: معاملات العيّنة (temperature / topP / topK)
 * أصبحت مهملة (deprecated) ويجب عدم إرسالها — انظر getGenerationConfig().
 */

export const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";

/**
 * النموذج النشط: متغير GEMINI_MODEL من Dashboard إن وُجد، وإلا الافتراضي.
 */
export function getActiveModel(env) {
  const override = env && typeof env.GEMINI_MODEL === "string" ? env.GEMINI_MODEL.trim() : "";
  return override || DEFAULT_GEMINI_MODEL;
}

const CHUNK_SIZE = 50;
const CONTEXT_OVERLAP = 2;
const REQUEST_TIMEOUT_MS = 30000;
const MAX_GEMINI_ATTEMPTS = 4;

export const DONGHUA_GLOSSARY = {
  Qi: "تشي",
  Cultivation: "صقل",
  Sect: "طائفة",
  Realm: "عالم/مستوى",
  Elder: "شيخ",
  Disciple: "تلميذ",
  "Core Formation": "تكوين النواة",
  "Nascent Soul": "الروح الوليدة",
  "Spirit Stone": "حجر روحي",
  Technique: "تقنية",
  Master: "معلم",
  Martial: "قتالي",
  "Golden Core": "النواة الذهبية",
  "Foundation Establishment": "تأسيس الأساس",
  "Divine Sense": "الإحساس الإلهي",
  "Spiritual Energy": "الطاقة الروحية",
  "Inner Disciple": "تلميذ داخلي",
  "Outer Disciple": "تلميذ خارجي",
  "Sect Master": "زعيم الطائفة",
  "Grand Elder": "الشيخ الأكبر",
  "God King": "ملك الآلهة",
  "Dark Night King": "ملك الليل المظلم",
  "Purple Mountain": "الجبل الأرجواني",
  // الترجمات الإنجليزية الآلية تنطق الجبل باسمه الصوتي Wangshan لا Purple Mountain.
  "Wangshan": "الجبل الأرجواني",
};

/**
 * إعدادات التوليد لنماذج Gemini 3.5.
 * تحتوي على maxOutputTokens و responseMimeType فقط — معاملات العيّنة
 * (temperature / topP / topK) مهملة في نماذج Gemini 3.5 ولا تُرسل أبداً.
 * responseSchema يفرض مصفوفة نصوص فقط: النموذج الصغير كان يرجع JSON
 * مشوّهاً (نصوص عربية بلا علامات تنصيص) عند مطالبته بنسخ start/end —
 * فصار المخرج المطلوب نصوصاً فقط والتوقيتات تُعاد إرفاقها من الأصل.
 */
export function getGenerationConfig() {
  return {
    maxOutputTokens: 8192,
    responseMimeType: "application/json",
    responseSchema: { type: "ARRAY", items: { type: "STRING" } },
  };
}

/**
 * حساب تأخير إعادة المحاولة (Exponential Backoff + Jitter).
 * attempt: عدد المحاولات السابقة (0 عند أول إعادة محاولة).
 * retryAfterHeader: قيمة ترويسة Retry-After بالثواني إن أرسلها السيرفر —
 * تُحترم بحد أقصى 30 ثانية. بدونها: 2000/5000/10000ms مضروبة في Jitter 0.5–1.5.
 */
export function computeRetryDelay(attempt, retryAfterHeader) {
  if (retryAfterHeader !== null && retryAfterHeader !== undefined && retryAfterHeader !== "") {
    const seconds = Number(retryAfterHeader);
    if (Number.isFinite(seconds) && seconds > 0) {
      return Math.min(Math.floor(seconds * 1000), 30000);
    }
  }
  const a = Number.isFinite(attempt) ? Math.max(0, Math.floor(attempt)) : 0;
  const bases = [2000, 5000, 10000];
  const base = bases[Math.min(a, bases.length - 1)];
  const jitter = 0.5 + Math.random();
  return Math.round(base * jitter);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * تقسيم الأسطر إلى دفعات مع سياق متداخل.
 * يُرجع مصفوفة من {chunk, context} حيث context هي آخر `overlap` سطراً من
 * الدفعة السابقة (تُعرض على النموذج كسياق فقط — غير مشمولة في حمولة الدفعة).
 */
export function chunkCues(cues, size, overlap) {
  const chunkSize = size || CHUNK_SIZE;
  const overlapSize = overlap === undefined || overlap === null ? CONTEXT_OVERLAP : overlap;
  const result = [];
  let previousTail = [];
  for (let offset = 0; offset < cues.length; offset += chunkSize) {
    const chunk = cues.slice(offset, offset + chunkSize);
    result.push({ chunk, context: previousTail });
    previousTail = overlapSize > 0 ? chunk.slice(-overlapSize) : [];
  }
  return result;
}

const SENTENCE_END = /[.!?。？！…؟]+["'”’)\]]*\s*$/;
const MAX_SENTENCE_CUES = 6;
const MAX_SENTENCE_CHARS = 400;

/**
 * تجميع الأسطر في جمل مكتملة قبل الترجمة: الترجمة الآلية تُترجم كل سطر
 * بمعزل فتخرج جملاً مبتورة ("يمكنها قمع تسعة"، "إنه"). تُجمَع الأسطر
 * المتتالية حتى نهاية جملة (أو 6 أسطر / 400 حرف كحد أقصى) فتُترجم
 * الجملة كاملة ثم تُوزَّع ترجمتها على توقيتات الأسطر الأصلية.
 */
export function groupCuesIntoSentences(cues, maxCues = MAX_SENTENCE_CUES, maxChars = MAX_SENTENCE_CHARS) {
  if (!Array.isArray(cues)) return [];
  const groups = [];
  let current = [];
  let chars = 0;
  for (const cue of cues) {
    const text = String((cue && cue.text) || "").trim();
    current.push(cue);
    chars += text.length;
    const joined = current
      .map((c) => String((c && c.text) || "").trim())
      .filter(Boolean)
      .join(" ");
    if (SENTENCE_END.test(joined) || current.length >= maxCues || chars >= maxChars) {
      groups.push(current);
      current = [];
      chars = 0;
    }
  }
  if (current.length) groups.push(current);
  return groups;
}

function adjustCut(words, pos) {
  // تفضيل القطع عند حدود الجمل الفرعية (، ؛) القريبة من القطع التناسبي.
  for (let d = 0; d <= 2; d++) {
    for (const cand of [pos + d, pos - d]) {
      if (cand > 0 && cand < words.length && /[،؛]$/.test(words[cand - 1])) return cand;
    }
  }
  return pos;
}

/**
 * توزيع ترجمة جملة كاملة على أسطرها الأصلية: تُقسَّم الكلمات تناسبياً
 * مع طول كل سطر مصدر، مع تفضيل القطع عند حدود الجمل الفرعية.
 * لا يخرج أي سطر فارغاً أبداً — إن قلّت كلمات الترجمة عن عدد الأسطر
 * يُعرَض النص الكامل على كل سطر.
 */
export function distributeTranslation(translatedText, cues) {
  const words = String(translatedText || "")
    .split(/\s+/)
    .filter(Boolean);
  const n = cues.length;
  if (n === 0) return [];
  if (words.length === 0) return cues.map(() => "");
  if (words.length < n) return cues.map(() => words.join(" "));
  const srcLens = cues.map((c) => Math.max(1, String((c && c.text) || "").trim().length));
  const totalSrc = srcLens.reduce((a, b) => a + b, 0);
  const targets = srcLens.map((len) => Math.max(1, Math.round((words.length * len) / totalSrc)));
  let sum = targets.reduce((a, b) => a + b, 0);
  while (sum > words.length) {
    let idx = 0;
    for (let i = 1; i < targets.length; i++) if (targets[i] > targets[idx]) idx = i;
    if (targets[idx] <= 1) break;
    targets[idx]--;
    sum--;
  }
  while (sum < words.length) {
    targets[targets.length - 1]++;
    sum++;
  }
  const cuts = [];
  let pos = 0;
  for (let i = 0; i < n - 1; i++) {
    pos += targets[i];
    let cut = adjustCut(words, pos);
    cut = Math.max(cut, (cuts.length ? cuts[cuts.length - 1] : 0) + 1);
    cut = Math.min(cut, words.length - (n - 1 - i));
    cuts.push(cut);
  }
  const parts = [];
  let start = 0;
  for (const cut of cuts) {
    parts.push(words.slice(start, cut).join(" "));
    start = cut;
  }
  parts.push(words.slice(start).join(" "));
  return parts;
}

/**
 * استخراج النصوص المترجمة من رد Gemini.
 * يُرجع مصفوفة نصوص عربية (سلسلة لكل سطر) — التوقيتات تُعاد إرفاقها
 * من الدفعة الأصلية في normalizeTranslatedChunk، فلا حاجة لمطالبة
 * النموذج بنسخها (نسخها كان مصدر معظم أعطال JSON).
 *
 * يقبل:
 * - مصفوفة نصوص ["...", "..."] (الصيغة الحالية).
 * - مصفوفة كائنات [{start,end,text}] (صيغة قديمة — تُستخرج text فقط).
 * - إصلاح متساهل لقيم text غير المنصّصة (مثل "text":يعلمون أنه) التي
 * رُصدت حياً من النموذج: تُجمع قيم text بالترتيب.
 */
export function cleanGeminiJson(raw) {
  if (!raw || typeof raw !== "string") {
    throw new Error("رد Gemini فارغ");
  }
  let text = raw.trim();
  text = text.replace(/^```(?:json|JSON)?\s*/m, "");
  text = text.replace(/\s*```$/m, "");
  text = text.trim();
  const startIndex = text.indexOf("[");
  const endIndex = text.lastIndexOf("]");
  if (startIndex === -1 || endIndex === -1 || endIndex <= startIndex) {
    throw new Error("لم يتم العثور على مصفوفة JSON في رد Gemini");
  }
  const jsonSlice = text.slice(startIndex, endIndex + 1);
  let parsed;
  try {
    parsed = JSON.parse(jsonSlice);
  } catch (e) {
    const repaired = jsonSlice
      .replace(/,\s*]/g, "]")
      .replace(/,\s*}/g, "}");
    try {
      parsed = JSON.parse(repaired);
    } catch (e2) {
      // آخر محاولة: استخراج قيم "text" مباشرة — منصّصة أو غير منصّصة.
      const extracted = extractTextValues(jsonSlice);
      if (extracted.length > 0) return extracted;
      throw e2;
    }
  }
  if (!Array.isArray(parsed)) {
    throw new Error("مخرجات Gemini ليست مصفوفة JSON");
  }
  return parsed.map((item) => {
    if (typeof item === "string") return item;
    if (item && typeof item.text === "string") return item.text;
    throw new Error("عنصر ترجمة بلا نص في مخرجات Gemini");
  });
}

/**
 * استخراج قيم "text" من نص JSON مشوّه بالترتيب: قيمة منصّصة تُفكّ
 * ترميزها، وقيمة غير منصّصة (نص عربي بلا علامتي تنصيص) تُؤخذ كما هي
 * حتى أول فاصلة أو قوس إغلاق أو سطر جديد.
 */
function extractTextValues(jsonSlice) {
  const values = [];
  const pattern = /"text"\s*:\s*(?:"((?:[^"\\]|\\.)*)"|([^",}\]\n][^,}\]\n]*))/g;
  let m;
  while ((m = pattern.exec(jsonSlice)) !== null) {
    if (m[1] !== undefined) {
      try {
        values.push(JSON.parse('"' + m[1] + '"'));
      } catch {
        values.push(m[1]);
      }
    } else if (m[2] !== undefined) {
      values.push(m[2].trim());
    }
  }
  return values;
}

/**
 * بناء الـ Prompt الصارم لدفعة واحدة مع سياق اختياري.
 */
export function buildPrompt(chunk, contextCues) {
  const context = Array.isArray(contextCues) ? contextCues : [];
  const chunkLines = chunk
    .map((cue, i) => "[" + i + "] (" + cue.start + "s --> " + cue.end + "s) " + cue.text)
    .join("\n");
  const contextLines =
    context.length > 0
      ? context.map((cue) => "(" + cue.start + "s --> " + cue.end + "s) " + cue.text).join("\n")
      : "لا يوجد سياق سابق.";

  return (
    "أنت مترجم محترف متخصص في ترجمة مسلسلات الدونغهوا (الأنمي الصيني) من لغة المصدر (إنجليزية أو صينية أو إندونيسية) إلى العربية الفصحى السلسة.\n" +
    "\n" +
    "تعليمات صارمة يجب الالتزام بها حرفياً:\n" +
    "\n" +
    "1) اقرأ الدفعة كاملة أولاً كحوار متصل قبل أن تبدأ الترجمة، وافهم المعنى العام والسياق الدرامي.\n" +
    "\n" +
    "2) حل مشكلة تقطيع الجمل: إذا كانت الجملة مقسومة على توقيتين متتاليين أو أكثر، ترجم المعنى الكامل " +
    "بالعربية الفصحى السلسة أولاً في ذهنك، ثم وزّع الكلمات العربية بشكل منطقي ومريح للقراءة على نفس التوقيتات " +
    "دون تغيير أرقام الـ Timestamps أبداً. لا تترجم كل سطر بمعزل عن الآخر، ولا تترك جملة عربية مبتورة بلا معنى.\n" +
    "\n" +
    "3) قاموس مصطلحات الدونغهوا — التزم به بدقة ولا تترجم هذه الكلمات بأي بديل آخر:\n" +
    "   Qi = تشي | Cultivation = صقل | Sect = طائفة | Realm = عالم/مستوى | Elder = شيخ | Disciple = تلميذ\n" +
    "   Core Formation = تكوين النواة | Nascent Soul = الروح الوليدة | Spirit Stone = حجر روحي\n" +
    "   Technique = تقنية | Master = معلم | Martial = قتالي | Golden Core = النواة الذهبية\n" +
    "   Foundation Establishment = تأسيس الأساس | Divine Sense = الإحساس الإلهي\n" +
    "   Spiritual Energy = الطاقة الروحية | Inner Disciple = تلميذ داخلي | Outer Disciple = تلميذ خارجي\n" +
    "   Sect Master = زعيم الطائفة | Grand Elder = الشيخ الأكبر\n" +
    "   God King = ملك الآلهة | Dark Night King = ملك الليل المظلم | Purple Mountain = الجبل الأرجواني | Wangshan = الجبل الأرجواني\n" +
    "\n" +
    "4) أسماء الشخصيات والأماكن: انقلها صوتياً بالعربية (Transliteration) وحافظ على نفس الكتابة في كل الدفعة.\n" +
    "   لا تترك أي كلمة أجنبية في النص المترجم إلا أسماء الأعلام عند الضرورة القصوى.\n" +
    "\n" +
    "5) استخدم العربية الفصحى السلسة الطبيعية المناسبة للمشاهدة، وتجنب الترجمة الحرفية الجافة.\n" +
    "   حافظ على نبرة الحوار (رسمي/ودي/غاضب) كما في الأصل.\n" +
    "\n" +
    "6) صيغة المخرجات: أرجع مصفوفة JSON من النصوص العربية فقط، بدون أي نص خارجها وبدون شرح، بهذا الشكل:\n" +
    '   ["الترجمة الأولى", "الترجمة الثانية", ...]\n' +
    "   - يجب أن يكون عدد العناصر مساوياً تماماً لعدد أسطر الدفعة (" +
    chunk.length +
    " سطراً)، وبنفس ترتيبها تماماً.\n" +
    "   - لا تضع أرقام التوقيتات (start/end) في المخرجات أبداً — نحن نعيد إرفاقها تلقائياً.\n" +
    "   - كل عنصر هو الترجمة العربية الكاملة للسطر المقابل فقط.\n" +
    "\n" +
    "=== سياق فقط — لا تترجمه ولا تضعه في المخرجات ===\n" +
    contextLines +
    "\n" +
    "=== الدفعة المطلوب ترجمتها (" +
    chunk.length +
    " سطراً) ===\n" +
    chunkLines +
    "\n" +
    "\nأرجع مصفوفة JSON فقط."
  );
}

/**
 * استدعاء Gemini مع مهلة 30 ثانية لكل محاولة وإعادة محاولة تلقائية
 * (حتى 4 محاولات إجمالاً: المحاولة الأولى + 3 إعادات) عند أخطاء
 * 429/500/502/503 أو أخطاء الشبكة، مع Exponential Backoff واحترام
 * ترويسة Retry-After. أخطاء 400/401/403 غير قابلة لإعادة المحاولة.
 */
async function callGemini(prompt, apiKey, model) {
  const url =
    "https://generativelanguage.googleapis.com/v1beta/models/" +
    encodeURIComponent(model || DEFAULT_GEMINI_MODEL) +
    ":generateContent?key=" +
    encodeURIComponent(apiKey);
  const body = {
    contents: [{ parts: [{ text: prompt }] }],
    generationConfig: getGenerationConfig(),
  };

  async function doRequest() {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      return response;
    } finally {
      clearTimeout(timer);
    }
  }

  const RETRYABLE_STATUSES = [429, 500, 502, 503];
  let lastError = null;
  for (let attempt = 0; attempt < MAX_GEMINI_ATTEMPTS; attempt++) {
    let response = null;
    try {
      response = await doRequest();
    } catch (e) {
      lastError = e;
      if (attempt < MAX_GEMINI_ATTEMPTS - 1) {
        const delay = computeRetryDelay(attempt, null);
        console.error(
          "[AniDoa] Gemini network error (attempt " +
            (attempt + 1) +
            "/" +
            MAX_GEMINI_ATTEMPTS +
            "), retrying after " +
            delay +
            "ms: " +
            (e && e.message)
        );
        await sleep(delay);
        continue;
      }
      throw new Error("تعذّر الوصول إلى Gemini بعد عدة محاولات. تحقق من الاتصال وحاول مرة أخرى.");
    }
    if (response.ok) {
      const data = await response.json();
      const candidates = data && data.candidates;
      if (!Array.isArray(candidates) || candidates.length === 0) {
        throw new Error("لم يُرجع Gemini أي نتيجة ترجمة.");
      }
      const parts = candidates[0] && candidates[0].content && candidates[0].content.parts;
      if (!Array.isArray(parts) || parts.length === 0 || typeof parts[0].text !== "string") {
        throw new Error("رد Gemini بلا نص ترجمة.");
      }
      return parts[0].text;
    }
    if (RETRYABLE_STATUSES.indexOf(response.status) !== -1 && attempt < MAX_GEMINI_ATTEMPTS - 1) {
      const retryAfter = response.headers.get("Retry-After");
      const delay = computeRetryDelay(attempt, retryAfter);
      console.error(
        "[AniDoa] Gemini HTTP " +
          response.status +
          " (attempt " +
          (attempt + 1) +
          "/" +
          MAX_GEMINI_ATTEMPTS +
          "), retrying after " +
          delay +
          "ms"
      );
      await sleep(delay);
      continue;
    }
    const errorText = await response.text().catch(() => "");
    if (response.status === 429) {
      throw new Error("تجاوزت حد طلبات Gemini مؤقتاً (Rate Limit). حاول مرة أخرى بعد قليل.");
    }
    if (response.status === 400) {
      throw new Error("طلب ترجمة غير صالح (Gemini 400). تحقق من مفتاح GEMINI_API_KEY.");
    }
    if (response.status === 401 || response.status === 403) {
      throw new Error("مفتاح Gemini غير صالح أو بلا صلاحية. تحقق من GEMINI_API_KEY.");
    }
    throw new Error("فشلت الترجمة عبر Gemini (HTTP " + response.status + "). " + errorText.slice(0, 200));
  }
  throw lastError || new Error("فشلت الترجمة عبر Gemini بعد عدة محاولات.");
}

/**
 * التحقق من مخرجات الترجمة: نفس العدد، ونص غير فارغ لكل سطر.
 * تقبل نصوصاً مباشرة أو كائنات {text} (صيغة قديمة).
 */
function translatedText(item) {
  if (typeof item === "string") return item;
  if (item && typeof item.text === "string") return item.text;
  return "";
}

function validateTranslatedChunk(translated, originalChunk) {
  if (!Array.isArray(translated)) return false;
  if (translated.length !== originalChunk.length) return false;
  for (let i = 0; i < translated.length; i++) {
    if (!translatedText(translated[i]).trim()) return false;
  }
  return true;
}

/**
 * تطبيع مخرجات الترجمة: فرض التوقيتات الأصلية وتنظيف النص.
 */
function normalizeTranslatedChunk(translated, originalChunk) {
  return originalChunk.map((orig, i) => {
    const item = translated[i];
    return {
      start: Number(orig.start),
      end: Number(orig.end),
      text: String(translatedText(item) || orig.text || "").trim(),
    };
  });
}

/**
 * ترجمة دفعة واحدة مع إعادة محاولة الإصلاح عند عدم تطابق العدد.
 */
async function translateOneChunk(chunk, contextCues, apiKey, model) {
  const prompt = buildPrompt(chunk, contextCues);
  const raw = await callGemini(prompt, apiKey, model);
  let parsed = cleanGeminiJson(raw);
  if (validateTranslatedChunk(parsed, chunk)) {
    return normalizeTranslatedChunk(parsed, chunk);
  }
  console.error(
    "[AniDoa] Chunk length mismatch: expected " + chunk.length + ", got " + parsed.length + " — repair retry"
  );
  const repairPrompt =
    "الترجمة السابقة كان عدد أسطرها غير صحيح. أعد الترجمة الآن والتزم تماماً: عدد العناصر يجب أن يساوي " +
    chunk.length +
    " عنصراً بالضبط، وبنفس ترتيب أسطر الدفعة، وكل عنصر نص عربي فقط بدون أي توقيتات، وأرجع مصفوفة JSON فقط بدون أي نص آخر.\n\n" +
    prompt;
  const repairRaw = await callGemini(repairPrompt, apiKey, model);
  parsed = cleanGeminiJson(repairRaw);
  if (validateTranslatedChunk(parsed, chunk)) {
    return normalizeTranslatedChunk(parsed, chunk);
  }
  throw new Error(
    "تعذّرت ترجمة دفعة من الترجمة (عدد الأسطر غير مطابق: متوقع " +
      chunk.length +
      "، وصل " +
      parsed.length +
      ")."
  );
}

/**
 * ترجمة دفعة صغيرة (10 أسطر) كخطة احتياطية عند فشل الدفعة الكبيرة.
 * محاولة إصلاح واحدة عند عدم تطابق العدد قبل الاستسلام.
 */
async function translateSmallBatch(chunk, apiKey, model) {
  const prompt = buildPrompt(chunk, []);
  const raw = await callGemini(prompt, apiKey, model);
  let parsed = cleanGeminiJson(raw);
  if (validateTranslatedChunk(parsed, chunk)) {
    return normalizeTranslatedChunk(parsed, chunk);
  }
  const repairPrompt =
    "الترجمة السابقة كان عدد أسطرها غير صحيح. أعد الترجمة الآن والتزم تماماً: عدد العناصر يجب أن يساوي " +
    chunk.length +
    " عنصراً بالضبط، وبنفس ترتيب أسطر الدفعة، وكل عنصر نص عربي فقط بدون أي توقيتات، وأرجع مصفوفة JSON فقط بدون أي نص آخر.\n\n" +
    prompt;
  const repairRaw = await callGemini(repairPrompt, apiKey, model);
  parsed = cleanGeminiJson(repairRaw);
  if (!validateTranslatedChunk(parsed, chunk)) {
    throw new Error(
      "فشلت ترجمة الدفعة الصغيرة أيضاً (متوقع " + chunk.length + "، وصل " + parsed.length + ")."
    );
  }
  return normalizeTranslatedChunk(parsed, chunk);
}

/**
 * ترجمة سطر واحد كملاذ أخير: عدد العناصر لا يمكن أن يخطئ فيه
 * النموذج (عنصر واحد فقط). محاولة إصلاح واحدة، وإن فشلت يُبقى
 * السطر الإنجليزي الأصلي بدل فشل الحلقة كلها.
 */
async function translateSingleLine(cue, apiKey, model) {
  const prompt = buildPrompt([cue], []);
  const raw = await callGemini(prompt, apiKey, model);
  let parsed = cleanGeminiJson(raw);
  if (validateTranslatedChunk(parsed, [cue])) {
    return normalizeTranslatedChunk(parsed, [cue])[0];
  }
  const repairPrompt =
    "أعد ترجمة هذا السطر الواحد فقط: أرجع مصفوفة JSON فيها عنصر نص عربي واحد فقط، بدون أي توقيتات وبدون أي نص آخر.\n\n" +
    prompt;
  const repairRaw = await callGemini(repairPrompt, apiKey, model);
  parsed = cleanGeminiJson(repairRaw);
  if (validateTranslatedChunk(parsed, [cue])) {
    return normalizeTranslatedChunk(parsed, [cue])[0];
  }
  return { start: Number(cue.start), end: Number(cue.end), text: String(cue.text || "").trim() };
}

/**
 * ترجمة مصفوفة وحدات {start,end,text} كاملة إلى العربية (دفعات متسلسلة
 * للحفاظ على السياق، مع Context Overlap سطرين، وملاذات احتياطية عند
 * فشل دفعة: دفعات صغيرة ثم سطراً بسطراً — لا تفشل الحلقة كلها أبداً).
 */
async function translateCueArray(units, env, model) {
  const apiKey = env && env.GEMINI_API_KEY;
  const allTranslated = [];
  const chunks = chunkCues(units, CHUNK_SIZE, CONTEXT_OVERLAP);

  for (const { chunk, context } of chunks) {
    try {
      const translated = await translateOneChunk(chunk, context, apiKey, model);
      allTranslated.push(...translated);
    } catch (chunkError) {
      console.error("[AniDoa] Chunk failed, falling back to batches of 10:", chunkError && chunkError.message);
      for (let smallOffset = 0; smallOffset < chunk.length; smallOffset += 10) {
        const smallBatch = chunk.slice(smallOffset, smallOffset + 10);
        try {
          const smallTranslated = await translateSmallBatch(smallBatch, apiKey, model);
          allTranslated.push(...smallTranslated);
        } catch (smallError) {
          // ملاذ أخير سطراً بسطر: لا تفشل الحلقة كلها بسبب دفعة عنيدة.
          console.error(
            "[AniDoa] Small batch failed, falling back to single lines:",
            smallError && smallError.message
          );
          for (const cue of smallBatch) {
            allTranslated.push(await translateSingleLine(cue, apiKey, model));
          }
        }
      }
    }
  }

  if (allTranslated.length !== units.length) {
    throw new Error("عدد الأسطر المترجمة غير مطابق للأصل بعد الترجمة.");
  }
  return allTranslated;
}

/**
 * الدالة الرئيسية: ترجمة مصفوفة cues كاملة إلى العربية.
 * تُجمَع الأسطر أولاً في جمل مكتملة (groupCuesIntoSentences) فتُترجم
 * كل جملة كوحدة واحدة، ثم تُوزَّع الترجمة على توقيتات الأسطر الأصلية
 * (distributeTranslation) — فلا يخرج سطر عربي مبتوراً بلا معنى.
 * تُرجع نفس عدد أسطر الإدخال وبنفس توقيتاتها.
 */
export async function translateSubtitles(cues, env) {
  const apiKey = env && env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error("مفتاح Gemini غير مضبوط. أضف GEMINI_API_KEY من لوحة تحكم Cloudflare.");
  }
  if (!Array.isArray(cues) || cues.length === 0) {
    throw new Error("لا توجد أسطر ترجمة لترجمتها.");
  }

  const model = getActiveModel(env);
  const groups = groupCuesIntoSentences(cues);
  const units = groups.map((group) => ({
    start: Number(group[0].start),
    end: Number(group[group.length - 1].end),
    text: group
      .map((cue) => String((cue && cue.text) || "").trim())
      .filter(Boolean)
      .join(" "),
  }));
  const translatedUnits = await translateCueArray(units, env, model);
  const out = [];
  for (let i = 0; i < groups.length; i++) {
    const parts = distributeTranslation(translatedUnits[i].text, groups[i]);
    groups[i].forEach((cue, j) => {
      out.push({ start: Number(cue.start), end: Number(cue.end), text: parts[j] });
    });
  }
  if (out.length !== cues.length) {
    throw new Error("عدد الأسطر المترجمة غير مطابق للأصل بعد الترجمة.");
  }
  return out;
}
