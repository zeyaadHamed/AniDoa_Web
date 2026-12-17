// AniDoa catalog seed (generated 2026-12-17T21:11:16.114Z from the live
// Cloudflare site APIs: /api/catalog/browse + /api/catalog/latest).
// Node/Vercel hosts have ephemeral disk, so server.mjs seeds the
// file KV from this snapshot on every cold start: the anime library
// (WIT original only), donghua library (AnimXin only), search index
// and latest episodes are never empty after a restart. Live data
// written later always wins over the seed. Accounts are NOT seeded.
import { normalizeSeriesName } from "./src/catalog.js";

import seedChunk0 from "./seed-chunk-0.mjs";
import seedChunk1 from "./seed-chunk-1.mjs";
import seedChunk2 from "./seed-chunk-2.mjs";
import seedChunk3 from "./seed-chunk-3.mjs";
import seedChunk4 from "./seed-chunk-4.mjs";
import seedChunk5 from "./seed-chunk-5.mjs";
import seedChunk6 from "./seed-chunk-6.mjs";
import seedChunk7 from "./seed-chunk-7.mjs";
import seedChunk8 from "./seed-chunk-8.mjs";
import seedChunk9 from "./seed-chunk-9.mjs";
const SEED = JSON.parse([seedChunk0,seedChunk1,seedChunk2,seedChunk3,seedChunk4,seedChunk5,seedChunk6,seedChunk7,seedChunk8,seedChunk9].join(""));

function expand(providerId, rows) {
  const entries = {};
  for (const [slug, title, url, thumbnail, episodeCount, latestEpisode, status, year, type] of rows) {
    const key = normalizeSeriesName(title);
    if (!key || entries[key]) continue;
    entries[key] = { providerId, slug, title, url, thumbnail, kind: "series",
      episodeCount, latestEpisode, status, year, type, signature: "", fromIndex: true };
  }
  return entries;
}

export const SEED_COUNTS = { witanime: SEED.wit.length, animxin: SEED.animxin.length };

/** Seed KV records as { key: jsonString }. */
export function seedKvEntries() {
  const wit = expand("witanime", SEED.wit);
  const animxin = expand("animxin", SEED.animxin);
  const out = {
    "catalog:index:witanime": JSON.stringify({ version: 1, entries: wit, updatedAt: SEED.generatedAt }),
    "catalog:index:animxin": JSON.stringify({ version: 1, entries: animxin, updatedAt: SEED.generatedAt }),
    "catalog:donghua-titles:v1": JSON.stringify({ titles: Object.keys(animxin), count: Object.keys(animxin).length }),
  };
  for (const [genre, titles] of Object.entries(SEED.genres || {})) {
    if (Array.isArray(titles) && titles.length) {
      out["genre:titles:v5:" + genre.toLowerCase().replace(/[^a-z]+/g, "-")] =
        JSON.stringify({ titles });
    }
  }
  for (const [genre, titles] of Object.entries(SEED.donghuaGenres || {})) {
    if (Array.isArray(titles) && titles.length) {
      out["genre:donghua:v5:" + genre.toLowerCase().replace(/[^a-z]+/g, "-")] =
        JSON.stringify({ titles });
    }
  }
  for (const [providerId, meta] of Object.entries(SEED.metas || {})) {
    if (meta) out["catalog:index-meta:" + providerId] = JSON.stringify(meta);
  }
  for (const [providerId, record] of Object.entries(SEED.latest || {})) {
    if (record && Array.isArray(record.episodes) && record.episodes.length) {
      out["catalog:latest:" + providerId] = JSON.stringify(record);
    }
  }
  for (const providerId of ["witanime", "animxin"]) {
    const series = (SEED.browse && SEED.browse[providerId]) || [];
    if (series.length) {
      out["browse:v2:" + providerId] = JSON.stringify({
        providerId, providerName: providerId === "witanime" ? "WIT" : "AnimXin",
        series, fetchedAt: SEED.generatedAt, error: null,
      });
    }
  }
  return out;
}

/**
 * Apply the seed to the Node file-KV store ({ key: { v, meta, exp } }).
 * Missing keys are filled; catalog indexes merge seed entries UNDER
 * existing ones so live/ingested data always wins and a small stale
 * index heals back to the full catalog. Returns keys touched.
 */
export function applySeed(store) {
  const touched = [];
  for (const [key, json] of Object.entries(seedKvEntries())) {
    const existing = store[key];
    if (!existing || !existing.v) {
      store[key] = { v: json, meta: null, exp: null };
      touched.push(key);
      continue;
    }
    if (key.startsWith("catalog:index:")) {
      try {
        const cur = JSON.parse(existing.v);
        const seedData = JSON.parse(json);
        const entries = { ...seedData.entries, ...(cur.entries || {}) };
        if (Object.keys(entries).length !== Object.keys(cur.entries || {}).length) {
          store[key] = { ...existing, v: JSON.stringify({ ...cur, entries }) };
          touched.push(key);
        }
      } catch { /* keep existing */ }
    }
  }
  return touched;
}
