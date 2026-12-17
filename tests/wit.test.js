import test from "node:test";
import assert from "node:assert/strict";
import { parseWitCsrf, parseWitSourcesUrl, parseWitServerTokens, isAllowedWitEmbed, fetchWitEpisodeServers } from "../src/wit.js";

test("wit csrf/sources/tokens parse", () => {
  const html = `<meta name="csrf-token" content="tok123"><script>var c={sourcesUrl:'https:\\/\\/witanime.site\\/watch\\/x\\/1\\/sources'}</script>`;
  assert.equal(parseWitCsrf(html), "tok123");
  assert.equal(parseWitSourcesUrl(html, "https://witanime.site/watch/x/1"), "https://witanime.site/watch/x/1/sources");
  const servers = parseWitServerTokens({ players: { "1080": [{ token: "a", label: "Uqload" }] }, versions: { sub: { players: { "720": [{ token: "b", label: "Ok" }] } } }, downloads: { "1080": [{ token: "c" }] } });
  assert.deepEqual(servers.map(s => s.token), ["a", "b"]);
});
test("wit embed allowlist bans share4max/mp4upload/mega", () => {
  assert.equal(isAllowedWitEmbed("https://uqload.vc/embed-x.html"), true);
  assert.equal(isAllowedWitEmbed("https://share4max.com/x"), false);
  assert.equal(isAllowedWitEmbed("https://mega.nz/embed/x"), false);
});
test("wit server flow page->sources->gate", async () => {
  const calls = [];
  const fake = async (url, opts={}) => {
    calls.push(url + " " + (opts.method||"GET"));
    if (url.endsWith("/watch/bai-ri-cheng-wang/1")) return new Response(`<meta name="csrf-token" content="t">sourcesUrl:'https://witanime.site/watch/bai-ri-cheng-wang/1/sources'`, {status:200});
    if (url.endsWith("/sources")) return Response.json({players:{"1080":[{token:"tok1",label:"Uqload"}]}});
    if (url.includes("/watch/stream-source/")) return Response.json({gateUrl:"/watch/stream-gate/tok1"});
    if (url.includes("/watch/stream-gate/")) return new Response(null,{status:302,headers:{location:"https://uqload.vc/embed-abc.html"}});
    return new Response("no",{status:404});
  };
  const r = await fetchWitEpisodeServers("bai-ri-cheng-wang", 1, fake);
  assert.equal(r.ok, true);
  assert.equal(r.players[0].embedUrl, "https://uqload.vc/embed-abc.html");
  assert.equal(calls.length, 4);
});
