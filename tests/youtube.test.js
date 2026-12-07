import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  extractVideoIdFromUrl,
  parsePipedPlaylist,
  extractPlaylistVideos,
  findContinuationToken,
  fetchYouTubePlaylistKeyless,
} from "../src/youtube.js";

describe("extractVideoIdFromUrl", () => {
  it("extracts the 11-char id from watch and short URLs", () => {
    assert.equal(extractVideoIdFromUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL123"), "dQw4w9WgXcQ");
    assert.equal(extractVideoIdFromUrl("https://youtu.be/dQw4w9WgXcQ"), "dQw4w9WgXcQ");
    assert.equal(extractVideoIdFromUrl("https://example.com/nope"), null);
    assert.equal(extractVideoIdFromUrl(""), null);
  });
});

describe("parsePipedPlaylist", () => {
  it("parses videos with url-based ids and thumbnails", () => {
    const parsed = parsePipedPlaylist({
      name: "Shrouding the Heavens",
      videos: [
        { url: "/watch?v=dQw4w9WgXcQ", title: "Episode 1", thumbnail: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg" },
        { videoId: "abcdefghijk", title: "Episode 2", thumbnail: "" },
        { url: "/watch?v=short", title: "Bad entry" },
      ],
    });
    assert.equal(parsed.title, "Shrouding the Heavens");
    assert.equal(parsed.episodes.length, 2);
    assert.equal(parsed.episodes[0].videoId, "dQw4w9WgXcQ");
    assert.equal(parsed.episodes[1].position, 1);
    assert.equal(parsed.episodes[1].title, "Episode 2");
  });

  it("accepts relatedStreams and returns null for non-playlist data", () => {
    const parsed = parsePipedPlaylist({
      name: "Playlist",
      relatedStreams: [{ url: "/watch?v=dQw4w9WgXcQ", title: "Ep 1" }],
    });
    assert.equal(parsed.episodes.length, 1);
    assert.equal(parsePipedPlaylist(null), null);
    assert.equal(parsePipedPlaylist({ name: "Empty" }), null);
  });
});

describe("extractPlaylistVideos", () => {
  it("deep-searches Innertube JSON for playlistVideoRenderer items", () => {
    const root = {
      contents: {
        twoColumnBrowseResultsRenderer: {
          tabs: [
            {
              tabRenderer: {
                content: {
                  sectionListRenderer: {
                    contents: [
                      {
                        itemSectionRenderer: {
                          contents: [
                            {
                              playlistVideoListRenderer: {
                                contents: [
                                  {
                                    playlistVideoRenderer: {
                                      videoId: "dQw4w9WgXcQ",
                                      title: { runs: [{ text: "Episode 1" }] },
                                      thumbnail: { thumbnails: [{ url: "https://i.ytimg.com/small.jpg" }, { url: "https://i.ytimg.com/big.jpg" }] },
                                    },
                                  },
                                  {
                                    playlistVideoRenderer: {
                                      videoId: "abcdefghijk",
                                      title: { simpleText: "Episode 2" },
                                    },
                                  },
                                  // Same video twice must be deduped.
                                  {
                                    playlistVideoRenderer: {
                                      videoId: "dQw4w9WgXcQ",
                                      title: { runs: [{ text: "Episode 1 dup" }] },
                                    },
                                  },
                                ],
                              },
                            },
                          ],
                        },
                      },
                    ],
                  },
                },
              },
            },
          ],
        },
      },
    };
    const episodes = extractPlaylistVideos(root);
    assert.equal(episodes.length, 2);
    assert.equal(episodes[0].title, "Episode 1");
    assert.equal(episodes[0].thumbnail, "https://i.ytimg.com/big.jpg");
    assert.equal(episodes[1].title, "Episode 2");
  });

  it("returns an empty list when no renderers exist", () => {
    assert.deepEqual(extractPlaylistVideos({ contents: {} }), []);
    assert.deepEqual(extractPlaylistVideos(null), []);
  });
});

describe("findContinuationToken", () => {
  it("finds a continuationCommand token anywhere in the response", () => {
    const root = {
      onResponseReceivedActions: [
        {
          appendContinuationItemsAction: {
            continuationItems: [
              { continuationItemRenderer: { continuationEndpoint: { continuationCommand: { token: "TOKEN123" } } } },
            ],
          },
        },
      ],
    };
    assert.equal(findContinuationToken(root), "TOKEN123");
    assert.equal(findContinuationToken({}), null);
  });
});

describe("fetchYouTubePlaylistKeyless", () => {
  it("uses Piped first and never touches Innertube on success", async () => {
    const calls = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (input) => {
      calls.push(String(input));
      if (String(input).includes("pipedapi.kavin.rocks/playlists/")) {
        return new Response(
          JSON.stringify({
            name: "Piped Playlist",
            videos: [{ url: "/watch?v=dQw4w9WgXcQ", title: "Ep 1" }],
          }),
          { headers: { "Content-Type": "application/json" } }
        );
      }
      throw new Error("Unexpected fetch: " + input);
    };
    try {
      const result = await fetchYouTubePlaylistKeyless("PL1234567890abcdef");
      assert.equal(result.source, "piped");
      assert.equal(result.title, "Piped Playlist");
      assert.equal(result.episodes.length, 1);
      assert.ok(!calls.some((url) => url.includes("youtubei")), "Innertube must not be called");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("falls back to Innertube browse when every Piped server fails", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      const url = String(input);
      if (url.includes("piped")) {
        return new Response("unavailable", { status: 503 });
      }
      if (url.includes("youtubei/v1/browse")) {
        const body = JSON.parse(init.body);
        if (body.browseId === "VLPL1234567890abcdef") {
          return new Response(
            JSON.stringify({
              contents: {
                playlistVideoListRenderer: {
                  contents: [
                    { playlistVideoRenderer: { videoId: "dQw4w9WgXcQ", title: { runs: [{ text: "Ep 1" }] } } },
                  ],
                },
              },
              header: { playlistHeaderRenderer: { title: { runs: [{ text: "Innertube Playlist" }] } } },
            }),
            { headers: { "Content-Type": "application/json" } }
          );
        }
        throw new Error("Unexpected browse body");
      }
      throw new Error("Unexpected fetch: " + url);
    };
    try {
      const result = await fetchYouTubePlaylistKeyless("PL1234567890abcdef");
      assert.equal(result.source, "innertube");
      assert.equal(result.title, "Innertube Playlist");
      assert.equal(result.episodes.length, 1);
      assert.equal(result.episodes[0].videoId, "dQw4w9WgXcQ");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
