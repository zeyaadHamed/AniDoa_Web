/**
 * نظام حسابات AniDoa (طلب المالك 2026-12-13): تسجيل جديد / دخول / خروج،
 * ومكتبة ومفضلة و«مشاهدة لاحقاً» وسجل آخر مشاهدة لكل حساب.
 *
 * - كلمات المرور لا تُحفظ أبداً: PBKDF2-SHA256 (100k تكرار) + ملح عشوائي.
 * - الجلسة: توكن عشوائي في كوكي HttpOnly، يُحفظ في KV بصمة SHA-256
 *   للتوكن فقط (تسريب KV لا يكشف التوكنات) — 30 يوماً.
 * - بيانات المستخدم في مفتاح واحد userdata:<username>: مكتبته
 *   (إدخالات بنفس شكل فهرس المكتبة العام)، مفضلته ومشاهدة لاحقاً
 *   (مراجع مسلسلات)، وسجل آخر مشاهدة (30 عنصراً).
 * - أول حساب يُسجَّل يستلم نسخة من المكتبة العامة الحالية (مكتبة
 *   المالك) حتى لا يفقد مسلسلاته عند إنشاء حسابه؛ الحسابات التالية
 *   تبدأ فارغة.
 */

const SESSION_COOKIE = "anidoa_session";
const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;
const PBKDF2_ITERATIONS = 100000;

export function normalizeUsername(value) {
  return String(value || "").trim().toLowerCase();
}

export function validateUsername(value) {
  const username = normalizeUsername(value);
  if (!/^[a-z0-9_.-]{3,24}$/.test(username)) {
    return "اسم المستخدم: 3–24 حرفاً (إنجليزي وأرقام و _ . - فقط).";
  }
  return "";
}

export function validatePassword(value) {
  const password = String(value || "");
  if (password.length < 6 || password.length > 128) {
    return "كلمة المرور 6 أحرف على الأقل.";
  }
  return "";
}

function toHex(bytes) {
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function fromHex(hex) {
  const clean = String(hex || "");
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export async function hashPassword(password, saltHex) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(String(password)),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: fromHex(saltHex), iterations: PBKDF2_ITERATIONS, hash: "SHA-256" },
    key,
    256
  );
  return toHex(bits);
}

export function randomHex(byteCount) {
  return toHex(crypto.getRandomValues(new Uint8Array(byteCount)).buffer);
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(text)));
  return toHex(digest);
}

function timingSafeEqual(a, b) {
  const left = String(a || "");
  const right = String(b || "");
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i++) diff |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return diff === 0;
}

export function emptyUserData() {
  return { library: [], favorites: [], watchLater: [], history: [] };
}

async function kvGetJson(env, key) {
  const raw = await env.ANIDOA_KV.get(key, "json");
  if (typeof raw === "string") {
    try { return JSON.parse(raw); } catch { return null; }
  }
  return raw;
}

export async function loadUserData(env, username) {
  const raw = await kvGetJson(env, "userdata:" + normalizeUsername(username));
  if (!raw || typeof raw !== "object") return emptyUserData();
  return {
    library: Array.isArray(raw.library) ? raw.library : [],
    favorites: Array.isArray(raw.favorites) ? raw.favorites : [],
    watchLater: Array.isArray(raw.watchLater) ? raw.watchLater : [],
    history: Array.isArray(raw.history) ? raw.history : [],
  };
}

export async function saveUserData(env, username, data) {
  await env.ANIDOA_KV.put("userdata:" + normalizeUsername(username), JSON.stringify(data));
}

/**
 * تسجيل حساب جديد. claimLibraryEntries: إدخالات المكتبة العامة تُنسخ
 * لأول حساب فقط (يُمرَّر من المستدعي عند غياب أي حساب سابق).
 * يرمي Error برسالة عربية عند أي رفض.
 */
export async function registerUser(env, usernameInput, password, claimLibraryEntries) {
  const usernameError = validateUsername(usernameInput);
  if (usernameError) throw new Error(usernameError);
  const passwordError = validatePassword(password);
  if (passwordError) throw new Error(passwordError);
  const username = normalizeUsername(usernameInput);
  const existing = await kvGetJson(env, "user:" + username);
  if (existing) throw new Error("اسم المستخدم مستخدم بالفعل — جرّب اسماً آخر أو سجّل دخولك.");
  const salt = randomHex(16);
  const hash = await hashPassword(password, salt);
  const user = { username, salt, hash, createdAt: new Date().toISOString() };
  await env.ANIDOA_KV.put("user:" + username, JSON.stringify(user));
  const data = emptyUserData();
  if (Array.isArray(claimLibraryEntries) && claimLibraryEntries.length) {
    data.library = claimLibraryEntries;
  }
  await saveUserData(env, username, data);
  return { username };
}

export async function verifyLogin(env, usernameInput, password) {
  const username = normalizeUsername(usernameInput);
  const user = await kvGetJson(env, "user:" + username);
  if (!user || !user.salt || !user.hash) {
    // اشتقاق وهمي حتى لا يكشف زمن الرد وجود الحساب من عدمه.
    await hashPassword(String(password || ""), "00".repeat(16));
    return null;
  }
  const hash = await hashPassword(password, user.salt);
  if (!timingSafeEqual(hash, user.hash)) return null;
  return { username: user.username || username };
}

export async function countAccounts(env) {
  const raw = await kvGetJson(env, "accounts:count");
  return raw && Number.isInteger(raw.count) ? raw.count : 0;
}

export async function bumpAccountCount(env) {
  const count = await countAccounts(env);
  await env.ANIDOA_KV.put("accounts:count", JSON.stringify({ count: count + 1 }));
  return count + 1;
}

export async function createSession(env, username) {
  const token = randomHex(32);
  const tokenHash = await sha256Hex(token);
  await env.ANIDOA_KV.put(
    "session:" + tokenHash,
    JSON.stringify({ username: normalizeUsername(username), createdAt: new Date().toISOString() }),
    { expirationTtl: SESSION_TTL_SECONDS }
  );
  return token;
}

export function sessionCookieHeader(token) {
  return SESSION_COOKIE + "=" + token + "; Path=/; HttpOnly; SameSite=Lax; Max-Age=" + SESSION_TTL_SECONDS + "; Secure";
}

export function clearSessionCookieHeader() {
  return SESSION_COOKIE + "=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure";
}

export function readSessionToken(request) {
  const cookie = request.headers.get("Cookie") || "";
  for (const part of cookie.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === SESSION_COOKIE) return rest.join("=").trim();
  }
  return "";
}

export async function getSessionUser(env, request) {
  const token = readSessionToken(request);
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
  const tokenHash = await sha256Hex(token);
  const session = await kvGetJson(env, "session:" + tokenHash);
  if (!session || !session.username) return null;
  return { username: session.username };
}

export async function destroySession(env, request) {
  const token = readSessionToken(request);
  if (!token) return;
  const tokenHash = await sha256Hex(token);
  await env.ANIDOA_KV.delete("session:" + tokenHash);
}

/** مرجع مسلسل لقوائم المفضلة/لاحقاً — يُتحقق من شكله قبل الحفظ. */
export function sanitizeSeriesRef(ref) {
  if (!ref || typeof ref !== "object") return null;
  const providerId = String(ref.providerId || "");
  const url = String(ref.url || "");
  if (!["animxin", "anime4up", "witanime", "shahiid"].includes(providerId)) return null;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  return {
    providerId,
    url,
    title: String(ref.title || "").slice(0, 200),
    thumbnail: String(ref.thumbnail || "").slice(0, 500),
    addedAt: new Date().toISOString(),
  };
}

export function toggleSeriesRef(list, ref, action) {
  const items = Array.isArray(list) ? list : [];
  const at = items.findIndex((item) => item && item.providerId === ref.providerId && item.url === ref.url);
  if (action === "remove") {
    if (at >= 0) items.splice(at, 1);
    return { list: items, present: false };
  }
  if (at < 0) items.unshift(ref);
  return { list: items.slice(0, 200), present: true };
}

/** تسجيل مشاهدة في السجل: الأحدث أولاً، عنصر واحد لكل مسلسل، حد 30. */
export function recordHistoryItem(history, item) {
  const items = (Array.isArray(history) ? history : []).filter(
    (entry) => entry && entry.playlistId !== item.playlistId
  );
  items.unshift({ ...item, at: new Date().toISOString() });
  return items.slice(0, 30);
}
