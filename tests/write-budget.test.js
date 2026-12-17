import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";

import {
  guardedKvPut,
  guardedKvDelete,
  estimateWritesToday,
  writeBudgetCounterKey,
  _resetWriteBudgetState,
  WRITE_KIND_ESSENTIAL,
  WRITE_KIND_NON_ESSENTIAL,
  WRITE_BUDGET_SAFE_LIMIT,
} from "../src/write-budget.js";
import { stepCatalogIndex, INDEX_META_KEY } from "../src/indexer.js";
import worker from "../src/index.js";

function makeCountingKv(seed) {
  const store = new Map(Object.entries(seed || {}));
  const puts = [];
  const deletes = [];
  return {
    async get(key) {
      return store.has(key) ? store.get(key) : null;
    },
    async put(key, value) {
      puts.push(key);
      store.set(key, String(value));
    },
    async delete(key) {
      deletes.push(key);
      store.delete(key);
    },
    store,
    puts,
    deletes,
  };
}

function seedBudget(kv, count, date = new Date()) {
  kv.store.set(writeBudgetCounterKey(date), JSON.stringify({ count, updatedAt: new Date().toISOString() }));
}

beforeEach(() => {
  _resetWriteBudgetState();
});

test("non-essential writes are allowed and counted under the budget", async () => {
  const kv = makeCountingKv();
  const env = { ANIDOA_KV: kv };
  assert.equal(await guardedKvPut(env, "cache:a", "1", WRITE_KIND_NON_ESSENTIAL), true);
  assert.equal(kv.store.get("cache:a"), "1");
  assert.equal(await estimateWritesToday(env), 1);

  // The shared counter is persisted at most once per 5 counted writes.
  for (let i = 0; i < 3; i++) {
    await guardedKvPut(env, "cache:b" + i, "x", WRITE_KIND_NON_ESSENTIAL);
  }
  assert.equal(kv.store.has(writeBudgetCounterKey()), false);
  await guardedKvPut(env, "cache:last", "x", WRITE_KIND_NON_ESSENTIAL);
  const counter = JSON.parse(kv.store.get(writeBudgetCounterKey()));
  assert.equal(counter.count, 6); // 5 writes + the counter persist itself
});

test("non-essential writes are skipped past the safe limit", async () => {
  const kv = makeCountingKv();
  seedBudget(kv, WRITE_BUDGET_SAFE_LIMIT);
  const env = { ANIDOA_KV: kv };
  assert.equal(await guardedKvPut(env, "cache:a", "1", WRITE_KIND_NON_ESSENTIAL), false);
  assert.equal(kv.store.has("cache:a"), false);
  assert.equal(kv.puts.length, 0);
});

test("essential writes always go through past the budget", async () => {
  const kv = makeCountingKv();
  seedBudget(kv, 999);
  const env = { ANIDOA_KV: kv };
  assert.equal(await guardedKvPut(env, "playlist:SRC_aaaaaaaaaaaaaaaaaaaaaaaa", "{}", WRITE_KIND_ESSENTIAL), true);
  assert.equal(kv.store.has("playlist:SRC_aaaaaaaaaaaaaaaaaaaaaaaa"), true);
});

test("the budget counter is date-stamped and resets the next day", async () => {
  const kv = makeCountingKv();
  const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
  seedBudget(kv, 999, yesterday);
  const env = { ANIDOA_KV: kv };
  // Yesterday's 999 does not count against today.
  assert.equal(await guardedKvPut(env, "cache:a", "1", WRITE_KIND_NON_ESSENTIAL), true);
  assert.equal(await estimateWritesToday(env), 1);
});

test("the guard fails open when the counter read throws", async () => {
  const kv = makeCountingKv();
  kv.get = async () => {
    throw new Error("KV read unavailable");
  };
  const env = { ANIDOA_KV: kv };
  assert.equal(await guardedKvPut(env, "cache:a", "1", WRITE_KIND_NON_ESSENTIAL), true);
  assert.equal(kv.store.get("cache:a"), "1");
});

test("non-essential deletes are skipped past the budget", async () => {
  const kv = makeCountingKv({ "playlist:old": "{}" });
  seedBudget(kv, WRITE_BUDGET_SAFE_LIMIT);
  const env = { ANIDOA_KV: kv };
  assert.equal(await guardedKvDelete(env, "playlist:old", WRITE_KIND_NON_ESSENTIAL), false);
  assert.equal(kv.store.has("playlist:old"), true);
  assert.equal(kv.deletes.length, 0);
});

const SITEMAP_XML =
  '<?xml version="1.0"?><urlset>' +
  '<url><loc>https://animxin.asia/anime/one-piece/</loc></url>' +
  '<url><loc>https://animxin.asia/anime/naruto-shippuden/</loc></url></urlset>';

function sitemapFetch() {
  return async () => ({ ok: true, status: 200, text: async () => SITEMAP_XML });
}

test("stepCatalogIndex writes the index when a step adds entries", async () => {
  const kv = makeCountingKv();
  const env = { ANIDOA_KV: kv };
  const step = await stepCatalogIndex(env, "animxin", sitemapFetch());
  assert.equal(step.added, 2);
  assert.equal(step.next, 1);
  assert.ok(kv.puts.includes("catalog:index:animxin"));
  assert.ok(kv.puts.includes(INDEX_META_KEY("animxin")));
});

test("stepCatalogIndex skips the index write when a step adds nothing", async () => {
  const kv = makeCountingKv();
  const env = { ANIDOA_KV: kv };
  const first = await stepCatalogIndex(env, "animxin", sitemapFetch());
  assert.equal(first.added, 2);
  // Simulate a re-walk/retry of the same sitemap file: reset only the
  // cursor so the same file is walked again with the same entries.
  const meta = JSON.parse(kv.store.get(INDEX_META_KEY("animxin")));
  kv.store.set(INDEX_META_KEY("animxin"), JSON.stringify({ ...meta, next: 0, done: false, completedAt: null }));
  kv.puts.length = 0;
  const second = await stepCatalogIndex(env, "animxin", sitemapFetch());
  assert.equal(second.added, 0);
  assert.equal(second.next, 1);
  assert.ok(!kv.puts.includes("catalog:index:animxin"));
  assert.ok(kv.puts.includes(INDEX_META_KEY("animxin")));
});

test("stepCatalogIndex skips entirely when the write budget is exhausted", async () => {
  const kv = makeCountingKv();
  seedBudget(kv, WRITE_BUDGET_SAFE_LIMIT);
  const env = { ANIDOA_KV: kv };
  const step = await stepCatalogIndex(env, "animxin", sitemapFetch());
  assert.equal(step.skipped, "write-budget");
  assert.equal(step.added, 0);
  assert.equal(kv.puts.length, 0);
});

test("POST /api/poster-diag is skipped past the budget but still answers ok", async () => {
  const kv = makeCountingKv();
  seedBudget(kv, WRITE_BUDGET_SAFE_LIMIT);
  const env = { ANIDOA_KV: kv };
  const response = await worker.fetch(
    new Request("https://anidoa.test/api/poster-diag", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ host: "example.com", status: 404 }),
    }),
    env
  );
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.ok, true);
  assert.equal(kv.store.has("poster:diag:v1"), false);
});

test("POST /api/poster-diag writes when the budget allows, and aggregates exact duplicates into a counted entry (Batch F, 2026-12-09)", async () => {
  const kv = makeCountingKv();
  const env = { ANIDOA_KV: kv };
  const post = () =>
    worker.fetch(
      new Request("https://anidoa.test/api/poster-diag", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ host: "example.com", status: 404 }),
      }),
      env
    );
  const first = await post();
  assert.equal((await first.json()).ok, true);
  const second = await post();
  assert.equal((await second.json()).ok, true);
  assert.equal(kv.puts.filter((key) => key === "poster:diag:v1").length, 2, "each beacon updates the aggregated count");
  const stored = JSON.parse(kv.store.get("poster:diag:v1"));
  assert.equal(stored.entries.length, 1, "identical failures must aggregate into one row, not duplicate rows");
  assert.equal(stored.entries[0].count, 2, "the row must count both failures");
});

test("POST /api/catalog/refresh-latest skips the whole sync past the budget", async () => {
  const kv = makeCountingKv();
  seedBudget(kv, WRITE_BUDGET_SAFE_LIMIT);
  const env = { ANIDOA_KV: kv };
  const originalFetch = globalThis.fetch;
  let networkCalls = 0;
  globalThis.fetch = async () => {
    networkCalls++;
    throw new Error("Network should not be called when the budget is exhausted");
  };
  try {
    const response = await worker.fetch(
      new Request("https://anidoa.test/api/catalog/refresh-latest", { method: "POST" }),
      env
    );
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.ok, true);
    assert.equal(body.summary.skipped, "write-budget");
    assert.equal(networkCalls, 0);
    assert.equal(kv.puts.length, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
