// AniDoa Node server (Render/Vercel/any Node host) — off Cloudflare.
// Wraps the same app.fetch(request, env, ctx) with a file-backed KV shim
// so accounts/library/catalog/translations persist on disk (DATA_DIR).
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import app from "./src/index.js";
import { applySeed, SEED_COUNTS } from "./seed-catalog.mjs";

const DATA_DIR = process.env.DATA_DIR || path.join(process.cwd(), "data");
fs.mkdirSync(DATA_DIR, { recursive: true });
const KV_FILE = path.join(DATA_DIR, "kv.json");
let store = {};
try { store = JSON.parse(fs.readFileSync(KV_FILE, "utf8")); } catch {}
// Ephemeral hosts (Vercel /tmp) lose kv.json on every cold start, which
// emptied the libraries. Seed the catalog indexes/latest/browse from
// the repo snapshot; live writes after boot always win over the seed.
try {
  const touched = applySeed(store);
  if (touched.length) console.log("AniDoa seed applied:", touched.join(", "), SEED_COUNTS);
} catch (e) { console.error("kv seed", e.message); }
let saveTimer = null;
function persist() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try { fs.writeFileSync(KV_FILE + ".tmp", JSON.stringify(store)); fs.renameSync(KV_FILE + ".tmp", KV_FILE); } catch (e) { console.error("kv persist", e.message); }
  }, 250);
}
const kv = {
  async get(key, type) {
    const e = store[key];
    if (!e || (e.exp && e.exp < Date.now())) return null;
    if (type === "json") { try { return JSON.parse(e.v); } catch { return null; } }
    if (type === "arrayBuffer") return Buffer.from(e.v, "base64").buffer;
    return e.v;
  },
  async getWithMetadata(key, opts) {
    const e = store[key];
    if (!e || (e.exp && e.exp < Date.now())) return { value: null, metadata: null };
    const value = opts && opts.type === "arrayBuffer" ? Buffer.from(e.v, "base64").buffer : e.v;
    return { value, metadata: e.meta || null };
  },
  async put(key, value, opts = {}) {
    const v = value instanceof ArrayBuffer || ArrayBuffer.isView(value)
      ? Buffer.from(value instanceof ArrayBuffer ? value : value.buffer).toString("base64")
      : String(value);
    store[key] = { v, meta: opts.metadata || null, exp: opts.expirationTtl ? Date.now() + opts.expirationTtl * 1000 : null };
    persist();
  },
  async delete(key) { delete store[key]; persist(); },
  async list(opts = {}) {
    const prefix = opts.prefix || "";
    return { keys: Object.keys(store).filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true };
  },
};
// In-memory translation rate limiter (same contract as the Durable Object).
const rl = { ip: new Map(), day: new Map(), active: new Map() };
const rateLimiter = {
  idFromName: (n) => n, getByName: () => rateLimiter.get(),
  get: () => ({
    async claimTranslation(ip, videoId, nowIso, ipLimit, dailyLimit) {
      const now = new Date(nowIso); const hour = nowIso.slice(0, 13); const day = nowIso.slice(0, 10);
      if (rl.active.has(videoId) && now - rl.active.get(videoId) < 300000) return { allowed: false, scope: "in_progress", retryAfter: 30 };
      const ik = ip + "|" + hour;
      if ((rl.ip.get(ik) || 0) >= ipLimit) return { allowed: false, scope: "ip", retryAfter: 3600 };
      if ((rl.day.get(day) || 0) >= dailyLimit) return { allowed: false, scope: "global", retryAfter: 3600 };
      rl.ip.set(ik, (rl.ip.get(ik) || 0) + 1); rl.day.set(day, (rl.day.get(day) || 0) + 1); rl.active.set(videoId, now);
      return { allowed: true };
    },
    async releaseTranslation(videoId) { rl.active.delete(videoId); },
  }),
};
const env = { ...process.env, ANIDOA_KV: kv, ANIDOA_RATE_LIMITER: rateLimiter, ENVIRONMENT: "production" };
const ctx = { waitUntil: (p) => { Promise.resolve(p).catch(() => {}); }, passThroughOnException() {} };

const server = http.createServer(async (req, res) => {
  try {
    const url = "http://" + (req.headers.host || "localhost") + req.url;
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);
    const request = new Request(url, {
      method: req.method,
      headers: req.headers,
      body: ["GET", "HEAD"].includes(req.method) || !body.length ? undefined : body,
    });
    const response = await app.fetch(request, env, ctx);
    res.writeHead(response.status, Object.fromEntries(response.headers.entries()));
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch (e) {
    console.error(e);
    res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("AniDoa server error");
  }
});
if (!process.env.VERCEL) {
  const port = process.env.PORT || 3000;
  server.listen(port, () => console.log("AniDoa listening on " + port));
  // Hourly cron equivalent (daily activity keeps free hosts awake via traffic).
  setInterval(() => { app.scheduled && app.scheduled({}, env, ctx).catch(() => {}); }, 3600_000);
}
export default server;
