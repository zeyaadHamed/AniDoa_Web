import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { PROVIDERS, checkProviderMirrors, publicProviderRegistry } from "../src/providers.js";

describe("provider mirror registry", () => {
  it("groups multiple mirror domains under each provider", () => {
    assert.equal(PROVIDERS.length, 4);
    for (const provider of PROVIDERS) {
      // Shahiid له مرآة واحدة فقط (shahiid-anime.net) — لا مرايا بديلة.
      if (provider.id === "shahiid") {
        assert.deepEqual(provider.mirrors, ["https://shahiid-anime.net"]);
        continue;
      }
      assert.ok(provider.mirrors.length > 1);
    }
  });

  it("checks mirror reachability and records HTTP status", async () => {
    const result = await checkProviderMirrors(async (url) => new Response(null, {
      status: url.includes("witanime") ? 503 : 200,
    }));
    const anime4up = result.providers.find((provider) => provider.id === "anime4up");
    const wit = result.providers.find((provider) => provider.id === "witanime");
    assert.equal(anime4up.mirrors[0].ok, true);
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

describe("Batch 3.2: Shahiid Anime provider", () => {
  it("registers Shahiid as an anime-only provider with a WordPress search template", () => {
    const shahiid = PROVIDERS.find((provider) => provider.id === "shahiid");
    assert.ok(shahiid, "shahiid provider missing");
    assert.equal(shahiid.name, "Shahiid Anime");
    assert.equal(shahiid.kind, "anime");
    assert.equal(shahiid.searchTemplate, "/?s={q}");
    assert.ok(shahiid.browseUrls.includes("/series/"));
  });
});
