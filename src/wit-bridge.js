/**
 * AniDoa WIT bridge (userscript).
 * Runs only on witanime.site/watch/* in the visitor's own browser,
 * where WIT is reachable and same-origin reads are allowed. It asks
 * WIT for this episode's stream-gate URLs and returns them to the
 * AniDoa watch page that opened it. No tokens are stored by AniDoa.
 */
export const WIT_BRIDGE_USERSCRIPT = `// ==UserScript==
// @name         AniDoa WIT Bridge
// @namespace    https://anidoa.vercel.app
// @version      1.0.0
// @description  Return WIT stream-gate servers to AniDoa
// @match        https://witanime.site/watch/*
// @grant        none
// @run-at       document-idle
// ==/UserScript==
(function () {
  "use strict";
  var params = new URLSearchParams(location.search);
  var ret = params.get("anidoa_return") || "";
  var returnUrl = null;
  try {
    returnUrl = new URL(ret);
    if (!/^(anidoa\.vercel\.app|anidoa\.[a-z0-9-]+\.workers\.dev)$/i.test(returnUrl.hostname)) returnUrl = null;
  } catch (e) { returnUrl = null; }
  if (!returnUrl) return;
  var html = document.documentElement.innerHTML || "";
  var csrfMatch = html.match(/name=["']csrf-token["']\s+content=["']([^"']+)["']/i);
  var sourcesMatch = html.match(/sourcesUrl\s*:\s*["']([^"']+)["']/);
  if (!csrfMatch || !sourcesMatch) return;
  var csrf = csrfMatch[1];
  var sourcesUrl = new URL(sourcesMatch[1].replace(/\\\//g, "/"), location.origin).toString();
  var headers = {
    "Accept": "application/json",
    "X-CSRF-TOKEN": csrf,
    "X-Requested-With": "XMLHttpRequest"
  };
  fetch(sourcesUrl, { method: "POST", headers: headers, credentials: "same-origin" })
    .then(function (r) { return r.json(); })
    .then(function (json) {
      var tokens = [];
      var groups = [];
      if (json && json.players) groups.push(json.players);
      if (json && json.versions) Object.keys(json.versions).forEach(function (k) {
        if (json.versions[k] && json.versions[k].players) groups.push(json.versions[k].players);
      });
      groups.forEach(function (players) {
        Object.keys(players || {}).forEach(function (quality) {
          (players[quality] || []).forEach(function (item) {
            if (item && item.token && tokens.indexOf(item.token) < 0) tokens.push(item.token);
          });
        });
      });
      return Promise.all(tokens.slice(0, 6).map(function (token) {
        return fetch("/watch/stream-source/" + encodeURIComponent(token), {
          method: "POST", headers: headers, credentials: "same-origin"
        }).then(function (r) { return r.json().catch(function () { return null; }); })
          .then(function (body) {
            var gate = body && body.gateUrl ? body.gateUrl : "/watch/stream-gate/" + encodeURIComponent(token);
            var u = new URL(gate, location.origin);
            return u.hostname === "witanime.site" ? u.toString() : "";
          }).catch(function () { return ""; });
      }));
    })
    .then(function (gates) {
      gates = gates.filter(Boolean);
      if (!gates.length) return;
      returnUrl.hash = "witPlayers=" + encodeURIComponent(JSON.stringify(gates));
      location.replace(returnUrl.toString());
    })
    .catch(function () {});
})();
`;
