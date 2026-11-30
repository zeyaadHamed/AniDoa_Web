import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseCatalogLinks, searchProviderCatalog, fetchProviderSeries } from "../src/catalog.js";

describe("provider catalog parsing", () => {
  it("extracts same-site matching series and episode links", () => {
    const html = '<a href="/anime/renegade-immortal/">Renegade Immortal</a>' +
      '<a href="/renegade-immortal-episode-169/">Renegade Immortal Episode 169</a>' +
      '<a href="https://evil.example/renegade-immortal">Renegade Immortal</a>';
    const results = parseCatalogLinks(html, "https://animxin.asia/?s=Renegade", "animxin", "Renegade");
    assert.equal(results.length, 2);
    assert.equal(results[0].kind, "series");
    assert.equal(results[1].kind, "episode");
    assert.equal(results[1].url, "https://animxin.asia/renegade-immortal-episode-169/");
  });

  it("rejects unknown providers and short searches", async () => {
    await assert.rejects(() => searchProviderCatalog("unknown", "test"), /غير معروف/);
    await assert.rejects(() => searchProviderCatalog("animxin", "a"), /حرفين/);
  });

  it("tries another mirror when the first returns an error", async () => {
    const calls = [];
    const result = await searchProviderCatalog("animxin", "Renegade", async (url) => {
      calls.push(url);
      if (url.includes("animxin.asia")) return new Response("blocked", { status: 403 });
      return new Response('<a href="/renegade-immortal/">Renegade Immortal</a>', {
        status: 200,
        headers: { "Content-Type": "text/html" },
      });
    });
    assert.equal(calls.length, 2);
    assert.equal(result.results.length, 1);
    assert.equal(result.searchedMirror, "https://animexin.dev");
  });
});
