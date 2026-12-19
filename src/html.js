// The look of Spotter's one-page site: dark, like Hevy, with one blue accent (from the mockup).
// Plain HTML and CSS, no framework, no tracking, no outside fonts or scripts.

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

// What happens to people's data. Hevy's developer terms ask apps with AI features to say which
// AI provider gets workout data and how long it is kept, and to delete data when a connection
// ends. Sources (read Dec 18, 2026): developers.cloudflare.com/workers-ai/platform/data-usage/,
// the Granite model page, and developers.hevy.com/terms (clauses 5, 7 and 9).
// What Spotter keeps matches store.js.
export const DATA_NOTICE = `<section class="card" id="data">
  <h2>Your data</h2>
  <p><b>AI provider.</b> To word the coaching note, Spotter sends the exercise names, weights and reps from the workout you just saved (or, when you first pick a routine, from your last session of each exercise) to Cloudflare Workers AI, which runs the model (IBM Granite) on Cloudflare's own servers. No other AI company gets your data. Cloudflare says it does not use this data to train AI models and keeps it only as long as needed to write the note.</p>
  <p><b>What Spotter keeps.</b> Your Hevy account id, username and sign-in tokens while you're connected; which routines you picked; copies of your routine from before Spotter's last 5 changes, so they can be undone; a sign-in cookie for this page (30 days); and a mark that a workout was handled, deleted after one day. It keeps no other copy of your workouts, and never shares or sells your data or uses it to train AI.</p>
  <p><b>Disconnect deletes it.</b> Disconnect on this page deletes your tokens and undo copies at once, and Spotter stops working on your account. You can also remove Spotter in Hevy under Settings, "Apps and AI plugins"; if you do, please press Disconnect here too so the copies are deleted straight away.</p>
</section>`;

const CSS = `
:root{--bg:#000;--card:#1C1C1E;--line:#2C2C2E;--text:#fff;--soft:#D1D1D6;--muted:#8E8E93;--accent:#2F8CFF;--ok:#34C759;--warn:#FF9F0A;--bad:#FF453A}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font:16px/1.5 -apple-system,"SF Pro Text",system-ui,"Segoe UI",Roboto,sans-serif}
main{max-width:36rem;margin:0 auto;padding:2.5rem 1rem 3rem}
a{color:var(--accent)}
h1{font-size:2rem;line-height:1.15;margin:.5rem 0 .5rem}
h2{font-size:1.05rem;margin:0 0 .5rem}
p{margin:.5rem 0}
.brand{display:flex;align-items:center;gap:.6rem;font-weight:700;font-size:1.1rem}
.logo{width:36px;height:36px;border-radius:9px;background:var(--accent);display:flex;align-items:center;justify-content:center}
.lead{color:var(--soft);font-size:1.05rem}
.card{background:var(--card);border-radius:14px;padding:1rem 1.1rem;margin:1rem 0}
.muted{color:var(--muted);font-size:.9rem}
.steps{list-style:none;padding:0;margin:0;counter-reset:s}
.steps li{position:relative;padding:0 0 .7rem 2.2rem;color:var(--soft)}
.steps li::before{counter-increment:s;content:counter(s);position:absolute;left:0;top:0;width:1.6rem;height:1.6rem;border-radius:50%;background:#2C2C2E;color:var(--accent);font-weight:700;font-size:.85rem;display:flex;align-items:center;justify-content:center}
ul.plain{margin:.3rem 0;padding-left:1.2rem;color:var(--soft)}
.note{display:flex;gap:.6rem;background:#111113;border:1px solid var(--line);border-radius:10px;padding:.7rem .8rem;color:var(--soft);font-size:.95rem}
.note b{color:var(--text)}
.button,button{display:inline-block;font:inherit;font-weight:600;border:0;border-radius:10px;padding:.75rem 1.2rem;cursor:pointer;text-decoration:none;text-align:center}
.primary{background:var(--accent);color:#fff}
.secondary{background:#2C2C2E;color:#fff}
.danger{background:transparent;color:var(--bad);border:1px solid #4a2321}
.link{background:none;color:var(--muted);padding:.4rem 0;font-weight:400;text-decoration:underline}
.wide{width:100%}
.row{display:flex;gap:.6rem;flex-wrap:wrap;align-items:center}
form{margin:0}
.pick{display:flex;gap:.7rem;align-items:flex-start;padding:.7rem 0;border-top:1px solid var(--line);cursor:pointer}
.pick:first-of-type{border-top:0}
.pick input{width:1.2rem;height:1.2rem;margin-top:.2rem;accent-color:var(--accent);flex:none}
.pick.off{opacity:.55;cursor:default}
form .pick + button{margin-top:.8rem}
.flash{border-radius:10px;padding:.7rem .9rem;margin:1rem 0;font-size:.95rem}
.flash.ok{background:#0f2a17;color:#b8f5c8}
.flash.info{background:#0d2038;color:#bcd9ff}
.flash.bad{background:#3a1311;color:#ffc9c5}
.flash .button{display:block;margin-top:.7rem;text-align:center}
code{background:#2C2C2E;border-radius:4px;padding:0 .3rem;font-size:.85em}
footer{margin-top:2rem;color:var(--muted);font-size:.85rem}
`;

const LOGO = `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 9v6M6.5 6.5v11M17.5 6.5v11M21 9v6M6.5 12h11"/></svg>`;

// Shows <time> values in the visitor's own time zone. The only script on the site.
const LOCAL_TIMES = `<script>for(const t of document.querySelectorAll('time[datetime]')){const d=new Date(t.dateTime);if(!isNaN(d))t.textContent=d.toLocaleString('en-US',{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})}</script>`;

export function page(title, inner, status = 200, headers = {}) {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="dark">
<title>${title === 'Spotter' ? 'Spotter: your coach inside Hevy' : `Spotter: ${escapeHtml(title)}`}</title>
<meta name="description" content="Spotter writes a short coaching note with your next weight and reps into your Hevy routine after every workout.">
<style>${CSS}</style>
</head><body><main>
<div class="brand"><span class="logo">${LOGO}</span>Spotter</div>
${inner}
<footer>Spotter is an independent project made for the Hevy Labs competition. It is not made, run or endorsed by Hevy.</footer>
</main>${LOCAL_TIMES}</body></html>`;
  return new Response(html, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Frame-Options': 'DENY',
      // same-origin, not no-referrer: with no-referrer browsers send "Origin: null" on form posts.
      'Referrer-Policy': 'same-origin',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src 'self' data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
      ...headers,
    },
  });
}
