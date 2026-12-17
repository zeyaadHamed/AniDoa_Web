import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { normalizeTitle, titleSimilarity, stripDescriptionHtml, fetchSeriesRelations } from "../src/relations.js";

describe("normalizeTitle / titleSimilarity", () => {
  it("normalizes case, punctuation and diacritics", () => {
    assert.equal(normalizeTitle("Shrouding the Heavens!"), "shrouding the heavens");
    assert.equal(normalizeTitle("  Martial   Master  "), "martial master");
  });

  it("scores exact, containment and token overlap", () => {
    assert.equal(titleSimilarity("Shrouding the Heavens", "Shrouding the Heavens"), 1);
    assert.equal(titleSimilarity("Shrouding the Heavens", "Shrouding the Heavens (Zhe Tian)"), 0.9);
    // Two different series sharing one word must stay below the match threshold.
    assert.equal(titleSimilarity("Martial Master", "Martial Universe"), 0.5);
    assert.ok(titleSimilarity("Martial Master", "Martial Universe") < 0.6);
    assert.equal(titleSimilarity("Martial Master", "Cooking Master"), 0.5);
  });
});

describe("stripDescriptionHtml", () => {
  it("removes tags and decodes entities", () => {
    assert.equal(
      stripDescriptionHtml("<p>Ye Fan &amp; friends<br>fight.</p>"),
      "Ye Fan & friends fight."
    );
    assert.equal(stripDescriptionHtml(""), null);
    assert.equal(stripDescriptionHtml("<p>  </p>"), null);
  });
});

const ANILIST_OK = {
  data: {
    Media: {
      id: 123,
      title: { romaji: "Zhe Tian", english: "Shrouding the Heavens", native: "遮天" },
      description: "<p>Ye Fan boards a coffin.</p>",
      format: "TV",
      status: "RELEASING",
      episodes: 192,
      genres: ["Action", "Adventure"],
      averageScore: 82,
      coverImage: { large: "https://example.com/cover.jpg" },
      relations: {
        edges: [
          {
            relationType: "SEQUEL",
            node: { id: 124, title: { english: "Shrouding the Heavens Season 2" }, format: "TV", status: "NOT_YET_RELEASED", episodes: null, coverImage: { large: "" } },
          },
          {
            relationType: "PREQUEL",
            node: { id: 122, title: { english: "Shrouding the Heavens: Origins" }, format: "TV", status: "FINISHED", episodes: 12, coverImage: { large: "" } },
          },
          {
            relationType: "SIDE_STORY",
            node: { id: 200, title: { english: "Shrouding the Heavens: The Imperial Path" }, format: "MOVIE", status: "FINISHED", episodes: 1, coverImage: { large: "" } },
          },
          {
            relationType: "SPIN_OFF",
            node: { id: 201, title: { english: "Shrouding Spin-off" }, format: "TV", status: "FINISHED", episodes: 24, coverImage: { large: "" } },
          },
        ],
      },
      recommendations: {
        nodes: [
          {
            mediaRecommendation: {
              id: 300,
              title: { english: "Perfect World" },
              format: "TV",
              episodes: 288,
              averageScore: 85,
              coverImage: { large: "https://example.com/pw.jpg" },
            },
          },
        ],
      },
    },
  },
};

describe("fetchSeriesRelations (AniList)", () => {
  it("returns synopsis, sequel, movie and recommendations from AniList", async () => {
    const result = await fetchSeriesRelations("Shrouding the Heavens", async () =>
      new Response(JSON.stringify(ANILIST_OK), { headers: { "Content-Type": "application/json" } })
    );
    assert.equal(result.matched, true);
    assert.equal(result.source, "anilist");
    assert.equal(result.matchedTitle, "Shrouding the Heavens");
    assert.equal(result.synopsis, "Ye Fan boards a coffin.");
    assert.equal(result.score, 8.2);
    assert.equal(result.nextSeason.length, 1);
    assert.equal(result.nextSeason[0].title, "Shrouding the Heavens Season 2");
    assert.equal(result.previousSeason.length, 1);
    assert.equal(result.movies.length, 1);
    assert.equal(result.movies[0].title, "Shrouding the Heavens: The Imperial Path");
    assert.equal(result.related.length, 1);
    assert.equal(result.recommendations.length, 1);
    assert.equal(result.recommendations[0].title, "Perfect World");
  });

  it("never fabricates: a title mismatch returns matched:false", async () => {
    const result = await fetchSeriesRelations("Martial Master", async () =>
      new Response(JSON.stringify(ANILIST_OK), { headers: { "Content-Type": "application/json" } })
    );
    assert.equal(result.matched, false);
    assert.equal(result.reason, "title-mismatch");
  });

  it("falls back to Jikan when AniList fails", async () => {
    const calls = [];
    const result = await fetchSeriesRelations("Shrouding the Heavens", async (input) => {
      const url = String(input);
      calls.push(url);
      if (url.includes("graphql.anilist.co")) {
        return new Response("blocked", { status: 403 });
      }
      if (url.includes("/v4/anime?q=")) {
        return new Response(
          JSON.stringify({
            data: [
              { mal_id: 555, title: "Zhe Tian", title_english: "Shrouding the Heavens" },
            ],
          }),
          { headers: { "Content-Type": "application/json" } }
        );
      }
      if (url.includes("/v4/anime/555/full")) {
        return new Response(
          JSON.stringify({
            data: {
              mal_id: 555,
              title: "Zhe Tian",
              title_english: "Shrouding the Heavens",
              synopsis: "A coffin lands on Earth.",
              type: "TV",
              status: "Currently Airing",
              episodes: 192,
              score: 8.1,
              images: { jpg: { large_image_url: "https://example.com/jikan.jpg" } },
              genres: [{ name: "Action" }],
              relations: [
                { relation: "Sequel", entry: [{ mal_id: 556, name: "Shrouding the Heavens 2", type: "anime" }] },
                { relation: "Side story", entry: [{ mal_id: 557, name: "Shrouding the Heavens Movie", type: "anime" }] },
              ],
            },
          }),
          { headers: { "Content-Type": "application/json" } }
        );
      }
      if (url.includes("/v4/anime/555/recommendations")) {
        return new Response(JSON.stringify({ data: [] }), {
          headers: { "Content-Type": "application/json" },
        });
      }
      throw new Error("Unexpected URL: " + url);
    });
    assert.equal(result.matched, true);
    assert.equal(result.source, "jikan");
    assert.equal(result.synopsis, "A coffin lands on Earth.");
    assert.equal(result.nextSeason.length, 1);
    assert.equal(result.nextSeason[0].title, "Shrouding the Heavens 2");
    assert.equal(result.related.length, 1);
    assert.equal(result.movies.length, 0);
    assert.ok(calls.some((url) => url.includes("graphql.anilist.co")));
  });

  it("returns matched:false when both sources fail", async () => {
    const result = await fetchSeriesRelations("Some Title", async () => {
      throw new Error("network down");
    });
    assert.equal(result.matched, false);
    assert.equal(result.reason, "sources-unavailable");
  });

  it("returns matched:false for a too-short title without fetching", async () => {
    let calls = 0;
    const result = await fetchSeriesRelations("X", async () => {
      calls++;
      throw new Error("should not be called");
    });
    assert.equal(result.matched, false);
    assert.equal(calls, 0);
  });
});

describe("fetchSeriesRelations provider fallback", () => {
  it("falls back to the provider page synopsis when AniList and Jikan are unreachable", async () => {
    const fetchImpl = async (url) => {
      const target = String(url);
      if (target.includes("graphql.anilist.co") || target.includes("api.jikan.moe")) {
        return new Response("blocked", { status: 500 });
      }
      return new Response(
        '<title>Renegade Immortal - AnimXin</title>' +
        '<meta property="og:description" content="Renegade Immortal Subtitle Indonesia, English, Portuguese, Turkish, Spanish, Italian, Polish, Arabic, Thai, German Renegade Immortal">' +
        '<div class="entry-content">English Wang Lin seeks the path of immortality and defies his mediocre talent. Indonesia Wang Lin adalah anak yang sangat cerdas.</div>' +
        '<a href="/renegade-immortal-episode-170/">Renegade Immortal Episode 170</a>' +
        '<a href="/anime/martial-master/">Martial Master</a>',
        { status: 200 }
      );
    };
    const result = await fetchSeriesRelations("Renegade Immortal", fetchImpl, {
      providerId: "animxin",
      sourceUrl: "https://animxin.asia/renegade-immortal/",
    });
    assert.equal(result.matched, true);
    assert.equal(result.source, "provider");
    assert.equal(result.synopsis, "Wang Lin seeks the path of immortality and defies his mediocre talent.");
    assert.equal(result.related.length, 0); // لا علاقات عشوائية من صفحة المصدر
  });

  it("returns unmatched when the provider page has no synopsis or related series", async () => {
    const fetchImpl = async (url) => {
      const target = String(url);
      if (target.includes("graphql.anilist.co") || target.includes("api.jikan.moe")) {
        return new Response("blocked", { status: 500 });
      }
      return new Response('<title>Unknown Show</title>', { status: 200 });
    };
    const result = await fetchSeriesRelations("Unknown Show", fetchImpl, {
      providerId: "animxin",
      sourceUrl: "https://animxin.asia/unknown-show/",
    });
    assert.equal(result.matched, false);
  });
});

describe("fetchSeriesRelations Arabic-wrapped WIT title", () => {
  it("strips the wrapper so Kitsu matches and previous season appears", async () => {
    let kitsuQuery = null;
    const fetchImpl = async (url) => {
      const target = String(url);
      if (target.includes("graphql.anilist.co") || target.includes("api.jikan.moe")) {
        return new Response("blocked", { status: 500 });
      }
      if (target.includes("/media-relationships")) {
        return Response.json({
          data: [{
            attributes: { role: "prequel" },
            relationships: { destination: { data: { type: "anime", id: "2" } } },
          }],
          included: [{
            id: "2",
            attributes: {
              canonicalTitle: "Tensei Kizoku Kantei Skill de Nariagaru 2nd Season",
              subtype: "TV", status: "finished", episodeCount: 12,
              posterImage: { small: "https://media.kitsu.io/poster.jpg" },
            },
          }],
        });
      }
      if (target.includes("kitsu.io")) {
        kitsuQuery = new URL(target).searchParams.get("filter[text]");
        return Response.json({
          data: [{
            id: "3",
            attributes: {
              canonicalTitle: "Tensei Kizoku Kantei Skill de Nariagaru 3rd Season",
              titles: {}, synopsis: "Third season.", subtype: "TV",
              status: "finished", episodeCount: 12, averageRating: "75.0",
              posterImage: { small: "https://media.kitsu.io/poster3.jpg" },
            },
          }],
        });
      }
      return new Response("unexpected", { status: 500 });
    };
    const result = await fetchSeriesRelations(
      "جميع حلقات انمي Tensei Kizoku Kantei Skill de Nariagaru 3rd Season مترجمة اون لاين",
      fetchImpl,
      { providerId: "witanime", sourceUrl: "https://witanime.onl/anime/tensei-kizoku-kantei-skill-de-nariagaru-3rd-season/" }
    );
    assert.equal(kitsuQuery, "Tensei Kizoku Kantei Skill de Nariagaru 3rd Season");
    assert.equal(result.matched, true);
    assert.equal(result.source, "kitsu");
    assert.equal(result.previousSeason.length, 1);
    assert.match(result.previousSeason[0].title, /2nd Season/);
  });
});
