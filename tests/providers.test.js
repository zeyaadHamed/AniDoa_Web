import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { PROVIDERS, checkProviderMirrors, publicProviderRegistry } from "../src/providers.js";

describe("provider mirror registry", () => {
  it("registers WIT as the only anime source and AnimXin as the only donghua source", () => {
    assert.deepEqual(PROVIDERS.map((provider) => provider.id), ["witanime", "animxin"]);
    assert.equal(PROVIDERS[0].kind, "anime");
    assert.deepEqual(PROVIDERS[0].mirrors, ["https://witanime.onl", "https://witanime.site"]);
    assert.equal(PROVIDERS[1].kind, "donghua");
    for (const provider of PROVIDERS) assert.ok(provider.mirrors.length > 1);
  });

  it("checks mirror reachability and records HTTP status", async () => {
    const result = await checkProviderMirrors(async (url) => new Response(null, {
      status: url.includes("witanime") ? 503 : 200,
    }));
    const animxin = result.providers.find((provider) => provider.id === "animxin");
    const wit = result.providers.find((provider) => provider.id === "witanime");
    assert.equal(animxin.mirrors[0].ok, true);
    assert.equal(wit.mirrors[0].ok, false);
    assert.equal(wit.mirrors[0].status, 503);
  });

  it("does not expose unchecked mirrors as online", () => {
    const registry = publicProviderRegistry(null);
    assert.equal(registry[0].mirrors[0].status, "unchecked");
  });
});

describe("Batch 3: dead mirrors are removed", () => {
  it("no longer lists animexin.vip (301s to its own homepage)", () => {
    const animxin = PROVIDERS.find((provider) => provider.id === "animxin");
    assert.ok(animxin, "animxin provider missing");
    assert.ok(!animxin.mirrors.some((mirror) => mirror.includes("animexin.vip")), "animexin.vip must be gone");
    assert.ok(animxin.mirrors.includes("https://animxin.asia"));
    assert.ok(animxin.mirrors.includes("https://animexin.dev"));
  });
});
