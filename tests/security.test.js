/**
 * AniDoa — tests/security.test.js
 * اختبارات أدوات الأمان النقية في src/security.js.
 * Node built-ins فقط (node:test + node:assert) — بدون أي اعتماديات.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  securityHeaders,
  withSecurityHeaders,
  isValidVideoId,
  isValidPlaylistId,
  timingSafeEqual,
  getClientIp,
  hourBucket,
  dayBucket,
  rateLimitKey,
  isPosterHost,
  POSTER_PROXY_HOSTS,
} from "../src/security.js";

describe("isValidVideoId / isValidPlaylistId", () => {
  it("accepts only provider episode IDs (DM_ + 24 hex)", () => {
    assert.equal(isValidVideoId("DM_" + "a".repeat(24)), true);
    assert.equal(isValidVideoId("DM_" + "0123456789abcdef01234567"), true);
  });

  it("rejects YouTube video IDs and any other shape", () => {
    assert.equal(isValidVideoId("dQw4w9WgXcQ"), false);
    assert.equal(isValidVideoId("aB3-_xY9z0Q"), false);
    assert.equal(isValidVideoId("DM_short"), false);
    assert.equal(isValidVideoId("DM_" + "g".repeat(24)), false);
    assert.equal(isValidVideoId("DM_" + "a".repeat(23)), false);
    assert.equal(isValidVideoId("DM_" + "a".repeat(25)), false);
    assert.equal(isValidVideoId("short"), false);
    assert.equal(isValidVideoId(""), false);
    assert.equal(isValidVideoId(null), false);
  });

  it("accepts only provider series IDs (SRC_ + 24 hex)", () => {
    assert.equal(isValidPlaylistId("SRC_" + "b".repeat(24)), true);
    assert.equal(isValidPlaylistId("SRC_" + "0123456789abcdef01234567"), true);
  });

  it("rejects YouTube playlist IDs and any other shape", () => {
    assert.equal(isValidPlaylistId("PL1234567890abcdef"), false);
    assert.equal(isValidPlaylistId("UU12345678"), false);
    assert.equal(isValidPlaylistId("SRC_short"), false);
    assert.equal(isValidPlaylistId("SRC_" + "g".repeat(24)), false);
    assert.equal(isValidPlaylistId("SRC_" + "b".repeat(23)), false);
    assert.equal(isValidPlaylistId("short"), false);
    assert.equal(isValidPlaylistId(""), false);
    assert.equal(isValidPlaylistId(null), false);
  });
});

describe("hourBucket / dayBucket / rateLimitKey", () => {
  it("formats hour buckets as YYYY-MM-DDTHH in UTC", () => {
    assert.equal(hourBucket(new Date("2026-11-23T01:23:45.000Z")), "2026-11-23T01");
    assert.equal(hourBucket(new Date("2026-01-05T23:59:59.000Z")), "2026-01-05T23");
  });

  it("formats day buckets as YYYY-MM-DD in UTC", () => {
    assert.equal(dayBucket(new Date("2026-11-23T01:23:45.000Z")), "2026-11-23");
    assert.equal(dayBucket(new Date("2026-01-05T23:59:59.000Z")), "2026-01-05");
  });

  it("builds rate limit keys as prefix:id:bucket", () => {
    assert.equal(rateLimitKey("rl", "1.2.3.4", "2026-11-23T01"), "rl:1.2.3.4:2026-11-23T01");
    assert.equal(rateLimitKey("rl", "global", "2026-11-23"), "rl:global:2026-11-23");
  });
});

describe("securityHeaders", () => {
  it("includes a CSP covering provider players and fonts; YouTube only as nocookie trailer (owner request 2026-12-13)", () => {
    const headers = securityHeaders();
    const csp = headers["Content-Security-Policy"];
    assert.ok(csp.includes("https://fonts.googleapis.com"));
    assert.ok(csp.includes("https://fonts.gstatic.com"));
    assert.ok(csp.includes("frame-ancestors 'none'"));
    assert.ok(csp.includes("dailymotion.com"), "Dailymotion player host must stay allowed");
    assert.ok(csp.includes("videa.hu"), "Videa player host must stay allowed");
    assert.ok(!csp.includes("www.youtube.com"), "no YouTube episode player host in CSP");
    assert.ok(!csp.includes("ytimg.com"), "no ytimg host in CSP");
    assert.ok(csp.includes("https://www.youtube-nocookie.com"), "trailer embed host allowed");
  });

  it("includes the standard hardening headers", () => {
    const headers = securityHeaders();
    assert.equal(headers["X-Frame-Options"], "DENY");
    assert.equal(headers["X-Content-Type-Options"], "nosniff");
    assert.equal(headers["Referrer-Policy"], "strict-origin-when-cross-origin");
    assert.ok(headers["Permissions-Policy"].includes("camera=()"));
    assert.ok(headers["Strict-Transport-Security"].includes("max-age=31536000"));
  });

  it("img-src allows only WIT/AnimXin and metadata poster hosts", () => {
    const headers = securityHeaders();
    const csp = headers["Content-Security-Policy"];
    const imgSrc = csp.split(";").find((d) => d.trim().startsWith("img-src")) || "";
    // WIT-only anime + AnimXin donghua; removed-source poster hosts stay out.
    for (const host of [
      "https://animxin.asia",
      "https://animexin.dev",
      "https://*.dmcdn.net",
      "https://witanime.onl",
      "https://*.wp.com",
      "blob:",
      "https://s4.anilist.co",
      "https://cdn.myanimelist.net",
    ]) {
      assert.ok(imgSrc.includes(host), `img-src must allow poster host ${host}`);
    }
    assert.ok(!imgSrc.includes("animee4up.com"));
    assert.ok(!imgSrc.includes("shahiid"));
    assert.ok(!imgSrc.includes("*.shop"));
  });

  it("withSecurityHeaders merges headers into a new Response", async () => {
    const original = new Response("hello", {
      status: 200,
      headers: { "Content-Type": "text/plain", "Cache-Control": "no-store" },
    });
    const wrapped = withSecurityHeaders(original);
    assert.equal(wrapped.status, 200);
    assert.equal(wrapped.headers.get("Content-Type"), "text/plain");
    assert.equal(wrapped.headers.get("Cache-Control"), "no-store");
    assert.equal(wrapped.headers.get("X-Frame-Options"), "DENY");
    assert.ok(wrapped.headers.get("Content-Security-Policy").includes("default-src 'self'"));
    assert.equal(await wrapped.text(), "hello");
  });
});

describe("timingSafeEqual", () => {
  it("returns true for equal strings", () => {
    assert.equal(timingSafeEqual("abc", "abc"), true);
    assert.equal(timingSafeEqual("", ""), true);
    assert.equal(timingSafeEqual("AniDoa-2026-Secret!", "AniDoa-2026-Secret!"), true);
  });

  it("returns false for unequal strings", () => {
    assert.equal(timingSafeEqual("abc", "abd"), false);
    assert.equal(timingSafeEqual("abc", "abcd"), false);
    assert.equal(timingSafeEqual("abcd", "abc"), false);
    assert.equal(timingSafeEqual("", "a"), false);
  });

  it("returns false for non-string input", () => {
    assert.equal(timingSafeEqual(null, "a"), false);
    assert.equal(timingSafeEqual("a", undefined), false);
    assert.equal(timingSafeEqual(123, 123), false);
  });
});

describe("getClientIp", () => {
  function fakeRequest(headers) {
    return { headers: new Headers(headers) };
  }

  it("prefers CF-Connecting-IP", () => {
    assert.equal(
      getClientIp(fakeRequest({ "CF-Connecting-IP": "1.2.3.4", "X-Forwarded-For": "5.6.7.8" })),
      "1.2.3.4"
    );
  });

  it("falls back to the first X-Forwarded-For entry", () => {
    assert.equal(getClientIp(fakeRequest({ "X-Forwarded-For": "5.6.7.8, 9.9.9.9" })), "5.6.7.8");
  });

  it("returns 'unknown' when no IP headers exist", () => {
    assert.equal(getClientIp(fakeRequest({})), "unknown");
    assert.equal(getClientIp(null), "unknown");
    assert.equal(getClientIp({}), "unknown");
  });
});

describe("Content-Security-Policy frame sources (Batch 3)", () => {
  it("allows Ok.ru and Rumble player iframes, bans Share4Max/Mp4upload (2026-12-14)", () => {
    const csp = securityHeaders()["Content-Security-Policy"];
    const frameSrc = csp.split(";").map((part) => part.trim()).find((part) => part.startsWith("frame-src"));
    assert.ok(frameSrc, "frame-src directive missing");
    for (const host of ["https://ok.ru", "https://rumble.com", "https://odysee.com", "https://uqload.is", "https://dood.to", "https://playmogo.com", "https://sendvid.com", "https://vidmoly.net", "https://rubyvidhub.com"]) {
      assert.ok(frameSrc.includes(host), "frame-src must allow " + host);
    }
    assert.ok(!frameSrc.includes("share4max"), "Share4Max must stay banned");
    assert.ok(!frameSrc.includes("mp4upload"), "Mp4upload must stay banned");
  });
});

describe("Content-Security-Policy media sources (Batch 3.3)", () => {
  it("allows Yandex Disk direct-download hosts for the native video player", () => {
    const csp = securityHeaders()["Content-Security-Policy"];
    const mediaSrc = csp.split(";").map((part) => part.trim()).find((part) => part.startsWith("media-src"));
    assert.ok(mediaSrc, "media-src directive missing");
    assert.ok(mediaSrc.includes("https://*.yandex.net"), "media-src must allow Yandex download hosts");
  });
});

describe("Poster proxy hosts: Jetpack Photon (Batch E, 2026-12-08)", () => {
  it("allows i0/i1/i2.wp.com so WIT series-page posters go through /poster", () => {
    for (const host of ["i0.wp.com", "i1.wp.com", "i2.wp.com"]) {
      assert.ok(POSTER_PROXY_HOSTS.includes(host), `${host} must be in the proxy allowlist`);
      assert.equal(isPosterHost(host), true, `${host} must be a poster host`);
    }
    // أي نطاق فرعي wp.com آخر (مثل i3) يُقبل باللاحقة أيضاً.
    assert.equal(isPosterHost("i3.wp.com"), true, "wp.com subdomains must be poster hosts");
    assert.equal(isPosterHost("evil.example"), false, "unrelated hosts must stay out");
    assert.equal(isPosterHost("notwp.com"), false, "lookalike suffixes must stay out");
    for (const host of ["media.kitsu.app", "s4.anilist.co", "cdn.myanimelist.net"]) {
      assert.ok(POSTER_PROXY_HOSTS.includes(host), `${host} must be proxied`);
      assert.equal(isPosterHost(host), true);
    }
  });
});
