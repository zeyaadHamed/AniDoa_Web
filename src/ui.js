/**
 * AniDoa — src/ui.js
 * كل واجهات المنصة: HTML + CSS + JavaScript المضمّن.
 * Mobile-First Dark Mode، RTL، خط Cairo.
 * الألوان: خلفية #0B0F19، كروت #151C2C، أساسي زمردي #10B981، ثانوي كهرماني #F59E0B.
 */

import { decodeEntities, cleanCatalogTitle } from "./catalog.js";
import { POSTER_PROXY_HOSTS } from "./security.js";

/**
 * رابط البوستر عبر وكيل AniDoa نفسه (/poster?u=...): متصفح الهاتف
 * كان يعرض البوسترات كبدائل رمادية رغم أن الروابط ترد 200
 * عبر curl — المضيف يحمي من الـ hotlinking ويرفض طلبات بلا Referer
 * من نطاقه أو بهوية هاتف. الوكيل يجلب الصورة من Cloudflare ويقدّمها
 * من نطاق AniDoa نفسه. مضيف غير مدرج في قائمة الوكيل يبقى برابطه
 * الأصلي (مثل صور AniList في التوصيات).
 */
export function posterProxyUrl(url) {
  const raw = String(url || "").trim();
  if (!raw) return "";
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:") return raw;
    const host = parsed.hostname.toLowerCase();
    const allowed =
      POSTER_PROXY_HOSTS.includes(host) ||
      host.endsWith(".wp.com") ||
      host.endsWith(".dmcdn.net");
    return allowed ? "/poster?u=" + encodeURIComponent(raw) : raw;
  } catch {
    return raw;
  }
}

// النسخة العميلة من posterProxyUrl (نفس القائمة، تُحقن في سكربتات
// الصفحات) — بوسترات السويبر ونتائج البحث تُرسم في المتصفح.
const POSTER_URL_CLIENT_SCRIPT =
  "function posterUrl(u){u=String(u||'');if(!u)return '';try{var p=new URL(u);if(p.protocol!=='https:')return u;var h=p.hostname.toLowerCase();var hosts=" +
  JSON.stringify(POSTER_PROXY_HOSTS) +
  ";var ok=hosts.indexOf(h)>=0||h.endsWith('.wp.com')||h.endsWith('.dmcdn.net');return ok?'/poster?u='+encodeURIComponent(u):u;}catch(e){return u;}}\n";

/**
 * سقوط البوستر: مضيفا الصور بطيئان (~ثانيتين للصورة) بلا أي إعادة
 * محاولة في الصفحة، فأي تعثّر عابر يترك أيقونة صورة مكسورة للأبد
 * (مكتبة الأنمي في متصفح الهاتف 2026-12-08)؛ وملف webp واحد من
 * بلا Content-Type أصلاً. الدالة تعيد المحاولة 3 مرات بمهل
 * متزايدة (1ث/3ث/8ث) ثم تستبدل الصورة بتدرّج SVG مضمّن فلا تظهر
 * أيقونة مكسورة أبداً. وحارس (watchdog) يفحص بعد التحميل كل صور
 * البوسترات ويرسِل أي صورة اكتمل تحميلها بعرض صفر (فشل صامت لم
 * يُطلق onerror) إلى مسار إعادة المحاولة نفسه — فشل العرض في
 * متصفح حقيقي رغم نجاح الوكيل عبر curl كان يترك البدائل بلا
 * أي محاولة إضافية (تدقيق 2026-12-08).
 *
 * Batch E (2026-12-08) — إصلاح سباق كان يُثبّت الفشل بدل علاجه:
 * الحارس (ومنهم حارس التمرير كل ثانيتين) كان يستدعي anidoaPosterError
 * على الصورة الفاشلة نفسها فيُستهلك عدّاد المحاولات الثلاث بسرعة
 * ويُجدول محاولات متداخلة، ثم حارس 15ث يستبدل بالـ SVG قبل أن
 * تُنفَّذ أصلاً آخر محاولة مجدولة (+8ث). الآن: محاولة مجدولة
 * واحدة فقط في كل لحظة (retryPending)، والحارس يتخطى أي صورة
 * بانتظار محاولة، ولا يُستبدل بالـ SVG أبداً أثناء انتظارها.
 * وعند استنفاد المحاولات محاولة أخيرة مشخَّصة عبر fetch(): إن
 * نجح الوكيل تُعرض الصورة من blob (تجاوزاً لأي عطل في تحميل
 * <img> نفسه)، وإن فشل يُرسَل منارة تشخيص (مضيف + حالة HTTP)
 * إلى /api/poster-diag (3 كحد أقصى للصفحة) ثم الـ SVG.
 *
 * Batch F (2026-12-09) — الاستسلام كان مبكراً: 3 محاولات في 12ث
 * فقط ثم SVG نهائي، فخنقٌ عابر يدوم دقيقة يترك 0/20 بوستراً
 * للأبد (فحص 02:05). الآن 5 محاولات (1ث/3ث/8ث/30ث/90ث) فيعطي
 * الخنق فرصة للزوال قبل الـ SVG. والمنارة كانت تسجّل مضيف الوكيل
 * نفسه لا مضيف الأصل، والخادم كان يسقط المكرر منها فلا يفرّق بين
 * فشل واحد وعشرين — الآن ترسل مضيف الأصل + مساره (10 كحد أقصى
 * للصفحة) ويجمعها الخادم بعدّاد.
 *
 * Batch G (2026-12-09) — الخنق رُصد يدوم 6+ دقائق (منارة 404
 * عند 10:21 بتوقيت الفحص) فلا الـ 90ث ولا المحاولة الأخيرة
 * تكفيان: الـ SVG كان نهائياً رغم أن الملف نفسه يرد 200 لاحقاً.
 * الآن الـ SVG نفسه يُنعَش في الخلفية بعد +5د و+10د (محاولتان
 * كحد أقصى لكل صورة، فقط ما زال معروضاً) — نجاح الإنعاش يبدّل
 * الصورة من blob ويرسل منارة 200 (دليل تعافٍ)، وفشله يرسل منارة
 * بالحالة الفعلية بعدّاد منفصل (10 كحد أقصى) حتى لا يزاحم منارات
 * الفشل الأولى.
 *
 * Batch H (2026-12-13) — كل البوسترات كانت تعيد المحاولة في اللحظة
 * نفسها (قطيع متزامن يخنق الأصل من جديد عند كل موعد): التأخيرات
 * الآن بعشوائية 0.5×–1.5× والإنعاش +0–120ث حتى تتوزع المحاولات.
 */
const POSTER_ERROR_SCRIPT =
  "<script id=\"anidoa-poster-fallback\">\n" +
  "function anidoaPosterPlaceholder(img){try{\n" +
  "var svg=\"<svg xmlns='http://www.w3.org/2000/svg' width='400' height='560'><defs><linearGradient id='g' x1='0' y1='0' x2='1' y2='1'><stop offset='0' stop-color='#16263C'/><stop offset='1' stop-color='#0D1626'/></linearGradient></defs><rect width='400' height='560' fill='url(#g)'/><text x='200' y='290' font-size='72' text-anchor='middle'>🎬</text></svg>\";\n" +
  "img.onerror=null;img.src=\"data:image/svg+xml;utf8,\"+encodeURIComponent(svg);\n" +
  "anidoaPosterRevive(img);\n" +
  "}catch(e){}}\n" +
  "function anidoaPosterRevive(img){try{\n" +
  "if(!img||!img.dataset.posterSrc)return;\n" +
  "var rv=parseInt(img.dataset.posterRevive||\"0\",10)||0;\n" +
  "if(rv>=2)return;img.dataset.posterRevive=String(rv+1);\n" +
  "setTimeout(function(){try{if(!img.isConnected||img.src.indexOf('data:image/svg')!==0)return;fetch(img.dataset.posterSrc,{cache:'reload'}).then(function(r){if(r&&r.ok){return r.blob().then(function(b){img.onerror=null;img.src=URL.createObjectURL(b);anidoaPosterDiag(img.dataset.posterSrc,200,true);});}anidoaPosterDiag(img.dataset.posterSrc,r?r.status:0,true);if(rv<1)anidoaPosterRevive(img);}).catch(function(){anidoaPosterDiag(img.dataset.posterSrc,0,true);if(rv<1)anidoaPosterRevive(img);});}catch(e){}},300000+Math.floor(Math.random()*120000));\n" +
  "}catch(e){}}\n" +
  "function anidoaPosterDiag(u,status,revive){try{\n" +
  "if(revive){if(!window.__anidoaPosterDiagReviveCount)window.__anidoaPosterDiagReviveCount=0;if(window.__anidoaPosterDiagReviveCount>=10)return;window.__anidoaPosterDiagReviveCount++;}\n" +
  "else{if(!window.__anidoaPosterDiagCount)window.__anidoaPosterDiagCount=0;if(window.__anidoaPosterDiagCount>=10)return;window.__anidoaPosterDiagCount++;}\n" +
  "var host='',path='';try{var uu=new URL(u,location.href);var inner=uu.searchParams.get('u');var target=inner?new URL(inner):uu;host=target.hostname;path=target.pathname.slice(0,128);}catch(e){}\n" +
  "var body=JSON.stringify({host:host,status:status,at:new Date().toISOString(),path:path});\n" +
  "if(navigator.sendBeacon){navigator.sendBeacon('/api/poster-diag',new Blob([body],{type:'application/json'}));}\n" +
  "else{fetch('/api/poster-diag',{method:'POST',keepalive:true,headers:{'Content-Type':'application/json'},body:body}).catch(function(){});}\n" +
  "}catch(e){}}\n" +
  "function anidoaPosterError(img){try{\n" +
  "if(!img||img.src.indexOf('data:image/svg')===0)return;\n" +
  "if(img.dataset.retryPending==='1')return;\n" +
  "var n=parseInt(img.dataset.retries||\"0\",10)||0;\n" +
  "if(!img.dataset.posterSrc){img.dataset.posterSrc=img.src.replace(/[?&]anidoa-retry=\\d+/g,\"\");}\n" +
  "if(n<5){img.dataset.retries=String(n+1);img.dataset.retryPending='1';var s=img.dataset.posterSrc;setTimeout(function(){img.dataset.retryPending='0';if(img.isConnected){img.src=s+(s.indexOf(\"?\")>=0?\"&\":\"?\")+\"anidoa-retry=\"+(n+1);}},[1000,3000,8000,30000,90000][n]*(0.5+Math.random()));return;}\n" +
  "if(img.dataset.posterDiag==='1'){anidoaPosterPlaceholder(img);return;}\n" +
  "img.dataset.posterDiag='1';\n" +
  "fetch(img.dataset.posterSrc,{cache:'reload'}).then(function(r){if(r&&r.ok){return r.blob().then(function(b){img.onerror=null;img.src=URL.createObjectURL(b);});}anidoaPosterDiag(img.dataset.posterSrc,r?r.status:0);anidoaPosterPlaceholder(img);}).catch(function(){anidoaPosterDiag(img.dataset.posterSrc,0);anidoaPosterPlaceholder(img);});\n" +
  "}catch(e){}}\n" +
  "function anidoaPosterWatchdog(){try{var imgs=document.querySelectorAll('img.thumb,img.poster,img.series-poster,img.catalog-poster');for(var i=0;i<imgs.length;i++){var im=imgs[i];if(im.dataset.retryPending==='1')continue;if(im.complete&&im.naturalWidth===0&&im.src.indexOf('data:image/svg')!==0){anidoaPosterError(im);}}}catch(e){}}\n" +
  "document.addEventListener('DOMContentLoaded',function(){setTimeout(anidoaPosterWatchdog,2500);setTimeout(anidoaPosterWatchdog,8000);setTimeout(anidoaPosterWatchdog,15000);var lastScrollWatchdog=0;window.addEventListener('scroll',function(){var now=Date.now();if(now-lastScrollWatchdog<2000)return;lastScrollWatchdog=now;anidoaPosterWatchdog();},{passive:true});});\n" +
  "</script>\n";

export function escapeHtml(value) {
  return String(value == null ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function providerLabel(providerId) {
  if (providerId === "witanime") return "WIT";
  if (providerId === "animxin") return "AnimXin";
  return "مصدر قديم اتشال";
}

export function statusLabel(status) {
  if (status === "completed") return "مكتمل";
  if (status === "airing") return "يعرض حالياً";
  return "";
}

export function safeJsonForHtml(value) {
  return JSON.stringify(value).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026");
}

/**
 * شعار AniDoa: بلاطة متدرجة (زمردي ← كهرماني) تحمل قمم جبال الزراعة
 * (الطريق/الداو) ومثلث تشغيل أبيض فوقها، مع لؤلؤة طاقة (Qi) في الأعلى —
 * يوحي بالمحتوى (دونغهوا/زراعة) وبالاسم معاً. SVG مضمّن.
 */
export function logoSVG(size) {
  const s = size || 40;
  return (
    '<svg width="' + s + '" height="' + s + '" viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="AniDoa logo">' +
    '<defs><linearGradient id="qiGrad" x1="0" y1="0" x2="64" y2="64" gradientUnits="userSpaceOnUse">' +
    '<stop stop-color="#FF7A1A"/><stop offset="1" stop-color="#F59E0B"/></linearGradient></defs>' +
    '<rect x="2" y="2" width="60" height="60" rx="16" fill="url(#qiGrad)"/>' +
    '<path d="M8 50 L20 30 L28 40 L36 26 L56 50 Z" fill="#FFFFFF" fill-opacity="0.22"/>' +
    '<path d="M27 21 L46 32 L27 43 Z" fill="#FFFFFF"/>' +
    '<circle cx="47" cy="15" r="3.5" fill="#FFFFFF" fill-opacity="0.95"/>' +
    "</svg>"
  );
}

const BASE_CSS = `
*{box-sizing:border-box}
:root{--bg:#0A111C;--bg2:#0D1626;--card:#121E2E;--card2:#16263C;--primary:#FF7A1A;--primary-soft:#FF9A4D;--primary-deep:#E65F00;--secondary:#FFB020;--secondary-soft:#FFC24D;--success:#22C55E;--success-soft:#4ADE80;--cyan:#38BDF8;--text:#E9EEF5;--muted:#A9B7C8;--faint:#8698AD;--border:#24344A;--border-soft:rgba(255,122,26,.35);--danger:#F87171;--radius:10px}
html{direction:rtl;overflow-x:clip}
body{margin:0;font-family:'Cairo',system-ui,-apple-system,'Segoe UI',sans-serif;background:var(--bg);color:var(--text);min-height:100vh;line-height:1.7;overflow-x:clip}
a{color:inherit;text-decoration:none}
button{font-family:inherit;cursor:pointer}
input,textarea,select{font-family:inherit}
.container{max-width:1180px;margin:0 auto;padding:0 16px 56px}
header.site{position:sticky;top:0;z-index:50;background:rgba(10,17,28,.86);backdrop-filter:blur(14px);border-bottom:1px solid rgba(72,96,128,.28)}
.header-inner{max-width:1180px;margin:0 auto;padding:12px 16px;display:flex;align-items:center;gap:12px}
.header-inner>*{min-width:0}
.brand{flex-shrink:1;min-width:0}
.brand .logo-text{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.brand{display:flex;align-items:center;gap:10px;font-weight:900;font-size:22px;letter-spacing:.2px}
.brand small{display:block;font-size:12px;color:var(--muted);font-weight:600;line-height:1.2}
.brand .logo-text{line-height:1.1}
.brand .logo-text em{font-style:normal;background:linear-gradient(90deg,var(--primary-soft),var(--secondary-soft));-webkit-background-clip:text;background-clip:text;color:transparent}
.nav{margin-inline-start:auto;display:flex;gap:8px;align-items:center;overflow-x:auto;scrollbar-width:none;min-width:0}
.nav::-webkit-scrollbar{display:none}
.nav a{padding:8px 14px;border-radius:999px;background:rgba(72,96,128,.12);border:1px solid rgba(72,96,128,.30);font-weight:700;font-size:14px;flex-shrink:0;white-space:nowrap}
.nav a:hover{border-color:var(--primary);background:rgba(72,96,128,.22)}
h1{font-size:28px;margin:22px 0 6px;font-weight:900}
h2{font-size:21px;margin:24px 0 12px;font-weight:800}
.subtitle{color:var(--muted);margin:0 0 18px;font-size:15px}
.searchbar{display:flex;gap:10px;margin:16px 0 20px}
.searchbar input{flex:1;background:rgba(18,30,46,.9);border:1px solid var(--border);color:var(--text);border-radius:10px;padding:12px 14px;font-size:16px;outline:none}
.searchbar input:focus{border-color:var(--primary);box-shadow:0 0 0 3px rgba(72,96,128,.18)}
.btn{border:none;border-radius:10px;padding:12px 18px;font-weight:800;font-size:15px;background:linear-gradient(135deg,#FF9A4D,#E65F00);color:#FFFFFF;transition:transform .08s ease,filter .15s,box-shadow .15s;box-shadow:0 8px 24px rgba(230,95,0,.35)}
.btn:hover{filter:brightness(1.1);box-shadow:0 10px 28px rgba(230,95,0,.45)}
.btn:active{transform:scale(.98)}
.btn.secondary{background:linear-gradient(135deg,#FBBF24,#D97706);color:#21170A;box-shadow:0 8px 24px rgba(217,119,6,.30)}
.btn.ghost{background:rgba(18,30,46,.9);color:var(--text);border:1px solid var(--border);box-shadow:none}
.btn.ghost:hover{border-color:var(--primary)}
.btn.danger{background:transparent;color:#FCA5A5;border:1px solid rgba(248,113,113,.5);box-shadow:none}
.btn.small{padding:8px 12px;font-size:13px;border-radius:10px}
.btn:disabled{opacity:.6;cursor:not-allowed}
.grid{display:grid;grid-template-columns:repeat(2,1fr);gap:16px}
.grid>*,.ep-grid>*,.rel-grid>*{min-width:0}
.card{min-width:0}
@media(min-width:700px){.grid{grid-template-columns:repeat(3,1fr)}}
@media(min-width:1020px){.grid{grid-template-columns:repeat(4,1fr)}}
.card{background:linear-gradient(160deg,#16263C,#0D1626);border:1px solid rgba(72,96,128,.26);border-radius:var(--radius);overflow:hidden;transition:transform .18s,border-color .18s,box-shadow .18s;position:relative}
.card:hover{transform:translateY(-4px);border-color:var(--primary-soft);box-shadow:0 18px 40px rgba(0,0,0,.35),0 0 0 1px rgba(72,96,128,.25)}
.card>a{position:relative;display:block}
.card>a::after{content:"";position:absolute;left:0;right:0;bottom:0;height:64px;background:linear-gradient(transparent,rgba(10,17,28,.55));pointer-events:none}
.card img.thumb{width:100%;aspect-ratio:16/9;object-fit:cover;display:block;background:#121E2E}
.card-body{padding:14px}
.card-title{font-weight:800;font-size:15.5px;line-height:1.5;min-height:48px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.card-meta{color:var(--muted);font-size:13px;margin-top:6px;display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.badge{display:inline-block;background:rgba(245,158,11,.14);color:var(--secondary-soft);border:1px solid rgba(245,158,11,.45);padding:2px 8px;border-radius:999px;font-size:12px;font-weight:800}
.badge.green{background:rgba(16,185,129,.14);color:var(--success-soft);border-color:rgba(16,185,129,.45)}
.card-actions{display:flex;gap:8px;margin-top:12px}
.card-actions .btn{flex:1;min-width:0}
.empty{background:rgba(18,30,46,.7);border:1px dashed rgba(72,96,128,.4);border-radius:var(--radius);padding:36px 20px;text-align:center;color:var(--muted)}
.empty b{color:var(--text);font-size:18px;display:block;margin-bottom:6px}
.panel{background:linear-gradient(145deg,rgba(18,30,46,.98),rgba(13,22,38,.98));border:1px solid rgba(72,96,128,.26);border-radius:var(--radius);padding:18px;margin-top:18px;box-shadow:0 15px 35px rgba(0,0,0,.18)}
.panel h2{margin-top:0}
.field{margin-bottom:12px}
.field label{display:block;font-weight:700;font-size:14px;margin-bottom:6px}
.field input,.field textarea{width:100%;background:#0A111C;border:1px solid var(--border);color:var(--text);border-radius:12px;padding:11px 13px;font-size:15px;outline:none}
.field input:focus,.field textarea:focus{border-color:var(--primary);box-shadow:0 0 0 3px rgba(72,96,128,.15)}
.field textarea{min-height:120px;resize:vertical}
.field .hint{color:var(--muted);font-size:13px;margin-top:5px}
.alert{border-radius:10px;padding:12px 14px;font-weight:700;font-size:14px;margin:12px 0;display:none}
.alert.show{display:block}
.alert.error{background:rgba(248,113,113,.13);border:1px solid rgba(248,113,113,.5);color:#FCA5A5}
.alert.success{background:rgba(16,185,129,.13);border:1px solid rgba(16,185,129,.5);color:#6EE7B7}
.alert.info{background:rgba(245,158,11,.10);border:1px solid rgba(245,158,11,.4);color:#FDE68A}
.spinner{width:22px;height:22px;border:3px solid var(--border);border-top-color:var(--primary-soft);border-radius:50%;display:inline-block;animation:spin .8s linear infinite;vertical-align:middle}
@keyframes spin{to{transform:rotate(360deg)}}
.skeleton{border-radius:var(--radius);background:linear-gradient(90deg,#121E2E 25%,#16263C 50%,#121E2E 75%);background-size:200% 100%;animation:shimmer 1.2s infinite;min-height:210px}
@keyframes shimmer{to{background-position:-200% 0}}
footer{border-top:1px solid rgba(72,96,128,.25);color:var(--muted);text-align:center;padding:24px 16px;font-size:13px}
.watch-title{font-size:24px;margin:18px 0 4px;font-weight:900}
.watch-sub{color:var(--muted);font-size:14px;margin:0 0 12px}
.player-wrap{position:relative;width:100%;aspect-ratio:16/9;background:#000;border-radius:12px;overflow:hidden;border:1px solid rgba(72,96,128,.45);box-shadow:0 24px 70px rgba(0,0,0,.45),0 0 60px rgba(230,95,0,.16)}
.player-wrap iframe,.player-wrap #yt-player{position:absolute;inset:0;width:100%;height:100%;border:0}
.player-wrap video{position:absolute;inset:0;width:100%;height:100%;background:#000}
.subtitle-overlay{position:absolute;left:0;right:0;bottom:9%;text-align:center;pointer-events:none;padding:0 8%;z-index:5;display:flex;justify-content:center}
.subtitle-overlay span{display:inline-block;font-weight:800;line-height:1.9;border-radius:8px;padding:2px 12px;max-width:100%;word-break:break-word}
.controls{background:linear-gradient(145deg,rgba(18,30,46,.98),rgba(13,22,38,.98));border:1px solid rgba(72,96,128,.26);border-radius:var(--radius);padding:16px;margin-top:14px}
.controls-row{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:10px}
.controls-row:last-child{margin-bottom:0}
.controls-label{font-weight:800;font-size:13px;color:var(--muted);min-width:92px}
.chip{border:1px solid var(--border);background:#0A111C;color:var(--text);border-radius:999px;padding:7px 12px;font-weight:800;font-size:13px}
.chip.active{background:linear-gradient(135deg,#FF9A4D,#E65F00);color:#FFFFFF;border-color:transparent;box-shadow:0 0 18px rgba(72,96,128,.35)}
.chip:hover{border-color:var(--primary)}
input[type=range]{accent-color:var(--primary)}
.sync-value{font-weight:800;color:var(--secondary-soft);min-width:64px;text-align:center}
.ep-nav{display:flex;gap:10px;margin-top:14px}
.ep-nav .btn{flex:1}
.episodes{margin-top:18px}
.ep-list{display:grid;gap:10px}
@media(min-width:760px){.ep-list{grid-template-columns:1fr 1fr}}
.ep-item{display:flex;gap:12px;background:linear-gradient(160deg,#16263C,#0D1626);border:1px solid rgba(72,96,128,.22);border-radius:12px;padding:10px;align-items:center;text-align:start;width:100%;color:var(--text)}
.ep-item:hover{border-color:var(--primary)}
.ep-item.current{border-color:var(--primary);background:rgba(230,95,0,.22)}
.ep-item img{width:120px;aspect-ratio:16/9;object-fit:cover;border-radius:10px;flex-shrink:0;background:#121E2E}
.ep-item .ep-num{font-size:12px;color:var(--secondary-soft);font-weight:800}
.ep-item .ep-title{font-weight:700;font-size:14px;line-height:1.5;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.resume-bar{display:none;background:rgba(16,185,129,.13);border:1px solid rgba(16,185,129,.5);border-radius:10px;padding:12px 14px;margin:14px 0;font-weight:700}
.resume-bar.show{display:flex;gap:10px;align-items:center;justify-content:space-between;flex-wrap:wrap}
.manual-box{margin-top:12px;border-top:1px dashed var(--border);padding-top:12px}
.file-input{width:100%;padding:10px;background:#0A111C;border:1px dashed var(--border);border-radius:12px;color:var(--text)}
.checkbox-row{display:flex;align-items:center;gap:8px;font-weight:700;font-size:14px}

body{background:linear-gradient(180deg,#0D1626,var(--bg) 320px)}
header.site{background:rgba(10,17,28,.88);border-bottom-color:rgba(72,96,128,.30);box-shadow:0 8px 28px rgba(0,0,0,.25)}
.nav a{background:rgba(72,96,128,.12);border-color:rgba(72,96,128,.30);transition:border-color .2s,background .2s}
.nav a:hover{background:rgba(72,96,128,.22);border-color:var(--primary-soft)}
.container{padding-bottom:58px}
.home-hero{position:relative;isolation:isolate;display:grid;grid-template-columns:minmax(0,1.2fr) minmax(210px,.8fr);align-items:center;gap:25px;min-height:320px;margin:28px 0 24px;padding:38px 40px;border:1px solid rgba(72,96,128,.45);border-radius:12px;overflow:hidden;background:linear-gradient(115deg,rgba(13,22,38,.98),rgba(22,38,60,.92) 55%,rgba(10,17,28,.95));box-shadow:0 24px 70px rgba(0,0,0,.35),inset 0 1px rgba(255,255,255,.06)}
.home-hero:before{content:"";position:absolute;z-index:-1;width:420px;height:420px;border:1px solid rgba(245,158,11,.16);border-radius:50%;left:4%;top:50%;transform:translateY(-50%);box-shadow:0 0 0 22px rgba(245,158,11,.02),0 0 0 48px rgba(245,158,11,.015)}
.home-hero:after{content:"";position:absolute;z-index:-1;width:220px;height:220px;border-radius:50%;right:-60px;top:-60px;background:radial-gradient(circle,rgba(255,122,26,.22),transparent 70%)}
.hero-kicker,.section-kicker{display:inline-flex;align-items:center;gap:9px;color:var(--secondary-soft);font-size:11px;font-weight:900;letter-spacing:2px}
.hero-kicker:before{content:"";width:7px;height:7px;border-radius:50%;background:var(--success-soft);box-shadow:0 0 13px var(--success-soft)}
.hero-title{font-size:clamp(32px,5vw,56px);font-weight:900;line-height:1.25;margin:12px 0}
.hero-title span{display:block;background:linear-gradient(90deg,var(--primary-soft),var(--secondary-soft));-webkit-background-clip:text;background-clip:text;color:transparent;text-shadow:0 0 32px rgba(255,154,77,.25)}
.hero-subtitle{max-width:570px;line-height:2;margin-bottom:0}
.hero-cta{display:flex;gap:10px;flex-wrap:wrap;margin-top:22px}
.hero-metrics{display:flex;gap:28px;flex-wrap:wrap;margin-top:24px}
.hero-metrics strong{display:block;color:var(--secondary-soft);font-weight:900;font-size:22px}
.hero-metrics span{font-size:11px;color:var(--muted)}
.hero-seal{justify-self:center;position:relative;width:190px;height:190px;display:flex;flex-direction:column;align-items:center;justify-content:center;border:1px solid rgba(245,158,11,.55);border-radius:50%;color:var(--secondary-soft);background:radial-gradient(circle,rgba(72,96,128,.28),transparent 68%);box-shadow:0 0 55px rgba(72,96,128,.22),inset 0 0 35px rgba(245,158,11,.06)}
.hero-seal:before,.hero-seal:after{content:"";position:absolute;inset:12px;border:1px solid rgba(255,154,77,.35);border-radius:50%}
.hero-seal:after{inset:-12px;border-style:dashed;opacity:.55}
.hero-seal span{font-size:88px;line-height:1;text-shadow:0 0 25px rgba(245,158,11,.35)}
.hero-seal small{font-weight:700;font-size:9px;letter-spacing:4px;margin-top:7px}
.searchbar{margin-top:22px}
.searchbar input{background:rgba(18,30,46,.9);border-color:rgba(72,96,128,.30)}
.searchbar input:focus,.field input:focus,.field textarea:focus{border-color:var(--primary);box-shadow:0 0 0 3px rgba(72,96,128,.18)}
.catalog-actions{display:flex;gap:6px;flex-wrap:wrap}.catalog-actions .btn{flex:1}
.catalog-results{display:grid;gap:8px;margin-top:12px}.catalog-result{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px;padding:12px 14px;border:1px solid var(--border);border-radius:10px;background:#121E2E}.catalog-result:hover{border-color:var(--primary)}.catalog-result b{display:block}.catalog-result small{display:block;color:var(--muted);font-size:12px}.catalog-result>span:last-child{white-space:nowrap;color:var(--secondary-soft);font-size:13px;font-weight:700}.catalog-poster{width:48px;height:72px;object-fit:cover;border-radius:8px;flex-shrink:0;background:#121E2E}.catalog-poster-fallback{display:flex;align-items:center;justify-content:center;font-size:22px}.catalog-result .catalog-title{flex:1;min-width:0}#catalogProvider{max-width:180px;background:var(--card);border:1px solid var(--border);color:var(--text);border-radius:12px;padding:10px}
.panel{border-color:rgba(72,96,128,.28);background:linear-gradient(145deg,rgba(18,30,46,.98),rgba(13,22,38,.98));box-shadow:0 15px 35px rgba(0,0,0,.18)}
.panel h2{font-size:21px}
.card{border-color:rgba(72,96,128,.26);background:linear-gradient(155deg,#16263C,#0D1626)}
.card:hover{border-color:rgba(255,154,77,.75);box-shadow:0 18px 40px rgba(0,0,0,.30)}
.card img.thumb{aspect-ratio:2/3}
.card-title{min-height:46px}
.badge{background:rgba(245,158,11,.12);color:var(--secondary-soft);border-color:rgba(245,158,11,.35)}
.btn.ghost{background:#121E2E;border-color:rgba(72,96,128,.30)}
.btn.danger{border-color:rgba(255,154,77,.45);color:#F5A0AE}
.alert.info{background:rgba(245,158,11,.10);border-color:rgba(245,158,11,.32);color:#FDE68A}
.spinner{border-top-color:var(--primary-soft)}
.watch-title{font-size:24px;font-weight:900}
.player-wrap{border-color:rgba(72,96,128,.45);box-shadow:0 24px 70px rgba(0,0,0,.45),0 0 60px rgba(230,95,0,.16)}
.controls{border-color:rgba(72,96,128,.26)}
.chip.active{box-shadow:0 0 18px rgba(72,96,128,.35)}
footer{border-color:rgba(72,96,128,.25)}
@media(max-width:720px){.home-hero{grid-template-columns:1fr;padding:28px 22px;min-height:0}.hero-seal{width:130px;height:130px;margin-top:12px}.hero-seal span{font-size:60px}.hero-seal small{font-size:7px}.hero-title{font-size:36px}.hero-metrics{justify-content:center;gap:22px}.hero-copy{text-align:center}.hero-kicker{justify-content:center}.hero-subtitle{margin-inline:auto}.hero-cta{justify-content:center}.nav{gap:5px}.nav a{padding:7px 10px;font-size:12px}.brand{font-size:19px}.brand small{display:none}.header-inner{flex-wrap:wrap}.nav{flex:1 1 100%;margin-inline-start:0;flex-wrap:wrap;overflow-x:visible}}
@media(max-width:420px){.home-hero{padding:24px 16px}.hero-title{font-size:31px}.hero-metrics{gap:16px}.nav a{padding:6px 9px;font-size:11px}.nav{gap:4px}}
.series-hero{display:grid;grid-template-columns:132px minmax(0,1fr);gap:18px;align-items:start;margin-top:18px;padding:18px;border:1px solid rgba(72,96,128,.28);border-radius:12px;background:linear-gradient(120deg,rgba(18,30,46,.9),rgba(10,17,28,.9));box-shadow:0 18px 45px rgba(0,0,0,.22)}
.series-poster{width:132px;aspect-ratio:2/3;object-fit:cover;border-radius:12px;border:1px solid rgba(255,154,77,.45);background:#121E2E;box-shadow:0 14px 34px rgba(0,0,0,.35)}
.series-poster-fallback{width:132px;aspect-ratio:2/3;border-radius:12px;border:1px solid var(--border);background:#121E2E;display:flex;align-items:center;justify-content:center;font-size:34px}
.series-hero h1{font-size:26px;line-height:1.4;margin:0 0 8px}
.series-meta{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:10px}
.series-meta .badge{font-size:12px}
.series-synopsis{color:#C7D2E0;font-size:14.5px;line-height:1.9;margin:0}
.series-synopsis:empty{display:none}
.series-sections{margin-top:22px}
.rel-section{margin-top:22px}
.rel-section h2{font-size:18px;margin:0 0 10px}
.rel-section:empty{display:none}
.rel-grid{display:grid;grid-template-columns:repeat(2,1fr);gap:10px}
@media(min-width:700px){.rel-grid{grid-template-columns:repeat(4,1fr)}}
.rel-card{background:linear-gradient(160deg,#16263C,#0D1626);border:1px solid rgba(72,96,128,.22);border-radius:12px;overflow:hidden}
.rel-card img{width:100%;aspect-ratio:16/10;object-fit:cover;display:block;background:#121E2E}
.rel-card-body{padding:10px}
.rel-card-title{font-weight:800;font-size:13.5px;line-height:1.5;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.rel-card-meta{color:var(--muted);font-size:12px;margin-top:4px}
.ep-grid{display:grid;grid-template-columns:repeat(5,1fr);gap:8px}
.season-group-head{font-size:15px;font-weight:800;color:var(--secondary-soft);margin:16px 0 8px}
.season-group-head:first-of-type{margin-top:4px}
@media(min-width:700px){.ep-grid{grid-template-columns:repeat(6,1fr)}}
@media(min-width:1020px){.ep-grid{grid-template-columns:repeat(8,1fr)}}
.range-tabs{display:flex;gap:8px;flex-wrap:wrap;margin:0 0 12px}
.range-tab{background:rgba(18,30,46,.9);border:1px solid var(--border);color:var(--text);border-radius:999px;padding:7px 14px;font-weight:800;font-size:13px}
.range-tab:hover{border-color:var(--primary)}
.range-tab.active{background:linear-gradient(135deg,#FF9A4D,#E65F00);border-color:transparent;color:#FFFFFF;box-shadow:0 0 16px rgba(72,96,128,.35)}
.seasons{margin-top:18px}
.seasons h2{font-size:18px;margin:0 0 10px}
.season-picker{display:flex;gap:8px;flex-wrap:wrap}
.season-picker .chip{text-decoration:none}
.ep-num-btn{background:linear-gradient(160deg,#1E1838,#121E2E);border:1px solid rgba(72,96,128,.28);color:var(--text);border-radius:10px;padding:12px 4px;font-weight:800;font-size:15px;text-align:center;transition:transform .1s,border-color .15s,background .15s}
.ep-num-btn:active{transform:scale(.95)}
.ep-num-btn:hover{border-color:var(--primary)}
.ep-num-btn.current{background:linear-gradient(135deg,#FF9A4D,#E65F00);border-color:transparent;color:#FFFFFF;box-shadow:0 0 16px rgba(72,96,128,.35)}
.ep-num-btn.watched{border-color:rgba(16,185,129,.55)}
.ep-num-btn.unavailable{opacity:.45;cursor:not-allowed;text-decoration:line-through}
.player-note{color:var(--muted);font-size:13px;margin-top:8px}
.sync-status{font-size:13px;color:var(--muted);margin-top:8px}
@media(max-width:560px){.series-hero{grid-template-columns:88px minmax(0,1fr);gap:12px;padding:14px}.series-poster,.series-poster-fallback{width:88px}.series-hero h1{font-size:19px}}
.nav a.active{background:rgba(72,96,128,.25);border-color:var(--primary)}
.lib-hero{margin:24px 0 8px}
.lib-hero h1{margin:0 0 6px}
.filter-bar{display:flex;gap:10px;margin:16px 0;flex-wrap:wrap}
.filter-bar input{flex:1;min-width:200px;background:rgba(18,30,46,.9);border:1px solid var(--border);color:var(--text);border-radius:10px;padding:12px 14px;font-size:15px;outline:none}
.filter-bar input:focus{border-color:var(--primary);box-shadow:0 0 0 3px rgba(72,96,128,.15)}
.account-bar{display:flex;gap:8px;align-items:center;flex-shrink:0}
.account-bar .who{font-weight:800;font-size:14px;color:var(--secondary-soft);white-space:nowrap}
.auth-wrap{max-width:420px;margin:36px auto;background:linear-gradient(160deg,#16263C,#0D1626);border:1px solid rgba(72,96,128,.30);border-radius:12px;padding:28px 24px}
.auth-wrap h1{margin-top:0;text-align:center}
.auth-wrap label{display:block;font-weight:700;margin:14px 0 6px;font-size:14px}
.auth-wrap input{width:100%;box-sizing:border-box;background:rgba(18,30,46,.9);border:1px solid var(--border);color:var(--text);border-radius:10px;padding:12px 14px;font-size:16px;outline:none}
.auth-wrap input:focus{border-color:var(--primary);box-shadow:0 0 0 3px rgba(72,96,128,.18)}
.auth-wrap .btn{width:100%;margin-top:20px}
.auth-switch{text-align:center;margin-top:16px;color:var(--muted);font-size:14px}
.auth-switch a{color:var(--primary-soft);font-weight:800}
.lib-filters{display:grid;grid-template-columns:repeat(2,1fr);gap:10px;margin:16px 0}
@media(min-width:760px){.lib-filters{grid-template-columns:repeat(4,1fr)}}
.lib-filters select{width:100%;box-sizing:border-box;background:rgba(18,30,46,.9);border:1px solid var(--border);color:var(--text);border-radius:10px;padding:12px;font-size:14px;font-weight:700;outline:none}
.lib-filters select:focus{border-color:var(--primary)}
.trailer-wrap{margin:18px 0;border-radius:12px;overflow:hidden;border:1px solid rgba(72,96,128,.30);aspect-ratio:16/9;background:#000}
.trailer-wrap iframe{width:100%;height:100%;border:0;display:block}
.genre-chips{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}
.btn.active-list{background:linear-gradient(135deg,#FBBF24,#D97706);color:#21170A;border:none}
@media(max-width:760px){.account-bar .who{display:none}.lib-filters{grid-template-columns:1fr 1fr}}
.avatar-btn{display:flex;align-items:center;gap:8px;padding:5px 12px 5px 5px;border-radius:999px;background:rgba(72,96,128,.14);border:1px solid rgba(72,96,128,.40);font-weight:800;font-size:14px}
.avatar-btn:hover{border-color:var(--primary)}
.avatar-circle{width:34px;height:34px;border-radius:50%;background:linear-gradient(135deg,#FF9A4D,#E65F00);color:#fff;display:flex;align-items:center;justify-content:center;font-weight:900;font-size:16px;flex-shrink:0}
.account-hero{display:flex;gap:18px;align-items:center;background:linear-gradient(145deg,rgba(18,30,46,.98),rgba(13,22,38,.98));border:1px solid rgba(72,96,128,.30);border-radius:12px;padding:24px;margin-top:22px;flex-wrap:wrap}
.account-hero .avatar-circle{width:76px;height:76px;font-size:34px}
.account-hero h1{margin:0;font-size:26px}
.account-stats{display:flex;gap:10px;flex-wrap:wrap;margin-top:10px}
.account-stats .stat{background:rgba(18,30,46,.9);border:1px solid var(--border);border-radius:10px;padding:8px 14px;text-align:center}
.account-stats .stat b{display:block;font-size:18px;color:var(--secondary-soft)}
.account-stats .stat span{font-size:12px;color:var(--muted);font-weight:700}
.section-head{display:flex;align-items:baseline;justify-content:space-between;gap:12px;margin-top:30px}
.section-head h2{margin:0}
.section-head .count{color:var(--muted);font-weight:700;font-size:13px}
.genre-chips{display:flex;gap:8px;flex-wrap:wrap;grid-column:1/-1}
.genre-chip{position:relative}
.genre-chip input{position:absolute;opacity:0;inset:0;cursor:pointer}
.genre-chip span{display:inline-block;padding:8px 16px;border-radius:999px;background:rgba(18,30,46,.9);border:1px solid var(--border);font-weight:800;font-size:13.5px;transition:all .15s}
.genre-chip input:checked+span{background:linear-gradient(135deg,#FF9A4D,#E65F00);color:#fff;border-color:transparent;box-shadow:0 0 16px rgba(72,96,128,.35)}
.genre-chip:hover span{border-color:var(--primary)}
.provider-note{font-size:13px;color:var(--muted);margin:0 0 14px}
.series-page-actions{display:flex;gap:10px;margin-top:14px;flex-wrap:wrap}
.series-page-actions .btn{flex:0 0 auto}
.trend-strip{display:grid;grid-template-columns:repeat(2,1fr);gap:12px}
@media(min-width:700px){.trend-strip{grid-template-columns:repeat(4,1fr)}}
.trend-card{display:flex;gap:10px;background:linear-gradient(160deg,#16263C,#0D1626);border:1px solid rgba(72,96,128,.22);border-radius:12px;padding:10px;align-items:center}
.trend-card:hover{border-color:var(--primary)}
.trend-card img{width:64px;aspect-ratio:2/3;object-fit:cover;border-radius:8px;flex-shrink:0;background:#121E2E}
.trend-card .trend-title{font-weight:800;font-size:13.5px;line-height:1.5;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.trend-card .trend-meta{color:var(--muted);font-size:12px;margin-top:2px}
.swiper-section{margin-top:34px}
.swiper-head{display:flex;align-items:center;gap:12px}
.swiper-head h2{margin:0;flex:1;font-size:22px}
.swiper-head .subtitle{margin:2px 0 0}
.swiper-arrows{display:flex;gap:8px;flex-shrink:0}
.swiper-arrow{width:38px;height:38px;border-radius:50%;border:1px solid var(--border);background:rgba(18,30,46,.9);color:var(--text);font-size:20px;font-weight:900;line-height:1;display:flex;align-items:center;justify-content:center;transition:border-color .15s,background .15s;padding:0}
.swiper-arrow:hover{border-color:var(--primary);background:rgba(72,96,128,.18)}
.swiper-arrow:disabled{opacity:.3;cursor:default}
.swiper-track{display:flex;gap:14px;overflow-x:auto;scroll-snap-type:x mandatory;padding:6px 2px 16px;scrollbar-width:none;-webkit-overflow-scrolling:touch}
.swiper-track::-webkit-scrollbar{display:none}
.swiper-card{flex:0 0 156px;scroll-snap-align:start;background:linear-gradient(160deg,#16263C,#0D1626);border:1px solid rgba(72,96,128,.24);border-radius:12px;overflow:hidden;transition:transform .18s,border-color .18s,box-shadow .18s;position:relative}
@media(min-width:700px){.swiper-card{flex-basis:172px}}
.swiper-card:hover{transform:translateY(-4px);border-color:var(--primary-soft);box-shadow:0 16px 36px rgba(0,0,0,.35)}
.swiper-card img.poster{width:100%;aspect-ratio:2/3;object-fit:cover;display:block;background:#121E2E}
.swiper-card .poster-fallback{width:100%;aspect-ratio:2/3;background:#121E2E;display:flex;align-items:center;justify-content:center;font-size:34px}
.swiper-card-body{padding:10px}
.swiper-card-title{font-weight:800;font-size:13.5px;line-height:1.5;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;min-height:40px}
.swiper-card-meta{color:var(--muted);font-size:12px;margin-top:6px;display:flex;gap:6px;flex-wrap:wrap;align-items:center}
.rank-badge{position:absolute;top:8px;inset-inline-start:8px;background:linear-gradient(135deg,#FBBF24,#D97706);border:1px solid rgba(245,158,11,.65);color:#21170A;font-weight:900;font-size:13px;border-radius:999px;padding:3px 9px;z-index:2}
.score-badge{background:rgba(16,185,129,.14);color:var(--success-soft);border-color:rgba(16,185,129,.45)}
.sync-bar{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:20px 0 0}
.airing-badge{position:absolute;top:8px;inset-inline-start:8px;z-index:2;background:#1DB954;color:#fff;font-size:11px;font-weight:800;padding:3px 9px;border-radius:999px}
.episode-badge{position:absolute;bottom:64px;inset-inline-start:8px;z-index:2;background:#16A34A;color:#fff;font-size:11.5px;font-weight:800;padding:3px 9px;border-radius:6px}
.genre-tiles{margin:28px 0}.genre-grid{display:grid;grid-template-columns:repeat(2,1fr);gap:12px}@media(min-width:700px){.genre-grid{grid-template-columns:repeat(4,1fr)}}.genre-tile{display:flex;align-items:flex-end;min-height:72px;padding:14px;border-radius:16px;color:#fff;font-weight:800;font-size:18px;text-decoration:none}.app-tabs{display:flex;gap:8px;overflow-x:auto;margin:18px 0}.app-tabs a{padding:10px 18px;border-radius:12px;background:var(--card);color:var(--text);text-decoration:none;font-weight:700;white-space:nowrap}.app-tabs a.active{background:var(--primary);color:#fff}.stats-card{background:var(--card);border:1px solid var(--border);border-radius:16px;padding:16px;margin:16px 0}.stats-card h2{margin-top:0}.bottom-nav{position:fixed;bottom:0;inset-inline:0;z-index:50;display:flex;justify-content:space-around;background:rgba(10,17,28,.96);border-top:1px solid var(--border);padding:8px 0 calc(8px + env(safe-area-inset-bottom))}.bottom-nav a{color:var(--muted);text-decoration:none;font-size:12px;font-weight:700;text-align:center}.bottom-nav a span{display:block;font-size:20px}body{padding-bottom:76px}
.swiper-empty{flex:1;padding:22px;text-align:center;color:var(--muted);background:rgba(18,30,46,.7);border:1px dashed rgba(72,96,128,.4);border-radius:12px}
.swiper-note{font-size:13px;color:var(--muted);margin:8px 0 0}

/* ===== Calm navy pass (2026-12-17): زياد قال الشكل مش مريح عينه —
   كحلي غامق هادي، لون مميز واحد، بلا توهّج/تدرّجات صارخة،
   تباين مريح، مسافات أوسع، أهداف لمس ≥40px، موبايل أولاً. ===== */
body{background:var(--bg);font-size:16px}
.container{padding:0 16px 40px}
header.site{background:rgba(10,17,28,.94);box-shadow:none}
h1{font-size:26px;line-height:1.45}
h2{font-size:20px;line-height:1.5}
.subtitle{color:var(--muted);line-height:1.85}
.btn{background:#D95D0F;box-shadow:none;min-height:44px;display:inline-flex;align-items:center;justify-content:center;gap:6px}
.btn:hover{filter:brightness(1.08);box-shadow:none}
.btn.secondary{background:#E8A33D;color:#241703;box-shadow:none}
.btn.ghost{background:#101B2B;border:1px solid var(--border)}
.btn.small{min-height:40px;padding:8px 14px}
.btn.danger{color:#F0A3A3;border-color:rgba(240,163,163,.45)}
.nav a{min-height:40px;display:inline-flex;align-items:center;background:transparent;border-color:transparent;color:var(--muted)}
.nav a:hover{background:#101B2B;border-color:var(--border);color:var(--text)}
.nav a.active{background:#16263C;border-color:var(--border);color:var(--text)}
.card,.swiper-card,.rel-card,.trend-card,.ep-item{background:#101B2B;border:1px solid #1E2D44;box-shadow:none}
.card:hover,.swiper-card:hover{transform:translateY(-2px);border-color:#33507A;box-shadow:0 10px 26px rgba(0,0,0,.35)}
.card-body{padding:12px 14px 14px}
.card-title{font-size:15px;line-height:1.65}
.card-meta{color:var(--muted)}
.card-actions{flex-wrap:wrap}
.badge,.badge.green,.score-badge{background:rgba(22,38,60,.85);color:#C9D6E6;border:1px solid #2A3F5E;font-weight:700}
.episode-badge,.rank-badge,.airing-badge{background:rgba(10,17,28,.9);color:#FFC24D;border:1px solid rgba(255,194,77,.45);font-weight:800}
.panel,.controls,.stats-card,.auth-wrap,.account-hero,.series-hero{background:#101B2B;border:1px solid #1E2D44;box-shadow:none}
.chip,.range-tab{min-height:40px;display:inline-flex;align-items:center;background:#0D1726;border-color:#24344A}
.chip.active,.range-tab.active,.genre-chip input:checked+span{background:#D95D0F;color:#fff;border-color:transparent;box-shadow:none}
.genre-chip span{min-height:40px;display:inline-flex;align-items:center;background:#0D1726}
.app-tabs a{min-height:44px;display:inline-flex;align-items:center;background:#101B2B;border:1px solid #1E2D44}
.app-tabs a.active{background:#D95D0F;color:#fff;border-color:transparent}
.home-hero{background:#0D1726;border:1px solid #1E2D44;box-shadow:none;min-height:0;padding:32px 36px}
.home-hero:before,.home-hero:after{display:none}
.hero-title span{background:none;-webkit-background-clip:initial;background-clip:initial;color:#FFB020;text-shadow:none}
.hero-kicker,.section-kicker{color:var(--muted);letter-spacing:1.5px}
.hero-kicker:before{background:#FFB020;box-shadow:none}
.hero-metrics strong{color:var(--text)}
.hero-seal{border-color:#2A3F5E;color:#C9D6E6;background:none;box-shadow:none}
.hero-seal:before,.hero-seal:after{border-color:#22344F}
.hero-seal span{text-shadow:none}
.genre-tile{background:#101B2B;border:1px solid #1E2D44;color:var(--text);min-height:64px;align-items:center;font-size:16px}
.genre-tile:hover{border-color:#D95D0F}
.player-wrap{border-color:#24344A;box-shadow:0 16px 44px rgba(0,0,0,.45)}
.ep-num-btn{background:#101B2B;border-color:#24344A;min-height:48px;display:flex;align-items:center;justify-content:center}
.ep-num-btn.current{background:#D95D0F;color:#fff;box-shadow:none}
.season-group-head{color:var(--text)}
.searchbar input,.filter-bar input,.lib-filters select,.auth-wrap input,.field input,.field textarea{background:#0D1726}
.bottom-nav{background:rgba(10,17,28,.97);padding:6px 0 calc(6px + env(safe-area-inset-bottom))}
.bottom-nav a{flex:1;min-height:48px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:1px;border-radius:10px}
.bottom-nav a span{font-size:19px;line-height:1.2}
.bottom-nav a.active{color:#FFB020}
.avatar-circle{background:#D95D0F}
.account-stats .stat{background:#0D1726}
.swiper-arrow{width:42px;height:42px;background:#101B2B}
.swiper-head h2{font-size:20px}
:focus-visible{outline:2px solid #FFB020;outline-offset:2px;border-radius:6px}
#details,#episodes,#related,#library{scroll-margin-top:84px}
.filter-details{grid-column:1/-1;background:#0D1726;border:1px solid #1E2D44;border-radius:12px;padding:4px 14px 14px}
.filter-details summary{cursor:pointer;font-weight:800;min-height:44px;display:flex;align-items:center;gap:8px;list-style:none}
.filter-details summary::-webkit-details-marker{display:none}
.filter-details summary:after{content:"▾";margin-inline-start:auto;color:var(--muted)}
.filter-details[open ] summary:after{content:"▴"}
.filter-hint{color:var(--muted);font-size:13px;margin:0 0 10px}
.pager .chip{min-width:44px;justify-content:center}
@media(max-width:720px){
 .nav{display:none}
 .header-inner{flex-wrap:nowrap;padding:10px 16px}
 .home-hero{padding:26px 20px}
 .hero-seal{display:none}
 .grid{gap:12px}
 .container{padding:0 14px 36px}
 .controls-label{min-width:0;flex-basis:100%}
 .series-page-actions .btn{flex:1 1 44%}
}
@media(prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important;scroll-behavior:auto!important}.card:hover,.swiper-card:hover{transform:none}}
`;

function layout(title, bodyHtml, extraScript, activeNav, user) {
  const nav = activeNav || "";
  const navLink = (href, label, key) =>
    '<a href="' + href + '"' + (nav === key ? ' class="active" aria-current="page"' : "") + ">" + label + "</a>";
  return (
    "<!DOCTYPE html>\n" +
    '<html lang="ar" dir="rtl">\n' +
    "<head>\n" +
    '<meta charset="utf-8">\n' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">\n' +
    '<meta name="theme-color" content="#0A111C">\n' +
    "<title>" + escapeHtml(cleanCatalogTitle(title)) + " | AniDoa</title>\n" +
    '<meta name="description" content="AniDoa — مشاهدة الدونغهوا (الأنمي الصيني) بترجمة عربية احترافية بالذكاء الاصطناعي.">\n' +
    '<link rel="icon" href="/favicon.svg" type="image/svg+xml">\n' +
    '<link rel="preconnect" href="https://fonts.googleapis.com">\n' +
    '<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>\n' +
    '<link href="https://fonts.googleapis.com/css2?family=Cairo:wght@400;600;700;800;900&display=swap" rel="stylesheet">\n' +
    "<style>" + BASE_CSS + "</style>\n" +
    POSTER_ERROR_SCRIPT +
    "</head>\n" +
    "<body>\n" +
    '<header class="site"><div class="header-inner">' +
    '<a class="brand" href="/">' + logoSVG(42) + '<span class="logo-text">Ani<em>Doa</em><small>دونغهوا بترجمة عربية ذكية</small></span></a>' +
    '<nav class="nav">' + navLink("/", "الرئيسية", "home") + navLink("/library/donghua", "مكتبة الدونغهوا", "donghua") + navLink("/library/anime", "مكتبة الأنمي", "anime") + "</nav>" +
    (user
      ? '<div class="account-bar"><a class="avatar-btn" href="/account" aria-label="حسابي"><span class="avatar-circle">' + escapeHtml(String(user.username || "?").slice(0, 1).toUpperCase()) + '</span><span class="who">' + escapeHtml(user.username) + "</span></a></div>"
      : '<div class="account-bar"><a class="btn small ghost" href="/login">تسجيل الدخول</a><a class="btn small" href="/register">حساب جديد</a></div>') +
    "</div></header>\n" +
    '<main class="container">' + bodyHtml + "</main>\n" +
    '<nav class="bottom-nav" aria-label="التنقل الرئيسي">' +
    '<a href="/"' + (nav === "home" ? ' class="active" aria-current="page"' : "") + '><span>⌂</span>الرئيسية</a>' +
    '<a href="/library/anime"' + (nav === "anime" ? ' class="active" aria-current="page"' : "") + '><span>▦</span>الأنمي</a>' +
    '<a href="/library/donghua"' + (nav === "donghua" ? ' class="active" aria-current="page"' : "") + '><span>▤</span>الدونغهوا</a>' +
    '<a href="' + (user ? "/account" : "/login") + '"><span>◉</span>حسابي</a></nav>' +
    "<footer>صُنع بحب لمحبي الدونغهوا — AniDoa &copy; " + new Date().getFullYear() + " — الترجمة تتم بالذكاء الاصطناعي وقد تحتوي على أخطاء بسيطة.</footer>\n" +
    (extraScript || "") +
    (user ? "<script>var lb=document.getElementById('logoutBtn');if(lb){lb.addEventListener('click',function(){fetch('/api/auth/logout',{method:'POST'}).then(function(){window.location.href='/';});});}</" + "script>" : "") +
    "\n</body>\n</html>"
  );
}

export function renderAuthPage(mode) {
  const isRegister = mode === "register";
  const body =
    '<section class="auth-wrap"><h1>' + (isRegister ? "إنشاء حساب جديد" : "تسجيل الدخول") + "</h1>" +
    '<p class="subtitle" style="text-align:center">' +
    (isRegister
      ? "حسابك يحفظ مكتبتك ومفضلتك و«مشاهدة لاحقاً» وآخر ما شاهدته."
      : "مرحباً بعودتك — مكتبتك ومفضلتك بانتظارك.") +
    "</p>" +
    '<div id="authAlert" class="alert"></div>' +
    '<form id="authForm">' +
    '<label for="authUsername">اسم المستخدم</label>' +
    '<input id="authUsername" name="username" autocomplete="username" required minlength="3" maxlength="24" placeholder="مثال: ziad">' +
    '<label for="authPassword">كلمة المرور</label>' +
    '<input id="authPassword" name="password" type="password" autocomplete="' + (isRegister ? "new-password" : "current-password") + '" required minlength="6" placeholder="6 أحرف على الأقل">' +
    '<button class="btn" id="authBtn" type="submit">' + (isRegister ? "إنشاء الحساب" : "دخول") + "</button>" +
    "</form>" +
    '<p class="auth-switch">' +
    (isRegister
      ? 'عندك حساب بالفعل؟ <a href="/login">تسجيل الدخول</a>'
      : 'ليس عندك حساب؟ <a href="/register">إنشاء حساب جديد</a>') +
    "</p></section>";
  const script =
    "<script>\n" +
    "document.getElementById('authForm').addEventListener('submit', async function (e) {\n" +
    "  e.preventDefault();\n" +
    "  var btn = document.getElementById('authBtn');\n" +
    "  var alert = document.getElementById('authAlert');\n" +
    "  btn.disabled = true; btn.textContent = 'جارٍ التنفيذ...';\n" +
    "  try {\n" +
    "    var res = await fetch('" + (isRegister ? "/api/auth/register" : "/api/auth/login") + "', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: document.getElementById('authUsername').value.trim(), password: document.getElementById('authPassword').value }) });\n" +
    "    var data = await res.json();\n" +
    "    if (!res.ok) throw new Error(data.error || 'تعذّر التنفيذ.');\n" +
    "    window.location.href = '/';\n" +
    "  } catch (err) {\n" +
    "    alert.className = 'alert show error'; alert.textContent = err.message || 'حدث خطأ.';\n" +
    "    btn.disabled = false; btn.textContent = '" + (isRegister ? "إنشاء الحساب" : "دخول") + "';\n" +
    "  }\n" +
    "});\n" +
    "</" + "script>";
  return layout(isRegister ? "حساب جديد" : "تسجيل الدخول", body, script, "", null);
}

/**
 * صفحة الحساب الشخصية (طلب المالك 2026-12-13): زي مواقع الأنمي —
 * صورة/أفاتار الحساب فوق، ومنها آخر مشاهدة والمفضلة ومشاهدة
 * لاحقاً ومكتبتي، مع إزالة من القوائم وتسجيل خروج.
 */
export function renderAccountPage(user, data, createdAt) {
  const library = Array.isArray(data && data.library) ? data.library : [];
  const favorites = Array.isArray(data && data.favorites) ? data.favorites : [];
  const watchLater = Array.isArray(data && data.watchLater) ? data.watchLater : [];
  const history = Array.isArray(data && data.history) ? data.history : [];
  const initial = escapeHtml(String(user.username || "?").slice(0, 1).toUpperCase());
  const card = (item, href, meta, removeList) => {
    const thumb = item.thumbnail
      ? '<img class=\"thumb\" src="' + escapeHtml(posterProxyUrl(item.thumbnail)) + '" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="anidoaPosterError(this)">'
      : '<div class="thumb" style="aspect-ratio:2/3;background:#1B2438;display:flex;align-items:center;justify-content:center;font-size:32px">🎬</div>';
    return (
      '<article class="card"><a href="' + href + '">' + thumb + "</a>" +
      '<div class="card-body"><div class="card-title"><a href="' + href + '"><bdi>' +
      escapeHtml(decodeEntities(item.title || "مسلسل")) + "</bdi></a></div>" +
      (meta ? '<div class="card-meta"><span>' + escapeHtml(meta) + "</span></div>" : "") +
      '<div class="card-actions"><a class="btn small" href="' + href + '">▶ فتح</a>' +
      (removeList
        ? '<button class="btn small danger" type="button" data-remove-list="' + removeList + '" data-provider="' + escapeHtml(item.providerId || "") + '" data-url="' + escapeHtml(item.url || "") + '">إزالة</button>'
        : "") +
      "</div></div></article>"
    );
  };
  const section = (title, items, emptyText) =>
    '<div class="section-head"><h2>' + title + '</h2><span class="count">' + items.length + " عمل</span></div>" +
    (items.length
      ? '<div class="grid">' + items.join("") + "</div>"
      : '<div class="empty">' + emptyText + "</div>");
  const body =
    '<section class="account-hero"><span class="avatar-circle">' + initial + "</span><div>" +
    "<h1>" + escapeHtml(user.username) + "</h1>" +
    '<p class="subtitle" style="margin:2px 0 0">' +
    (createdAt ? "عضو منذ " + escapeHtml(new Date(createdAt).toLocaleDateString("ar-EG")) : "حسابك في AniDoa") +
    "</p>" +
    '<div class="account-stats">' +
    '<div class="stat"><b>' + library.length + "</b><span>في مكتبتي</span></div>" +
    '<div class="stat"><b>' + favorites.length + "</b><span>المفضلة</span></div>" +
    '<div class="stat"><b>' + watchLater.length + "</b><span>مشاهدة لاحقاً</span></div>" +
    '<div class="stat"><b>' + history.length + "</b><span>شاهدتها</span></div>" +
    "</div></div>" +
    '<button class="btn ghost" id="logoutBtn" type="button" style="margin-inline-start:auto">تسجيل الخروج</button></section>' +
    section("آخر مشاهدة ▶", history.map((item) =>
      card(item, "/watch?playlist=" + encodeURIComponent(item.playlistId) + "&episode=" + encodeURIComponent(item.episodeId) + watchRecoveryQuery(item),
        typeof item.episodeNumber === "number" ? "وصلت للحلقة " + item.episodeNumber : "تابع من حيث توقفت", "")
    ), "لسه ما شاهدتش حاجة — افتح أي حلقة وهتلاقيها هنا.") +
    section("المفضلة ⭐", favorites.map((item) =>
      card(item, "/series?provider=" + encodeURIComponent(item.providerId) + "&url=" + encodeURIComponent(item.url), providerLabel(item.providerId), "favorites")
    ), "مفضلتك فاضية — من صفحة أي مسلسل دوس «أضف للمفضلة».") +
    section("مشاهدة لاحقاً 🕐", watchLater.map((item) =>
      card(item, "/series?provider=" + encodeURIComponent(item.providerId) + "&url=" + encodeURIComponent(item.url), providerLabel(item.providerId), "watchLater")
    ), "قائمتك فاضية — من صفحة أي مسلسل دوس «مشاهدة لاحقاً».") +
    section("مكتبتي 📚", library.map((item) =>
      card(item, item.providerId && item.sourceUrl
        ? "/series?provider=" + encodeURIComponent(item.providerId) + "&url=" + encodeURIComponent(item.sourceUrl)
        : "/series?playlist=" + encodeURIComponent(item.playlistId),
        [providerLabel(item.providerId), statusLabel(item.status), typeof item.year === "number" ? item.year : "", item.type || "", typeof item.episodeCount === "number" ? item.episodeCount + " حلقة" : ""].filter(Boolean).join(" · "), "")
    ), 'مكتبتك فاضية — ابحث في <a href="/library/donghua">مكتبة الدونغهوا</a> أو <a href="/library/anime">مكتبة الأنمي</a> وأضف ما يعجبك.');
  const script =
    "<script>\n" +
    "document.querySelectorAll('[data-remove-list]').forEach(function (btn) {\n" +
    "  btn.addEventListener('click', function () {\n" +
    "    btn.disabled = true; btn.textContent = 'جارٍ الإزالة...';\n" +
    "    fetch('/api/user/list', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ list: btn.getAttribute('data-remove-list'), action: 'remove', ref: { providerId: btn.getAttribute('data-provider'), url: btn.getAttribute('data-url'), title: '', thumbnail: '' } }) })\n" +
    "      .then(function (r) { if (!r.ok) throw new Error('failed'); window.location.reload(); })\n" +
    "      .catch(function () { btn.disabled = false; btn.textContent = 'إزالة'; });\n" +
    "  });\n" +
    "});\n" +
    "</" + "script>";
  return layout("حسابي", body, script, "account", user);
}

/**
 * استعلام استرجاع المشاهدة: كل رابط مشاهدة يحمل مصدر العمل ورابطه
 * دائماً — سجل الحلقات في KV قد يغيب (حد الكتابة اليومي منع حفظه،
 * 2026-12-17) فبدون المصدر كانت الضغطة التالية صفحة «غير مضاف»
 * رغم أن العمل موجود. الخادم يعيد بناءه من المصدر دون إضافة
 * لأي مكتبة.
 */
function watchRecoveryQuery(series) {
  return series && series.providerId && series.sourceUrl
    ? "&provider=" + encodeURIComponent(series.providerId) + "&url=" + encodeURIComponent(series.sourceUrl)
    : "";
}

export function renderErrorPage(title, message, user) {
  const body =
    '<h1>' + escapeHtml(title) + '</h1>' +
    '<div class="empty"><b>حدثت مشكلة</b>' + escapeHtml(message || "") + '<br><br><a class="btn" href="">إعادة المحاولة</a> <a class="btn ghost" href="/">العودة إلى الرئيسية</a></div>';
  // المستخدم يُمرَّر للهيدر دائماً — صفحة الخطأ كانت توري أزرار
  // تسجيل الدخول كأن الجلسة انتهت وهي ثابتة (2026-12-17).
  return layout(title, body, "", "", user || null);
}

function swiperSectionHtml(trackId, title, note, moreHref) {
  return (
    '<section class="swiper-section"><div class="swiper-head"><h2>' + escapeHtml(title) + '</h2>' +
    (moreHref ? '<a class="btn small ghost" href="' + moreHref + '">عرض المزيد</a>' : '') +
    '<div class="swiper-arrows"><button class="swiper-arrow" type="button" data-swiper="' + trackId + '" data-dir="-1" aria-label="السابق">›</button>' +
    '<button class="swiper-arrow" type="button" data-swiper="' + trackId + '" data-dir="1" aria-label="التالي">‹</button></div></div>' +
    '<p class="swiper-note">' + escapeHtml(note) + '</p>' +
    '<div class="swiper-track" id="' + trackId + '"><div class="swiper-empty">جارٍ التحميل...</div></div>' +
    "</section>"
  );
}

/**
 * جلب WIT الأصلي من متصفح الزائر (قرار المالك 2026-12-17):
 * لا مرآة إطلاقاً. طلب صغير واحد لصفحة witanime.site عند الحاجة
 * (رئيسية/مكتبة أنمي/صفحة عمل، بحد مرة كل 30 دقيقة للجلسة)،
 * تحليل روابط /anime/<slug> و/watch/<slug>/<n>، وإرسال خلاصة
 * لقاعدة الكتالوج عبر /api/wit/ingest (مقارنة قبل الكتابة).
 * إن منع CORS القراءة تظهر ملحوظة صادقة ولا يُستخدم بديل خفي.
 */
export function witClientIngestScript(seriesUrl) {
  const target = seriesUrl && /^https:\/\/witanime\.site\/anime\/[^/]+\/?$/.test(seriesUrl)
    ? seriesUrl : "https://witanime.site/";
  return "<script>\n" +
  "(function(){try{\n" +
  "var TARGET=" + safeJsonForHtml(target) + ";\n" +
  "var KEY='anidoa_wit_ingest_'+TARGET;\n" +
  "var last=0;try{last=Number(sessionStorage.getItem(KEY)||0);}catch(e){}\n" +
  "if(Date.now()-last<30*60*1000)return;\n" +
  "try{sessionStorage.setItem(KEY,String(Date.now()));}catch(e){}\n" +
  "var ctl=(typeof AbortController!=='undefined')?new AbortController():null;\n" +
  "var timer=ctl?setTimeout(function(){try{ctl.abort();}catch(e){}},12000):null;\n" +
  "fetch(TARGET,{credentials:'omit',referrerPolicy:'no-referrer',signal:ctl?ctl.signal:undefined}).then(function(r){if(timer)clearTimeout(timer);if(!r.ok)throw new Error('wit '+r.status);return r.text();}).then(function(html){\n" +
  "var doc=new DOMParser().parseFromString(html,'text/html');\n" +
  "var series={};var latest=[];var seenEp={};\n" +
  "doc.querySelectorAll('a[href]').forEach(function(a){var u;try{u=new URL(a.getAttribute('href'),TARGET);}catch(e){return;}if(u.hostname!=='witanime.site')return;\n" +
  "var sm=u.pathname.match(/^\\/anime\\/([^/]+)\\/?$/);var wm=u.pathname.match(/^\\/watch\\/([^/]+)\\/(\\d+)\\/?$/);\n" +
  "var text=(a.textContent||'').replace(/\\s+/g,' ').trim();\n" +
  "var img=a.querySelector('img');var thumb=img?(img.getAttribute('src')||img.getAttribute('data-src')||img.getAttribute('data-lazy-src')||((img.getAttribute('srcset')||'').split(',')[0]||'').trim().split(' ')[0]||''):'';if(!thumb){var bg=(a.getAttribute('style')||'')+((a.querySelector('[style]')||{}).getAttribute?a.querySelector('[style]').getAttribute('style'):'');var bm=bg.match(/url\\(['\"]?([^'\")]+)/);if(bm)thumb=bm[1];}\n" +
  "try{thumb=thumb?new URL(thumb,TARGET).toString():'';}catch(e){thumb='';}\n" +
  "if(sm){var slug=decodeURIComponent(sm[1]);var title=text.replace(/\\s*(TV|فيلم|مستمر|مكتمل)\\b.*$/,'').trim();\n" +
  "if(title.length>=2&&!/^(شاهد الآن|الحلقة)/.test(title)&&!series[slug])series[slug]={url:'https://witanime.site/anime/'+encodeURIComponent(slug)+'/',title:title.slice(0,200),thumbnail:thumb};\n" +
  "else if(series[slug]&&!series[slug].thumbnail&&thumb)series[slug].thumbnail=thumb;}\n" +
  "if(wm&&latest.length<60){var key=wm[1]+'/'+wm[2];if(!seenEp[key]){seenEp[key]=1;latest.push({url:'https://witanime.site/watch/'+wm[1]+'/'+wm[2],title:text.slice(0,200),seriesTitle:''});}}\n" +
  "});\n" +
  "var bodyText=(doc.body?doc.body.textContent:'').replace(/\\s+/g,' ');\n" +
  "var seriesList=Object.keys(series).map(function(k){return series[k];}).slice(0,200);\n" +
  "if(TARGET!=='https://witanime.site/'&&seriesList.length===0){var slug2=TARGET.split('/').filter(Boolean).pop();var h=doc.querySelector('h1');var count=(html.match(/\\/watch\\//g)||[]).length;\n" +
  "seriesList=[{url:TARGET,title:h?(h.textContent||'').trim().slice(0,200):slug2,thumbnail:'',episodeCount:count||null,latestEpisode:count||null,status:/مكتمل|منتهي/.test(bodyText)?'completed':(/مستمر|يعرض/.test(bodyText)?'airing':null)}];}\n" +
  "if(!seriesList.length&&!latest.length)throw new Error('empty');\n" +
  "return fetch('/api/wit/ingest',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({series:seriesList,latest:latest})}).then(function(r){return r.json();});\n" +
  "}).then(function(res){if(res&&res.changed){var note=document.getElementById('witClientNote');if(note)note.textContent='اتحدّثت قاعدة WIT من متصفحك من الموقع الأصلي.';\n" +
  "if(!sessionStorage.getItem('anidoa_wit_reloaded_'+TARGET)){try{sessionStorage.setItem('anidoa_wit_reloaded_'+TARGET,'1');}catch(e){}location.reload();}}}).catch(function(){\n" +
  "var note=document.getElementById('witClientNote');if(note)note.textContent='تعذر قراءة WIT الأصلي من متصفحك (قد يكون CORS أو حجب من WIT) — المعروض من قاعدة الكتالوج المحفوظة، ومفيش مرآة بديلة.';});\n" +
  "}catch(e){}})();\n</script>";
}


export function renderHome(seriesList, opts) {
  const options = opts || {};
  const user = options.user || null;
  const list = Array.isArray(seriesList) ? seriesList : [];
  // أقسام الحساب (طلب المالك 2026-12-13): آخر مشاهدة، المفضلة،
  // مشاهدة لاحقاً — بوستر وزر متابعة/فتح لكل عمل.
  const refCard = (item, href, meta) => {
    const thumb = item.thumbnail
      ? '<img class=\"thumb\" src="' + escapeHtml(posterProxyUrl(item.thumbnail)) + '" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="anidoaPosterError(this)">'
      : '<div class="thumb" style="aspect-ratio:16/9;background:#1B2438;display:flex;align-items:center;justify-content:center;font-size:32px">🎬</div>';
    return (
      '<article class="card"><a href="' + href + '">' + thumb + "</a>" +
      '<div class="card-body"><div class="card-title"><a href="' + href + '"><bdi>' +
      escapeHtml(decodeEntities(item.title || "مسلسل")) + "</bdi></a></div>" +
      (meta ? '<div class="card-meta"><span>' + escapeHtml(meta) + "</span></div>" : "") +
      '<div class="card-actions"><a class="btn small" href="' + href + '">▶ متابعة</a></div>' +
      "</div></article>"
    );
  };
  const history = Array.isArray(options.history) ? options.history : [];
  const favorites = Array.isArray(options.favorites) ? options.favorites : [];
  const watchLater = Array.isArray(options.watchLater) ? options.watchLater : [];
  const historyHtml = history.length
    ? '<div class="section-kicker">CONTINUE WATCHING</div><h2>آخر مشاهدة</h2><div class="grid">' +
      history.slice(0, 8).map((item) =>
        refCard(item, "/watch?playlist=" + encodeURIComponent(item.playlistId) + "&episode=" + encodeURIComponent(item.episodeId) + watchRecoveryQuery(item),
          typeof item.episodeNumber === "number" ? "وصلت للحلقة " + item.episodeNumber : "تابع من حيث توقفت")
      ).join("") + "</div>"
    : "";
  const refSection = (title, kicker, items) =>
    items.length
      ? '<div class="section-kicker">' + kicker + '</div><h2>' + title + '</h2><div class="grid">' +
        items.slice(0, 8).map((item) =>
          refCard(item, "/series?provider=" + encodeURIComponent(item.providerId) + "&url=" + encodeURIComponent(item.url), "")
        ).join("") + "</div>"
      : "";
  const favoritesHtml = refSection("المفضلة ⭐", "FAVORITES", favorites);
  const watchLaterHtml = refSection("مشاهدة لاحقاً 🕐", "WATCH LATER", watchLater);
  const cardsHtml = list
    .map((s, idx) => {
      const thumb = s.thumbnail
        ? '<img class="thumb" src="' + escapeHtml(posterProxyUrl(s.thumbnail)) + '" alt="" loading="' + (idx < 4 ? "eager" : "lazy") + '" referrerpolicy="no-referrer" onerror="anidoaPosterError(this)">'
        : '<div class="thumb" style="aspect-ratio:16/9;background:#1B2438;display:flex;align-items:center;justify-content:center;font-size:32px">🎬</div>';
      return (
        '<article class="card" data-title="' + escapeHtml(decodeEntities(s.title || "").toLowerCase()) + '" data-playlist="' + escapeHtml(s.playlistId) + '">' +
        '<a href="' + (s.providerId && s.sourceUrl ? "/series?provider=" + encodeURIComponent(s.providerId) + "&url=" + encodeURIComponent(s.sourceUrl) : "/series?playlist=" + encodeURIComponent(s.playlistId)) + '">' + thumb + "</a>" +
        '<div class="card-body">' +
        '<div class="card-title"><a href="' + (s.providerId && s.sourceUrl ? "/series?provider=" + encodeURIComponent(s.providerId) + "&url=" + encodeURIComponent(s.sourceUrl) : "/series?playlist=" + encodeURIComponent(s.playlistId)) + '">' + escapeHtml(decodeEntities(s.title || "مسلسل بدون عنوان")) + "</a></div>" +
        '<div class="card-meta"><span>📺 ' + (s.episodeCount || 0) + " حلقة</span>" +
        (s.truncated ? '<span class="badge">أول 2000 حلقة</span>' : "") +
        '<span class="continue-badge" data-continue-for="' + escapeHtml(s.playlistId) + '"></span></div>' +
        '<div class="card-actions">' +
        '<a class="btn small" href="/watch?playlist=' + encodeURIComponent(s.playlistId) + watchRecoveryQuery(s) + '">مشاهدة</a>' +
        '<button class="btn small ghost" onclick="resumeSeries(\'' + escapeHtml(s.playlistId) + '\')">استئناف المشاهدة</button>' +
        '<button class="btn small danger" type="button" data-remove-playlist="' + escapeHtml(s.playlistId) + '" data-remove-title="' + escapeHtml(s.title || "هذا المسلسل") + '">حذف</button>' +
        "</div></div></article>"
      );
    })
    .join("");

  const body =
    '<section class="home-hero"><div class="hero-copy"><span class="hero-kicker">THE CULTIVATION REALM</span>' +
    '<h1 class="hero-title">ارتقِ إلى <span>قمة العوالم</span></h1>' +
    '<p class="subtitle hero-subtitle">اكتشف عوالم الدونغهوا، معارك الطوائف، وأسرار القوة الخفية — مع ترجمة عربية ذكية قابلة للتخصيص.</p>' +
    '<div class="hero-metrics"><div><strong>3D</strong><span>عوالم غامرة</span></div><div><strong>AR</strong><span>ترجمة عربية</span></div><div><strong>∞</strong><span>رحلات لا تنتهي</span></div></div>' +
    '<div class="hero-cta"><a class="btn" href="#library">تصفّح مكتبتك</a><a class="btn secondary" href="/library/donghua">مكتبة الدونغهوا</a><a class="btn secondary" href="/library/anime">مكتبة الأنمي</a></div></div>' +
    '<div class="hero-seal" aria-hidden="true"><span>道</span><small>THE WAY</small></div></section>' +
    '<p class="subtitle" id="witClientNote"></p><div class="sync-bar"><button class="btn small" id="refreshLatestBtn" type="button">تحديث الآن</button><span class="sync-status" id="syncStatus">جارٍ تحميل أحدث الحلقات...</span></div>' +
    '<div id="latest-swipers">' +
    swiperSectionHtml("swiperAnime", "أحدث حلقات الأنمي", "من WIT فقط — اضغط أي حلقة لفتح صفحة مسلسلها.", "/library/anime") +
    swiperSectionHtml("swiperDonghua", "أحدث حلقات الدونغهوا", "من AnimXin — اضغط أي حلقة لفتح صفحة مسلسلها.", "/library/donghua") +
    swiperSectionHtml("swiperPopular", "الرائج هذا الموسم", "قائمة الرواج في AnimXin — ترتيب المصدر نفسه، لا ترتيب مخترع.", "/library/donghua") +
    swiperSectionHtml("swiperTopRated", "أعلى تقييم", "تقييمات AnimXin نفسها (من 10) — مرتبة من الأعلى للأقل.", "/library/donghua?order=episodes") +
    "</div>" +
    '<section class="genre-tiles"><h2>الأنواع الشائعة</h2><div class="genre-grid">' +
    [["أكشن","Action"],["مغامرة","Adventure"],["كوميديا","Comedy"],["رومانسي","Romance"],["خيال","Fantasy"],["فنون قتالية","Martial Arts"],["شونين","Shounen"],["دراما","Drama"]].map(([ar,en])=>'<a class="genre-tile" href="/library/anime?genre='+encodeURIComponent(en)+'">'+ar+'</a>').join("") +
    "</div></section>" +
    '<div class="section-kicker">YOUR LIBRARY</div><h1 id="library">مكتبة العوالم</h1>' +
    '<p class="subtitle">' + (user ? "مسلسلاتك المحفوظة في حسابك — تابع المشاهدة من حيث توقفت." : "مسلسلاتك المحفوظة — سجّل دخولك لحفظ مكتبتك ومفضلتك في حسابك.") + "</p>" +
    '<div id="resumeBar" class="resume-bar"></div>' +
    (list.length === 0
      ? '<div class="empty"><b>لا توجد مسلسلات بعد</b>ابحث في <a href="/library/donghua">مكتبة الدونغهوا</a> أو <a href="/library/anime">مكتبة الأنمي</a> وأضف ما يعجبك بزر «إضافة إلى المكتبة».</div>'
      : '<div class="grid" id="seriesGrid">' + cardsHtml + "</div>") +
    "";

  const script =
    "<script>\n" +
    "var SERIES_INDEX = " + safeJsonForHtml(list) + ";\n" +
    "function catalogEscape(value) {\n  return String(value || \"\").replace(/&/g, \"&amp;\").replace(/</g, \"&lt;\").replace(/>/g, \"&gt;\").replace(/\"/g, \"&quot;\").replace(/'/g, \"&#39;\");\n}\n" +
    POSTER_URL_CLIENT_SCRIPT +
    "function swiperCardHtml(card,idx){\n" +
    "  var thumb=card.thumbnail?'<img class=\"poster\" src=\"'+catalogEscape(posterUrl(card.thumbnail))+'\" alt=\"\" loading=\"'+(idx<12?'eager':'lazy')+'\" referrerpolicy=\"no-referrer\" onerror=\"anidoaPosterError(this)\">':'<div class=\"poster-fallback\">🎬</div>';\n" +
    "  var badges='';\n" +
    "  if(card.rank)badges+='<span class=\"rank-badge\">#'+card.rank+'</span>';\n" +
    "  if(card.episodeLabel)badges+='<span class=\"episode-badge\">'+catalogEscape(card.episodeLabel)+'</span>';\n" +
    "  var meta=[];\n" +
    "  if(card.episodeLabel)meta.push(card.episodeLabel);\n" +
    "  if(card.source)meta.push(card.source);\n" +
    "  var metaHtml=meta.length?'<div class=\"swiper-card-meta\">'+catalogEscape(meta.join(' · '))+'</div>':'';\n" +
    "  var scoreHtml=card.rating?'<div class=\"swiper-card-meta\"><span class=\"badge score-badge\">'+catalogEscape(card.rating)+'/10</span></div>':'';\n" +
    "  return '<a class=\"swiper-card\" href=\"'+catalogEscape(card.href)+'\">'+badges+thumb+'<div class=\"swiper-card-body\"><div class=\"swiper-card-title\">'+catalogEscape(card.title)+'</div>'+metaHtml+scoreHtml+'</div></a>';\n" +
    "}\n" +
    "function renderSwiper(trackId,cards,emptyText){\n" +
    "  var track=document.getElementById(trackId);\n" +
    "  if(!track)return;\n" +
    "  if(!cards||!cards.length){track.innerHTML='<div class=\"swiper-empty\">'+catalogEscape(emptyText)+'</div>';if(typeof swiperArrowsState==='function')swiperArrowsState(trackId);return;}\n" +
    "  track.innerHTML=cards.map(function(c,i){return swiperCardHtml(c,i);}).join('');\n" +"  if(typeof swiperArrowsState==='function')swiperArrowsState(trackId);\n" +"  if(typeof anidoaPosterWatchdog==='function'){setTimeout(anidoaPosterWatchdog,300);setTimeout(anidoaPosterWatchdog,5000);}\n" +
    "}\n" +
    "function swiperNav(trackId,dir){\n" +
    "  var track=document.getElementById(trackId);\n" +
    "  if(!track)return;\n" +
    "  var cards=track.querySelectorAll('.swiper-card');\n" +
    "  if(!cards.length)return;\n" +
    "  var trackRect=track.getBoundingClientRect();\n" +
    "  var firstVisible=0;\n" +
    "  for(var i=0;i<cards.length;i++){var r=cards[i].getBoundingClientRect();if(r.left>=trackRect.left-4){firstVisible=i;break;}}\n" +
    "  var perPage=Math.max(1,Math.floor(track.clientWidth/168));\n" +
    "  var target=Math.min(cards.length-1,Math.max(0,firstVisible+dir*perPage));\n" +
    "  cards[target].scrollIntoView({behavior:'smooth',inline:'start',block:'nearest'});\n" +
    "}\n" +
    "function swiperArrowsState(trackId){var track=document.getElementById(trackId);if(!track)return;var max=track.scrollWidth-track.clientWidth;var atStart=Math.abs(track.scrollLeft)<=4;var atEnd=max<=4||Math.abs(track.scrollLeft)>=max-4;document.querySelectorAll('.swiper-arrow').forEach(function(b){if(b.getAttribute('data-swiper')!==trackId)return;var d=parseInt(b.getAttribute('data-dir'),10)||1;b.disabled=(d<0?atStart:atEnd);});}\n" +
    "document.querySelectorAll('.swiper-arrow').forEach(function(btn){btn.addEventListener('click',function(){swiperNav(btn.getAttribute('data-swiper'),parseInt(btn.getAttribute('data-dir'),10)||1);});});\n" +
    "['swiperAnime','swiperDonghua','swiperPopular','swiperTopRated'].forEach(function(id){var t=document.getElementById(id);if(t){t.addEventListener('scroll',function(){swiperArrowsState(id);},{passive:true});swiperArrowsState(id);}});\n" +
    "function fetchLatest(attempt){fetch(\"/api/catalog/latest\").then(function (r) { if(!r.ok)throw new Error('latest '+r.status); return r.json(); }).then(function (data) {\n  var syncEl = document.getElementById('syncStatus');\n  if (syncEl) {\n    if (data.sync && data.sync.ranAt) {\n      var syncDate = new Date(data.sync.ranAt);\n      var failed = (data.sync.catalog || []).filter(function (c) { return c.error; }).length;\n      syncEl.textContent = 'آخر تحديث: ' + syncDate.toLocaleString('ar-EG') + (failed ? ' — بعض المصادر غير متاحة حالياً' : ' — كل المصادر بخير');\n    } else { syncEl.textContent = 'لم يحدث تحديث مجدول بعد — جرّب زر «تحديث الآن».'; }\n  }\n  var anime = [];\n  var donghua = [];\n  (data.providers || []).forEach(function (provider) {\n    (provider.episodes || []).forEach(function (episode) {\n      var card = { title: episode.title, thumbnail: episode.thumbnail || (episode.seriesUrl ? '/poster-series?provider=' + encodeURIComponent(provider.providerId) + '&url=' + encodeURIComponent(episode.seriesUrl) : ''), href: '/series?provider=' + encodeURIComponent(provider.providerId) + (episode.seriesUrl ? '&url=' + encodeURIComponent(episode.seriesUrl) + '&episodeUrl=' + encodeURIComponent(episode.url) : '&episodeUrl=' + encodeURIComponent(episode.url)), episodeLabel: (typeof episode.episodeNumber === 'number' ? 'الحلقة ' + episode.episodeNumber : ''), source: provider.providerName };\n      if (provider.providerId === 'animxin') donghua.push(card);\n      else if (provider.providerId === 'witanime') anime.push(card);\n    });\n  });\n  renderSwiper('swiperAnime', anime.slice(0, 30), 'لا توجد حلقات أنمي بعد — جرّب زر «تحديث الآن».');\n  renderSwiper('swiperDonghua', donghua.slice(0, 30), 'لا توجد حلقات دونغهوا بعد — جرّب زر «تحديث الآن».');\n  if (!anime.length && !donghua.length) {\n    var autoTried = null;\n    try { autoTried = sessionStorage.getItem('anidoa_auto_refresh'); } catch (e) {}\n    if (!autoTried && !(data.sync && data.sync.ranAt)) {\n      try { sessionStorage.setItem('anidoa_auto_refresh', '1'); } catch (e) {}\n      fetch('/api/catalog/refresh-latest', { method: 'POST' }).then(function () { window.location.reload(); }).catch(function () {});\n      return;\n    }\n  }\n}).catch(function () {\n  if(attempt<1){setTimeout(function(){fetchLatest(attempt+1);},1000);return;}\n  renderSwiper('swiperAnime', [], 'تعذّر تحميل أحدث الحلقات — جرّب زر «تحديث الآن».');\n  renderSwiper('swiperDonghua', [], 'تعذّر تحميل أحدث الحلقات — جرّب زر «تحديث الآن».');\n});}\nfetchLatest(0);\n" +
    "fetch('/api/catalog/popular?provider=animxin').then(function (r) { return r.json(); }).then(function (data) {\n  var entries = (data && data.entries) || [];\n  var popular = entries.map(function (e, i) {\n    return { title: e.title, thumbnail: e.thumbnail || '', href: '/series?provider=animxin&url=' + encodeURIComponent(e.url), rank: e.rank || i + 1, source: 'AnimXin' };\n  });\n  renderSwiper('swiperPopular', popular, 'قائمة الرواج غير متاحة حالياً.');\n  var topRated = entries.filter(function (e) { return typeof e.rating === 'number'; }).sort(function (a, b) { return b.rating - a.rating; }).map(function (e) {\n    return { title: e.title, thumbnail: e.thumbnail || '', href: '/series?provider=animxin&url=' + encodeURIComponent(e.url), rating: e.rating, source: 'AnimXin' };\n  });\n  renderSwiper('swiperTopRated', topRated, 'لا توجد تقييمات متاحة حالياً.');\n}).catch(function () {\n  renderSwiper('swiperPopular', [], 'قائمة الرواج غير متاحة حالياً.');\n  renderSwiper('swiperTopRated', [], 'لا توجد تقييمات متاحة حالياً.');\n});\n" +
    "document.getElementById('refreshLatestBtn').addEventListener('click', async function () {\n  var btn = this; btn.disabled = true; btn.textContent = 'جارٍ التحديث...';\n  var syncEl = document.getElementById('syncStatus');\n  try {\n    var res = await fetch('/api/catalog/refresh-latest', { method: 'POST' });\n    var data = await res.json();\n    if (!res.ok) throw new Error((data && data.error) || 'فشل التحديث.');\n    window.location.reload();\n  } catch (err) {\n    if (syncEl) syncEl.textContent = 'فشل التحديث — جرّب لاحقاً.';\n    btn.disabled = false; btn.textContent = 'تحديث الآن';\n  }\n});\n" +
    "function showAlert(id, msg, kind) {\n  var el = document.getElementById(id);\n  el.textContent = msg;\n  el.className = 'alert show ' + (kind || 'info');\n}\n" +
    "function resumeSeries(playlistId) {\n  try {\n    var last = localStorage.getItem('anidoa_last_' + playlistId);\n    if (last) { window.location.href = '/watch?playlist=' + encodeURIComponent(playlistId) + '&episode=' + encodeURIComponent(last); return; }\n  } catch (e) {}\n  window.location.href = '/watch?playlist=' + encodeURIComponent(playlistId);\n}\n" +
    "function refreshContinueBadges() {\n  try {\n    var badges = document.querySelectorAll('[data-continue-for]');\n    badges.forEach(function (b) {\n      var pid = b.getAttribute('data-continue-for');\n      var last = localStorage.getItem('anidoa_last_' + pid);\n      if (last) { b.innerHTML = '<span class=\\'badge green\\'>متابعة المشاهدة</span>'; }\n    });\n    var progressRaw = localStorage.getItem('anidoa_progress');\n    if (progressRaw) {\n      var progress = JSON.parse(progressRaw);\n      var keys = Object.keys(progress || {});\n      if (keys.length > 0) {\n        keys.sort(function (a, b) { return (progress[b].at || 0) - (progress[a].at || 0); });\n        var latest = progress[keys[0]];\n        var bar = document.getElementById('resumeBar');\n        if (latest && latest.playlistId && latest.videoId) {\n          bar.innerHTML = '<span>متابعة من الحلقة: ' + escapeText(latest.title || '') + '</span>' +\n            '<a class=\\'btn small secondary\\' href=\\'/watch?playlist=' + encodeURIComponent(latest.playlistId) + '&episode=' + encodeURIComponent(latest.videoId) + '\\'>متابعة المشاهدة</a>';\n          bar.classList.add('show');\n        }\n      }\n    }\n  } catch (e) {}\n}\n" +
    "function escapeText(s) {\n  return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');\n}\n" +
    "var seriesGrid = document.getElementById('seriesGrid');\n" +
    "if (seriesGrid) { seriesGrid.addEventListener('click', function (e) {\n" +
    "  var btn = e.target.closest('[data-remove-playlist]');\n" +
    "  if (!btn) return;\n" +
    "  var pid = btn.getAttribute('data-remove-playlist');\n" +
    // تأكيد داخل الصفحة بنقرتين بدل window.confirm: نوافذ التأكيد
    // الأصلية تُكتم صامتة في بعض متصفحات أندرويد فيفشل الحذف بلا أي
    // رد فعل (تدقيق 2026-12-08: 3 محاولات ولا شيء يحدث) — النقرة
    // الأولى تحوّل الزر إلى "تأكيد الحذف؟" 30 ثانية، والثانية تحذف.
    // النافذة 5 ثوانٍ كانت قصيرة مع النقرات البطيئة فكان التأكيد
    // يرتد قبل النقرة الثانية؛ والنقر في أي مكان آخر يلغي التأكيد.
    "  if (btn.getAttribute('data-confirming') !== '1') {\n" +
    "    btn.setAttribute('data-confirming', '1'); btn.textContent = 'تأكيد الحذف؟';\n" +
    "    setTimeout(function () { if (btn.isConnected) { btn.removeAttribute('data-confirming'); btn.textContent = 'حذف'; } }, 30000);\n" +
    "    setTimeout(function(){var clear=function(ev){if(!btn.contains(ev.target)){btn.removeAttribute('data-confirming');btn.textContent='حذف';document.removeEventListener('click',clear,true);}};document.addEventListener('click',clear,true);},0);\n" +
    "    return;\n" +
    "  }\n" +
    "  btn.disabled = true; btn.textContent = 'جارٍ الحذف...';\n" +
    "  fetch('/api/series?playlistId=' + encodeURIComponent(pid), { method: 'DELETE' }).then(function (r) { return r.json().then(function (d) { return { ok: r.ok, data: d }; }); }).then(function (res) {\n" +
    "    if (!res.ok) throw new Error(res.data.error || 'تعذّر الحذف.');\n" +
    "    var card = btn.closest('.card');\n" +
    "    if (card) card.remove();\n" +
    "    SERIES_INDEX = SERIES_INDEX.filter(function (s) { return s.playlistId !== pid; });\n" +
    "    if (!document.querySelectorAll('#seriesGrid .card').length) { window.location.reload(); }\n" +
    "  }).catch(function (err) { btn.disabled = false; btn.removeAttribute('data-confirming'); btn.textContent = 'فشل الحذف — حاول مجدداً'; });\n" +
    "}); }\n" +
    "refreshContinueBadges();\n" +
    "</script>" + witClientIngestScript("");

  return layout("الرئيسية", body, script, "home", user);
}

function seriesHeroHtml(series, episode, episodes, currentIndex) {
  const thumb = series.thumbnail
    ? '<img class="series-poster" src="' + escapeHtml(posterProxyUrl(series.thumbnail)) + '" alt="" loading="eager" referrerpolicy="no-referrer" onerror="anidoaPosterError(this)">'
    : '<div class="series-poster-fallback">🎬</div>';
  const sourceLabel =
    series.sourceType === "provider"
      ? providerLabel(series.providerId)
      : "يوتيوب";
  return (
    '<section class="series-hero">' +
    thumb +
    "<div>" +
    "<h1><bdi>" + escapeHtml(cleanCatalogTitle(decodeEntities(series.title || "مسلسل"))) + "</bdi></h1>" +
    '<div class="series-meta"><span class="badge green">📺 ' + episodes.length + " حلقة</span>" +
    '<span class="badge">' + escapeHtml(sourceLabel) + "</span>" +
    (series.truncated ? '<span class="badge">أول 2000 حلقة</span>' : "") +
    '<span class="badge green" id="seriesMetaExtra" style="display:none"></span></div>' +
    '<p class="series-synopsis" id="seriesSynopsis"></p>' +
    '<p class="watch-sub">الحلقة ' + (typeof episode.episodeNumber === "number" ? episode.episodeNumber : currentIndex + 1) + " من " + episodes.length + " — " + escapeHtml(episode.title || "") + "</p>" +
    "</div></section>"
  );
}

function relationsSectionsHtml() {
  return (
    '<div class="series-sections" id="related"><span id="seriesSections"></span>' +
    '<section class="rel-section" id="relPrevSection" style="display:none"><h2>الموسم السابق</h2><div class="rel-grid" id="relPrev"></div></section>' +
    '<section class="rel-section" id="relNextSection" style="display:none"><h2>الموسم القادم</h2><div class="rel-grid" id="relNext"></div></section>' +
    '<section class="rel-section" id="relMoviesSection" style="display:none"><h2>أفلام مرتبطة</h2><div class="rel-grid" id="relMovies"></div></section>' +
    '<section class="rel-section" id="relRecsSection" style="display:none"><h2>اقتراحات مشابهة</h2><div class="rel-grid" id="relRecs"></div></section>' +
    '<section class="rel-section" id="relRelatedSection" style="display:none"><h2>أعمال مرتبطة</h2><div class="rel-grid" id="relRelated"></div></section>' +
    "</div>"
  );
}

/**
 * نطاقات ترقيم الحلقات: كل 100 حلقة نطاق (1–100، 101–200، ...).
 * تُستخدم في صفحة المسلسل وصفحة المشاهدة معاً حتى لا تُعرض مئات
 * الأزرار دفعة واحدة في المسلسلات الطويلة (Batch 2).
 */
export const EPISODE_PAGE_SIZE = 100;

export function episodePageRanges(total) {
  const count = Math.max(0, Math.floor(Number(total) || 0));
  const ranges = [];
  for (let start = 1; start <= count; start += EPISODE_PAGE_SIZE) {
    ranges.push({ page: ranges.length + 1, start, end: Math.min(start + EPISODE_PAGE_SIZE - 1, count) });
  }
  return ranges;
}

export function episodeRangeLabel(range) {
  return range.start + "–" + range.end;
}

function relationsLoaderScript() {
  return (
    POSTER_URL_CLIENT_SCRIPT +
    "function escapeText(s){return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/\"/g,'&quot;');}\n" +
    "function escapeAttr(s){return escapeText(s).replace(/'/g,'&#39;');}\n" +
    "function relCard(entry){\n" +
    "  var initial=String(entry.title||'?').trim().charAt(0)||'?';\n" +
    "  var img=entry.coverImage?'<img class=\"thumb\" src=\"'+escapeAttr(posterUrl(entry.coverImage))+'\" alt=\"\" loading=\"lazy\" referrerpolicy=\"no-referrer\" onerror=\"anidoaPosterError(this)\">':'<div style=\"aspect-ratio:16/10;background:linear-gradient(135deg,#151C2C,#0F172A);display:flex;align-items:center;justify-content:center;font-size:32px;font-weight:900;color:#10B981\">'+escapeText(initial)+'</div>';\n" +
    "  var meta=[]; if(entry.format)meta.push(entry.format); if(entry.episodes)meta.push(entry.episodes+' حلقة');\n" +
    "  var title=entry.title||'';\n" +
    "  var lib=(typeof PROVIDER_ID!=='undefined'&&PROVIDER_ID==='animxin')?'/library/donghua':'/library/anime';" +
    "  return '<a class=\"rel-card\" href=\"'+(entry.href?escapeAttr(entry.href):lib+'?q='+encodeURIComponent(title))+'\">'+img+'<div class=\"rel-card-body\"><div class=\"rel-card-title\">'+escapeText(title)+'</div><div class=\"rel-card-meta\">'+escapeText(meta.join(' · '))+'</div></div></a>';\n" +
    "}\n" +
    "function renderRelSection(sectionId,gridId,entries){\n" +
    "  if(!entries||!entries.length)return;\n" +
    "  var section=document.getElementById(sectionId); var grid=document.getElementById(gridId);\n" +
    "  if(!section||!grid)return;\n" +
    "  grid.innerHTML=entries.map(relCard).join('');\n" +
    "  section.style.display='';\n" +
    "}\n" +
    "function loadRelationsFallback(){\n" +
    "  if(typeof PROVIDER_ID==='undefined'||!PROVIDER_ID)return;\n" +
    "  fetch('/api/catalog/browse?provider='+encodeURIComponent(PROVIDER_ID)).then(function(r){return r.json();}).then(function(data){\n" +
    "    var entries=(data&&data.series)||[];\n" +
    "    var norm=function(s){return String(s||'').toLowerCase().replace(/[^a-z0-9\\u0600-\\u06ff]+/g,' ').replace(/\\s+/g,' ').trim();};\n" +
    "    var self=norm(typeof SERIES_TITLE!=='undefined'?SERIES_TITLE:'');\n" +
    "    var picks=entries.filter(function(e){\n" +
    "      if(!e||!e.title)return false;\n" +
    "      var t=norm(e.title);\n" +
    "      if(self&&(t===self||t.indexOf(self)===0||self.indexOf(t)===0))return false;\n" +
    "      return true;\n" +
    "    }).slice(0,8).map(function(e){return {title:e.title,coverImage:e.thumbnail||null,episodes:(typeof e.episodeCount==='number'?e.episodeCount:null),format:null};});\n" +
    "    if(picks.length)renderRelSection('relRecsSection','relRecs',picks);\n" +
    "  }).catch(function(){});\n" +
    "}\n" +
    "function loadRelations(){\n" +
    "  fetch((typeof RELATIONS_URL !== 'undefined' && RELATIONS_URL) || ('/api/relations?playlist='+encodeURIComponent(PLAYLIST_ID))).then(function(r){return r.json();}).then(function(data){\n" +
    "    var recsShown=false;\n" +
    "    if(data&&data.matched){\n" +
    "    if(data.synopsis){var syn=document.getElementById('seriesSynopsis'); if(syn)syn.textContent=data.synopsis;}\n" +
    "    var meta=document.getElementById('seriesMetaExtra');\n" +
    "    if(meta){\n" +
    "      var parts=[];\n" +
    "      if(data.format)parts.push(data.format==='MOVIE'?'فيلم':data.format);\n" +
    "      if(data.status)parts.push(/FINISHED|finished|Finished Airing/i.test(data.status)?'مكتمل':/RELEASING|current|Currently Airing/i.test(data.status)?'يعرض حالياً':data.status);\n" +
    "      if(data.score)parts.push('التقييم '+data.score+'/10');\n" +
    "      if(parts.length&&!meta.textContent.trim()){meta.textContent=parts.join(' · '); meta.style.display='';}\n" +
    "    }\n" +
    "    renderRelSection('relPrevSection','relPrev',data.previousSeason);\n" +
    "    renderRelSection('relNextSection','relNext',data.nextSeason);\n" +
    "    renderRelSection('relMoviesSection','relMovies',data.movies);\n" +
    "    if(data.recommendations&&data.recommendations.length){renderRelSection('relRecsSection','relRecs',data.recommendations);recsShown=true;}\n" +
    "    renderRelSection('relRelatedSection','relRelated',data.related);\n" +
    "    }\n" +
    "    if(!recsShown)loadRelationsFallback();\n" +
    "  }).catch(function(){loadRelationsFallback();});\n" +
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

function episodeGridHtml(series, episodes, currentIndex, extraQuery, options) {
  const opts = options || {};
  const ranges = episodePageRanges(episodes.length);
  // أكثر من 100 حلقة: نطاقات 1–100، 101–200، ... — يُعرض نطاق واحد
  // فقط مع أزرار تنقّل بين النطاقات (Batch 2). بلا rangeHref (أو
  // 100 حلقة فأقل) يُعرض كل شيء كما كان.
  const hasRanges = ranges.length > 1 && typeof opts.rangeHref === "function";
  let pageEpisodes = episodes;
  let selectedRange = 1;
  let rangeTabsHtml = "";
  let rangeNote = "";
  if (hasRanges) {
    selectedRange = Math.max(1, Math.min(Number.isInteger(opts.selectedRange) ? opts.selectedRange : 1, ranges.length));
    const range = ranges[selectedRange - 1];
    pageEpisodes = episodes.slice(range.start - 1, range.end);
    rangeNote = " — الحلقات " + episodeRangeLabel(range);
    rangeTabsHtml =
      '<div class="range-tabs" role="tablist" aria-label="نطاق الحلقات">' +
      ranges
        .map(
          (r) =>
            '<a class="range-tab' + (r.page === selectedRange ? " active" : "") + '" href="' + escapeHtml(opts.rangeHref(r.page)) + '"' + (r.page === selectedRange ? ' aria-current="true"' : "") + ">" + episodeRangeLabel(r) + "</a>"
        )
        .join("") +
      "</div>";
  }
  const rangeStart = hasRanges ? ranges[selectedRange - 1].start - 1 : 0;
  // تجميع حسب الموسم عند دمج المواسم: أرقام الحلقات تتكرر
  // بين المواسم، فكل موسم قسم بعنوانه بدل شبكة واحدة متداخلة.
  const distinctSeasons = [...new Set(pageEpisodes.map((ep) => (typeof ep.season === "number" ? ep.season : 0)))];
  const grouped = distinctSeasons.length > 1;
  const gridFor = (list, startIndex) =>
    '<div class="ep-grid">' +
    list
      .map((ep, j) => {
        const i = startIndex + j;
        const label = typeof ep.episodeNumber === "number" ? ep.episodeNumber : i + 1;
        const seasonText = typeof ep.season === "number" ? "الموسم " + ep.season + " — " : "";
        if (ep.unavailable) {
          // حلقة رابطها معطّل في المصدر نفسه: زر معطّل لا رابط، حتى
          // تبقى الشبكة كاملة الترقيم دون صفحة خطأ عند الضغط.
          return (
            '<span class="ep-num-btn unavailable" title="' + escapeHtml((ep.title || (seasonText + "الحلقة " + label)) + " — غير متاحة في المصدر") + '" aria-disabled="true">' + label + "</span>"
          );
        }
        const href =
          "/watch?playlist=" + encodeURIComponent(series.playlistId) + "&episode=" + encodeURIComponent(ep.videoId) + (extraQuery || "");
        return (
          '<a class="ep-num-btn' + (i === currentIndex ? " current" : "") + '" data-video="' + escapeHtml(ep.videoId) + '" title="' + escapeHtml(ep.title || (seasonText + "الحلقة " + label)) + '" href="' + href + '">' + label + "</a>"
        );
      })
      .join("") +
    "</div>";
  let gridsHtml = "";
  if (grouped) {
    let cursor = rangeStart;
    const groups = new Map();
    for (const ep of pageEpisodes) {
      const key = typeof ep.season === "number" ? ep.season : 0;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(ep);
    }
    for (const [season, list] of groups) {
      gridsHtml += '<h3 class="season-group-head">' + escapeHtml(season ? "الموسم " + season : "حلقات") + "</h3>" + gridFor(list, cursor);
      cursor += list.length;
    }
  } else {
    gridsHtml = gridFor(pageEpisodes, rangeStart);
  }
  return (
    '<section class="episodes"><h2>كل الحلقات (' + episodes.length + ")" + rangeNote + "</h2>" +
    rangeTabsHtml +
    gridsHtml + "</section>"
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

/**
 * صفحة مكتبة (دونغهوا أو أنمي): شبكة بطاقات حقيقية من قوائم المصادر،
 * مع بحث فوري داخل الصفحة. كل بطاقة تفتح صفحة المسلسل الحقيقية.
 */
export function renderLibraryPage(kind, browseResults, opts) {
  const isDonghua = kind === "donghua";
  const title = isDonghua ? "مكتبة الدونغهوا" : "مكتبة الأنمي";
  const subtitle = isDonghua
    ? "كل الدونغهوا من AnimXin — تصفّح القائمة، افتح أي مسلسل لعرض حلقاته، وأضفه إلى مكتبتك لمشاهدته داخل AniDoa."
    : "كل الأنمي من WIT فقط — تصفّح القائمة، افتح أي مسلسل لعرض حلقاته، وأضفه إلى مكتبتك لمشاهدته داخل AniDoa.";
  const results = Array.isArray(browseResults) ? browseResults : [];
  const options = opts || {};
  const pageItems = Array.isArray(options.pageItems) ? options.pageItems : null;
  const page = Number.isInteger(options.page) && options.page > 0 ? options.page : 1;
  const totalPages = Number.isInteger(options.totalPages) && options.totalPages > 0 ? options.totalPages : 1;
  const totalCount = Number.isInteger(options.totalCount) ? options.totalCount : null;
  const basePath = typeof options.basePath === "string" && options.basePath ? options.basePath : (isDonghua ? "/library/donghua" : "/library/anime");
  const cards = [];
  const errors = [];
  if (pageItems) {
    for (const item of pageItems) cards.push({ ...item });
  } else {
    for (const result of results) {
      const items = Array.isArray(result.series) ? result.series : [];
      // لا تُطبع تفاصيل الخطأ الخام للزوار (مثل "HTTP 403") — سطر نظيف فقط.
      if (!items.length && result.error) errors.push(result.providerName + " غير متاح حالياً");
      for (const item of items) {
        cards.push({ ...item, providerName: result.providerName });
      }
    }
  }
  // أخطاء المصادر تُعرض حتى مع ترقيم الصفحات (pageItems يخفي قوائم
  // المصادر الفارغة).
  if (pageItems) {
    for (const result of results) {
      const items = Array.isArray(result.series) ? result.series : [];
      if (!items.length && result.error) errors.push(result.providerName + " غير متاح حالياً");
    }
  }
  const cardsHtml = cards
    .map((item, idx) => {
      const thumb = item.thumbnail
        ? '<img class="thumb" src="' + escapeHtml(posterProxyUrl(item.thumbnail)) + '" alt="" loading="' + (idx < 8 ? "eager" : "lazy") + '" referrerpolicy="no-referrer" onerror="anidoaPosterError(this)">'
        : '<div class="thumb" style="aspect-ratio:16/9;background:#1B2438;display:flex;align-items:center;justify-content:center;font-size:32px">🎬</div>';
      const seriesUrl = "/series?provider=" + encodeURIComponent(item.providerId) + "&url=" + encodeURIComponent(item.url);
      // مواسم العمل نفسه (من دمج التصفح): بطاقة واحدة مع منتقي مواسم.
      const seasonsHtml =
        Array.isArray(item.seasons) && item.seasons.length > 1
          ? '<div class="season-picker">' +
            item.seasons
              .map((s) => {
                const label =
                  typeof s.season === "number"
                    ? (s.kind === "part" ? "الجزء " : "الموسم ") + s.season
                    : "الصفحة الأساسية";
                const href =
                  "/series?provider=" + encodeURIComponent(s.providerId || item.providerId) +
                  "&url=" + encodeURIComponent(s.url || "");
                return '<a class="chip" href="' + href + '">' + escapeHtml(label) + "</a>";
              })
              .join("") +
            "</div>"
          : "";
      return (
        '<article class="card" data-title="' + escapeHtml(decodeEntities(item.title || "").toLowerCase()) + '">' +
        '<a href="' + seriesUrl + '">' + thumb + "</a>" +
        '<div class="card-body">' +
        '<div class="card-title"><a href="' + seriesUrl + '">' + escapeHtml(decodeEntities(item.title || "مسلسل بدون عنوان")) + "</a></div>" +
        '<div class="card-meta"><span class="badge green">' + escapeHtml(item.providerName || providerLabel(item.providerId)) + "</span>" +
        (statusLabel(item.status) ? '<span class="badge">' + statusLabel(item.status) + "</span>" : "") +
        (typeof item.year === "number" ? "<span>" + item.year + "</span>" : "") +
        (item.type ? "<span>" + escapeHtml(item.type) + "</span>" : "") +
        (typeof item.episodeCount === "number" && item.episodeCount > 0 ? "<span>📺 " + item.episodeCount + " حلقة</span>" : "") + "</div>" +
        seasonsHtml +
        '<div class="card-actions"><a class="btn small" href="' + seriesUrl + '">عرض المسلسل</a></div>' +
        "</div></article>"
      );
    })
    .join("");
  // ترقيم صفحات المكتبة الكاملة (الفهرس العميق): أرقام حول الصفحة
  // الحالية مع السابق/التالي.
  const filters = options.filters || {};
  const selectedGenres = Array.isArray(filters.genre) ? filters.genre : (filters.genre ? [filters.genre] : []);
  const filterQuery =
    selectedGenres.map((g) => "&genre=" + encodeURIComponent(g)).join("") +
    ["source", "order"].filter((k) => filters[k]).map((k) => "&" + k + "=" + encodeURIComponent(filters[k])).join("");
  let pagerHtml = "";
  if (totalPages > 1) {
    const pageLinks = [];
    const from = Math.max(1, page - 2);
    const to = Math.min(totalPages, page + 2);
    for (let p = from; p <= to; p++) {
      pageLinks.push(
        p === page
          ? '<span class="chip active" aria-current="page">' + p + "</span>"
          : '<a class="chip" href="' + basePath + "?page=" + p + filterQuery + '">' + p + "</a>"
      );
    }
    pagerHtml =
      '<nav class="pager" aria-label="صفحات المكتبة" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;justify-content:center;margin:24px 0 8px">' +
      (page > 1 ? '<a class="chip" href="' + basePath + "?page=" + (page - 1) + filterQuery + '">‹ السابقة</a>' : "") +
      (from > 1 ? '<a class="chip" href="' + basePath + "?page=1" + filterQuery + '" aria-label="الصفحة الأولى">1</a><span aria-hidden="true">…</span>' : "") +
      pageLinks.join("") +
      (to < totalPages ? '<span aria-hidden="true">…</span><a class="chip" href="' + basePath + "?page=" + totalPages + filterQuery + '" aria-label="الصفحة الأخيرة">' + totalPages + "</a>" : "") +
      (page < totalPages ? '<a class="chip" href="' + basePath + "?page=" + (page + 1) + filterQuery + '">التالية ›</a>' : "") +
      "</nav>";
  }
  const hasActiveFilters = selectedGenres.length > 0 || !!filters.source || !!filters.order;
  const body =
    '<section class="lib-hero"><div class="section-kicker">' + (isDonghua ? "DONGHUA LIBRARY" : "ANIME LIBRARY") + "</div>" +
    "<h1>" + title + "</h1>" +
    '<p class="subtitle">' + subtitle + "</p></section>" +
    '<form id="librarySearch" class="searchbar"><input id="libraryQuery" type="search" minlength="2" placeholder="' + (isDonghua ? "ابحث عن دونغهوا في AnimXin..." : "ابحث عن أنمي في WIT...") + '" aria-label="بحث في المكتبة" required><button class="btn" id="librarySearchBtn" type="submit">بحث</button><button class="btn ghost" id="librarySearchClear" type="button" style="display:none">مسح</button></form>' +
    '<div id="librarySearchAlert" class="alert"></div><div id="librarySearchResults" class="catalog-results"></div>' +
    '<form class="lib-filters" id="libraryFilters" method="get" action="' + basePath + '">' +
    '<details class="filter-details"' + (selectedGenres.length ? " open" : "") + '><summary>التصنيفات' +
    (selectedGenres.length ? " (" + selectedGenres.length + " مختار)" : "") + "</summary>" +
    '<p class="filter-hint">اختر حتى 4 تصنيفات — العمل لازم ينتمي لها كلها، وبعدين دوس «تصفية».</p>' +
    '<div class="genre-chips" role="group" aria-label="التصنيفات — اختر أكثر من تصنيف">' +
    [["Action","أكشن"],["Adventure","مغامرات"],["Comedy","كوميديا"],["Drama","دراما"],["Fantasy","فانتازيا"],["Isekai","إيسيكاي"],["Harem","حريم"],["Martial Arts","فنون قتالية"],["Magic","سحر"],["Super Power","قوى خارقة"],["Romance","رومانسي"],["Horror","رعب"],["Mystery","غموض"],["Psychological","نفسي"],["Sci-Fi","خيال علمي"],["Mecha","ميكا"],["Slice of Life","شريحة من الحياة"],["School","مدرسي"],["Sports","رياضة"],["Supernatural","خارق للطبيعة"],["Thriller","إثارة"],["Historical","تاريخي"],["Military","عسكري"],["Space","فضاء"],["Demons","شياطين"],["Vampires","مصاصو دماء"],["Game","ألعاب"],["Music","موسيقى"],["Parody","محاكاة ساخرة"],["Police","بوليسي"],["Samurai","ساموراي"],["Shounen","شونين"],["Shoujo","شوجو"],["Seinen","سينين"],["Josei","جوسي"]]
      .map(([v, label]) => '<label class="genre-chip"><input type="checkbox" name="genre" value="' + v + '"' + (selectedGenres.includes(v) ? " checked" : "") + "><span>" + label + "</span></label>").join("") +
    "</div></details>" +
    '<select name="source" aria-label="المصدر"><option value="">المصدر: ' + (isDonghua ? "AnimXin" : "WIT") + '</option></select>' +
    '<select name="order" aria-label="الترتيب"><option value="">الترتيب: الافتراضي</option>' +
    '<option value="alpha"' + (filters.order === "alpha" ? " selected" : "") + ">أبجدي</option>" +
    '<option value="episodes"' + (filters.order === "episodes" ? " selected" : "") + ">الأكثر حلقات</option></select>" +
    '<button class="btn" type="submit">تصفية</button>' +
    (hasActiveFilters ? '<a class="btn ghost" href="' + basePath + '">مسح الفلاتر</a>' : "") +
    "</form>" +
    (totalCount !== null
      ? '<p class="subtitle">المكتبة: ' + totalCount + " عمل — الصفحة " + page + " من " + totalPages + "</p>"
      : "") +
    (errors.length
      ? '<div class="alert show info">' + errors.map((e) => escapeHtml(e)).join("<br>") + "</div>"
      : "") +
    (cards.length
      ? '<div class="grid" id="libraryGrid">' + cardsHtml + "</div>" + pagerHtml
      : hasActiveFilters
        ? '<div class="empty"><b>لا توجد نتائج مطابقة للفلاتر</b>جرّب تصنيفات أقل أو <a href="' + basePath + '">امسح الفلاتر</a>.</div>'
        : '<div class="empty"><b>لا توجد مسلسلات بعد</b>تعذّر جلب قوائم المصادر الآن. حدّث الصفحة بعد قليل.</div>') +
    '<div id="noLibraryResults" class="empty" style="display:none"><b>لا توجد نتائج مطابقة</b>جرّب كلمة بحث أخرى.</div>';
  const script =
    "<script>\n" +
    POSTER_URL_CLIENT_SCRIPT +
    "function libEscape(v){return String(v||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/\"/g,'&quot;');}\n" +
    "var SEARCH_SCOPE = " + safeJsonForHtml(isDonghua ? "donghua" : "anime") + ";\n" +
    "document.getElementById('librarySearch').addEventListener('submit', async function (e) {\n" +
    "  e.preventDefault();\n" +
    "  var q = document.getElementById('libraryQuery').value.trim();\n" +
    "  var btn = document.getElementById('librarySearchBtn');\n" +
    "  var alert = document.getElementById('librarySearchAlert');\n" +
    "  var results = document.getElementById('librarySearchResults');\n" +
    "  btn.disabled = true; btn.textContent = 'جارٍ البحث...';\n" +
    "  alert.className = 'alert show info'; alert.textContent = 'جارٍ البحث في ' + (SEARCH_SCOPE === 'donghua' ? 'AnimXin' : 'WIT') + '...';\n" +
    "  results.innerHTML = '';\n" +
    "  document.getElementById('librarySearchClear').style.display = '';\n" +
    "  try {\n" +
    "    var data = null; var lastErr = null;\n" +
    "    for (var attempt = 0; attempt < 2; attempt++) {\n" +
    "      try {\n" +
    "        var res = await fetch('/api/catalog/search?provider=' + SEARCH_SCOPE + '&q=' + encodeURIComponent(q));\n" +
    "        data = await res.json();\n" +
    "        if (!res.ok) throw new Error(data.error || 'تعذر البحث');\n" +
    "        break;\n" +
    "      } catch (err) { lastErr = err; if (attempt === 0) await new Promise(function (r) { setTimeout(r, 800); }); }\n" +
    "    }\n" +
    "    if (!data || !Array.isArray(data.results)) throw lastErr || new Error('فشل البحث.');\n" +
    "    var found = data.results.filter(function (item) { return item.kind === 'series'; });\n" +
    "    if (!found.length) { alert.className = 'alert show info'; alert.textContent = 'لا توجد نتائج مطابقة في هذه المكتبة.'; return; }\n" +
    "    alert.className = 'alert show success'; alert.textContent = 'تم العثور على ' + found.length + ' نتيجة.';\n" +
    "    var names = { witanime: 'WIT', animxin: 'AnimXin' };\n" +
    "    results.innerHTML = found.map(function (item) {\n" +
    "      var posterSrc = item.thumbnail ? posterUrl(item.thumbnail) : '/poster-series?provider=' + encodeURIComponent(item.providerId) + '&url=' + encodeURIComponent(item.url);\n" +
    "      var href = '/series?provider=' + encodeURIComponent(item.providerId) + '&url=' + encodeURIComponent(item.url);\n" +
    "      var seasons = (item.seasons && item.seasons.length > 1) ? '<span class=\"season-picker\">' + item.seasons.map(function (sn) { var label = typeof sn.season === 'number' ? ((sn.kind === 'part' ? 'الجزء ' : 'الموسم ') + sn.season) : 'الصفحة الأساسية'; return '<a class=\"chip\" href=\"/series?provider=' + encodeURIComponent(sn.providerId || item.providerId) + '&url=' + encodeURIComponent(sn.url || '') + '\">' + libEscape(label) + '</a>'; }).join(' ') + '</span>' : '';\n" +
    "      return '<div class=\"catalog-result\"><img class=\"catalog-poster\" src=\"' + libEscape(posterSrc) + '\" alt=\"\" loading=\"lazy\" referrerpolicy=\"no-referrer\" onerror=\"anidoaPosterError(this)\"><span class=\"catalog-title\"><b>' + libEscape(item.title) + '</b><small>' + libEscape([names[item.providerId] || item.providerId, item.status==='completed'?'مكتمل':item.status==='airing'?'يعرض حالياً':'', item.year||'', item.type||'', item.episodeCount?item.episodeCount+' حلقة':''].filter(Boolean).join(' · ')) + '</small>' + seasons + '</span><span class=\"catalog-actions\"><a class=\"btn small ghost\" href=\"' + href + '\">عرض المسلسل</a><button class=\"btn small lib-import\" type=\"button\" data-provider=\"' + libEscape(item.providerId) + '\" data-url=\"' + libEscape(item.url) + '\" data-title=\"' + libEscape(item.title) + '\">إضافة للمكتبة</button></span></div>';\n" +
    "    }).join('');\n" +
    "  } catch (err) {\n" +
    "    alert.className = 'alert show error'; alert.textContent = (err && err.message) || 'فشل البحث.';\n" +
    "  } finally { btn.disabled = false; btn.textContent = 'بحث'; }\n" +
    "});\n" +
    "document.getElementById('librarySearchResults').addEventListener('click', async function (e) {\n" +
    "  var btn = e.target.closest('.lib-import');\n" +
    "  if (!btn) return;\n" +
    "  btn.disabled = true; btn.textContent = 'جارٍ الإضافة...';\n" +
    "  try {\n" +
    "    var res = await fetch('/api/catalog/import', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ providerId: btn.dataset.provider, url: btn.dataset.url, expectedTitle: btn.dataset.title }) });\n" +
    "    var data = await res.json();\n" +
    "    if (!res.ok) throw new Error(data.error || 'تعذّرت الإضافة.');\n" +
    "    btn.textContent = 'في المكتبة ✓';\n" +
    "  } catch (err) { btn.disabled = false; btn.textContent = 'إضافة للمكتبة'; var a = document.getElementById('librarySearchAlert'); a.className = 'alert show error'; a.textContent = (err && err.message) || 'تعذّرت الإضافة — حاول مجدداً.'; }\n" +
    "});\n" +
    "document.getElementById('librarySearchClear').addEventListener('click', function () { document.getElementById('libraryQuery').value = ''; document.getElementById('librarySearchResults').innerHTML = ''; var a = document.getElementById('librarySearchAlert'); a.className = 'alert'; a.textContent = ''; this.style.display = 'none'; document.getElementById('libraryQuery').focus(); });\n" +
    "document.querySelectorAll('#libraryFilters select').forEach(function (sel) { sel.addEventListener('change', function () { document.getElementById('libraryFilters').submit(); }); });\n" +
    "document.querySelectorAll('#libraryFilters input[name=genre]').forEach(function (box) { box.addEventListener('change', function () { var checked = document.querySelectorAll('#libraryFilters input[name=genre]:checked'); if (checked.length > 4) { box.checked = false; var a = document.getElementById('librarySearchAlert'); a.className = 'alert show info'; a.textContent = 'تقدر تختار حتى 4 تصنيفات بس.'; } }); });\n" +
    "try{var initialQ=new URLSearchParams(location.search).get('q');if(initialQ){document.getElementById('libraryQuery').value=initialQ;document.getElementById('librarySearch').dispatchEvent(new Event('submit',{cancelable:true}));}}catch(e){}\n" +
    "</script>";
  const posterClientScript = isDonghua ? "" : "<script>\n(function(){try{\n" +
  "var cards=[].slice.call(document.querySelectorAll('#libraryGrid .card'));\n" +
  "function norm(v){return String(v||'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();}\n" +
  "var queue=cards.filter(function(c){return !c.querySelector('img.thumb');});\n" +
  "function fill(card,url){var a=card.querySelector('a');if(!a||!url)return;var img=document.createElement('img');img.className='thumb';img.loading='lazy';img.referrerPolicy='no-referrer';img.alt='';img.src=url;a.innerHTML='';a.appendChild(img);}\n" +
  "async function one(card){var title=card.getAttribute('data-title')||'';if(!title)return;var key='anidoa_poster_'+title;try{var cached=localStorage.getItem(key);if(cached){fill(card,cached);return;}}catch(e){}\n" +
  "try{var res=await fetch('https://graphql.anilist.co',{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json'},body:JSON.stringify({query:'query($s:String){Media(search:$s,type:ANIME){title{romaji english}coverImage{large}}}',variables:{s:title}})});if(!res.ok)return;var data=await res.json();var m=data&&data.data&&data.data.Media;if(!m)return;var names=[m.title&&m.title.romaji,m.title&&m.title.english].filter(Boolean);if(!names.some(function(n){return norm(n)===norm(title);}))return;var url=m.coverImage&&m.coverImage.large;if(url){try{localStorage.setItem(key,url);}catch(e){}fill(card,url);}}catch(e){}}\n" +
  "(async function(){for(var i=0;i<queue.length;i+=4){await Promise.all(queue.slice(i,i+4).map(one));}})();\n" +
  "}catch(e){}})();\n</script>";
  return layout(title, body, isDonghua ? script : script + posterClientScript + witClientIngestScript(""), isDonghua ? "donghua" : "anime", options.user || null);
}

/**
 * صفحة مسلسل حقيقية: بوستر وعنوان وبيانات وملخص (يُجلب من /api/relations)
 * وشبكة حلقات قابلة للضغط وأقسام علاقات. إن لم يكن المسلسل في المكتبة
 * بعد، أزرار الحلقات تستورده أولاً ثم تنتقل للمشاهدة.
 */
export function renderSeriesPage(series, episodes, options) {
  const opts = options || {};
  const inLibrary = !!opts.inLibrary;
  const playlistId = series.playlistId;
  const eps = Array.isArray(episodes) ? episodes : [];
  const thumb = series.thumbnail
    ? '<img class="series-poster" src="' + escapeHtml(posterProxyUrl(series.thumbnail)) + '" alt="" loading="eager" referrerpolicy="no-referrer" onerror="anidoaPosterError(this)">'
    : '<div class="series-poster-fallback">🎬</div>';
  const sourceLabel =
    series.sourceType === "provider"
      ? providerLabel(series.providerId)
      : "يوتيوب";
  const relationsUrl = inLibrary
    ? "/api/relations?playlist=" + encodeURIComponent(playlistId)
    : "/api/relations?title=" + encodeURIComponent(series.title || "") +
      (series.providerId ? "&provider=" + encodeURIComponent(series.providerId) : "") +
      (series.sourceUrl ? "&url=" + encodeURIComponent(series.sourceUrl) : "");
  const seasonBadge =
    typeof opts.currentSeason === "number"
      ? '<span class="badge">' + (opts.seasonKind === "part" ? "الجزء " : "الموسم ") + opts.currentSeason + "</span>"
      : "";
  // منتقي المواسم: موسم واحد أو أكثر من نفس العمل في مصدره — الشريحة
  // النشطة هي الموسم المعروض حالياً (بالرابط أو برقم الموسم).
  const seasons = Array.isArray(opts.seasons) ? opts.seasons : [];
  const seasonsHtml =
    seasons.length > 1
      ? '<section class="seasons"><h2>المواسم (' + seasons.length + ")</h2>" +
        '<div class="season-picker">' +
        seasons
          .map((s) => {
            const label =
              typeof s.season === "number"
                ? (s.kind === "part" ? "الجزء " : "الموسم ") + s.season
                : "الصفحة الأساسية";
            const active =
              (s.url && series.sourceUrl && s.url === series.sourceUrl) ||
              (typeof opts.currentSeason === "number" && s.season === opts.currentSeason);
            const href =
              "/series?provider=" + encodeURIComponent(s.providerId || series.providerId || "") +
              "&url=" + encodeURIComponent(s.url || "");
            return '<a class="chip' + (active ? " active" : "") + '" href="' + href + '">' + escapeHtml(label) + "</a>";
          })
          .join("") +
        "</div></section>"
      : "";
  const rangeBase =
    (typeof opts.rangeBaseUrl === "string" && opts.rangeBaseUrl) ||
    (inLibrary
      ? "/series?playlist=" + encodeURIComponent(playlistId)
      : series.providerId && series.sourceUrl
        ? "/series?provider=" + encodeURIComponent(series.providerId) + "&url=" + encodeURIComponent(series.sourceUrl)
        : "");
  const rangeHref = rangeBase
    ? (page) => rangeBase + (rangeBase.includes("?") ? "&" : "?") + "range=" + page
    : null;
  // روابط المشاهدة تحمل المصدر ورابطه دائماً، مضافاً كان العمل أو
  // لا: سجل الحلقات قد يغيب من KV (حد الكتابة) فالخادم يعيد
  // بناءه من المصدر بدل صفحة «غير مضاف» (2026-12-17).
  const recoveryQuery = watchRecoveryQuery(series);
  const body =
    '<a class="btn small ghost" href="/" style="margin-top:16px;display:inline-block">← الرئيسية</a>' +
    '<section class="series-hero">' +
    thumb +
    "<div>" +
    "<h1><bdi>" + escapeHtml(cleanCatalogTitle(series.title || "مسلسل")) + "</bdi></h1>" +
    '<div class="series-meta"><span class="badge green">📺 ' + eps.length + " حلقة</span>" +
    '<span class="badge">' + escapeHtml(sourceLabel) + "</span>" +
    (statusLabel(series.status) ? '<span class="badge">' + statusLabel(series.status) + "</span>" : "") +
    (typeof series.year === "number" ? '<span class="badge">' + series.year + "</span>" : "") +
    (series.type ? '<span class="badge">' + escapeHtml(series.type) + "</span>" : "") +
    seasonBadge +
    (series.truncated ? '<span class="badge">أول 2000 حلقة</span>' : "") +
    '<span class="badge green" id="seriesMetaExtra" style="display:none"></span></div>' +
    '<p class="series-synopsis" id="seriesSynopsis"></p>' +
    '<div class="genre-chips" id="seriesGenres"></div>' +
    '<div class="series-page-actions">' +
    '<a class="btn" href="/watch?playlist=' + encodeURIComponent(playlistId) + (eps.length ? "&episode=" + encodeURIComponent(eps[0].videoId) : "") + recoveryQuery + '">▶ ابدأ المشاهدة</a>' +
    (inLibrary
      ? '<button class="btn danger" id="removeFromLibraryBtn" type="button">حذف من المكتبة</button>'
      : '<button class="btn ghost" id="addToLibraryBtn" type="button">إضافة إلى المكتبة</button>') +
    (opts.user
      ? '<button class="btn ghost' + (opts.isFavorite ? " active-list" : "") + '" id="favBtn" type="button">' + (opts.isFavorite ? "⭐ في المفضلة" : "☆ أضف للمفضلة") + "</button>" +
        '<button class="btn ghost' + (opts.isWatchLater ? " active-list" : "") + '" id="laterBtn" type="button">' + (opts.isWatchLater ? "🕐 في مشاهدة لاحقاً" : "مشاهدة لاحقاً") + "</button>"
      : '<a class="btn ghost" href="/login">⭐ سجّل دخولك للمفضلة</a>') +
    "</div>" +
    '<div id="seriesTrailer"></div>' +
    '<div id="seriesAlert" class="alert"></div>' +
    "</div></section>" +
    '<nav class="app-tabs" aria-label="أقسام صفحة المسلسل"><a class="active" aria-current="true" href="#details">التفاصيل</a><a href="#episodes">الحلقات</a><a href="#related">أعمال ذات صلة</a></nav>' +
    '<section class="stats-card" id="details"><h2>الإحصائيات</h2><div id="seriesStats">' +
    escapeHtml([
      "📺 الحلقات: " + eps.length,
      statusLabel(series.status) ? "الحالة: " + statusLabel(series.status) : "",
      typeof series.year === "number" ? "📅 السنة: " + series.year : "",
      series.type ? "النوع: " + series.type : "",
      "المصدر: " + sourceLabel,
    ].filter(Boolean).join(" · ")) +
    '</div></section>' +
    seasonsHtml +
    '<div id="episodes"></div>' +
    episodeGridHtml(series, eps, -1, recoveryQuery, { selectedRange: opts.range || 1, rangeHref }) +
    relationsSectionsHtml();
  const script =
    "<script>\n" +
    "var PLAYLIST_ID = " + safeJsonForHtml(playlistId) + ";\n" +
    "var SERIES_TITLE = " + safeJsonForHtml(series.title || "") + ";\n" +
    "var RELATIONS_URL = " + safeJsonForHtml(relationsUrl) + ";\n" +
    "var PROVIDER_ID = " + safeJsonForHtml(series.providerId || "") + ";\n" +
    "var SOURCE_URL = " + safeJsonForHtml(series.sourceUrl || "") + ";\n" +
    "var SERIES_THUMB = " + safeJsonForHtml(series.thumbnail || "") + ";\n" +
    "fetch('/api/series-meta?title=' + encodeURIComponent(SERIES_TITLE)).then(function (r) { return r.json(); }).then(function (data) {\n" +
    "  var meta = data && data.meta;\n" +
    "  if (!meta) return;\n" +
    "  var extra = document.getElementById('seriesMetaExtra');\n" +
    "  var bits = [];\n" +
    "  if (meta.score) bits.push('⭐ ' + (meta.score / 10).toFixed(1) + '/10');\n" +
    "  if (meta.year) bits.push(meta.year);\n" +
    "  if (meta.status) bits.push(/FINISHED|finished|Finished Airing/i.test(meta.status) ? 'مكتمل' : /RELEASING|current|Currently Airing/i.test(meta.status) ? 'يعرض حالياً' : meta.status);\n" +
    "  if (meta.lastEpisode && meta.lastEpisode.airingAt) bits.push('آخر حلقة نزلت' + (meta.lastEpisode.episode ? ' ' + meta.lastEpisode.episode : '') + ': ' + (meta.lastEpisode.dateOnly ? new Date(meta.lastEpisode.airingAt).toLocaleDateString('ar-EG') : new Date(meta.lastEpisode.airingAt).toLocaleString('ar-EG')) + (meta.lastEpisode.source === 'TVmaze' ? ' (المصدر: TVmaze)' : ''));\n" +
    "  if (meta.nextEpisode && meta.nextEpisode.airingAt) bits.push('الحلقة القادمة' + (meta.nextEpisode.episode ? ' ' + meta.nextEpisode.episode : '') + ': ' + (meta.nextEpisode.dateOnly ? new Date(meta.nextEpisode.airingAt).toLocaleDateString('ar-EG') : new Date(meta.nextEpisode.airingAt).toLocaleString('ar-EG')) + ' <span id=\"nextEpCountdown\" data-at=\"' + meta.nextEpisode.airingAt + '\"></span>');\n" +
    "  var cd = document.getElementById('nextEpCountdown'); if (cd) { var tick = function(){ var ms = Number(cd.getAttribute('data-at')) - Date.now(); if (ms <= 0) { cd.textContent = '(نزلت أو على وشك النزول)'; return; } var s = Math.floor(ms/1000), d = Math.floor(s/86400), h = Math.floor(s%86400/3600), m = Math.floor(s%3600/60), sec = s%60; cd.textContent = '(متبقي ' + (d ? d + ' يوم و' : '') + h + ' ساعة و' + m + ' دقيقة و' + sec + ' ثانية)'; }; tick(); setInterval(tick, 1000); }\n" +
    "  if (bits.length && extra) { extra.innerHTML = bits.join(' · '); extra.style.display = ''; var cd2 = document.getElementById('nextEpCountdown'); if (cd2) { var tick2 = function(){ var ms = Number(cd2.getAttribute('data-at')) - Date.now(); if (ms <= 0) { cd2.textContent = '(نزلت أو على وشك النزول)'; return; } var s = Math.floor(ms/1000), d = Math.floor(s/86400), h = Math.floor(s%86400/3600), m = Math.floor(s%3600/60), sec = s%60; cd2.textContent = '(متبقي ' + (d ? d + ' يوم و' : '') + h + ' ساعة و' + m + ' دقيقة و' + sec + ' ثانية)'; }; tick2(); setInterval(tick2, 1000); } }\n" +
    "  var stats=document.getElementById('seriesStats'); if(stats){var rows=[]; if(meta.score)rows.push('⭐ التقييم: '+(meta.score/10).toFixed(1)+'/10'); if(meta.year)rows.push('📅 السنة: '+meta.year); if(meta.status)rows.push('📺 الحالة: '+(/FINISHED|finished/i.test(meta.status)?'مكتملة':'يعرض حالياً')); if(meta.genres&&meta.genres.length)rows.push('🏷️ الأنواع: '+meta.genres.join('، ')); stats.textContent=rows.length?rows.join(' · '):'لا توجد بيانات إضافية.';}\n" +
    "  var genres = document.getElementById('seriesGenres');\n" +
    "  if (genres && meta.genres && meta.genres.length) genres.innerHTML = meta.genres.map(function (g) { return '<a class=\"chip\" href=\"' + (PROVIDER_ID === 'animxin' ? '/library/donghua' : '/library/anime') + '?genre=' + encodeURIComponent(g) + '\">' + g.replace(/</g, '&lt;') + '</a>'; }).join('');\n" +
    "  var syn = document.getElementById('seriesSynopsis');\n" +
    "  if (syn && !syn.textContent.trim() && meta.description) syn.textContent = meta.description;\n" +
    "  if (meta.trailerId && /^[A-Za-z0-9_-]{6,20}$/.test(meta.trailerId)) {\n" +
    "    document.getElementById('seriesTrailer').innerHTML = '<h2>التريلر</h2><div class=\"trailer-wrap\"><iframe src=\"https://www.youtube-nocookie.com/embed/' + meta.trailerId + '\" title=\"Trailer\" loading=\"lazy\" allow=\"accelerometer; autoplay; encrypted-media; picture-in-picture\" allowfullscreen referrerpolicy=\"strict-origin-when-cross-origin\"></iframe></div>';\n" +
    "  }\n" +
    "}).catch(function () {});\n" +
    "function toggleList(btn, list, onLabel, offLabel) {\n" +
    "  if (!btn) return;\n" +
    "  btn.addEventListener('click', function () {\n" +
    "    var present = btn.classList.contains('active-list');\n" +
    "    btn.disabled = true;\n" +
    "    fetch('/api/user/list', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ list: list, action: present ? 'remove' : 'add', ref: { providerId: PROVIDER_ID, url: SOURCE_URL, title: SERIES_TITLE, thumbnail: SERIES_THUMB } }) })\n" +
    "      .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, data: d }; }); })\n" +
    "      .then(function (res) {\n" +
    "        if (!res.ok) throw new Error(res.data.error || 'تعذّر التنفيذ.');\n" +
    "        btn.classList.toggle('active-list', res.data.present);\n" +
    "        btn.textContent = res.data.present ? onLabel : offLabel;\n" +
    "      })\n" +
    "      .catch(function (err) { showSeriesAlert(err.message || 'حدث خطأ.', 'error'); })\n" +
    "      .finally(function () { btn.disabled = false; });\n" +
    "  });\n" +
    "}\n" +
    "toggleList(document.getElementById('favBtn'), 'favorites', '⭐ في المفضلة', '☆ أضف للمفضلة');\n" +
    "toggleList(document.getElementById('laterBtn'), 'watchLater', '🕐 في مشاهدة لاحقاً', 'مشاهدة لاحقاً');\n" +
    relationsLoaderScript() +
    "loadRelations();\n" +
    "document.querySelectorAll('.app-tabs a').forEach(function (tab) { tab.addEventListener('click', function () { document.querySelectorAll('.app-tabs a').forEach(function (t) { t.classList.remove('active'); t.removeAttribute('aria-current'); }); tab.classList.add('active'); tab.setAttribute('aria-current', 'true'); }); });\n" +
    "function importSeries() {\n" +
    "  return fetch('/api/catalog/import', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ providerId: PROVIDER_ID, url: SOURCE_URL, expectedTitle: SERIES_TITLE }) }).then(function (r) { return r.json().then(function (d) { return { ok: r.ok, data: d }; }); });\n" +
    "}\n" +
    "function showSeriesAlert(msg, kind) { var el = document.getElementById('seriesAlert'); el.textContent = msg; el.className = 'alert show ' + (kind || 'info'); }\n" +
    "var addBtn = document.getElementById('addToLibraryBtn');\n" +
    "if (addBtn) { addBtn.addEventListener('click', function () { addBtn.disabled = true; addBtn.textContent = 'جارٍ الإضافة...'; importSeries().then(function (res) { if (!res.ok) throw new Error(res.data.error || 'تعذّر الاستيراد.'); showSeriesAlert('تمت إضافة ' + (res.data.series && res.data.series.title ? res.data.series.title : '') + ' إلى المكتبة.', 'success'); setTimeout(function () { window.location.reload(); }, 900); }).catch(function (err) { showSeriesAlert(err.message || 'فشل الاستيراد.', 'error'); addBtn.disabled = false; addBtn.textContent = 'إضافة إلى المكتبة'; }); }); }\n" +
    "var removeBtn = document.getElementById('removeFromLibraryBtn');\n" +
    "if (removeBtn) { removeBtn.addEventListener('click', function () { if (removeBtn.getAttribute('data-confirming') !== '1') { removeBtn.setAttribute('data-confirming', '1'); removeBtn.textContent = 'تأكيد الحذف؟'; setTimeout(function () { if (removeBtn.isConnected) { removeBtn.removeAttribute('data-confirming'); removeBtn.textContent = 'حذف من المكتبة'; } }, 30000); setTimeout(function(){var clear=function(ev){if(!removeBtn.contains(ev.target)){removeBtn.removeAttribute('data-confirming');removeBtn.textContent='حذف من المكتبة';document.removeEventListener('click',clear,true);}};document.addEventListener('click',clear,true);},0); return; } removeBtn.disabled = true; removeBtn.textContent = 'جارٍ الحذف...'; fetch('/api/series?playlistId=' + encodeURIComponent(PLAYLIST_ID), { method: 'DELETE' }).then(function (r) { return r.json().then(function (d) { return { ok: r.ok, data: d }; }); }).then(function (res) { if (!res.ok) throw new Error(res.data.error || 'تعذّر الحذف.'); window.location.href = '/'; }).catch(function (err) { showSeriesAlert(err.message || 'فشل الحذف.', 'error'); removeBtn.disabled = false; removeBtn.removeAttribute('data-confirming'); removeBtn.textContent = 'حذف من المكتبة'; }); }); }\n" +
    "</script>";
  return layout(series.title || "مسلسل", body, series.providerId === "witanime" ? script + witClientIngestScript(series.sourceUrl || "") : script, "", opts.user || null);
}

/**
 * رابط حلقة WIT الأصلي للجلب من متصفح الزائر (2026-12-17، موافقة
 * زياد): التطبيقات تسحب من جهاز المستخدم فعنوانه سكني وWIT يفتح،
 * بينما سيرفرنا مركز بيانات فيُحجب. طلب صفحة واحد صغير عند فتح
 * المشاهدة فقط. الصيغة /watch/<slug>/<n> على witanime.site.
 */
export function witClientEpisodeUrl(series, episode, fallbackIndex) {
  const providerId = (series && series.providerId) || (episode && episode.providerId) || "";
  if (providerId !== "witanime") return "";
  let slug = "";
  const sourceUrl = (series && series.sourceUrl) || "";
  try {
    const parts = new URL(sourceUrl).pathname.split("/").filter(Boolean).map((x) => decodeURIComponent(x));
    const watchAt = parts.indexOf("watch");
    if (watchAt >= 0 && parts[watchAt + 1]) slug = parts[watchAt + 1];
    else if (parts.length) slug = parts[parts.length - 1];
  } catch (e) {}
  slug = String(slug || "")
    .toLowerCase()
    .replace(/-(?:season|part)-?\d+.*$/, "")
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!slug || slug.length < 2) {
    slug = String((series && series.title) || "")
      .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  }
  const num = episode && typeof episode.episodeNumber === "number" && episode.episodeNumber > 0
    ? Math.floor(episode.episodeNumber)
    : (Number.isInteger(fallbackIndex) ? fallbackIndex + 1 : 0);
  if (!slug || !num) return "";
  return "https://witanime.site/watch/" + slug + "/" + num;
}

export function renderExternalWatchPage(series, episode, episodes, playerConfig, options) {
  const watchOpts = options || {};
  const eps = Array.isArray(episodes) ? episodes : [];
  const index = eps.findIndex((item) => item.videoId === episode.videoId);
  const current = index >= 0 ? index : 0;
  const players = Array.isArray(playerConfig.players)
    ? playerConfig.players
    : [{ ...playerConfig }];
  // selectedPlayerIndex = -1 يعني لا افتراضي: كل المشغلات محجوبة/
  // بايظة على الهاتف (Mega/Ok.ru محظور) أو لا مشغل
  // أصلاً — الصفحة تفتح بالشبكة والأزرار دون تحميل iframe بايظ،
  // والمستخدم يختار سيرفراً بنفسه (2026-12-17).
  const selectedIndex = Number.isInteger(playerConfig.selectedPlayerIndex)
    ? Math.max(-1, Math.min(playerConfig.selectedPlayerIndex, players.length - 1))
    : (players.length ? 0 : -1);
  const selected = selectedIndex >= 0 ? players[selectedIndex] : null;
  if (selected && !selected.playerType && selected.dailymotionVideoId) selected.playerType = "dailymotion";
  const deferPlayer = !!playerConfig.deferPlayer && !!selected;
  const noPlayerMessage = typeof playerConfig.noPlayerMessage === "string" && playerConfig.noPlayerMessage
    ? playerConfig.noPlayerMessage
    : players.length
      ? "كل السيرفرات المتاحة لهذه الحلقة محجوبة أو لا تعمل على الهاتف عادةً، فلم نشغّل أيّاً منها تلقائياً. اختر سيرفراً من الأزرار أسفل المشغل لتجربته بنفسك."
      : "لا يوجد سيرفر شغال لهذه الحلقة عند المصدر حالياً. جرّب حلقة أخرى من الشبكة أسفل، أو أعد المحاولة لاحقاً.";
  // سقوط المصدر الوحيد يُقال بصراحة في الصفحة.
  const primaryUnavailable = !!playerConfig.primaryUnavailable;
  const primaryName = playerConfig.primaryProviderName || "";
  const playingSource = (selected && selected.sourceProviderName) || "";
  const primaryNotice = primaryUnavailable
    ? '<div class="alert show error" style="margin-top:12px">مصدر العمل' + (primaryName ? " (" + escapeHtml(primaryName) + ")" : "") + " غير متاح حالياً" + (playingSource ? " — يُعرض الآن مشغل محفوظ من " + escapeHtml(playingSource) : "") + ".</div>"
    : "";
  let playerEmbedUrl = (selected && selected.embedUrl) || "";
  if (selected && selected.playerType === "videa" && playerConfig.apiKey) {
    const embed = new URL(playerEmbedUrl);
    embed.searchParams.set("enableJsApi", "1");
    embed.searchParams.set("apiKey", playerConfig.apiKey);
    playerEmbedUrl = embed.toString();
  }
  const isGenericIframe = !!selected && (selected.playerType === "okru" || selected.playerType === "rumble" || selected.playerType === "odysee" || selected.playerType === "embed" || selected.playerType === "dailymotion");
  if (selected && selected.playerType === "dailymotion" && !playerEmbedUrl && selected.dailymotionVideoId) {
    playerEmbedUrl = "https://geo.dailymotion.com/player/" + (selected.playerId || "xhojl") + ".html?video=" + selected.dailymotionVideoId;
  }
  if (selected && selected.playerType === "dailymotion" && selected.hasArabicTrack && playerEmbedUrl && !playerEmbedUrl.includes("subtitles=")) {
    playerEmbedUrl += (playerEmbedUrl.includes("?") ? "&" : "?") + "subtitles=ar";
  }
  const isDirectVideo = !!selected && selected.playerType === "yandex";
  // لا تأجيل ولا بدائل من مصادر أخرى.
  const iframeSrcAttr = deferPlayer
    ? 'data-src="' + escapeHtml(playerEmbedUrl) + '"'
    : 'src="' + escapeHtml(playerEmbedUrl) + '"';
  const playerMarkup = !selected
    ? '<div id="noPlayerBox" style="width:100%;aspect-ratio:16/9;background:#000;display:flex;align-items:center;justify-content:center;text-align:center;padding:24px"><p style="margin:0;max-width:560px">' + escapeHtml(noPlayerMessage) + "</p></div>"
    : selected.playerType === "videa"
    ? '<iframe id="videa_player_iframe" ' + iframeSrcAttr + ' title="Videa player" allow="autoplay; fullscreen; picture-in-picture" allowfullscreen style="width:100%;aspect-ratio:16/9;border:0;background:#000"></iframe>'
    : isDirectVideo
      ? '<video id="yandex_player" controls preload="metadata" src="' + escapeHtml(playerEmbedUrl) + '" style="width:100%;aspect-ratio:16/9;background:#000"></video>'
      : isGenericIframe
      ? '<iframe id="generic_player_iframe" ' + iframeSrcAttr + ' title="' + escapeHtml(selected.label || selected.playerType) + ' player" sandbox="allow-scripts allow-same-origin allow-forms allow-presentation" allow="autoplay; fullscreen; picture-in-picture" allowfullscreen style="width:100%;aspect-ratio:16/9;border:0;background:#000"></iframe>'
      : '<div id="dm-player" style="width:100%;aspect-ratio:16/9;background:#000"></div>';
  const alternativesUrl = ""; // لا بدائل من مصادر أخرى.
  // كل روابط هذه الصفحة (حلقات/سيرفرات/رجوع) تحمل مصدر العمل:
  // سجل الحلقات قد لا يكون محفوظاً في KV أصلاً (حد الكتابة) فأي
  // ضغطة بلا مصدر كانت صفحة «غير مضاف» (2026-12-17).
  const recoveryQuery = watchRecoveryQuery(series);
  const playerChoices =
    '<div class="controls" id="playerChoices"><div class="controls-row" id="playerChipsRow"><span class="controls-label">مصادر التشغيل</span>' +
    players.map((item, playerIndex) => {
      const active = playerIndex === selectedIndex;
      const href = "/watch?playlist=" + encodeURIComponent(series.playlistId) + "&episode=" + encodeURIComponent(episode.videoId) + "&player=" + playerIndex + (alternativesUrl ? "&primary=1" : "") + recoveryQuery;
      const verified = item.verified ? " ✓" : "";
      const arabic = item.hasArabicTrack ? " • عربي ✓" : "";
      const source = item.sourceProviderName ? " • " + escapeHtml(item.sourceProviderName) : "";
      return '<a class="chip' + (active ? " active" : "") + '" href="' + href + '">' + escapeHtml(item.serverName || item.label || item.playerType) + " " + (playerIndex + 1) + source + verified + arabic + "</a>";
    }).join("") +
    (players.length > 1
      ? '<button class="chip" id="nextPlayerBtn" type="button">جرّب المشغل التالي</button>'
      : "") +
    (alternativesUrl
      ? '<span class="chip" id="altPlayersPending" aria-live="polite">جارٍ جلب سيرفرات بديلة…</span>'
      : "") +
    "</div>" +
    '<p class="player-note" id="playerNote">' + (selected
      ? "المشغل الحالي: " + escapeHtml(selected.serverName || selected.label || selected.playerType) + (selected.sourceProviderName ? " من " + escapeHtml(selected.sourceProviderName) : "") + ". إن لم يعمل، جرّب المشغل التالي من الأزرار أعلاه."
      : players.length
        ? "لم يُشغَّل أي سيرفر تلقائياً لأن المتاح محجوب/بايظ على الهاتف عادةً — اختر سيرفراً من الأزرار أعلاه."
        : "لا سيرفرات متاحة لهذه الحلقة حالياً.") + "</p></div>";
  const dailymotionBootstrap = 'function startPlayer(){var tag=document.createElement("script");tag.src="https://geo.dailymotion.com/libs/player/' + escapeHtml((selected && selected.playerId) || "xhojl") + '.js";tag.onload=function(){if(!window.dailymotion||!window.dailymotion.createPlayer){tryNextPlayer("تعذر تحميل مشغل Dailymotion.");return;}var playerWatchdog=setTimeout(function(){tryNextPlayer("تعذر تشغيل الفيديو داخل AniDoa.");},20000);window.dailymotion.createPlayer("dm-player",{video:' + safeJsonForHtml((selected && selected.dailymotionVideoId) || "") + '}).then(function(player){clearTimeout(playerWatchdog);currentPlayer=player;showStatus("المشغل جاهز. جارٍ فحص مسارات الترجمة...","success");player.getState().then(function(state){syncArabicFromTracks(state&&state.videoSubtitlesList||[]);updateSubtitleSourceUI();}).catch(function(){updateSubtitleSourceUI();});setInterval(function(){if(!currentPlayer||stateBusy)return;stateBusy=true;currentPlayer.getState().then(function(state){if(state&&typeof state.videoTime==="number")renderCue(state.videoTime);if(state&&state.videoSubtitlesList){syncArabicFromTracks(state.videoSubtitlesList);}tickCount++;if(tickCount%10===0&&subtitleSource){applySubtitleSource(subtitleSource);}}).catch(function(){}).finally(function(){stateBusy=false;});},300);setTimeout(function(){if(subtitleSource)applySubtitleSource(subtitleSource);},1000);setTimeout(function(){if(subtitleSource)applySubtitleSource(subtitleSource);},3000);}).catch(function(){clearTimeout(playerWatchdog);tryNextPlayer("تعذر تشغيل الفيديو داخل AniDoa.");});};tag.onerror=function(){tryNextPlayer("تعذر تحميل مكتبة المشغل.");};document.head.appendChild(tag);}';
  const videaBootstrap = 'function startPlayer(){var key=' + safeJsonForHtml(playerConfig.apiKey || "") + ';if(!key){showStatus("مشغل Videa ظاهر، لكن مزامنة الترجمة تحتاج مفتاح PlayerAPI مجاني من Videa مع السماح بدومين موقعك.","info");var mb=document.getElementById("manualBtn");if(mb)mb.disabled=true;return;}var videaWatchdog=setTimeout(function(){tryNextPlayer("تعذر تشغيل الفيديو داخل AniDoa.");},20000);window.videaPlayerAPILoaded=function(){try{currentPlayer=new VIDEA.VideaPlayer({iframeID:"videa_player_iframe",events:{onReady:function(){clearTimeout(videaWatchdog);showStatus("مشغل Videa جاهز والترجمة متزامنة.","success");updateSubtitleSourceUI();setInterval(function(){if(!currentPlayer||stateBusy)return;stateBusy=true;try{var time=currentPlayer.getCurrentTime();if(typeof time==="number")renderCue(time);}catch(e){}finally{stateBusy=false;}},300);},onKeyError:function(){tryNextPlayer("مفتاح Videa غير صحيح أو الدومين غير مسموح به.");var mb=document.getElementById("manualBtn");if(mb)mb.disabled=true;}}});}catch(e){tryNextPlayer("تعذر تهيئة Videa PlayerAPI.");}};var api=document.createElement("script");api.src="https://videa.hu/static/api/player_api_v1.0.3.js?key="+encodeURIComponent(key)+"&callback=videaPlayerAPILoaded";api.onerror=function(){tryNextPlayer("تعذر تحميل Videa PlayerAPI.");};document.head.appendChild(api);}';
  // "المشغل جاهز" تُقال فقط لمشغل متحقَّق منه فعلاً (فحص HEAD/GET ناجح)
  // — مشغل غير متحقَّق منه يُعرض بنص صريح أنه قد لا يعمل، حتى لا
  // يطمئن المستخدم لمشغل لا يشتغل (Share4Max كان يقول "جاهز" ثم
  // يخطف التبويب كله إلى إعلان خارجي).
  const genericBootstrap = !selected
    ? 'function startPlayer(){showStatus(' + safeJsonForHtml(noPlayerMessage) + ',"error");updateSubtitleSourceUI();}'
    : selected.verified
    ? 'function startPlayer(){showStatus("المشغل جاهز — يُعرض فيديو المصدر داخل AniDoa.","success");updateSubtitleSourceUI();startGenericTimerTicker();}'
    : 'function startPlayer(){showStatus("هذا المشغل لم يُتحقَّق منه — إن لم يعمل، جرّب المشغل التالي من الأزرار أعلاه.","info");updateSubtitleSourceUI();startGenericTimerTicker();}';
  // Yandex: عنصر <video> أصلي — يوفّر currentTime، فترجمة AniDoa
  // المتزامنة تعمل عليه (لا مسار Dailymotion هنا).
  const yandexBootstrap = 'function startPlayer(){var v=document.getElementById("yandex_player");if(!v){tryNextPlayer("تعذر تحميل مشغل Yandex.");return;}v.addEventListener("error",function(){tryNextPlayer("تعذر تشغيل الفيديو داخل AniDoa.");});v.addEventListener("loadedmetadata",function(){showStatus("مشغل Yandex جاهز — الترجمة المتزامنة من AniDoa تعمل عليه.","success");updateSubtitleSourceUI();});setInterval(function(){if(!v||stateBusy)return;stateBusy=true;try{if(typeof v.currentTime==="number")renderCue(v.currentTime);}catch(e){}finally{stateBusy=false;}},300);if(subtitleSource)applySubtitleSource(subtitleSource);}';
  const playerBootstrap = selected && selected.playerType === "videa" ? videaBootstrap : isDirectVideo ? yandexBootstrap : genericBootstrap;
  const showSubtitleTools = (series.providerId || episode.providerId || "") === "animxin";
  // Daily Arabic already present: AI translation must not run and its
  // button/panel stay hidden (owner rule); JS re-checks track sync.
  const dailyArabic = players.some((p) => p && p.hasArabicTrack && p.dailymotionVideoId);
  const body =
    '<a class="btn small ghost" href="' + (series.providerId && series.sourceUrl ? "/series?provider=" + encodeURIComponent(series.providerId) + "&url=" + encodeURIComponent(series.sourceUrl) : "/series?playlist=" + encodeURIComponent(series.playlistId)) + '" style="margin-top:16px;display:inline-block">← العودة إلى صفحة المسلسل</a>' +
    seriesHeroHtml(series, episode, eps, current) +
    primaryNotice +
    '<div class="player-wrap">' + playerMarkup +
    '<div class="subtitle-overlay" id="subtitleOverlay" aria-live="off"><span id="subtitleText" style="display:none"></span></div></div>' +
    playerChoices +
    '<div id="subStatus" class="alert info show" style="margin-top:12px">' + (selected ? "جارٍ تشغيل مشغل المصدر..." : escapeHtml(noPlayerMessage)) + "</div>" +
    (showSubtitleTools ? '<div class="controls">' +
    '<div class="controls-row"><span class="controls-label">مصدر الترجمة</span><button class="chip" id="srcDmBtn" type="button" disabled>التلقائية من Dailymotion</button><button class="chip" id="srcAiBtn" type="button"' + (dailyArabic ? ' style="display:none"' : "") + '>ترجمة AniDoa</button><span id="srcNote" class="subtitle"></span></div>' +
    '<div class="controls-row"><span class="controls-label">الترجمة العربية</span><button class="chip" id="fontDown" type="button">− تصغير</button><button class="chip" id="fontUp" type="button">+ تكبير</button><button class="chip" id="syncMinus" type="button">− 0.5 ثانية</button><span id="syncLabel" class="sync-value">0.0s</span><button class="chip" id="syncPlus" type="button">+ 0.5 ثانية</button><button class="chip" id="timerPlayBtn" type="button" style="display:none">▶ تشغيل الترجمة</button><button class="chip" id="timerResetBtn" type="button" style="display:none">↺ من البداية</button><button class="chip" id="timerStallBtn" type="button" style="display:none">⏸ الفيديو واقف؟ أوقف المؤقّت</button><span id="timerElapsed" class="sync-value" style="display:none">الوقت: 0:00</span></div>' +
    '<div class="controls-row"><button class="chip" id="downloadSrtBtn" type="button" disabled>تحميل الترجمة (.srt)</button><span class="subtitle">المشاهدة داخل AniDoa من مشغل المصدر المختار</span></div>' +
    "</div>" +
    '<div class="panel" id="manualBox"' + (dailyArabic ? ' style="display:none"' : "") + '><h2>ترجمة عربية بالذكاء الاصطناعي</h2><p class="subtitle">لو المشغل لا يوفر مساراً عربياً، ارفع ملف SRT أو VTT باللغة الإنجليزية ليحوّله AniDoa إلى ترجمة عربية متزامنة.</p>' +
    '<div id="manualAlert" class="alert"></div><div class="field"><label for="srtFile">رفع ملف ترجمة</label><input class="file-input" id="srtFile" type="file" accept=".srt,.vtt,text/plain"></div>' +
    '<div class="field"><label for="srtText">أو الصق نص الترجمة</label><textarea id="srtText" rows="8" placeholder="الصق محتوى ملف SRT أو VTT هنا"></textarea></div>' +
    '<button class="btn" id="manualBtn" type="button">ترجم الآن</button></div>' : "") +
    episodeNavHtml(series, eps, current, recoveryQuery) +
    episodeGridHtml(series, eps, current, recoveryQuery, {
      // بلا نطاق مطلوب: نطاق الحلقة الحالية حتى تبقى ظاهرة في الشبكة.
      selectedRange: Number.isInteger(watchOpts.range)
        ? watchOpts.range
        : Math.floor(current / EPISODE_PAGE_SIZE) + 1,
      rangeHref: ((page) => {
        const base =
          (typeof watchOpts.rangeBaseUrl === "string" && watchOpts.rangeBaseUrl) ||
          "/watch?playlist=" + encodeURIComponent(series.playlistId) +
            "&episode=" + encodeURIComponent(episode.videoId);
        return base + (base.includes("?") ? "&" : "?") + "range=" + page;
      }),
    });

  const script =
    "<script>\n" +
    "var CURRENT_VIDEO_ID = " + safeJsonForHtml(episode.videoId) + ";\n" +
    "var PLAYLIST_ID = " + safeJsonForHtml(series.playlistId) + ";\n" +
    "var SERIES_TITLE = " + safeJsonForHtml(series.title || "") + ";\n" +
    "var PROVIDER_ID = " + safeJsonForHtml(series.providerId || episode.providerId || "") + ";\n" +
    "var RECOVERY_QUERY = " + safeJsonForHtml(recoveryQuery) + ";\n" +
    "var PLAYERS = " + safeJsonForHtml(players) + ";\n" +
    "var CURRENT_PLAYER_INDEX = " + selectedIndex + ";\n" +
    "var subtitles = []; var offset = 0; var fontSize = 20; var currentPlayer = null; var stateBusy = false; var lastText = \"\";\n" +
    "var timerBase = 0; var timerStartedAt = 0; var timerRunning = false; var timerInterval = null; var genericPlayerLoaded = false;\n" +
    "var SUBSRC_KEY = \"anidoa_subsrc_v2_\";\n" +
    "var subtitleSource = null; var overlayEnabled = false; var playerHasArabic = (PLAYERS[CURRENT_PLAYER_INDEX] && PLAYERS[CURRENT_PLAYER_INDEX].hasArabicTrack === true); var subtitleSourceResolved = false; var tickCount = 0;\n" +
    "function showStatus(message, kind) { var el=document.getElementById(\"subStatus\"); el.textContent=message; el.className=\"alert show \"+(kind||\"info\"); }\n" +
    "function onEl(id,ev,fn){var el=document.getElementById(id);if(el)el.addEventListener(ev,fn);}\n" +
    "var WIT_CLIENT_URL = " + safeJsonForHtml(witClientEpisodeUrl(series, episode, current)) + ";\n" +
    "function playerKeyOf(p){if(!p)return '';return p.playerType+':'+(p.dailymotionVideoId||p.videaVideoId||p.okruVideoId||p.rumbleVideoId||p.odyseeVideoId||p.yandexVideoId||p.embedUrl||'');}\n" +
    "var PLAYER_DEFERRED = " + (deferPlayer ? "true" : "false") + ";\n" +
    "function isBadDefaultJs(p){if(!p)return true;var hay=((p.serverName||'')+' '+(p.label||'')+' '+(p.embedUrl||'')).toLowerCase();if(p.blocked||/share4max|mp4upload|megamax/.test(hay))return true;if(hay.indexOf('mega'+'.nz')>=0||/^mega(\\s*\\d*)?$/.test(p.serverName||'')||p.label==='Mega')return true;if(p.playerType==='okru'||hay.indexOf('ok.ru')>=0)return true;return false;}\n" +
    "function activateDeferredPlayer(){if(!PLAYER_DEFERRED)return;PLAYER_DEFERRED=false;var f=document.getElementById('generic_player_iframe')||document.getElementById('videa_player_iframe');if(f&&f.getAttribute('data-src')){f.src=f.getAttribute('data-src');f.removeAttribute('data-src');}if(typeof startPlayer==='function')startPlayer();}\n" +

    "function witSlugEp(){try{var parts=new URL(WIT_CLIENT_URL).pathname.split('/').filter(Boolean);return {slug:parts[1]||'',ep:parts[2]||''};}catch(e){return {slug:'',ep:''};}}\n" +
    "function addWitChips(urls,labelPrefix,autoplay){var row=document.getElementById('playerChipsRow');if(!row||!urls.length)return false;urls.slice(0,8).forEach(function(u,i){var b=document.createElement('button');b.className='chip wit-client-chip';b.type='button';b.textContent=labelPrefix+' '+(i+1);b.addEventListener('click',function(){playWitClient(u,b);});row.appendChild(b);});var cur=PLAYERS[CURRENT_PLAYER_INDEX];if(autoplay&&(!cur||isBadDefaultJs(cur))){var first=row.querySelector('.wit-client-chip');if(first)first.click();return true;}var note=document.getElementById('playerNote');if(note)note.textContent+=' سيرفرات WIT الأصلي جاهزة — أزرارها فوق.';return true;}\n" +
    "function witBridgePlayersFromHash(){try{var m=location.hash.match(/witPlayers=([^&]+)/);if(!m)return [];var arr=JSON.parse(decodeURIComponent(m[1]));if(!Array.isArray(arr))return [];return arr.filter(function(u){try{var x=new URL(u);return x.protocol==='https:'&&x.hostname==='witanime.site'&&/^\\/watch\\/stream-gate\\//.test(x.pathname);}catch(e){return false;}}).slice(0,8);}catch(e){return [];}}\n" +
    "function showWitBridgeNeeded(){var row=document.getElementById('playerChipsRow');if(row&&!row.querySelector('.wit-bridge-chip')){var b=document.createElement('button');b.className='chip wit-bridge-chip';b.type='button';b.textContent='WIT • جلب السيرفرات من متصفحك';b.addEventListener('click',function(){var ret=location.origin+location.pathname+location.search;window.open(WIT_CLIENT_URL+'?anidoa_return='+encodeURIComponent(ret),'_blank','noopener');showStatus('افتح حلقة WIT ثم شغّل جسر AniDoa هناك لترجع السيرفرات وتشتغل هنا.','info');});row.appendChild(b);var a=document.createElement('a');a.className='chip';a.href='/wit-bridge.user.js';a.textContent='تثبيت جسر WIT';row.appendChild(a);}showStatus('WIT يرفض التضمين ويحجب الخادم، والمتصفح ممنوع من قراءته عبر CORS. جسر AniDoa من متصفحك هو الطريق المشروع الوحيد بمصدر WIT وحده.','error');}\n" +
    "function loadWitClientPlayers(){if(!WIT_CLIENT_URL||window.__witClientTried)return;window.__witClientTried=true;var bridged=witBridgePlayersFromHash();if(bridged.length){try{history.replaceState(null,'',location.pathname+location.search);}catch(e){}addWitChips(bridged,'WIT',true);return;}var se=witSlugEp();var ctl=(typeof AbortController!=='undefined')?new AbortController():null;var timer=ctl?setTimeout(function(){try{ctl.abort();}catch(e){}},20000):null;fetch('/api/wit/servers?slug='+encodeURIComponent(se.slug)+'&ep='+encodeURIComponent(se.ep),{signal:ctl?ctl.signal:undefined}).then(function(r){if(timer)clearTimeout(timer);return r.json();}).then(function(data){var urls=((data&&data.players)||[]).map(function(p){return p.embedUrl;}).filter(Boolean);if(urls.length){addWitChips(urls,'WIT',true);return;}showWitBridgeNeeded();}).catch(function(){if(timer)clearTimeout(timer);showWitBridgeNeeded();});}\n" +
    "function playWitClient(url,btn,isWitPage){var wrap=document.querySelector('.player-wrap');if(!wrap)return;var f=document.getElementById('generic_player_iframe');if(!f){wrap.innerHTML='<iframe id=\"wit_client_iframe\" title=\"WIT player\" sandbox=\"allow-scripts allow-same-origin allow-forms allow-presentation\" allow=\"autoplay; fullscreen; picture-in-picture\" allowfullscreen style=\"width:100%;aspect-ratio:16/9;border:0;background:#000\"></iframe><div class=\"subtitle-overlay\" id=\"subtitleOverlay\" aria-live=\"off\"><span id=\"subtitleText\" style=\"display:none\"></span></div>';f=document.getElementById('wit_client_iframe');}f.removeAttribute('data-src');f.style.aspectRatio=isWitPage?'3/4':'16/9';f.style.minHeight=isWitPage?'560px':'';f.src=url;document.querySelectorAll('#playerChipsRow .chip').forEach(function(c){c.classList.remove('active');});if(btn)btn.classList.add('active');showStatus('يُعرض سيرفر WIT الأصلي داخل AniDoa.','success');}\n" +
    "function tryNextPlayer(message) {\n" +
    "  timerBase=0;timerRunning=false;updateTimerButtons();\n" +
    "  var next = CURRENT_PLAYER_INDEX + 1;\n" +
    "  if (next < PLAYERS.length) {\n" +
    "    showStatus((message || \"هذا المشغل لا يعمل.\") + \" جرّب المشغل التالي تلقائياً...\", \"info\");\n" +
    "    setTimeout(function () {\n" +
    "      window.location.href = \"/watch?playlist=\" + encodeURIComponent(PLAYLIST_ID) + \"&episode=\" + encodeURIComponent(CURRENT_VIDEO_ID) + \"&player=\" + next + \"\" + RECOVERY_QUERY;\n" +
    "    }, 1200);\n" +
    "  } else {\n" +
    "    showStatus((message || \"تعذر تشغيل الفيديو داخل AniDoa.\") + \" جرّبت كل المشغلات المتاحة — افتح صفحة المصدر.\", \"error\");\n" +
    "  }\n" +
    "}\n" +
    "function renderCue(time) { var el=document.getElementById(\"subtitleText\"); if(!overlayEnabled){ if(lastText!==\"\"){lastText=\"\";el.textContent=\"\";el.style.display=\"none\";} return; } var cue=null; var next=null; for(var i=0;i<subtitles.length;i++){if(time-offset>=subtitles[i].start && time-offset<=subtitles[i].end){cue=subtitles[i];break;} if(!next && subtitles[i].start>time-offset){next=subtitles[i];}} var text=\"\"; var gap=false; if(cue){text=cue.text;} else if(next){var remain=Math.max(0,Math.ceil(next.start-(time-offset))); if(remain<=90){text=\"⏳ الترجمة التالية بعد \"+remain+\" ث\";gap=true;} else {text=\"⏳ لا ترجمة في هذا المقطع\";gap=true;}} if(text!==lastText){lastText=text;el.textContent=text;el.style.display=text?\"inline-block\":\"none\";el.style.fontSize=(gap?Math.max(12,fontSize-4):fontSize)+\"px\";el.style.opacity=gap?\"0.65\":\"1\";}}\n" +
    "function arabicDmVideoId(){for(var i=0;i<PLAYERS.length;i++){if(PLAYERS[i].hasArabicTrack&&PLAYERS[i].dailymotionVideoId)return PLAYERS[i].dailymotionVideoId;}return \"\";}\n" +
    "function loadCachedSubtitles(){var dmId=arabicDmVideoId();var subUrl=\"/api/subtitles?videoId=\"+encodeURIComponent(CURRENT_VIDEO_ID)+\"&playlist=\"+encodeURIComponent(PLAYLIST_ID)+(dmId?\"&dmVideoId=\"+encodeURIComponent(dmId):\"\");return fetch(subUrl).then(function(r){return r.json().then(function(d){return {ok:r.ok,data:d};});}).then(function(result){if(result.ok&&Array.isArray(result.data.subtitles)){subtitles=result.data.subtitles;if(typeof result.data.offset===\"number\"&&isFinite(result.data.offset)){offset=result.data.offset;updateSync();}var dlb=document.getElementById(\"downloadSrtBtn\");if(dlb)dlb.disabled=!subtitles.length;showStatus(\"تم تحميل الترجمة العربية المحفوظة (\"+subtitles.length+\" سطراً).\",\"success\");if(subtitleSource){applySubtitleSource(subtitleSource);}else{showStatus(result.data.error||\"لا توجد ترجمة محفوظة بعد. يمكنك رفع ملف SRT أو VTT.\",\"info\");}}}).catch(function(){showStatus(\"تعذر تحميل الترجمة المحفوظة.\",\"error\");});}\n" +
    "function syncArabicFromTracks(tracks){\n  tracks=tracks||[];\n  var before=playerHasArabic;\n  playerHasArabic=playerHasArabic||tracks.indexOf(\"ar\")!==-1;\n  if(tracks.length&&tracks.indexOf(\"ar\")===-1){playerHasArabic=false;}\n  if(playerHasArabic!==before){updateSubtitleSourceUI();}\n}\n" +
    "function isGenericIframePlayer(){var p=PLAYERS[CURRENT_PLAYER_INDEX];return !!p&&(p.playerType===\"okru\"||p.playerType===\"rumble\"||p.playerType===\"odysee\"||p.playerType===\"embed\");}\n" +
    "function timerNow(){return timerBase+(timerRunning?(Date.now()-timerStartedAt)/1000:0);}\n" +
    "function formatTimerElapsed(s){s=Math.max(0,Math.floor(s));var m=Math.floor(s/60);var ss=s%60;return m+\":\"+(ss<10?\"0\":\"\")+ss;}\n" +"function updateTimerElapsed(){var el=document.getElementById(\"timerElapsed\");if(el)el.textContent=\"الوقت: \"+formatTimerElapsed(timerNow());}\n" +"function startGenericTimerTicker(){if(timerInterval||!isGenericIframePlayer()||!genericPlayerLoaded)return;timerInterval=setInterval(function(){if(overlayEnabled)renderCue(timerNow());updateTimerElapsed();},300);}\n" +
    "function updateTimerButtons(){var play=document.getElementById(\"timerPlayBtn\"),reset=document.getElementById(\"timerResetBtn\"),stall=document.getElementById(\"timerStallBtn\"),elapsed=document.getElementById(\"timerElapsed\"),show=isGenericIframePlayer()&&subtitles.length>0&&subtitleSource===\"ai\";if(play)play.style.display=show?\"\":\"none\";if(reset)reset.style.display=show?\"\":\"none\";if(stall)stall.style.display=show?\"\":\"none\";if(elapsed)elapsed.style.display=show?\"\":\"none\";if(play)play.textContent=timerRunning?\"⏸ إيقاف الترجمة مؤقتاً\":\"▶ تشغيل الترجمة\";updateTimerElapsed();}\n" +
    "function arabicDmPlayerLabel(){for(var i=0;i<PLAYERS.length;i++){if(PLAYERS[i].hasArabicTrack&&PLAYERS[i].dailymotionVideoId)return \"مشغل Dailymotion رقم \"+(i+1);}return \"\";}\n" +
    "function applySubtitleSource(source){\n" +
    "  subtitleSource=source;\n" +
    "  var dmBtn=document.getElementById(\"srcDmBtn\"),aiBtn=document.getElementById(\"srcAiBtn\"),note=document.getElementById(\"srcNote\");\n" +
    "  if(dmBtn)dmBtn.classList.toggle(\"active\",source===\"dm\");\n" +
    "  if(aiBtn)aiBtn.classList.toggle(\"active\",source===\"ai\");\n" +
    "  if(source===\"dm\"){\n" +
    "    overlayEnabled=false;renderCue(0);\n" +
    "    try{if(currentPlayer&&currentPlayer.setSubtitles)currentPlayer.setSubtitles(\"ar\");}catch(e){}\n" +
    "    if(note)note.textContent=\"الترجمة التلقائية من Dailymotion مفعّلة — مضبوطة على الفيديو نفسه.\";\n" +
    "    showStatus(\"الترجمة العربية التلقائية من Dailymotion مفعّلة.\",\"success\");\n" +
    "  }else{\n" +
    "    overlayEnabled=true;\n" +
    "    try{if(currentPlayer&&currentPlayer.setSubtitles){try{currentPlayer.setSubtitles(null);}catch(e){try{currentPlayer.setSubtitles(\"\");}catch(e2){}}}}catch(e){}\n" +
    "    if(isGenericIframePlayer()){startGenericTimerTicker();}\n" +
    "    if(note)note.textContent=isGenericIframePlayer()?(subtitles.length?(\"ترجمة AniDoa بمؤقّت يدوي — اضغط «تشغيل الترجمة» مع بدء الفيديو، واضبط بـ ± 0.5 ثانية. إن تجمّد الفيديو أو بقي عند 0:00 فالمؤقّت يعرض سطوراً بلا مزامنة — أوقفه وجرّب المشغل التالي.\"+(arabicDmPlayerLabel()?\" للترجمة المدمجة جرّب \"+arabicDmPlayerLabel()+\" (عربي ✓).\":\"\")):\"لا توجد ترجمة AniDoa محفوظة لهذه الحلقة — ارفع ملف SRT من الأسفل لترجمته.\"):(!playerHasArabic&&subtitles.length)?\"المشغل الحالي لا يوفر مساراً عربياً — ترجمة AniDoa مفعّلة بدلاً منه.\":(subtitles.length?\"ترجمة AniDoa مفعّلة (مترجمة بالذكاء الاصطناعي).\":\"لا توجد ترجمة AniDoa محفوظة بعد.\");\n" +
    "    if(isGenericIframePlayer()&&subtitles.length){showStatus(\"ترجمة AniDoa جاهزة — اضغط «تشغيل الترجمة» مع بدء الفيديو.\",\"success\");}\n" +
    "    else if(PROVIDER_ID===\"witanime\"){showStatus(\"المشغل يعمل. لا يوجد مسار عربي مدمج؛ يمكنك ترجمة ملف SRT من الأسفل.\",\"info\");}\n" +
    "    else{showStatus(subtitles.length?\"ترجمة AniDoa العربية مفعّلة.\":\"المشغل يعمل. لا توجد ترجمة AniDoa محفوظة بعد.\",\"success\");}\n" +
    "  }\n" +
    "  updateTimerButtons();\n" +
    "}\n" +
    "function setSubtitleSource(source){\n" +
    "  if(source===\"dm\"&&!playerHasArabic)return;\n" +
    "  subtitleSourceResolved=true;\n" +
    "  try{localStorage.setItem(SUBSRC_KEY+PLAYLIST_ID,source);}catch(e){}\n" +
    "  applySubtitleSource(source);\n" +
    "}\n" +
    "function resolveSubtitleSource(){\n" +
    "  if(subtitleSourceResolved)return;\n" +
    "  var preferred=null;\n" +
    "  try{preferred=localStorage.getItem(SUBSRC_KEY+PLAYLIST_ID);}catch(e){}\n" +
    "  var source=\"ai\";\n" +
    "  if(playerHasArabic)source=\"dm\";\n" +
    "  subtitleSourceResolved=true;\n" +
    "  try{localStorage.setItem(SUBSRC_KEY+PLAYLIST_ID,source);}catch(e){}\n" +
    "  applySubtitleSource(source);\n" +
    "}\n" +
    "function updateSubtitleSourceUI(){\n" +
    "  var dmBtn=document.getElementById(\"srcDmBtn\");\n" +
    "  if(dmBtn)dmBtn.disabled=!playerHasArabic;\n" +
    "  var aiBtn=document.getElementById(\"srcAiBtn\");if(aiBtn)aiBtn.style.display=playerHasArabic?\"none\":\"\";var manualBox=document.getElementById(\"manualBox\");if(manualBox)manualBox.style.display=playerHasArabic?\"none\":\"\";\n" +
    "  resolveSubtitleSource();\n" +
    "}\n" +
    playerBootstrap + "\n" +
    "onEl('fontUp','click',function(){fontSize=Math.min(36,fontSize+2);document.getElementById('subtitleText').style.fontSize=fontSize+'px';});\n" +
    "onEl('fontDown','click',function(){fontSize=Math.max(12,fontSize-2);document.getElementById('subtitleText').style.fontSize=fontSize+'px';});\n" +
    "function updateSync(){var el=document.getElementById('syncLabel');if(el)el.textContent=(offset>=0?'+':'')+offset.toFixed(1)+'s';}\n" +
    "onEl('syncPlus','click',function(){offset=Math.round((offset+0.5)*10)/10;updateSync();});\n" +
    "onEl('syncMinus','click',function(){offset=Math.round((offset-0.5)*10)/10;updateSync();});\n" +
    "onEl('timerPlayBtn','click',function(){if(timerRunning){timerBase=timerNow();timerRunning=false;}else{if(isGenericIframePlayer()&&!genericPlayerLoaded){showStatus(\"المشغل لم يكتمل تحميله بعد — انتظر ثانية ثم اضغط «تشغيل الترجمة» مجدداً.\",\"info\");return;}timerStartedAt=Date.now();timerRunning=true;startGenericTimerTicker();showStatus(\"المؤقّت يدوي — يعمل فقط بينما الفيديو يعمل؛ أوقفه إن توقّف الفيديو أو بقي عند 0:00.\",\"info\");}updateTimerButtons();});\n" +
    "onEl('timerResetBtn','click',function(){timerBase=0;timerStartedAt=Date.now();renderCue(0);updateTimerElapsed();});\n" +"onEl('timerStallBtn','click',function(){if(!timerRunning){showStatus(\"المؤقّت متوقف أصلاً — اضغط «تشغيل الترجمة» عندما يعود الفيديو للعمل.\",\"info\");return;}timerBase=timerNow();timerRunning=false;updateTimerButtons();showStatus(\"أُوقف المؤقّت عند \"+formatTimerElapsed(timerBase)+\" — اضغط «تشغيل الترجمة» عندما يعود الفيديو للعمل.\",\"info\");});\n" +"var genericIframe=document.getElementById('generic_player_iframe');if(genericIframe){genericIframe.addEventListener('load',function(){genericPlayerLoaded=true;startGenericTimerTicker();showStatus('تم تحميل المشغل — اضغط تشغيل، وإن لم يعمل جرّب المشغل التالي.','info');});}\n" +
    "document.addEventListener('visibilitychange',function(){if(document.hidden&&timerRunning){timerBase=timerNow();timerRunning=false;updateTimerButtons();showStatus(\"أُوقف المؤقّت لأن التبويب لم يعد ظاهراً — اضغط «تشغيل الترجمة» عند العودة.\",\"info\");}});\n" +
    "onEl('srcDmBtn','click',function(){setSubtitleSource('dm');});\n" +
    "onEl('srcAiBtn','click',function(){setSubtitleSource('ai');if(!subtitles.length){showStatus('جارٍ جلب ملف الترجمة وترجمته بالذكاء الاصطناعي — قد يستغرق دقيقة...','info');var dmId=arabicDmVideoId();var dmIds=PLAYERS.filter(function(p){return p.dailymotionVideoId;}).map(function(p){return p.dailymotionVideoId;}).join(',');fetch('/api/subtitles?translate=1&videoId='+encodeURIComponent(CURRENT_VIDEO_ID)+'&playlist='+encodeURIComponent(PLAYLIST_ID)+(dmId?'&dmVideoId='+encodeURIComponent(dmId):'')+(dmIds?'&dmVideoIds='+encodeURIComponent(dmIds):'')).then(function(r){return r.json().then(function(d){return {ok:r.ok,data:d};});}).then(function(result){if(result.ok&&Array.isArray(result.data.subtitles)&&result.data.subtitles.length){subtitles=result.data.subtitles;if(typeof result.data.offset==='number'&&isFinite(result.data.offset)){offset=result.data.offset;updateSync();}var dl=document.getElementById('downloadSrtBtn');if(dl)dl.disabled=false;applySubtitleSource('ai');showStatus('تمت الترجمة ('+subtitles.length+' سطراً) — متزامنة مع الفيديو.','success');}else{showStatus(result.data.error||'تعذّرت الترجمة لهذه الحلقة.','error');}}).catch(function(){showStatus('تعذّرت الترجمة — حاول مجدداً.','error');});}});\n" +
    "onEl('srtFile','change',function(e){var file=e.target.files&&e.target.files[0];if(!file)return;var reader=new FileReader();reader.onload=function(){document.getElementById('srtText').value=String(reader.result||'');};reader.readAsText(file);});\n" +
    "var nextPlayerBtn=document.getElementById('nextPlayerBtn'); if(nextPlayerBtn){nextPlayerBtn.addEventListener('click',function(){tryNextPlayer('');});}\n" +
    "onEl('manualBtn','click',async function(){var btn=this;var alert=document.getElementById('manualAlert');var text=document.getElementById('srtText').value.trim();if(!text||text.length<10){alert.className='alert show error';alert.textContent='ارفع ملف SRT أو الصق الترجمة أولاً.';return;}btn.disabled=true;btn.textContent='جارٍ الترجمة...';try{var response=await fetch('/api/translate-manual',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({videoId:CURRENT_VIDEO_ID,playlistId:PLAYLIST_ID,srtText:text})});var data=await response.json();if(!response.ok)throw new Error(data.error||'فشلت الترجمة.');subtitles=Array.isArray(data.subtitles)?data.subtitles:[];var dlb2=document.getElementById('downloadSrtBtn');if(dlb2)dlb2.disabled=!subtitles.length;alert.className='alert show success';alert.textContent='تمت ترجمة الملف وحفظه ('+subtitles.length+' سطراً).';showStatus('الترجمة العربية جاهزة ومتزامنة مع الفيديو.','success');}catch(error){alert.className='alert show error';alert.textContent=error.message||'فشلت الترجمة.';}finally{btn.disabled=false;btn.textContent='ترجم الآن';}});\n" +
    "onEl('downloadSrtBtn','click',function(){if(!subtitles.length)return;var lines=[];function stamp(s){var ms=Math.max(0,Math.round(s*1000));var h=Math.floor(ms/3600000);var m=Math.floor((ms%3600000)/60000);var sec=Math.floor((ms%60000)/1000);var milli=ms%1000;return String(h).padStart(2,'0')+':'+String(m).padStart(2,'0')+':'+String(sec).padStart(2,'0')+','+String(milli).padStart(3,'0');}subtitles.forEach(function(cue,i){lines.push(String(i+1),stamp(cue.start+offset)+' --> '+stamp(cue.end+offset),cue.text,'');});var blob=new Blob(['\\uFEFF'+lines.join('\\n')],{type:'text/plain;charset=utf-8'});var url=URL.createObjectURL(blob);var a=document.createElement('a');a.href=url;a.download='AniDoa-'+CURRENT_VIDEO_ID+'.srt';a.click();URL.revokeObjectURL(url);});\n" +
    "function markWatchedEpisode(){try{var last=localStorage.getItem('anidoa_last_'+PLAYLIST_ID);if(!last)return;var btn=document.querySelector('.ep-num-btn[data-video=\""+'"+last+"'+"\"]');if(btn)btn.classList.add('watched');}catch(e){}}\n" +
    "markWatchedEpisode();\n" +
    "try{updateSubtitleSourceUI();}catch(e){}\n" +
    "try{if(PROVIDER_ID==='animxin')loadCachedSubtitles();}catch(e){}\n" +
    "if(PLAYER_DEFERRED){showStatus(\"جارٍ تشغيل مشغل المصدر...\",\"info\");}else if(typeof startPlayer===\"function\"){startPlayer();}else{showStatus(\"تعذر تهيئة المشغل.\",\"error\");}\n" +
    "try{loadWitClientPlayers();}catch(e){}\n" +
    "</script>";

  return layout(series.title || "مشاهدة", body, script, "", watchOpts.user || null);
}
