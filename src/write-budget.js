/**
 * AniDoa — write-budget guard (free-tier compliance).
 *
 * Cloudflare Workers Free (verified from Cloudflare's own limits docs,
 * 2026-12-09): KV writes 1,000/day, deletes 1,000/day, lists 1,000/day,
 * reads 100,000/day, storage 1 GB; Worker requests 100,000/day;
 * Durable Object requests 100,000/day. All daily limits reset 00:00 UTC.
 *
 * The KV write limit is the binding one: on 2026-12-08 the account passed
 * 1,000 puts in a day and KV writes were blocked until 2026-12-09 00:00 UTC.
 * The owner's hard rule is 100% free forever — zero payment, ever — so the
 * site must stay inside the limits with margin, and any feature that cannot
 * fit must degrade gracefully (skip the write, serve stale) instead of
 * failing the page or asking for an upgrade.
 *
 * Design:
 * - Two write tiers. ESSENTIAL writes (library import/delete and the
 *   subtitle cache that protects the Gemini budget) ALWAYS go through.
 *   NON-ESSENTIAL writes (caches, index walks, cron refreshes, diagnostics)
 *   are skipped once the day's estimated puts pass WRITE_BUDGET_SAFE_LIMIT.
 * - The estimate is a single date-stamped KV counter key
 *   ("write-budget:v1:YYYY-MM-DD", UTC date — the same day boundary
 *   Cloudflare uses), plus an in-memory per-isolate delta. The shared
 *   counter is persisted at most once per WRITE_BUDGET_PERSIST_EVERY
 *   counted writes, so counting itself costs at most ~40 puts/day, and
 *   never persists once the estimate is near the hard limit.
 * - The guard must never break the site: a counter read/write failure
 *   fails OPEN (the write is allowed), and the guard never throws.
 * - KV reads are plentiful (100,000/day), so the shared counter is
 *   re-read at most once a minute per isolate — the estimate stays
 *   accurate across isolates without burning the write budget.
 */

export const FREE_TIER_KV_WRITES_PER_DAY = 1000;
export const FREE_TIER_KV_DELETES_PER_DAY = 1000;
export const FREE_TIER_KV_READS_PER_DAY = 100000;
export const FREE_TIER_WORKER_REQUESTS_PER_DAY = 100000;
export const FREE_TIER_KV_STORAGE_BYTES = 1024 * 1024 * 1024;

// 65% of the daily write limit. The remaining 35% is margin for essential
// writes, counter-persist lag, and drift between edge isolates.
export const WRITE_BUDGET_SAFE_LIMIT = 300;
// Above this estimate the counter itself is no longer persisted —
// persisting would only burn more writes when the day is nearly spent.
export const WRITE_BUDGET_HARD_LIMIT = 600;
export const WRITE_BUDGET_PERSIST_EVERY = 5;
export const WRITE_BUDGET_COUNTER_TTL_SECONDS = 2 * 24 * 60 * 60;
export const WRITE_BUDGET_SHARED_READ_MS = 60 * 1000;

export const WRITE_KIND_ESSENTIAL = "essential";
export const WRITE_KIND_NON_ESSENTIAL = "nonessential";

export function writeBudgetCounterKey(date = new Date()) {
  return "write-budget:v1:" + date.toISOString().slice(0, 10);
}

function utcDateString(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

// Per-isolate memory. Each edge isolate has its own copy; the KV counter
// key is the shared truth across isolates.
const mem = {
  date: "",
  counted: 0,
  persisted: 0,
  shared: 0,
  sharedLoadedAt: 0,
};

export function _resetWriteBudgetState() {
  mem.date = "";
  mem.counted = 0;
  mem.persisted = 0;
  mem.shared = 0;
  mem.sharedLoadedAt = 0;
}

function ensureDay(now = new Date()) {
  const day = utcDateString(now);
  if (mem.date !== day) {
    mem.date = day;
    mem.counted = 0;
    mem.persisted = 0;
    mem.shared = 0;
    mem.sharedLoadedAt = 0;
  }
  return day;
}

async function loadSharedCount(env, now = new Date()) {
  const day = ensureDay(now);
  if (!env || !env.ANIDOA_KV) return 0;
  if (mem.sharedLoadedAt && Date.now() - mem.sharedLoadedAt < WRITE_BUDGET_SHARED_READ_MS) {
    return mem.shared;
  }
  try {
    const raw = await env.ANIDOA_KV.get(writeBudgetCounterKey(now));
    const parsed = raw ? JSON.parse(raw) : null;
    const count = parsed && Number.isFinite(Number(parsed.count)) ? Number(parsed.count) : 0;
    mem.shared = count;
    mem.sharedLoadedAt = Date.now();
    return count;
  } catch {
    // Fail open: a broken counter must never block the site.
    return mem.shared;
  }
}

/** Estimated puts spent today: shared counter + this isolate's unpersisted delta. */
export async function estimateWritesToday(env, now = new Date()) {
  ensureDay(now);
  const shared = await loadSharedCount(env, now);
  return shared + Math.max(0, mem.counted - mem.persisted);
}

/**
 * Count a write that just happened. Persists the shared counter sparingly
 * (at most once per WRITE_BUDGET_PERSIST_EVERY counted writes) and never
 * once the estimate is near the hard limit.
 */
export async function noteKvWrite(env, count = 1, now = new Date()) {
  ensureDay(now);
  mem.counted += count;
  if (!env || !env.ANIDOA_KV) return;
  if (mem.counted - mem.persisted < WRITE_BUDGET_PERSIST_EVERY) return;
  try {
    const shared = await loadSharedCount(env, now);
    const total = shared + Math.max(0, mem.counted - mem.persisted);
    if (total >= WRITE_BUDGET_HARD_LIMIT) return;
    // This persist is itself one write — count it before writing so the
    // shared counter never under-reports what we spent.
    mem.counted += 1;
    mem.persisted = mem.counted;
    await env.ANIDOA_KV.put(
      writeBudgetCounterKey(now),
      JSON.stringify({ count: total + 1, updatedAt: new Date().toISOString() }),
      { expirationTtl: WRITE_BUDGET_COUNTER_TTL_SECONDS }
    );
  } catch {
    // Counting must never break the request that triggered it.
  }
}

/** True when the day's estimated puts are still under the safe limit. */
export async function budgetAllowsNonEssential(env, now = new Date()) {
  try {
    const estimated = await estimateWritesToday(env, now);
    return estimated < WRITE_BUDGET_SAFE_LIMIT;
  } catch {
    return true;
  }
}

/**
 * Guarded KV put. Essential writes always go through (and are counted).
 * Non-essential writes are skipped (returns false, no KV call) once the
 * day's estimate passes the safe limit. Returns true when the put ran.
 * Never throws for budget reasons; KV errors propagate to the caller,
 * which already handles them (cache saves are best-effort everywhere).
 */
const VOLATILE_KEYS = new Set(["fetchedAt","checkedAt","recordedAt","ranAt","updatedAt","at","syncedAt","warmedAt"]);
function normalizeForCompare(raw) {
  if (typeof raw !== "string") return raw;
  try {
    const parsed = JSON.parse(raw);
    const strip = (v) => {
      if (Array.isArray(v)) return v.map(strip);
      if (v && typeof v === "object") {
        const out = {};
        for (const [k, val] of Object.entries(v)) if (!VOLATILE_KEYS.has(k)) out[k] = strip(val);
        return out;
      }
      return v;
    };
    return JSON.stringify(strip(parsed));
  } catch { return raw; }
}
export async function guardedKvPut(env, key, value, kind = WRITE_KIND_NON_ESSENTIAL, options) {
  const essential = kind === WRITE_KIND_ESSENTIAL;
  if (!env || !env.ANIDOA_KV) throw new Error("KV binding unavailable");
  // كتابة عند التغيير فقط (طلب زياد 2026-12-17): قارن بالموجود
  // متجاهلاً الطوابع الزمنية، ولو مفيش تغيير فعلي متكتبش أصلاً —
  // كده cron كل ساعة ما بياكلش حد KV لو مفيش حلقة جديدة.
  try {
    const existing = await env.ANIDOA_KV.get(key);
    if (existing !== null && existing !== undefined && normalizeForCompare(existing) === normalizeForCompare(value)) return false;
  } catch { /* فشل القراءة لا يمنع الكتابة */ }
  if (!essential && !(await budgetAllowsNonEssential(env))) return false;
  await env.ANIDOA_KV.put(key, value, options);
  await noteKvWrite(env, 1);
  return true;
}

/** Guarded KV delete — same tiers as guardedKvPut. */
export async function guardedKvDelete(env, key, kind = WRITE_KIND_NON_ESSENTIAL) {
  const essential = kind === WRITE_KIND_ESSENTIAL;
  if (!essential && !(await budgetAllowsNonEssential(env))) return false;
  if (!env || !env.ANIDOA_KV) return false;
  await env.ANIDOA_KV.delete(key);
  await noteKvWrite(env, 1);
  return true;
}
