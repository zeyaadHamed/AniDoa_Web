/**
 * AniDoa — src/ui.js
 * كل واجهات المنصة: HTML + CSS + JavaScript المضمّن.
 * Mobile-First Dark Mode، RTL، خط Cairo.
 * الألوان: خلفية #0B0F19، كروت #151C2C، أساسي زمردي #10B981، ثانوي كهرماني #F59E0B.
 */

import { findActiveCue, cuesToSrt, sortCues } from "./cues.js";

export function escapeHtml(value) {
  return String(value == null ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function safeJsonForHtml(value) {
  return JSON.stringify(value).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026");
}

/**
 * شعار AniDoa: مثلث تشغيل مدمج مع هالة طاقة (Qi) — SVG مضمّن.
 */
export function logoSVG(size) {
  const s = size || 40;
  return (
    '<svg width="' + s + '" height="' + s + '" viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="AniDoa logo">' +
    '<defs><linearGradient id="qiGrad" x1="0" y1="0" x2="64" y2="64" gradientUnits="userSpaceOnUse">' +
    '<stop stop-color="#10B981"/><stop offset="1" stop-color="#F59E0B"/></linearGradient></defs>' +
    '<circle cx="32" cy="32" r="28" stroke="url(#qiGrad)" stroke-width="3" opacity="0.95"/>' +
    '<circle cx="32" cy="32" r="22" stroke="#10B981" stroke-width="1.5" stroke-dasharray="4 5" opacity="0.55"/>' +
    '<circle cx="50" cy="14" r="3.2" fill="#F59E0B"/>' +
    '<circle cx="14" cy="48" r="2.4" fill="#10B981"/>' +
    '<path d="M27 21.5v21c0 1.6 1.7 2.6 3.1 1.8l16.5-10.5c1.3-.8 1.3-2.7 0-3.6L30.1 19.7c-1.4-.8-3.1.2-3.1 1.8z" fill="#10B981"/>' +
    "</svg>"
  );
}

const BASE_CSS = `
*{box-sizing:border-box}
:root{--bg:#0B0F19;--card:#151C2C;--card2:#1B2438;--primary:#10B981;--secondary:#F59E0B;--text:#F1F5F9;--muted:#94A3B8;--border:#24304A;--danger:#EF4444}
html{direction:rtl}
body{margin:0;font-family:'Cairo',system-ui,-apple-system,'Segoe UI',sans-serif;background:var(--bg);color:var(--text);min-height:100vh;line-height:1.7}
a{color:inherit;text-decoration:none}
button{font-family:inherit;cursor:pointer}
input,textarea,select{font-family:inherit}
.container{max-width:1180px;margin:0 auto;padding:0 16px 48px}
header.site{position:sticky;top:0;z-index:50;background:rgba(11,15,25,.92);backdrop-filter:blur(10px);border-bottom:1px solid var(--border)}
.header-inner{max-width:1180px;margin:0 auto;padding:12px 16px;display:flex;align-items:center;gap:12px}
.brand{display:flex;align-items:center;gap:10px;font-weight:800;font-size:22px;letter-spacing:.2px}
.brand small{display:block;font-size:12px;color:var(--muted);font-weight:600;line-height:1.2}
.brand .logo-text{line-height:1.1}
.brand .logo-text em{font-style:normal;color:var(--primary)}
.nav{margin-inline-start:auto;display:flex;gap:8px;align-items:center}
.nav a{padding:8px 14px;border-radius:999px;background:var(--card);border:1px solid var(--border);font-weight:700;font-size:14px}
.nav a:hover{border-color:var(--primary)}
h1{font-size:26px;margin:22px 0 6px}
h2{font-size:20px;margin:24px 0 12px}
.subtitle{color:var(--muted);margin:0 0 18px;font-size:15px}
.searchbar{display:flex;gap:10px;margin:16px 0 20px}
.searchbar input{flex:1;background:var(--card);border:1px solid var(--border);color:var(--text);border-radius:12px;padding:12px 14px;font-size:16px;outline:none}
.searchbar input:focus{border-color:var(--primary)}
.btn{border:none;border-radius:12px;padding:12px 18px;font-weight:800;font-size:15px;background:linear-gradient(135deg,#10B981,#059669);color:#FFFFFF;transition:transform .08s ease,filter .15s}
.btn:hover{filter:brightness(1.08)}
.btn:active{transform:scale(.98)}
.btn.secondary{background:var(--secondary);color:#21170A}
.btn.ghost{background:var(--card);color:var(--text);border:1px solid var(--border)}
.btn.danger{background:transparent;color:#FCA5A5;border:1px solid #7F1D1D}
.btn.small{padding:8px 12px;font-size:13px;border-radius:10px}
.btn:disabled{opacity:.6;cursor:not-allowed}
.grid{display:grid;grid-template-columns:repeat(2,1fr);gap:14px}
@media(min-width:700px){.grid{grid-template-columns:repeat(3,1fr)}}
@media(min-width:1020px){.grid{grid-template-columns:repeat(4,1fr)}}
.card{background:var(--card);border:1px solid var(--border);border-radius:16px;overflow:hidden;transition:transform .15s,border-color .15s;position:relative}
.card:hover{transform:translateY(-3px);border-color:var(--primary)}
.card img.thumb{width:100%;aspect-ratio:16/9;object-fit:cover;display:block;background:#0F172A}
.card-body{padding:12px}
.card-title{font-weight:800;font-size:15px;line-height:1.5;min-height:48px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.card-meta{color:var(--muted);font-size:13px;margin-top:6px;display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.badge{display:inline-block;background:rgba(245,158,11,.16);color:var(--secondary);border:1px solid rgba(245,158,11,.45);padding:2px 8px;border-radius:999px;font-size:12px;font-weight:800}
.badge.green{background:rgba(16,185,129,.14);color:#34D399;border-color:rgba(16,185,129,.45)}
.card-actions{display:flex;gap:8px;margin-top:10px}
.card-actions .btn{flex:1}
.empty{background:var(--card);border:1px dashed var(--border);border-radius:16px;padding:36px 20px;text-align:center;color:var(--muted)}
.empty b{color:var(--text);font-size:18px;display:block;margin-bottom:6px}
.panel{background:var(--card);border:1px solid var(--border);border-radius:16px;padding:16px;margin-top:18px}
.panel h2{margin-top:0}
.field{margin-bottom:12px}
.field label{display:block;font-weight:700;font-size:14px;margin-bottom:6px}
.field input,.field textarea{width:100%;background:#0B0F19;border:1px solid var(--border);color:var(--text);border-radius:12px;padding:11px 13px;font-size:15px;outline:none}
.field input:focus,.field textarea:focus{border-color:var(--primary)}
.field textarea{min-height:120px;resize:vertical}
.field .hint{color:var(--muted);font-size:13px;margin-top:5px}
.alert{border-radius:12px;padding:12px 14px;font-weight:700;font-size:14px;margin:12px 0;display:none}
.alert.show{display:block}
.alert.error{background:rgba(239,68,68,.14);border:1px solid rgba(239,68,68,.5);color:#FCA5A5}
.alert.success{background:rgba(16,185,129,.14);border:1px solid rgba(16,185,129,.5);color:#6EE7B7}
.alert.info{background:rgba(245,158,11,.12);border:1px solid rgba(245,158,11,.45);color:#FCD34D}
.spinner{width:22px;height:22px;border:3px solid var(--border);border-top-color:var(--primary);border-radius:50%;display:inline-block;animation:spin .8s linear infinite;vertical-align:middle}
@keyframes spin{to{transform:rotate(360deg)}}
.skeleton{border-radius:16px;background:linear-gradient(90deg,#151C2C 25%,#1B2438 50%,#151C2C 75%);background-size:200% 100%;animation:shimmer 1.2s infinite;min-height:210px}
@keyframes shimmer{to{background-position:-200% 0}}
footer{border-top:1px solid var(--border);color:var(--muted);text-align:center;padding:22px 16px;font-size:13px}
.watch-title{font-size:20px;margin:18px 0 4px}
.watch-sub{color:var(--muted);font-size:14px;margin:0 0 12px}
.player-wrap{position:relative;width:100%;aspect-ratio:16/9;background:#000;border-radius:16px;overflow:hidden;border:1px solid var(--border)}
.player-wrap iframe,.player-wrap #yt-player{position:absolute;inset:0;width:100%;height:100%;border:0}
.subtitle-overlay{position:absolute;left:0;right:0;bottom:9%;text-align:center;pointer-events:none;padding:0 8%;z-index:5;display:flex;justify-content:center}
.subtitle-overlay span{display:inline-block;font-weight:800;line-height:1.9;border-radius:8px;padding:2px 12px;max-width:100%;word-break:break-word}
.controls{background:var(--card);border:1px solid var(--border);border-radius:16px;padding:14px;margin-top:14px}
.controls-row{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:10px}
.controls-row:last-child{margin-bottom:0}
.controls-label{font-weight:800;font-size:13px;color:var(--muted);min-width:92px}
.chip{border:1px solid var(--border);background:#0B0F19;color:var(--text);border-radius:999px;padding:7px 12px;font-weight:800;font-size:13px}
.chip.active{background:var(--primary);color:#FFFFFF;border-color:var(--primary)}
.chip:hover{border-color:var(--primary)}
input[type=range]{accent-color:var(--primary)}
.sync-value{font-weight:800;color:var(--secondary);min-width:64px;text-align:center}
.ep-nav{display:flex;gap:10px;margin-top:14px}
.ep-nav .btn{flex:1}
.episodes{margin-top:18px}
.ep-list{display:grid;gap:10px}
@media(min-width:760px){.ep-list{grid-template-columns:1fr 1fr}}
.ep-item{display:flex;gap:12px;background:var(--card);border:1px solid var(--border);border-radius:14px;padding:10px;align-items:center;text-align:start;width:100%;color:var(--text)}
.ep-item:hover{border-color:var(--primary)}
.ep-item.current{border-color:var(--primary);background:#052E22}
.ep-item img{width:120px;aspect-ratio:16/9;object-fit:cover;border-radius:10px;flex-shrink:0;background:#0F172A}
.ep-item .ep-num{font-size:12px;color:var(--secondary);font-weight:800}
.ep-item .ep-title{font-weight:700;font-size:14px;line-height:1.5;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.resume-bar{display:none;background:rgba(16,185,129,.14);border:1px solid rgba(16,185,129,.5);border-radius:12px;padding:12px 14px;margin:14px 0;font-weight:700}
.resume-bar.show{display:flex;gap:10px;align-items:center;justify-content:space-between;flex-wrap:wrap}
.manual-box{margin-top:12px;border-top:1px dashed var(--border);padding-top:12px}
.file-input{width:100%;padding:10px;background:#0B0F19;border:1px dashed var(--border);border-radius:12px;color:var(--text)}
.checkbox-row{display:flex;align-items:center;gap:8px;font-weight:700;font-size:14px}

body{background:radial-gradient(ellipse at 82% 8%,rgba(16,185,129,.20),transparent 34%),radial-gradient(ellipse at 4% 42%,rgba(44,67,103,.13),transparent 30%),var(--bg)}
header.site{background:rgba(8,10,17,.91);border-bottom-color:rgba(16,185,129,.22);box-shadow:0 8px 28px rgba(0,0,0,.16)}
.brand{font-family:Georgia,serif;letter-spacing:.4px}
.brand .logo-text em{color:#34D399}
.nav a{background:rgba(21,28,44,.82);border-color:rgba(255,255,255,.08);transition:border-color .2s,background .2s}
.nav a:hover{background:rgba(16,185,129,.12);border-color:var(--primary)}
.container{padding-bottom:58px}
.home-hero{position:relative;isolation:isolate;display:grid;grid-template-columns:minmax(0,1.2fr) minmax(210px,.8fr);align-items:center;gap:25px;min-height:300px;margin:28px 0 24px;padding:34px 36px;border:1px solid rgba(16,185,129,.30);border-radius:24px;overflow:hidden;background:linear-gradient(115deg,rgba(13,22,19,.98),rgba(6,40,30,.88) 55%,rgba(15,22,35,.95));box-shadow:0 20px 60px rgba(0,0,0,.24),inset 0 1px rgba(255,255,255,.04)}
.home-hero:before{content:"";position:absolute;z-index:-1;width:360px;height:360px;border:1px solid rgba(245,158,11,.18);border-radius:50%;left:7%;top:50%;transform:translateY(-50%);box-shadow:0 0 0 22px rgba(245,158,11,.025),0 0 0 48px rgba(245,158,11,.018)}
.hero-kicker,.section-kicker{display:inline-flex;align-items:center;gap:9px;color:var(--secondary);font-size:11px;font-weight:900;letter-spacing:2px}
.hero-kicker:before{content:"";width:7px;height:7px;border-radius:50%;background:#34D399;box-shadow:0 0 13px #34D399}
.hero-title{font-size:clamp(30px,5vw,54px);font-weight:900;line-height:1.3;margin:12px 0}
.hero-title span{display:block;color:#34D399;text-shadow:0 0 28px rgba(52,211,153,.22)}
.hero-subtitle{max-width:570px;line-height:2;margin-bottom:0}
.hero-metrics{display:flex;gap:28px;flex-wrap:wrap;margin-top:23px}
.hero-metrics strong{display:block;color:var(--secondary);font:700 20px Georgia,serif}
.hero-metrics span{font-size:11px;color:var(--muted)}
.hero-seal{justify-self:center;position:relative;width:190px;height:190px;display:flex;flex-direction:column;align-items:center;justify-content:center;border:1px solid rgba(245,158,11,.55);border-radius:50%;color:var(--secondary);background:radial-gradient(circle,rgba(16,185,129,.18),transparent 68%);box-shadow:0 0 55px rgba(16,185,129,.13),inset 0 0 35px rgba(245,158,11,.06)}
.hero-seal:before,.hero-seal:after{content:"";position:absolute;inset:12px;border:1px solid rgba(245,158,11,.25);border-radius:50%}
.hero-seal:after{inset:-12px;border-style:dashed;opacity:.55}
.hero-seal span{font-size:88px;line-height:1;text-shadow:0 0 25px rgba(245,158,11,.35)}
.hero-seal small{font:700 9px Georgia,serif;letter-spacing:4px;margin-top:7px}
.searchbar{margin-top:22px}
.searchbar input{background:rgba(21,28,44,.9);border-color:rgba(255,255,255,.09)}
.searchbar input:focus,.field input:focus,.field textarea:focus{border-color:var(--primary);box-shadow:0 0 0 3px rgba(16,185,129,.12)}
.catalog-episodes{margin-top:14px}.catalog-episodes h3{font-size:17px}.catalog-episode-list{display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:8px}.catalog-episode-list a{display:grid;gap:3px;padding:10px 12px;background:#0F172A;border:1px solid var(--border);border-radius:10px}.catalog-episode-list a:hover{border-color:var(--primary)}.catalog-episode-list small{color:var(--muted);font-size:12px}.catalog-result{display:flex}
.catalog-actions{display:flex;gap:6px;flex-wrap:wrap}.catalog-actions .btn{flex:1}
.catalog-results{display:grid;gap:8px;margin-top:12px}.catalog-result{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 14px;border:1px solid var(--border);border-radius:12px;background:#0F172A}.catalog-result:hover{border-color:var(--primary)}.catalog-result b{display:block}.catalog-result small{display:block;color:var(--muted);font-size:12px}.catalog-result>span:last-child{white-space:nowrap;color:var(--secondary);font-size:13px;font-weight:700}#catalogProvider{max-width:180px;background:var(--card);border:1px solid var(--border);color:var(--text);border-radius:12px;padding:10px}
.source-strip{display:flex;align-items:center;flex-wrap:wrap;gap:9px;margin:0 0 23px;padding:12px 14px;border:1px solid var(--border);border-radius:14px;background:rgba(21,28,44,.56)}
.source-strip-label{font-size:12px;color:var(--muted);font-weight:800;margin-inline-end:4px}
.source-chip{display:inline-flex;align-items:center;gap:7px;padding:5px 10px;border-radius:8px;background:rgba(16,185,129,.10);border:1px solid rgba(16,185,129,.28);font-size:12px;font-weight:800;color:#F1C2CB}
.source-chip small{font-size:10px;color:var(--secondary);font-weight:700}
.source-chip.active{background:rgba(16,185,129,.09);border-color:rgba(16,185,129,.28);color:#A7E8D0}
.panel{border-color:rgba(16,185,129,.22);background:linear-gradient(145deg,rgba(21,28,44,.98),rgba(17,22,34,.98));box-shadow:0 15px 35px rgba(0,0,0,.12)}
.panel h2{font-size:21px}
.card{border-color:rgba(255,255,255,.08);background:linear-gradient(155deg,#182033,#111827)}
.card:hover{border-color:rgba(52,211,153,.72);box-shadow:0 14px 35px rgba(0,0,0,.22)}
.card img.thumb{aspect-ratio:16/10}
.card-title{min-height:46px}
.badge{background:rgba(245,158,11,.12);color:var(--secondary);border-color:rgba(245,158,11,.35)}
.btn.ghost{background:#171D2B;border-color:rgba(255,255,255,.12)}
.btn.danger{border-color:rgba(52,211,153,.45);color:#F5A0AE}
.alert.info{background:rgba(245,158,11,.10);border-color:rgba(245,158,11,.32);color:#E8CD98}
.spinner{border-top-color:#34D399}
.watch-title{font-size:24px;font-weight:900}
.player-wrap{border-color:rgba(16,185,129,.35);box-shadow:0 16px 45px rgba(0,0,0,.25)}
.controls{border-color:rgba(16,185,129,.22)}
.chip.active{box-shadow:0 0 18px rgba(16,185,129,.22)}
footer{border-color:rgba(16,185,129,.20)}
@media(max-width:720px){.home-hero{grid-template-columns:1fr;padding:27px 22px;min-height:0}.hero-seal{width:130px;height:130px;margin-top:12px}.hero-seal span{font-size:60px}.hero-seal small{font-size:7px}.hero-title{font-size:36px}.hero-metrics{justify-content:center;gap:22px}.hero-copy{text-align:center}.hero-kicker{justify-content:center}.hero-subtitle{margin-inline:auto}.nav{gap:5px}.nav a{padding:7px 10px;font-size:12px}}
@media(max-width:420px){.home-hero{padding:23px 16px}.hero-title{font-size:31px}.hero-metrics{gap:16px}.source-strip{gap:6px}.source-chip{font-size:11px;padding:5px 7px}}
.series-hero{display:grid;grid-template-columns:112px minmax(0,1fr);gap:16px;align-items:start;margin-top:18px}
.series-poster{width:112px;aspect-ratio:2/3;object-fit:cover;border-radius:14px;border:1px solid var(--border);background:#0F172A}
.series-poster-fallback{width:112px;aspect-ratio:2/3;border-radius:14px;border:1px solid var(--border);background:#0F172A;display:flex;align-items:center;justify-content:center;font-size:34px}
.series-hero h1{font-size:24px;line-height:1.4;margin:0 0 8px}
.series-meta{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:10px}
.series-meta .badge{font-size:12px}
.series-synopsis{color:#CBD5E1;font-size:14.5px;line-height:1.9;margin:0}
.series-synopsis:empty{display:none}
.series-sections{margin-top:22px}
.rel-section{margin-top:22px}
.rel-section h2{font-size:18px;margin:0 0 10px}
.rel-section:empty{display:none}
.rel-grid{display:grid;grid-template-columns:repeat(2,1fr);gap:10px}
@media(min-width:700px){.rel-grid{grid-template-columns:repeat(4,1fr)}}
.rel-card{background:var(--card);border:1px solid var(--border);border-radius:14px;overflow:hidden}
.rel-card img{width:100%;aspect-ratio:16/10;object-fit:cover;display:block;background:#0F172A}
.rel-card-body{padding:10px}
.rel-card-title{font-weight:800;font-size:13.5px;line-height:1.5;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.rel-card-meta{color:var(--muted);font-size:12px;margin-top:4px}
.ep-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:8px}
@media(min-width:700px){.ep-grid{grid-template-columns:repeat(6,1fr)}}
@media(min-width:1020px){.ep-grid{grid-template-columns:repeat(8,1fr)}}
.ep-num-btn{background:var(--card);border:1px solid var(--border);color:var(--text);border-radius:10px;padding:10px 4px;font-weight:800;font-size:14px;text-align:center}
.ep-num-btn:hover{border-color:var(--primary)}
.ep-num-btn.current{background:var(--primary);border-color:var(--primary);color:#FFFFFF}
.ep-num-btn.watched{border-color:rgba(16,185,129,.5)}
.player-note{color:var(--muted);font-size:13px;margin-top:8px}
.sync-status{font-size:13px;color:var(--muted);margin-top:8px}
@media(max-width:560px){.series-hero{grid-template-columns:88px minmax(0,1fr);gap:12px}.series-poster,.series-poster-fallback{width:88px}.series-hero h1{font-size:19px}}
`;

function layout(title, bodyHtml, extraScript) {
  return (
    "<!DOCTYPE html>\n" +
    '<html lang="ar" dir="rtl">\n' +
    "<head>\n" +
    '<meta charset="utf-8">\n' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">\n' +
    "<title>" + escapeHtml(title) + " | AniDoa</title>\n" +
    '<meta name="description" content="AniDoa — مشاهدة الدونغهوا (الأنمي الصيني) بترجمة عربية احترافية بالذكاء الاصطناعي.">\n' +
    '<link rel="icon" href="/favicon.svg" type="image/svg+xml">\n' +
    '<link rel="preconnect" href="https://fonts.googleapis.com">\n' +
    '<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>\n' +
    '<link href="https://fonts.googleapis.com/css2?family=Cairo:wght@400;600;700;800;900&display=swap" rel="stylesheet">\n' +
    "<style>" + BASE_CSS + "</style>\n" +
    "</head>\n" +
    "<body>\n" +
    '<header class="site"><div class="header-inner">' +
    '<a class="brand" href="/">' + logoSVG(42) + '<span class="logo-text">Ani<em>Doa</em><small>دونغهوا بترجمة عربية ذكية</small></span></a>' +
    '<nav class="nav"><a href="/">الرئيسية</a></nav>' +
    "</div></header>\n" +
    '<main class="container">' + bodyHtml + "</main>\n" +
    "<footer>صُنع بحب لمحبي الدونغهوا — AniDoa &copy; " + new Date().getFullYear() + " — الترجمة تتم بالذكاء الاصطناعي وقد تحتوي على أخطاء بسيطة.</footer>\n" +
    (extraScript || "") +
    "\n</body>\n</html>"
  );
}

export function renderErrorPage(title, message) {
  const body =
    '<h1>' + escapeHtml(title) + '</h1>' +
    '<div class="empty"><b>حدثت مشكلة</b>' + escapeHtml(message || "") + '<br><br><a class="btn" href="/">العودة إلى الرئيسية</a></div>';
  return layout(title, body, "");
}

export function renderHome(seriesList) {
  const list = Array.isArray(seriesList) ? seriesList : [];
  const cardsHtml = list
    .map((s) => {
      const thumb = s.thumbnail
        ? '<img class="thumb" src="' + escapeHtml(s.thumbnail) + '" alt="" loading="lazy">'
        : '<div class="thumb" style="aspect-ratio:16/9;background:#1B2438;display:flex;align-items:center;justify-content:center;font-size:32px">🎬</div>';
      return (
        '<article class="card" data-title="' + escapeHtml((s.title || "").toLowerCase()) + '" data-playlist="' + escapeHtml(s.playlistId) + '">' +
        '<a href="/watch?playlist=' + encodeURIComponent(s.playlistId) + '">' + thumb + "</a>" +
        '<div class="card-body">' +
        '<div class="card-title">' + escapeHtml(s.title || "مسلسل بدون عنوان") + "</div>" +
        '<div class="card-meta"><span>📺 ' + (s.episodeCount || 0) + " حلقة</span>" +
        (s.truncated ? '<span class="badge">أول 500 حلقة</span>' : "") +
        '<span class="continue-badge" data-continue-for="' + escapeHtml(s.playlistId) + '"></span></div>' +
        '<div class="card-actions">' +
        '<a class="btn small" href="/watch?playlist=' + encodeURIComponent(s.playlistId) + '">مشاهدة</a>' +
        '<button class="btn small ghost" onclick="resumeSeries(\'' + escapeHtml(s.playlistId) + '\')">متابعة</button>' +
        "</div></div></article>"
      );
    })
    .join("");

  const body =
    '<section class="home-hero"><div class="hero-copy"><span class="hero-kicker">THE CULTIVATION REALM</span>' +
    '<h1 class="hero-title">ارتقِ إلى <span>قمة العوالم</span></h1>' +
    '<p class="subtitle hero-subtitle">اكتشف عوالم الدونغهوا، معارك الطوائف، وأسرار القوة الخفية — مع ترجمة عربية ذكية قابلة للتخصيص.</p>' +
    '<div class="hero-metrics"><div><strong>3D</strong><span>عوالم غامرة</span></div><div><strong>AR</strong><span>ترجمة عربية</span></div><div><strong>∞</strong><span>رحلات لا تنتهي</span></div></div></div>' +
    '<div class="hero-seal" aria-hidden="true"><span>道</span><small>THE WAY</small></div></section>' +
    '<div class="section-kicker">YOUR LIBRARY</div><h1 id="library">مكتبة العوالم</h1>' +
    '<p class="subtitle">ابحث في مسلسلاتك المحفوظة وتابع المشاهدة من حيث توقفت.</p>' +
    '<div class="searchbar"><input id="searchInput" type="search" placeholder="ابحث عن مسلسل..." aria-label="بحث"></div>' +
    '<div class="source-strip"><span class="source-strip-label">حالة نطاقات المصادر</span><span class="source-chip" id="provider-anime4up">Anime4Up <small>لم يُفحص بعد</small></span><span class="source-chip" id="provider-witanime">WIT <small>لم يُفحص بعد</small></span><span class="source-chip" id="provider-animxin">AnimXin <small>لم يُفحص بعد</small></span></div>' +
    '<section class="panel" id="youtube-panel"><h2>أضف مسلسلاً من يوتيوب</h2><p class="subtitle">الصق رابط قائمة تشغيل يوتيوب، وسيُضاف المسلسل إلى مكتبتك مع مشغل يوتيوب والترجمة العربية. لا حاجة لأي مفتاح.</p><div id="ytAlert" class="alert"></div><form id="ytAddForm" class="searchbar"><input id="ytPlaylistUrl" type="url" placeholder="https://www.youtube.com/playlist?list=..." required><button class="btn" id="ytAddBtn" type="submit">إضافة المسلسل</button></form></section>' +
    '<section class="panel" id="catalog-panel"><h2>اكتشف الدونغهوا من المصادر</h2><p class="subtitle">ابحث في المصادر الثلاثة معاً أو اختر مصدراً واحداً، ثم أضف المسلسل إلى مكتبتك لمشاهدة حلقاته داخل AniDoa.</p><form id="catalogSearch" class="searchbar"><select id="catalogProvider" aria-label="المصدر"><option value="all">كل المصادر</option><option value="animxin">AnimXin / AnimeXin</option><option value="anime4up">Anime4Up</option><option value="witanime">WIT</option></select><input id="catalogQuery" type="search" minlength="2" placeholder="اسم الدونغهوا..." required><button class="btn" id="catalogBtn" type="submit">بحث</button></form><div id="catalogAlert" class="alert"></div><div id="catalogResults" class="catalog-results"></div><div id="catalogEpisodes" class="catalog-episodes"></div></section>' +
    '<section class="panel" id="latest-panel"><h2>آخر الحلقات من المصادر</h2><p class="subtitle">تُحدّث القائمة تلقائياً كل ساعة عندما يسمح المصدر بالوصول، أو حدّثها الآن من الزر.</p><div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:10px"><button class="btn small" id="refreshLatestBtn" type="button">تحديث الآن</button><span class="sync-status" id="syncStatus"></span></div><div id="latestEpisodes" class="catalog-results"><div class="alert show info">في انتظار أول تحديث مجدول.</div></div></section>' +
    '<div id="resumeBar" class="resume-bar"></div>' +
    (list.length === 0
      ? '<div class="empty"><b>لا توجد مسلسلات بعد</b>استخدم البحث أعلاه لاكتشاف المسلسلات والحلقات من المصادر المتاحة.</div>'
      : '<div class="grid" id="seriesGrid">' + cardsHtml + "</div>") +
    '<div id="noResults" class="empty" style="display:none"><b>لا توجد نتائج مطابقة</b>جرّب كلمة بحث أخرى.</div>' +
    "";

  const script =
    "<script>\n" +
    "var SERIES_INDEX = " + safeJsonForHtml(list) + ";\n" +
    "fetch('/api/providers').then(function(r){return r.json()}).then(function(data){(data.providers||[]).forEach(function(p){var el=document.getElementById('provider-'+p.id);if(!el)return;var online=(p.mirrors||[]).filter(function(m){return m.status==='online'}).length;var total=(p.mirrors||[]).length;var small=el.querySelector('small');if(small)small.textContent=online+'/'+total+' نطاقات تستجيب من السيرفر';el.classList.toggle('active',online>0)})}).catch(function(){});" +
    "function catalogEscape(value) {\n  return String(value || \"\").replace(/&/g, \"&amp;\").replace(/</g, \"&lt;\").replace(/>/g, \"&gt;\").replace(/\"/g, \"&quot;\").replace(/'/g, \"&#39;\");\n}\ndocument.getElementById(\"catalogSearch\").addEventListener(\"submit\", async function (e) {\n  e.preventDefault();\n  var selectedProvider = document.getElementById(\"catalogProvider\").value;\n  var providers = selectedProvider === \"all\" ? [\"anime4up\", \"witanime\", \"animxin\"] : [selectedProvider];\n  var query = document.getElementById(\"catalogQuery\").value.trim();\n  var btn = document.getElementById(\"catalogBtn\");\n  var alert = document.getElementById(\"catalogAlert\");\n  var results = document.getElementById(\"catalogResults\");\n  var episodesPanel = document.getElementById(\"catalogEpisodes\");\n  btn.disabled = true;\n  btn.textContent = \"جارٍ البحث...\";\n  alert.className = \"alert show info\";\n  alert.textContent = \"جارٍ البحث في المصادر المختارة...\";\n  results.innerHTML = \"\";\n  episodesPanel.innerHTML = \"\";\n  try {\n    var batches = await Promise.all(providers.map(async function (providerId) {\n      try {\n        var response = await fetch(\"/api/catalog/search?provider=\" + encodeURIComponent(providerId) + \"&q=\" + encodeURIComponent(query));\n        var data = await response.json();\n        if (!response.ok) throw new Error(data.error || \"تعذر البحث\");\n        return { data: data, error: null, providerId: providerId };\n      } catch (error) {\n        return { data: null, error: error.message || \"فشل البحث\", providerId: providerId };\n      }\n    }));\n    var found = [];\n    var errors = [];\n    batches.forEach(function (batch) {\n      if (batch.data && Array.isArray(batch.data.results)) {\n        batch.data.results.forEach(function (item) {\n          found.push({ item: item, providerName: batch.data.providerName, searchedMirror: batch.data.searchedMirror });\n        });\n        if (!batch.data.results.length) errors.push(batch.data.providerName + \": لا توجد نتائج\");\n      } else if (batch.error) {\n        errors.push(batch.providerId + \": \" + batch.error);\n      }\n    });\n    if (!found.length) {\n      alert.className = \"alert show info\";\n      alert.textContent = \"لم تظهر نتائج في المصادر المتاحة. \" + errors.join(\" — \");\n      return;\n    }\n    alert.className = \"alert show success\";\n    alert.textContent = \"تم العثور على \" + found.length + \" نتيجة من \" + batches.filter(function (b) { return b.data && b.data.results && b.data.results.length; }).length + \" مصدر.\";\n    if (errors.length) alert.textContent += \" تعذّر البحث في بعض المصادر: \" + errors.join(\" — \");\n    results.innerHTML = found.map(function (entry) {\n      var item = entry.item;\n      var action = item.kind === \"series\"\n        ? '<span class=\"catalog-actions\"><button class=\"btn small ghost catalog-open-series\" type=\"button\" data-provider=\"' + catalogEscape(item.providerId) + '\" data-url=\"' + catalogEscape(item.url) + '\">عرض الحلقات</button><button class=\"btn small catalog-import-series\" type=\"button\" data-provider=\"' + catalogEscape(item.providerId) + '\" data-url=\"' + catalogEscape(item.url) + '\">إضافة للمكتبة</button></span>'\n        : '<span class=\"subtitle\">حلقة من المصدر — أضف صفحة المسلسل للمكتبة لمشاهدتها داخل AniDoa</span>';\n      return '<div class=\"catalog-result\"><span><b>' + catalogEscape(item.title) + '</b><small>' +\n        (item.kind === \"episode\" ? \"حلقة\" : \"صفحة مسلسل\") + \" · \" + catalogEscape(entry.providerName) +\n        '</small></span>' + action + '</div>';\n    }).join(\"\");\n  } catch (err) {\n    alert.className = \"alert show error\";\n    alert.textContent = err.message || \"فشل البحث.\";\n  } finally {\n    btn.disabled = false;\n    btn.textContent = \"بحث\";\n  }\n});\ndocument.getElementById(\"catalogResults\").addEventListener(\"click\", async function (e) {\n  var importButton = e.target.closest(\".catalog-import-series\");\n  if (importButton) {\n    importButton.disabled = true;\n    importButton.textContent = \"جارٍ الاستيراد...\";\n    try {\n      var imported = await fetch(\"/api/catalog/import\", {\n        method: \"POST\",\n        headers: { \"Content-Type\": \"application/json\" },\n        body: JSON.stringify({ providerId: importButton.dataset.provider, url: importButton.dataset.url })\n      });\n      var importData = await imported.json();\n      if (!imported.ok) throw new Error(importData.error || \"تعذر استيراد المسلسل.\");\n      document.getElementById(\"catalogAlert\").className = \"alert show success\";\n      document.getElementById(\"catalogAlert\").textContent = \"تمت إضافة \" + importData.series.title + \" إلى المكتبة.\";\n      setTimeout(function () { window.location.reload(); }, 900);\n    } catch (error) {\n      document.getElementById(\"catalogAlert\").className = \"alert show error\";\n      document.getElementById(\"catalogAlert\").textContent = error.message || \"فشل الاستيراد.\";\n      importButton.disabled = false;\n      importButton.textContent = \"إضافة للمكتبة\";\n    }\n    return;\n  }\n  var button = e.target.closest(\".catalog-open-series\");\n  if (!button) return;\n  var panel = document.getElementById(\"catalogEpisodes\");\n  panel.innerHTML = '<div class=\"alert show info\">جارٍ جلب قائمة الحلقات...</div>';\n  button.disabled = true;\n  try {\n    var url = \"/api/catalog/series?provider=\" + encodeURIComponent(button.dataset.provider) + \"&url=\" + encodeURIComponent(button.dataset.url);\n    var response = await fetch(url);\n    var data = await response.json();\n    if (!response.ok) throw new Error(data.error || \"تعذر جلب الحلقات.\");\n    if (!data.episodes || !data.episodes.length) {\n      panel.innerHTML = '<div class=\"alert show info\">لم يتمكن AniDoa من قراءة قائمة الحلقات من هذه الصفحة.</div>';\n      return;\n    }\n    panel.innerHTML = '<h3>' + catalogEscape(data.title) + ' · ' + data.episodeCount + ' حلقة</h3>' +\n      '<p class=\"subtitle\">أضف المسلسل إلى مكتبتك من زر «إضافة للمكتبة» أعلاه، ثم شاهد الحلقات من مشغلات AniDoa المتاحة.</p>' +\n      '<div class=\"catalog-episode-list\">' + data.episodes.map(function (episode, index) {\n        return '<div class=\"catalog-result\"><span><b>الحلقة ' + (index + 1) + '</b><small>' + catalogEscape(episode.title) + '</small></span><span class=\"subtitle\">ضمن مكتبة المصدر</span></div>';\n      }).join(\"\") + '</div>';\n  } catch (err) {\n    panel.innerHTML = '<div class=\"alert show error\">' + catalogEscape(err.message || \"فشل جلب الحلقات.\") + '</div>';\n  } finally {\n    button.disabled = false;\n  }\n});\n" +
    "fetch(\"/api/catalog/latest\").then(function (r) { return r.json(); }).then(function (data) {\n  var box = document.getElementById(\"latestEpisodes\");\n  var syncEl = document.getElementById('syncStatus');\n  if (syncEl) {\n    if (data.sync && data.sync.ranAt) {\n      var syncDate = new Date(data.sync.ranAt);\n      var errs = [];\n      (data.sync.catalog || []).forEach(function (c) { if (c.error) errs.push(c.providerId + ': ' + c.error); });\n      syncEl.textContent = 'آخر تحديث: ' + syncDate.toLocaleString('ar-EG') + (errs.length ? ' — أخطاء: ' + errs.join('؛ ') : ' — كل المصادر بخير');\n    } else { syncEl.textContent = 'لم يحدث تحديث مجدول بعد — جرّب زر «تحديث الآن».'; }\n  }\n  var items = [];\n  (data.providers || []).forEach(function (provider) {\n    (provider.episodes || []).forEach(function (episode) {\n      items.push({ providerName: provider.providerName, title: episode.title, url: episode.url });\n    });\n  });\n  if (!items.length) {\n    box.innerHTML = '<div class=\"alert show info\">لم تصل بيانات حلقات بعد. سيتم المحاولة في التحديث الدوري القادم.</div>';\n    return;\n  }\n  box.innerHTML = items.slice(0, 60).map(function (item) {\n    return '<div class=\"catalog-result\"><span><b>' +\n      catalogEscape(item.title) + '</b><small>' + catalogEscape(item.providerName) + '</small></span><span class=\"subtitle\">اكتشاف فقط — أضف المسلسل للمكتبة لمشاهدته داخل AniDoa</span></div>';  }).join(\"\");\n}).catch(function () {});\n" +
    "document.getElementById('refreshLatestBtn').addEventListener('click', async function () {\n" +
    "  var btn = this; btn.disabled = true; btn.textContent = 'جارٍ التحديث...';\n" +
    "  var syncEl = document.getElementById('syncStatus');\n" +
    "  try {\n" +
    "    var res = await fetch('/api/catalog/refresh-latest', { method: 'POST' });\n" +
    "    var data = await res.json();\n" +
    "    if (!res.ok) throw new Error((data && data.error) || 'فشل التحديث.');\n" +
    "    window.location.reload();\n" +
    "  } catch (err) {\n" +
    "    if (syncEl) syncEl.textContent = err.message || 'فشل التحديث.';\n" +
    "    btn.disabled = false; btn.textContent = 'تحديث الآن';\n" +
    "  }\n" +
    "});\n" +
    "document.getElementById('ytAddForm').addEventListener('submit', async function (e) {\n" +
    "  e.preventDefault();\n" +
    "  var btn = document.getElementById('ytAddBtn');\n" +
    "  var alert = document.getElementById('ytAlert');\n" +
    "  var url = document.getElementById('ytPlaylistUrl').value.trim();\n" +
    "  btn.disabled = true; btn.textContent = 'جارٍ الجلب...';\n" +
    "  alert.className = 'alert show info'; alert.textContent = 'جارٍ جلب قائمة التشغيل من يوتيوب...';\n" +
    "  try {\n" +
    "    var res = await fetch('/api/series', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ playlistUrl: url }) });\n" +
    "    var data = await res.json();\n" +
    "    if (!res.ok) throw new Error(data.error || 'تعذّرت الإضافة.');\n" +
    "    alert.className = 'alert show success';\n" +
    "    alert.textContent = 'تمت إضافة ' + (data.series && data.series.title ? data.series.title : 'المسلسل') + ' (' + (data.series ? data.series.episodeCount : 0) + ' حلقة).';\n" +
    "    setTimeout(function () { window.location.reload(); }, 900);\n" +
    "  } catch (err) {\n" +
    "    alert.className = 'alert show error';\n" +
    "    alert.textContent = err.message || 'فشلت الإضافة.';\n" +
    "    btn.disabled = false; btn.textContent = 'إضافة المسلسل';\n" +
    "  }\n" +
    "});\n" +
    "(function () {\n" +
    "  try {\n" +
    "    var q = new URLSearchParams(window.location.search).get('q');\n" +
    "    if (q) {\n" +
    "      var input = document.getElementById('catalogQuery');\n" +
    "      input.value = q;\n" +
    "      document.getElementById('catalogSearch').dispatchEvent(new Event('submit', { cancelable: true }));\n" +
    "      document.getElementById('catalog-panel').scrollIntoView();\n" +
    "    }\n" +
    "  } catch (e) {}\n" +
    "})();\n" +
    "function showAlert(id, msg, kind) {\n" +
    "  var el = document.getElementById(id);\n" +
    "  el.textContent = msg;\n" +
    "  el.className = 'alert show ' + (kind || 'info');\n" +
    "}\n" +
    "function resumeSeries(playlistId) {\n" +
    "  try {\n" +
    "    var last = localStorage.getItem('anidoa_last_' + playlistId);\n" +
    "    if (last) { window.location.href = '/watch?playlist=' + encodeURIComponent(playlistId) + '&episode=' + encodeURIComponent(last); return; }\n" +
    "  } catch (e) {}\n" +
    "  window.location.href = '/watch?playlist=' + encodeURIComponent(playlistId);\n" +
    "}\n" +
    "function refreshContinueBadges() {\n" +
    "  try {\n" +
    "    var badges = document.querySelectorAll('[data-continue-for]');\n" +
    "    badges.forEach(function (b) {\n" +
    "      var pid = b.getAttribute('data-continue-for');\n" +
    "      var last = localStorage.getItem('anidoa_last_' + pid);\n" +
    "      if (last) { b.innerHTML = '<span class=\\'badge green\\'>متابعة المشاهدة</span>'; }\n" +
    "    });\n" +
    "    var progressRaw = localStorage.getItem('anidoa_progress');\n" +
    "    if (progressRaw) {\n" +
    "      var progress = JSON.parse(progressRaw);\n" +
    "      var keys = Object.keys(progress || {});\n" +
    "      if (keys.length > 0) {\n" +
    "        keys.sort(function (a, b) { return (progress[b].at || 0) - (progress[a].at || 0); });\n" +
    "        var latest = progress[keys[0]];\n" +
    "        var bar = document.getElementById('resumeBar');\n" +
    "        if (latest && latest.playlistId && latest.videoId) {\n" +
    "          bar.innerHTML = '<span>متابعة من الحلقة: ' + escapeText(latest.title || '') + '</span>' +\n" +
    "            '<a class=\\'btn small secondary\\' href=\\'/watch?playlist=' + encodeURIComponent(latest.playlistId) + '&episode=' + encodeURIComponent(latest.videoId) + '\\'>متابعة المشاهدة</a>';\n" +
    "          bar.classList.add('show');\n" +
    "        }\n" +
    "      }\n" +
    "    }\n" +
    "  } catch (e) {}\n" +
    "}\n" +
    "function escapeText(s) {\n" +
    "  return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');\n" +
    "}\n" +
    "document.getElementById('searchInput').addEventListener('input', function (e) {\n" +
    "  var q = (e.target.value || '').trim().toLowerCase();\n" +
    "  var cards = document.querySelectorAll('#seriesGrid .card');\n" +
    "  var visible = 0;\n" +
    "  cards.forEach(function (c) {\n" +
    "    var title = c.getAttribute('data-title') || '';\n" +
    "    var show = !q || title.indexOf(q) !== -1;\n" +
    "    c.style.display = show ? '' : 'none';\n" +
    "    if (show) visible++;\n" +
    "  });\n" +
    "  var noResults = document.getElementById('noResults');\n" +
    "  if (noResults) noResults.style.display = (cards.length > 0 && visible === 0) ? '' : 'none';\n" +
    "});\n" +
    "refreshContinueBadges();\n" +
    "</script>";

  return layout("الرئيسية", body, script);
}

function seriesHeroHtml(series, episode, episodes, currentIndex) {
  const thumb = series.thumbnail
    ? '<img class="series-poster" src="' + escapeHtml(series.thumbnail) + '" alt="" loading="lazy">'
    : '<div class="series-poster-fallback">🎬</div>';
  const sourceLabel =
    series.sourceType === "provider"
      ? (series.providerId === "animxin" ? "AnimXin" : series.providerId === "anime4up" ? "Anime4Up" : series.providerId === "witanime" ? "WIT" : "مصدر خارجي")
      : "يوتيوب";
  return (
    '<section class="series-hero">' +
    thumb +
    "<div>" +
    "<h1>" + escapeHtml(series.title || "مسلسل") + "</h1>" +
    '<div class="series-meta"><span class="badge green">📺 ' + episodes.length + " حلقة</span>" +
    '<span class="badge">' + escapeHtml(sourceLabel) + "</span>" +
    (series.truncated ? '<span class="badge">أول 500 حلقة</span>' : "") +
    '<span class="badge green" id="seriesMetaExtra" style="display:none"></span></div>' +
    '<p class="series-synopsis" id="seriesSynopsis"></p>' +
    '<p class="watch-sub">الحلقة ' + (currentIndex + 1) + " من " + episodes.length + " — " + escapeHtml(episode.title || "") + "</p>" +
    "</div></section>"
  );
}

function relationsSectionsHtml() {
  return (
    '<div class="series-sections" id="seriesSections">' +
    '<section class="rel-section" id="relNextSection" style="display:none"><h2>الموسم القادم</h2><div class="rel-grid" id="relNext"></div></section>' +
    '<section class="rel-section" id="relMoviesSection" style="display:none"><h2>أفلام مرتبطة</h2><div class="rel-grid" id="relMovies"></div></section>' +
    '<section class="rel-section" id="relRecsSection" style="display:none"><h2>اقتراحات مشابهة</h2><div class="rel-grid" id="relRecs"></div></section>' +
    '<section class="rel-section" id="relRelatedSection" style="display:none"><h2>أعمال مرتبطة</h2><div class="rel-grid" id="relRelated"></div></section>' +
    "</div>"
  );
}

function relationsLoaderScript() {
  return (
    "function escapeText(s){return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/\"/g,'&quot;');}\n" +
    "function escapeAttr(s){return escapeText(s).replace(/'/g,'&#39;');}\n" +
    "function relCard(entry){\n" +
    "  var img=entry.coverImage?'<img src=\"'+escapeAttr(entry.coverImage)+'\" alt=\"\" loading=\"lazy\">':'<div style=\"aspect-ratio:16/10;background:#0F172A;display:flex;align-items:center;justify-content:center;font-size:24px\">🎬</div>';\n" +
    "  var meta=[]; if(entry.format)meta.push(entry.format); if(entry.episodes)meta.push(entry.episodes+' حلقة');\n" +
    "  var title=entry.title||'';\n" +
    "  return '<a class=\"rel-card\" href=\"/?q='+encodeURIComponent(title)+'\">'+img+'<div class=\"rel-card-body\"><div class=\"rel-card-title\">'+escapeText(title)+'</div><div class=\"rel-card-meta\">'+escapeText(meta.join(' · '))+'</div></div></a>';\n" +
    "}\n" +
    "function renderRelSection(sectionId,gridId,entries){\n" +
    "  if(!entries||!entries.length)return;\n" +
    "  var section=document.getElementById(sectionId); var grid=document.getElementById(gridId);\n" +
    "  if(!section||!grid)return;\n" +
    "  grid.innerHTML=entries.map(relCard).join('');\n" +
    "  section.style.display='';\n" +
    "}\n" +
    "function loadRelations(){\n" +
    "  fetch('/api/relations?playlist='+encodeURIComponent(PLAYLIST_ID)).then(function(r){return r.json();}).then(function(data){\n" +
    "    if(!data||!data.matched)return;\n" +
    "    if(data.synopsis){var syn=document.getElementById('seriesSynopsis'); if(syn)syn.textContent=data.synopsis;}\n" +
    "    var meta=document.getElementById('seriesMetaExtra');\n" +
    "    if(meta){\n" +
    "      var parts=[];\n" +
    "      if(data.format)parts.push(data.format==='MOVIE'?'فيلم':data.format);\n" +
    "      if(data.status)parts.push(data.status==='FINISHED'?'مكتمل':data.status==='RELEASING'?'مستمر':data.status);\n" +
    "      if(data.score)parts.push('التقييم '+data.score+'/10');\n" +
    "      if(parts.length){meta.textContent=parts.join(' · '); meta.style.display='';}\n" +
    "    }\n" +
    "    renderRelSection('relNextSection','relNext',data.nextSeason);\n" +
    "    renderRelSection('relMoviesSection','relMovies',data.movies);\n" +
    "    renderRelSection('relRecsSection','relRecs',data.recommendations);\n" +
    "    renderRelSection('relRelatedSection','relRelated',data.related);\n" +
    "  }).catch(function(){});\n" +
    "}\n" +
    "function markWatchedEpisode(){\n" +
    "  try{\n" +
    "    var last=localStorage.getItem('anidoa_last_'+PLAYLIST_ID);\n" +
    "    if(!last)return;\n" +
    "    var btn=document.querySelector('.ep-num-btn[data-video=\"'+last+'\"]');\n" +
    "    if(btn)btn.classList.add('watched');\n" +
    "  }catch(e){}\n" +
    "}\n"
  );
}

function episodeGridHtml(series, episodes, currentIndex, extraQuery) {
  const items = episodes
    .map((ep, i) => {
      const href =
        "/watch?playlist=" + encodeURIComponent(series.playlistId) + "&episode=" + encodeURIComponent(ep.videoId) + (extraQuery || "");
      return (
        '<a class="ep-num-btn' + (i === currentIndex ? " current" : "") + '" data-video="' + escapeHtml(ep.videoId) + '" title="' + escapeHtml(ep.title || ("الحلقة " + (i + 1))) + '" href="' + href + '">' + (i + 1) + "</a>"
      );
    })
    .join("");
  return (
    '<section class="episodes"><h2>كل الحلقات (' + episodes.length + ")</h2>" +
    '<div class="ep-grid">' + items + "</div></section>"
  );
}

function episodeNavHtml(series, episodes, currentIndex, extraQuery) {
  const prev = currentIndex > 0 ? episodes[currentIndex - 1] : null;
  const next = currentIndex < episodes.length - 1 ? episodes[currentIndex + 1] : null;
  const href = (ep) =>
    "/watch?playlist=" + encodeURIComponent(series.playlistId) + "&episode=" + encodeURIComponent(ep.videoId) + (extraQuery || "");
  return (
    '<div class="ep-nav">' +
    (prev
      ? '<a class="btn ghost" href="' + href(prev) + '">→ الحلقة السابقة</a>'
      : '<button class="btn ghost" type="button" disabled>→ الحلقة السابقة</button>') +
    (next
      ? '<a class="btn" href="' + href(next) + '">الحلقة التالية ←</a>'
      : '<button class="btn" type="button" disabled>الحلقة التالية ←</button>') +
    "</div>"
  );
}

function manualBoxHtml() {
  return (
    '<div id="manualBox" class="panel" style="display:none">' +
    "<h2>هذه الحلقة بدون ترجمة إنجليزية</h2>" +
    '<p class="subtitle">قد تكون الحلقة مترجمة داخل الفيديو نفسه (Hardsub) أو لم يوفّر الناشر ملف ترجمة. يمكنك رفع ملف ترجمة أو لصق نصها وسيترجمها السيرفر فوراً.</p>' +
    '<div id="manualAlert" class="alert"></div>' +
    '<div class="field"><label for="srtFile">رفع ملف ترجمة (.srt أو .vtt)</label>' +
    '<input class="file-input" id="srtFile" type="file" accept=".srt,.vtt,text/plain"></div>' +
    '<div class="field"><label for="srtText">أو الصق نص الترجمة هنا</label>' +
    '<textarea id="srtText" dir="ltr" placeholder="1&#10;00:00:01,000 --> 00:00:03,000&#10;Hello world..."></textarea></div>' +
    '<button class="btn secondary" type="button" id="manualBtn">ترجم الآن</button>' +
    "</div>"
  );
}

export function renderWatchPage(series, episode, episodes) {
  const eps = Array.isArray(episodes) ? episodes : [];
  const currentIndex = eps.findIndex((ep) => ep.videoId === episode.videoId);
  const safeIndex = currentIndex >= 0 ? currentIndex : 0;

  const body =
    '<a class="btn small ghost" href="/" style="margin-top:16px;display:inline-block">← العودة إلى المكتبة</a>' +
    seriesHeroHtml(series, episode, eps, safeIndex) +
    '<div class="player-wrap"><div id="yt-player"></div>' +
    '<div class="subtitle-overlay" id="subtitleOverlay" aria-live="off"><span id="subtitleText" style="display:none"></span></div></div>' +
    '<div id="subStatus" class="alert info show" style="margin-top:12px"><span class="spinner"></span> جارٍ تحميل الترجمة العربية...</div>' +
    '<div class="controls">' +
    '<div class="controls-row"><span class="controls-label">حجم الخط</span>' +
    '<button class="chip" id="fontDown" type="button">− تصغير</button>' +
    '<span class="sync-value" id="fontSizeLabel">20px</span>' +
    '<button class="chip" id="fontUp" type="button">+ تكبير</button></div>' +
    '<div class="controls-row"><span class="controls-label">لون الترجمة</span>' +
    '<button class="chip active" id="colorWhite" type="button">أبيض</button>' +
    '<button class="chip" id="colorYellow" type="button">أصفر</button>' +
    '<span class="controls-label" style="min-width:0">شفافية الخلفية</span>' +
    '<input type="range" id="bgOpacity" min="0" max="0.9" step="0.1" value="0.6">' +
    '<span class="sync-value" id="bgOpacityLabel">0.6</span></div>' +
    '<div class="controls-row"><span class="controls-label">مزامنة التوقيت</span>' +
    '<button class="chip" id="syncMinus" type="button">− 0.5 ثانية</button>' +
    '<span class="sync-value" id="syncLabel">0.0s</span>' +
    '<button class="chip" id="syncPlus" type="button">+ 0.5 ثانية</button>' +
    '<button class="chip" id="syncReset" type="button">إعادة ضبط</button></div>' +
    '<div class="controls-row"><span class="controls-label">الترجمة العربية</span>' +
    '<button class="chip" id="downloadSrtBtn" type="button" disabled>تحميل الترجمة (.srt)</button></div>' +
    '<div class="controls-row"><label class="checkbox-row"><input type="checkbox" id="autoNext" checked> تشغيل الحلقة التالية تلقائياً عند الانتهاء</label></div>' +
    "</div>" +
    episodeNavHtml(series, eps, safeIndex, "") +
    manualBoxHtml() +
    episodeGridHtml(series, eps, safeIndex, "") +
    relationsSectionsHtml();

  const script =
    "<script>\n" +
    "var PLAYLIST_ID = " + safeJsonForHtml(series.playlistId) + ";\n" +
    "var EPISODES = " + safeJsonForHtml(eps) + ";\n" +
    "var CURRENT_INDEX = " + safeIndex + ";\n" +
    "var CURRENT_VIDEO_ID = " + safeJsonForHtml(episode.videoId) + ";\n" +
    "var subtitles = [];\n" +
    "var lastCueIndex = -1;\n" +
    "var rateLimitTimer = null;\n" +
    // دوال cues.js مكتفية ذاتياً — نضمّنها في سكربت المشغل عبر .toString().
    "var findActiveCue = " + findActiveCue.toString() + ";\n" +
    "var cuesToSrt = " + cuesToSrt.toString() + ";\n" +
    "var sortCues = " + sortCues.toString() + ";\n" +
    "var player = null;\n" +
    "var syncTimer = null;\n" +
    "var PREFS_KEY = 'anidoa_sub_prefs';\n" +
    "var prefs = { fontSize: 20, color: '#FFFFFF', bgOpacity: 0.6, offset: 0 };\n" +
    "try { var savedPrefs = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}'); if (savedPrefs) prefs = Object.assign(prefs, savedPrefs); } catch (e) {}\n" +
    "if (prefs.fontSize < 14) prefs.fontSize = 14;\n" +
    "if (prefs.fontSize > 32) prefs.fontSize = 32;\n" +
    "if (prefs.bgOpacity < 0) prefs.bgOpacity = 0;\n" +
    "if (prefs.bgOpacity > 0.9) prefs.bgOpacity = 0.9;\n" +
    "function savePrefs() { try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch (e) {} }\n" +
    "function saveProgress() {\n" +
    "  try {\n" +
    "    localStorage.setItem('anidoa_last_' + PLAYLIST_ID, CURRENT_VIDEO_ID);\n" +
    "    var raw = localStorage.getItem('anidoa_progress');\n" +
    "    var progress = raw ? JSON.parse(raw) : {};\n" +
    "    progress[PLAYLIST_ID] = { playlistId: PLAYLIST_ID, videoId: CURRENT_VIDEO_ID, title: (EPISODES[CURRENT_INDEX] && EPISODES[CURRENT_INDEX].title) || '', at: Date.now() };\n" +
    "    localStorage.setItem('anidoa_progress', JSON.stringify(progress));\n" +
    "  } catch (e) {}\n" +
    "}\n" +
    "function showStatus(msg, kind, withRetry) {\n" +
    "  var el = document.getElementById('subStatus');\n" +
    "  el.className = 'alert show ' + (kind || 'info');\n" +
    "  el.innerHTML = '';\n" +
    "  var span = document.createElement('span');\n" +
    "  span.textContent = msg;\n" +
    "  el.appendChild(span);\n" +
    "  if (withRetry) {\n" +
    "    var btn = document.createElement('button');\n" +
    "    btn.className = 'btn small secondary';\n" +
    "    btn.style.marginInlineStart = '10px';\n" +
    "    btn.textContent = 'إعادة المحاولة';\n" +
    "    btn.onclick = function () { loadSubtitles(true); };\n" +
    "    el.appendChild(btn);\n" +
    "  }\n" +
    "}\n" +
    "function applyPrefs() {\n" +
    "  var text = document.getElementById('subtitleText');\n" +
    "  text.style.fontSize = prefs.fontSize + 'px';\n" +
    "  text.style.color = prefs.color;\n" +
    "  text.style.backgroundColor = 'rgba(0,0,0,' + prefs.bgOpacity + ')';\n" +
    "  text.style.textShadow = '0 2px 6px rgba(0,0,0,0.9)';\n" +
    "  document.getElementById('fontSizeLabel').textContent = prefs.fontSize + 'px';\n" +
    "  document.getElementById('bgOpacityLabel').textContent = String(prefs.bgOpacity);\n" +
    "  document.getElementById('bgOpacity').value = String(prefs.bgOpacity);\n" +
    "  var sign = prefs.offset > 0 ? '+' : '';\n" +
    "  document.getElementById('syncLabel').textContent = sign + prefs.offset.toFixed(1) + 's';\n" +
    "  document.getElementById('colorWhite').classList.toggle('active', prefs.color === '#FFFFFF');\n" +
    "  document.getElementById('colorYellow').classList.toggle('active', prefs.color === '#FDE047');\n" +
    "}\n" +
    "function tickSubtitles() {\n" +
    "  if (!player || typeof player.getCurrentTime !== 'function') return;\n" +
    "  var textEl = document.getElementById('subtitleText');\n" +
    "  var time = 0;\n" +
    "  try { time = player.getCurrentTime() || 0; } catch (e) { return; }\n" +
    "  var res = findActiveCue(subtitles, time + prefs.offset, lastCueIndex);\n" +
    "  lastCueIndex = res.index;\n" +
    "  var text = res.cue ? res.cue.text : '';\n" +
    "  if (text) { textEl.textContent = text; textEl.style.display = 'inline-block'; }\n" +
    "  else { textEl.textContent = ''; textEl.style.display = 'none'; }\n" +
    "}\n" +
    "function startRateLimitCountdown(seconds, baseMsg) {\n" +
    "  var remaining = seconds;\n" +
    "  if (rateLimitTimer) clearInterval(rateLimitTimer);\n" +
    "  function renderCountdown() {\n" +
    "    var el = document.getElementById('subStatus');\n" +
    "    el.className = 'alert show info';\n" +
    "    el.style.display = '';\n" +
    "    el.innerHTML = '';\n" +
    "    var span = document.createElement('span');\n" +
    "    span.textContent = baseMsg + ' حاول بعد ' + remaining + ' ثانية.';\n" +
    "    el.appendChild(span);\n" +
    "    if (remaining <= 0) {\n" +
    "      var btn = document.createElement('button');\n" +
    "      btn.className = 'btn small secondary';\n" +
    "      btn.style.marginInlineStart = '10px';\n" +
    "      btn.textContent = 'إعادة المحاولة';\n" +
    "      btn.onclick = function () { loadSubtitles(true); };\n" +
    "      el.appendChild(btn);\n" +
    "    }\n" +
    "  }\n" +
    "  renderCountdown();\n" +
    "  rateLimitTimer = setInterval(function () {\n" +
    "    remaining--;\n" +
    "    if (remaining <= 0) { remaining = 0; clearInterval(rateLimitTimer); rateLimitTimer = null; }\n" +
    "    renderCountdown();\n" +
    "  }, 1000);\n" +
    "}\n" +
    "async function loadSubtitles(isRetry) {\n" +
    "  var statusEl = document.getElementById('subStatus');\n" +
    "  if (rateLimitTimer) { clearInterval(rateLimitTimer); rateLimitTimer = null; }\n" +
    "  statusEl.className = 'alert info show';\n" +
    "  statusEl.style.display = '';\n" +
    "  statusEl.innerHTML = '<span class=\\'spinner\\'></span> جارٍ تحميل الترجمة العربية...';\n" +
    "  document.getElementById('manualBox').style.display = 'none';\n" +
    "  subtitles = [];\n" +
    "  lastCueIndex = -1;\n" +
    "  document.getElementById('downloadSrtBtn').disabled = true;\n" +
    "  try {\n" +
    "    var res = await fetch('/api/subtitles?videoId=' + encodeURIComponent(CURRENT_VIDEO_ID) + '&playlist=' + encodeURIComponent(PLAYLIST_ID));\n" +
    "    var data = await res.json().catch(function () { return {}; });\n" +
    "    if (res.status === 429 || res.status === 409) {\n" +
    "      var retryAfter = parseInt(res.headers.get('Retry-After') || '30', 10) || 30;\n" +
    "      startRateLimitCountdown(retryAfter, (data && data.error) || 'الترجمة قيد التنفيذ أو تم تجاوز الحد.');\n" +
    "      return;\n" +
    "    }\n" +
    "    if (res.status === 404 && data && data.code === 'NOT_IN_LIBRARY') {\n" +
    "      showStatus('الحلقة غير موجودة في مكتبة AniDoa.', 'error', false);\n" +
    "      var homeLink = document.createElement('a');\n" +
    "      homeLink.className = 'btn small ghost';\n" +
    "      homeLink.style.marginInlineStart = '10px';\n" +
    "      homeLink.href = '/';\n" +
    "      homeLink.textContent = 'العودة إلى المكتبة';\n" +
    "      document.getElementById('subStatus').appendChild(homeLink);\n" +
    "      return;\n" +
    "    }\n" +
    "    if (res.status === 404 && data && data.code === 'NO_SUBTITLES') {\n" +
    "      showStatus('هذه الحلقة بدون ترجمة إنجليزية — قد تكون مترجمة داخل الفيديو (Hardsub). يمكنك رفع ملف ترجمة بالأسفل.', 'info', false);\n" +
    "      document.getElementById('manualBox').style.display = '';\n" +
    "      return;\n" +
    "    }\n" +
    "    if (res.status === 400) {\n" +
    "      showStatus((data && data.error) || 'بيانات الطلب غير صالحة.', 'error', false);\n" +
    "      return;\n" +
    "    }\n" +
    "    if (!res.ok) throw new Error((data && data.error) || 'تعذّر تحميل الترجمة.');\n" +
    "    subtitles = sortCues(Array.isArray(data.subtitles) ? data.subtitles : []);\n" +
    "    if (subtitles.length === 0) throw new Error('الترجمة المترجمة فارغة.');\n" +
    "    document.getElementById('downloadSrtBtn').disabled = false;\n" +
    "    showStatus(data.cacheSaved === false ? 'تم تحميل الترجمة، لكن تعذّر حفظها في التخزين؛ قد تتطلب الحلقة ترجمة مرة أخرى لاحقاً.' : 'تم تحميل الترجمة العربية بنجاح (' + subtitles.length + ' سطراً).', data.cacheSaved === false ? 'info' : 'success', false);\n" +
    "    setTimeout(function () { document.getElementById('subStatus').style.display = 'none'; }, 3500);\n" +
    "  } catch (err) {\n" +
    "    showStatus(err.message || 'تعذّر تحميل الترجمة.', 'error', true);\n" +
    "  }\n" +
    "}\n" +
    "function goToEpisode(index) {\n" +
    "  if (index < 0 || index >= EPISODES.length) return;\n" +
    "  var ep = EPISODES[index];\n" +
    "  window.location.href = '/watch?playlist=' + encodeURIComponent(PLAYLIST_ID) + '&episode=' + encodeURIComponent(ep.videoId);\n" +
    "}\n" +
    "function onYouTubeIframeAPIReady() {\n" +
    "  player = new YT.Player('yt-player', {\n" +
    "    videoId: CURRENT_VIDEO_ID,\n" +
    "    playerVars: { cc_load_policy: 0, iv_load_policy: 3, modestbranding: 1, rel: 0, hl: 'ar', playsinline: 1 },\n" +
    "    events: {\n" +
    "      onReady: function () { saveProgress(); if (syncTimer) clearInterval(syncTimer); syncTimer = setInterval(tickSubtitles, 100); },\n" +
    "      onStateChange: function (event) {\n" +
    "        if (event.data === YT.PlayerState.ENDED) {\n" +
    "          var auto = document.getElementById('autoNext');\n" +
    "          if (auto && auto.checked && CURRENT_INDEX < EPISODES.length - 1) { goToEpisode(CURRENT_INDEX + 1); }\n" +
    "        }\n" +
    "        if (event.data === YT.PlayerState.PLAYING) { saveProgress(); }\n" +
    "      }\n" +
    "    }\n" +
    "  });\n" +
    "}\n" +
    "document.getElementById('fontUp').addEventListener('click', function () { if (prefs.fontSize < 32) prefs.fontSize += 2; savePrefs(); applyPrefs(); });\n" +
    "document.getElementById('fontDown').addEventListener('click', function () { if (prefs.fontSize > 14) prefs.fontSize -= 2; savePrefs(); applyPrefs(); });\n" +
    "document.getElementById('colorWhite').addEventListener('click', function () { prefs.color = '#FFFFFF'; savePrefs(); applyPrefs(); });\n" +
    "document.getElementById('colorYellow').addEventListener('click', function () { prefs.color = '#FDE047'; savePrefs(); applyPrefs(); });\n" +
    "document.getElementById('bgOpacity').addEventListener('input', function (e) { prefs.bgOpacity = parseFloat(e.target.value); savePrefs(); applyPrefs(); });\n" +
    "document.getElementById('syncPlus').addEventListener('click', function () { prefs.offset = Math.round((prefs.offset + 0.5) * 10) / 10; savePrefs(); applyPrefs(); });\n" +
    "document.getElementById('syncMinus').addEventListener('click', function () { prefs.offset = Math.round((prefs.offset - 0.5) * 10) / 10; savePrefs(); applyPrefs(); });\n" +
    "document.getElementById('syncReset').addEventListener('click', function () { prefs.offset = 0; savePrefs(); applyPrefs(); });\n" +
    "document.getElementById('srtFile').addEventListener('change', function (e) {\n" +
    "  var file = e.target.files && e.target.files[0];\n" +
    "  if (!file) return;\n" +
    "  var reader = new FileReader();\n" +
    "  reader.onload = function () { document.getElementById('srtText').value = String(reader.result || ''); };\n" +
    "  reader.readAsText(file);\n" +
    "});\n" +
    "document.getElementById('manualBtn').addEventListener('click', async function () {\n" +
    "  var btn = document.getElementById('manualBtn');\n" +
    "  var alertEl = document.getElementById('manualAlert');\n" +
    "  var text = document.getElementById('srtText').value.trim();\n" +
    "  if (!text || text.length < 10) { alertEl.textContent = 'الصق نص ترجمة كاملاً أو ارفع ملف .srt أولاً.'; alertEl.className = 'alert show error'; return; }\n" +
    "  btn.disabled = true; btn.textContent = 'جارٍ ترجمة الملف...';\n" +
    "  alertEl.textContent = 'جارٍ ترجمة الملف بالذكاء الاصطناعي — قد يستغرق هذا دقيقة.'; alertEl.className = 'alert show info';\n" +
    "  try {\n" +
    "    var res = await fetch('/api/translate-manual', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ videoId: CURRENT_VIDEO_ID, playlistId: PLAYLIST_ID, srtText: text }) });\n" +
    "    var data = await res.json().catch(function () { return {}; });\n" +
    "    if (res.status === 429 || res.status === 409) { var ra = res.headers.get('Retry-After'); throw new Error((data.error || 'الترجمة قيد التنفيذ أو تم تجاوز الحد.') + (ra ? ' حاول بعد ' + ra + ' ثانية.' : '')); }\n" +
    "    if (!res.ok) throw new Error(data.error || 'فشلت ترجمة الملف.');\n" +
    "    subtitles = sortCues(Array.isArray(data.subtitles) ? data.subtitles : []);\n" +
    "    lastCueIndex = -1;\n" +
    "    document.getElementById('downloadSrtBtn').disabled = false;\n" +
    "    alertEl.textContent = data.cached ? 'تم استخدام الترجمة المحفوظة بالفعل (' + subtitles.length + ' سطراً).' : (data.cacheSaved === false ? 'تمت الترجمة لكن تعذّر حفظها؛ قد تتكرر تكلفة الترجمة عند إعادة فتح الحلقة.' : 'تمت ترجمة الملف وحفظه بنجاح (' + subtitles.length + ' سطراً).'); alertEl.className = data.cacheSaved === false ? 'alert show info' : 'alert show success';\n" +
    "    showStatus('تمت ترجمة الملف المرفوع بنجاح.', 'success', false);\n" +
    "  } catch (err) {\n" +
    "    alertEl.textContent = err.message || 'فشلت ترجمة الملف.'; alertEl.className = 'alert show error';\n" +
    "  } finally { btn.disabled = false; btn.textContent = 'ترجم الآن'; }\n" +
    "});\n" +
    "document.getElementById('downloadSrtBtn').addEventListener('click', function () {\n" +
    "  if (!subtitles || subtitles.length === 0) return;\n" +
    "  var srt = cuesToSrt(subtitles);\n" +
    "  var blob = new Blob([srt], { type: 'text/plain;charset=utf-8' });\n" +
    "  var url = URL.createObjectURL(blob);\n" +
    "  var a = document.createElement('a');\n" +
    "  a.href = url;\n" +
    "  a.download = 'AniDoa-' + CURRENT_VIDEO_ID + '.srt';\n" +
    "  document.body.appendChild(a);\n" +
    "  a.click();\n" +
    "  a.remove();\n" +
    "  setTimeout(function () { URL.revokeObjectURL(url); }, 5000);\n" +
    "});\n" +
    relationsLoaderScript() +
    "applyPrefs();\n" +
    "saveProgress();\n" +
    "markWatchedEpisode();\n" +
    "loadRelations();\n" +
    "loadSubtitles(false);\n" +
    "</script>\n" +
    '<script src="https://www.youtube.com/iframe_api"></script>';

  return layout(series.title || "مشاهدة", body, script);
}

export function renderExternalWatchPage(series, episode, episodes, playerConfig) {
  const eps = Array.isArray(episodes) ? episodes : [];
  const index = eps.findIndex((item) => item.videoId === episode.videoId);
  const current = index >= 0 ? index : 0;
  const players = Array.isArray(playerConfig.players) && playerConfig.players.length
    ? playerConfig.players
    : [{ ...playerConfig }];
  const selectedIndex = Number.isInteger(playerConfig.selectedPlayerIndex)
    ? Math.max(0, Math.min(playerConfig.selectedPlayerIndex, players.length - 1))
    : 0;
  const selected = players[selectedIndex] || players[0];
  let playerEmbedUrl = selected.embedUrl || "";
  if (selected.playerType === "videa" && playerConfig.apiKey) {
    const embed = new URL(playerEmbedUrl);
    embed.searchParams.set("enableJsApi", "1");
    embed.searchParams.set("apiKey", playerConfig.apiKey);
    playerEmbedUrl = embed.toString();
  }
  const playerMarkup = selected.playerType === "videa"
    ? '<iframe id="videa_player_iframe" src="' + escapeHtml(playerEmbedUrl) + '" title="Videa player" allow="autoplay; fullscreen; picture-in-picture" allowfullscreen style="width:100%;aspect-ratio:16/9;border:0;background:#000"></iframe>'
    : '<div id="dm-player" style="width:100%;aspect-ratio:16/9;background:#000"></div>';
  const playerChoices =
    '<div class="controls"><div class="controls-row"><span class="controls-label">مصادر التشغيل</span>' +
    players.map((item, playerIndex) => {
      const active = playerIndex === selectedIndex;
      const href = "/watch?playlist=" + encodeURIComponent(series.playlistId) + "&episode=" + encodeURIComponent(episode.videoId) + "&player=" + playerIndex;
      const verified = item.verified ? " ✓" : "";
      return '<a class="chip' + (active ? " active" : "") + '" href="' + href + '">' + escapeHtml(item.label || item.playerType) + " " + (playerIndex + 1) + verified + "</a>";
    }).join("") +
    (players.length > 1
      ? '<button class="chip" id="nextPlayerBtn" type="button">جرّب المشغل التالي</button>'
      : "") +
    "</div>" +
    '<p class="player-note">المشغل الحالي: ' + escapeHtml(selected.label || selected.playerType) + (selected.verified ? " — تم التحقق من وجود الفيديو." : "") + " إن لم يعمل، جرّب المشغل التالي من الأزرار أعلاه.</p></div>";
  const dailymotionBootstrap = 'function startPlayer(){var tag=document.createElement("script");tag.src="https://geo.dailymotion.com/libs/player/' + escapeHtml(selected.playerId) + '.js";tag.onload=function(){if(!window.dailymotion||!window.dailymotion.createPlayer){tryNextPlayer("تعذر تحميل مشغل Dailymotion.");return;}window.dailymotion.createPlayer("dm-player",{video:' + safeJsonForHtml(selected.dailymotionVideoId || "") + '}).then(function(player){currentPlayer=player;showStatus("المشغل جاهز. جارٍ فحص مسارات الترجمة...","success");player.getState().then(function(state){var tracks=state&&state.videoSubtitlesList||[];if(tracks.indexOf("ar")!==-1){player.setSubtitles("ar");showStatus("تم تفعيل الترجمة العربية المتاحة من المصدر.","success");}else{showStatus("المشغل يعمل. لا يوجد مسار عربي مدمج؛ يمكنك ترجمة ملف SRT من الأسفل.","info");}}).catch(function(){});setInterval(function(){if(!currentPlayer||stateBusy)return;stateBusy=true;currentPlayer.getState().then(function(state){if(state&&typeof state.videoTime==="number")renderCue(state.videoTime);}).catch(function(){}).finally(function(){stateBusy=false;});},300);}).catch(function(){tryNextPlayer("تعذر تشغيل الفيديو داخل AniDoa.");});};tag.onerror=function(){tryNextPlayer("تعذر تحميل مكتبة المشغل.");};document.head.appendChild(tag);}';
  const videaBootstrap = 'function startPlayer(){var key=' + safeJsonForHtml(playerConfig.apiKey || "") + ';if(!key){showStatus("مشغل Videa ظاهر، لكن مزامنة الترجمة تحتاج مفتاح PlayerAPI مجاني من Videa مع السماح بدومين موقعك.","info");document.getElementById("manualBtn").disabled=true;return;}window.videaPlayerAPILoaded=function(){try{currentPlayer=new VIDEA.VideaPlayer({iframeID:"videa_player_iframe",events:{onReady:function(){showStatus("مشغل Videa جاهز والترجمة متزامنة.","success");setInterval(function(){if(!currentPlayer||stateBusy)return;stateBusy=true;try{var time=currentPlayer.getCurrentTime();if(typeof time==="number")renderCue(time);}catch(e){}finally{stateBusy=false;}},300);},onKeyError:function(){tryNextPlayer("مفتاح Videa غير صحيح أو الدومين غير مسموح به.");document.getElementById("manualBtn").disabled=true;}}});}catch(e){tryNextPlayer("تعذر تهيئة Videa PlayerAPI.");}};var api=document.createElement("script");api.src="https://videa.hu/static/api/player_api_v1.0.3.js?key="+encodeURIComponent(key)+"&callback=videaPlayerAPILoaded";api.onerror=function(){tryNextPlayer("تعذر تحميل Videa PlayerAPI.");};document.head.appendChild(api);}';
  const playerBootstrap = selected.playerType === "videa" ? videaBootstrap : dailymotionBootstrap;
  const body =
    '<a class="btn small ghost" href="/" style="margin-top:16px;display:inline-block">← العودة إلى المكتبة</a>' +
    seriesHeroHtml(series, episode, eps, current) +
    '<div class="player-wrap">' + playerMarkup +
    '<div class="subtitle-overlay" id="subtitleOverlay" aria-live="off"><span id="subtitleText" style="display:none"></span></div></div>' +
    playerChoices +
    '<div id="subStatus" class="alert info show" style="margin-top:12px">جارٍ تشغيل مشغل المصدر...</div>' +
    '<div class="controls">' +
    '<div class="controls-row"><span class="controls-label">الترجمة العربية</span><button class="chip" id="fontDown" type="button">− تصغير</button><button class="chip" id="fontUp" type="button">+ تكبير</button><button class="chip" id="syncMinus" type="button">− 0.5 ثانية</button><span id="syncLabel" class="sync-value">0.0s</span><button class="chip" id="syncPlus" type="button">+ 0.5 ثانية</button></div>' +
    '<div class="controls-row"><button class="chip" id="downloadSrtBtn" type="button" disabled>تحميل الترجمة (.srt)</button><span class="subtitle">المشاهدة داخل AniDoa من مشغل المصدر المختار</span></div>' +
    "</div>" +
    '<div class="panel" id="manualBox"><h2>ترجمة عربية بالذكاء الاصطناعي</h2><p class="subtitle">لو المشغل لا يوفر مساراً عربياً، ارفع ملف SRT أو VTT باللغة الإنجليزية ليحوّله AniDoa إلى ترجمة عربية متزامنة.</p>' +
    '<div id="manualAlert" class="alert"></div><div class="field"><label for="srtFile">رفع ملف ترجمة</label><input class="file-input" id="srtFile" type="file" accept=".srt,.vtt,text/plain"></div>' +
    '<div class="field"><label for="srtText">أو الصق نص الترجمة</label><textarea id="srtText" rows="8" placeholder="الصق محتوى ملف SRT أو VTT هنا"></textarea></div>' +
    '<button class="btn" id="manualBtn" type="button">ترجم الآن</button></div>' +
    episodeNavHtml(series, eps, current, "") +
    episodeGridHtml(series, eps, current, "") +
    relationsSectionsHtml();

  const script =
    "<script>\n" +
    "var CURRENT_VIDEO_ID = " + safeJsonForHtml(episode.videoId) + ";\n" +
    "var PLAYLIST_ID = " + safeJsonForHtml(series.playlistId) + ";\n" +
    "var PLAYERS = " + safeJsonForHtml(players) + ";\n" +
    "var CURRENT_PLAYER_INDEX = " + selectedIndex + ";\n" +
    "var subtitles = []; var offset = 0; var fontSize = 20; var currentPlayer = null; var stateBusy = false; var lastText = \"\";\n" +
    "function showStatus(message, kind) { var el=document.getElementById(\"subStatus\"); el.textContent=message; el.className=\"alert show \"+(kind||\"info\"); }\n" +
    "function tryNextPlayer(message) {\n" +
    "  var next = CURRENT_PLAYER_INDEX + 1;\n" +
    "  if (next < PLAYERS.length) {\n" +
    "    showStatus((message || \"هذا المشغل لا يعمل.\") + \" جرّب المشغل التالي تلقائياً...\", \"info\");\n" +
    "    setTimeout(function () {\n" +
    "      window.location.href = \"/watch?playlist=\" + encodeURIComponent(PLAYLIST_ID) + \"&episode=\" + encodeURIComponent(CURRENT_VIDEO_ID) + \"&player=\" + next;\n" +
    "    }, 1200);\n" +
    "  } else {\n" +
    "    showStatus((message || \"تعذر تشغيل الفيديو داخل AniDoa.\") + \" جرّبت كل المشغلات المتاحة — افتح صفحة المصدر.\", \"error\");\n" +
    "  }\n" +
    "}\n" +
    "function renderCue(time) { var cue=null; for(var i=0;i<subtitles.length;i++){if(time+offset>=subtitles[i].start && time+offset<=subtitles[i].end){cue=subtitles[i];break;}} var text=cue?cue.text:\"\"; if(text!==lastText){lastText=text;var el=document.getElementById(\"subtitleText\");el.textContent=text;el.style.display=text?\"inline-block\":\"none\";el.style.fontSize=fontSize+\"px\";}}\n" +
    "function loadCachedSubtitles(){return fetch(\"/api/subtitles?videoId=\"+encodeURIComponent(CURRENT_VIDEO_ID)+\"&playlist=\"+encodeURIComponent(PLAYLIST_ID)).then(function(r){return r.json().then(function(d){return {ok:r.ok,data:d};});}).then(function(result){if(result.ok&&Array.isArray(result.data.subtitles)){subtitles=result.data.subtitles;document.getElementById(\"downloadSrtBtn\").disabled=!subtitles.length;showStatus(\"تم تحميل الترجمة العربية المحفوظة (\"+subtitles.length+\" سطراً).\",\"success\");}else{showStatus(result.data.error||\"لا توجد ترجمة محفوظة بعد. يمكنك رفع ملف SRT أو VTT.\",\"info\");}}).catch(function(){showStatus(\"تعذر تحميل الترجمة المحفوظة.\",\"error\");});}\n" +
    playerBootstrap + "\n" +
    "document.getElementById('fontUp').addEventListener('click',function(){fontSize=Math.min(36,fontSize+2);document.getElementById('subtitleText').style.fontSize=fontSize+'px';});\n" +
    "document.getElementById('fontDown').addEventListener('click',function(){fontSize=Math.max(12,fontSize-2);document.getElementById('subtitleText').style.fontSize=fontSize+'px';});\n" +
    "function updateSync(){document.getElementById('syncLabel').textContent=(offset>=0?'+':'')+offset.toFixed(1)+'s';}\n" +
    "document.getElementById('syncPlus').addEventListener('click',function(){offset=Math.round((offset+0.5)*10)/10;updateSync();});\n" +
    "document.getElementById('syncMinus').addEventListener('click',function(){offset=Math.round((offset-0.5)*10)/10;updateSync();});\n" +
    "document.getElementById('srtFile').addEventListener('change',function(e){var file=e.target.files&&e.target.files[0];if(!file)return;var reader=new FileReader();reader.onload=function(){document.getElementById('srtText').value=String(reader.result||'');};reader.readAsText(file);});\n" +
    "var nextPlayerBtn=document.getElementById('nextPlayerBtn'); if(nextPlayerBtn){nextPlayerBtn.addEventListener('click',function(){tryNextPlayer('');});}\n" +
    "document.getElementById('manualBtn').addEventListener('click',async function(){var btn=this;var alert=document.getElementById('manualAlert');var text=document.getElementById('srtText').value.trim();if(!text||text.length<10){alert.className='alert show error';alert.textContent='ارفع ملف SRT أو الصق الترجمة أولاً.';return;}btn.disabled=true;btn.textContent='جارٍ الترجمة...';try{var response=await fetch('/api/translate-manual',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({videoId:CURRENT_VIDEO_ID,playlistId:PLAYLIST_ID,srtText:text})});var data=await response.json();if(!response.ok)throw new Error(data.error||'فشلت الترجمة.');subtitles=Array.isArray(data.subtitles)?data.subtitles:[];document.getElementById('downloadSrtBtn').disabled=!subtitles.length;alert.className='alert show success';alert.textContent='تمت ترجمة الملف وحفظه ('+subtitles.length+' سطراً).';showStatus('الترجمة العربية جاهزة ومتزامنة مع الفيديو.','success');}catch(error){alert.className='alert show error';alert.textContent=error.message||'فشلت الترجمة.';}finally{btn.disabled=false;btn.textContent='ترجم الآن';}});\n" +
    "document.getElementById('downloadSrtBtn').addEventListener('click',function(){if(!subtitles.length)return;var lines=[];function stamp(s){var ms=Math.max(0,Math.round(s*1000));var h=Math.floor(ms/3600000);var m=Math.floor((ms%3600000)/60000);var sec=Math.floor((ms%60000)/1000);var milli=ms%1000;return String(h).padStart(2,'0')+':'+String(m).padStart(2,'0')+':'+String(sec).padStart(2,'0')+','+String(milli).padStart(3,'0');}subtitles.forEach(function(cue,i){lines.push(String(i+1),stamp(cue.start)+' --> '+stamp(cue.end),cue.text,'');});var blob=new Blob(['\\uFEFF'+lines.join('\\n')],{type:'text/plain;charset=utf-8'});var url=URL.createObjectURL(blob);var a=document.createElement('a');a.href=url;a.download='AniDoa-'+CURRENT_VIDEO_ID+'.srt';a.click();URL.revokeObjectURL(url);});\n" +
    relationsLoaderScript() +
    "markWatchedEpisode();\n" +
    "loadRelations();\n" +
    "loadCachedSubtitles().then(startPlayer);\n" +
    "</script>";

  return layout(series.title || "مشاهدة", body, script);
}
