// Catalog seed for ephemeral Node/Vercel hosts: libraries, search
// index and latest must never be empty after a cold start.
import test from "node:test";
import assert from "node:assert/strict";
import { applySeed, seedKvEntries, SEED_COUNTS } from "../seed-catalog.mjs";

test("seed carries the full WIT-original anime and AnimXin donghua catalogs", () => {
  assert.ok(SEED_COUNTS.witanime >= 1700, "witanime seed " + SEED_COUNTS.witanime);
  assert.ok(SEED_COUNTS.animxin >= 300, "animxin seed " + SEED_COUNTS.animxin);
  const kv = seedKvEntries();
  const wit = JSON.parse(kv["catalog:index:witanime"]).entries;
  const ax = JSON.parse(kv["catalog:index:animxin"]).entries;
  assert.equal(Object.keys(wit).length, SEED_COUNTS.witanime);
  assert.equal(Object.keys(ax).length, SEED_COUNTS.animxin);
  for (const e of Object.values(wit)) assert.match(e.url, /^https:\/\/witanime\.site\//);
  for (const e of Object.values(ax)) assert.match(e.url, /^https:\/\/animxin\.asia\//);
  // No removed sources anywhere in the seed.
  const all = JSON.stringify(kv).toLowerCase();
  for (const banned of ["witanime.onl", "anime4up", "shahiid"]) {
    assert.equal(all.includes(banned), false, banned);
  }
  // Latest episodes seeded for both providers.
  assert.ok(JSON.parse(kv["catalog:latest:witanime"]).episodes.length > 0);
  assert.ok(JSON.parse(kv["catalog:latest:animxin"]).episodes.length > 0);
  // Genre filter reference seeded so it cannot zero the library.
  assert.ok(JSON.parse(kv["genre:titles:v5:action"]).titles.length > 100);
});

test("applySeed fills an empty store and never overwrites live data", () => {
  const store = {};
  const touched = applySeed(store);
  assert.ok(touched.includes("catalog:index:witanime"));
  assert.ok(touched.includes("catalog:index:animxin"));
  // Second boot with live data present: existing entries win, seed
  // entries merge underneath a small stale index.
  const live = JSON.parse(store["catalog:index:witanime"].v);
  const someKey = Object.keys(live.entries)[0];
  live.entries[someKey] = { ...live.entries[someKey], thumbnail: "https://images.witanime.site/live.jpg" };
  const small = { version: 1, entries: { [someKey]: live.entries[someKey] } };
  store["catalog:index:witanime"] = { v: JSON.stringify(small), meta: null, exp: null };
  applySeed(store);
  const healed = JSON.parse(store["catalog:index:witanime"].v).entries;
  assert.equal(Object.keys(healed).length, SEED_COUNTS.witanime);
  assert.equal(healed[someKey].thumbnail, "https://images.witanime.site/live.jpg");
});
