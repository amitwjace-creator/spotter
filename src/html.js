// The look of Spotter's one-page site: chalk-white like a gym whiteboard, competition-plate blue
// for actions, and one strip of yellow tape for Spotter's note, the thing the page is about.
// Plain HTML and CSS, no framework, no tracking, no outside fonts or scripts.

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

// What happens to people's data. Hevy's developer terms ask apps with AI features to say which
// AI provider gets workout data and how long it is kept, and to delete data when a connection
// ends. Sources (read Dec 18, 2026): developers.cloudflare.com/workers-ai/platform/data-usage/,
// the Granite model page, and developers.hevy.com/terms (clauses 5, 7 and 9).
// What Spotter keeps matches store.js.
export const DATA_NOTICE = `<section class="section" id="data">
  <h2>Your data</h2>
  <p><b>AI provider.</b> To word the coaching note, Spotter sends the exercise names, weights and reps from the workout you just saved (or, when you first pick a routine, from your last session of each exercise) to Cloudflare Workers AI, which runs the model (IBM Granite) on Cloudflare's own servers. No other AI company gets your data. Cloudflare says it does not use this data to train AI models and keeps it only as long as needed to write the note.</p>
  <p><b>What Spotter keeps.</b> Your Hevy account id, username and sign-in tokens while you're connected; which routines you picked; copies of your routine from before Spotter's last 5 changes, so they can be undone; a sign-in cookie for this page (30 days); and a mark that a workout was handled, deleted after one day. It keeps no other copy of your workouts, and never shares or sells your data or uses it to train AI.</p>
  <p><b>Disconnect deletes it.</b> Disconnect on this page deletes your tokens and undo copies at once, and Spotter stops working on your account. You can also remove Spotter in Hevy under Settings, "Apps and AI plugins"; if you do, please press Disconnect here too so the copies are deleted straight away.</p>
</section>`;

const CSS = `
:root{
  --chalk:#F3F5F4;--panel:#FFFFFF;--ink:#16202B;--slate:#56616D;--rule:#D8DEE3;
  --blue:#1F4FD1;--blue-ink:#163A9C;--yellow:#F4C72E;--red:#C62828;
  --head:"Bahnschrift SemiCondensed","Bahnschrift","Avenir Next Condensed","DIN Alternate","Roboto Condensed","Arial Narrow",system-ui,sans-serif;
  --body:system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;
}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--chalk);color:var(--ink);font:1rem/1.55 var(--body)}
main{max-width:40rem;margin:0 auto;padding:1.5rem 1.25rem 3rem}
main.wide{max-width:64rem}
a{color:var(--blue);text-underline-offset:.15em}
a:hover{color:var(--blue-ink)}
:focus-visible{outline:3px solid var(--blue);outline-offset:2px;border-radius:4px}
h1,h2{font-family:var(--head);font-stretch:semi-condensed;font-weight:700;letter-spacing:-.005em}
h1{font-size:clamp(2.2rem,8vw,3.4rem);line-height:1.02;margin:.6rem 0 .9rem;max-width:14ch}
h2{font-size:1.45rem;line-height:1.15;margin:0 0 .6rem}
p{margin:.6rem 0}
b{font-weight:650}
.brand{display:flex;align-items:center;gap:.55rem;font-family:var(--head);font-stretch:semi-condensed;font-weight:700;font-size:1.3rem}
.logo{width:34px;height:34px;border-radius:8px;background:var(--blue);display:flex;align-items:center;justify-content:center}
.lead{font-size:1.1rem;color:var(--ink);max-width:34rem}
.muted{color:var(--slate);font-size:.92rem}

.hero{padding:1.5rem 0 .5rem}
.hero .cta{margin:1.2rem 0 .4rem;max-width:22rem}
@media (min-width:860px){
  .hero{display:grid;grid-template-columns:1.05fr .95fr;gap:3.5rem;align-items:center;padding:3rem 0 2rem}
  .hero .sample{margin:0}
}

/* The one loud thing: a routine row as it looks in Hevy, sets untouched, Spotter's note taped on. */
.sample{background:var(--panel);border:1px solid var(--rule);border-radius:14px;padding:1.1rem 1.1rem 1rem;margin:1.5rem 0 .5rem}
.sample-head{display:flex;justify-content:space-between;align-items:baseline;gap:1rem;flex-wrap:wrap}
.sample-head b{font-family:var(--head);font-stretch:semi-condensed;font-size:1.2rem}
.sample-head span{color:var(--slate);font-size:.88rem}
.sets{width:100%;border-collapse:collapse;margin:.6rem 0 1rem;font-variant-numeric:tabular-nums}
.sets th{text-align:left;font-weight:500;color:var(--slate);font-size:.85rem;padding:.25rem 0;border-bottom:1px solid var(--rule)}
.sets td{padding:.4rem 0;border-bottom:1px solid #EEF1F3;font-size:1rem}
.sets th:first-child,.sets td:first-child{width:3rem}
.tape{position:relative;background:var(--yellow);color:var(--ink);border-radius:3px;padding:.75rem .9rem;margin:0 -.25rem;transform:rotate(-.6deg);font-size:.98rem;line-height:1.45}
.tape b{font-weight:750}
.sample figcaption{color:var(--slate);font-size:.88rem;margin-top:.9rem}

.section{border-top:1px solid var(--rule);padding:1.6rem 0 .4rem;margin:1.6rem 0 0}
main.wide .section{max-width:40rem}
.panel{background:var(--panel);border:1px solid var(--rule);border-radius:14px;padding:1.15rem 1.15rem 1rem;margin:1.2rem 0}
.panel h2{font-size:1.3rem}

.steps{list-style:none;padding:0;margin:.4rem 0 0;counter-reset:s}
.steps li{position:relative;padding:0 0 1rem 2.6rem}
.steps li::before{counter-increment:s;content:counter(s);position:absolute;left:0;top:-.05rem;width:1.8rem;height:1.8rem;border-radius:50%;border:2px solid var(--blue);color:var(--blue);font-family:var(--head);font-weight:700;font-size:1rem;display:flex;align-items:center;justify-content:center}
ul.plain{margin:.4rem 0;padding:0;list-style:none}
ul.plain li{position:relative;padding:0 0 .6rem 1.3rem}
ul.plain li::before{content:"";position:absolute;left:0;top:.62em;width:.6rem;height:3px;border-radius:2px;background:var(--blue)}

.button,button{display:inline-block;font:inherit;font-weight:650;border:0;border-radius:10px;padding:.8rem 1.25rem;min-height:3rem;cursor:pointer;text-decoration:none;text-align:center;line-height:1.4}
.primary{background:var(--blue);color:#fff}
.primary:hover{background:var(--blue-ink);color:#fff}
.secondary{background:var(--panel);color:var(--ink);border:1.5px solid var(--ink)}
.secondary:hover{background:#E9EDF0}
.danger{background:transparent;color:var(--red);border:1.5px solid var(--red)}
.danger:hover{background:#FBEDEC;color:var(--red)}
.link{background:none;color:var(--slate);padding:.4rem 0;min-height:0;font-weight:400;text-decoration:underline}
.wide{width:100%}
.row{display:flex;gap:.8rem;flex-wrap:wrap;align-items:center}
form{margin:0}

.pick{display:flex;gap:.8rem;align-items:flex-start;padding:.85rem 0;border-top:1px solid var(--rule);cursor:pointer}
.pick:first-of-type{border-top:0}
.pick input{width:1.25rem;height:1.25rem;margin-top:.15rem;accent-color:var(--blue);flex:none}
.pick .why{display:block}
.pick.off{cursor:default}
.pick.off b{color:var(--slate)}
form .pick + button{margin-top:.9rem}

.flash{border-radius:10px;padding:.8rem 1rem;margin:1rem 0;font-size:.97rem;border-left:4px solid}
.flash.ok{background:#E6F3EA;color:#14532D;border-color:#2E8B57}
.flash.info{background:#E8EEFB;color:#1B347A;border-color:var(--blue)}
.flash.bad{background:#FBEAE8;color:#8A1C14;border-color:var(--red)}
.flash .button{display:block;margin-top:.8rem;text-align:center}
code{background:#E6EAED;border-radius:4px;padding:0 .3rem;font-size:.85em;overflow-wrap:anywhere}
footer{margin-top:2.5rem;padding-top:1.2rem;border-top:1px solid var(--rule);color:var(--slate);font-size:.85rem}
`;

const LOGO = `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 9v6M6.5 6.5v11M17.5 6.5v11M21 9v6M6.5 12h11"/></svg>`;

// Shows <time> values in the visitor's own time zone. The only script on the site.
const LOCAL_TIMES = `<script>for(const t of document.querySelectorAll('time[datetime]')){const d=new Date(t.dateTime);if(!isNaN(d))t.textContent=d.toLocaleString('en-US',{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})}</script>`;

export function page(title, inner, status = 200, headers = {}, { wide = false } = {}) {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="theme-color" content="#F3F5F4">
<title>${title === 'Spotter' ? 'Spotter: your coach inside Hevy' : `Spotter: ${escapeHtml(title)}`}</title>
<meta name="description" content="Spotter writes a short coaching note with your next weight and reps into your Hevy routine after every workout.">
<style>${CSS}</style>
</head><body><main${wide ? ' class="wide"' : ''}>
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
