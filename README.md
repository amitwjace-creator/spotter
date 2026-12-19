# Spotter: your coach inside Hevy

Spotter is an entry for the Hevy Labs competition, in the AI and Agents category. You pick a routine, and Spotter leaves a short coaching note on each exercise with the weight and reps to aim for next time, worked out from your workout history. After every workout you save from that routine, it updates the notes. It never changes your sets, weights or reps: you decide whether to follow the suggestion.

There is nothing to install. Spotter is a small server that talks to the Hevy API, plus one web page where you connect your Hevy account, pick routines, undo Spotter's last change, or disconnect.

Spotter is an independent project. It is not made, run or endorsed by Hevy.

## What it does

1. You connect your Hevy account on Spotter's page and pick the routines Spotter may change.
2. **First fill:** right away, Spotter reads your history for each exercise in a picked routine, takes your latest session of it, and writes a "Spotter:" note with next time's weight and reps into the routine. So the notes are there on your very first workout with Spotter. Exercises with no history are left as they are.
3. You train from that routine in Hevy and save the workout as usual. Hevy tells Spotter's server about it (the `workout.created` webhook).
4. Spotter compares the workout with your history, works out next time's weight and reps in code, and updates its notes in the routine. Workouts from routines you didn't pick are ignored.

An example note: *"Spotter: Great work, you hit 12 reps on every set at 10 kg. Move up to 11 kg next time and start again at 8 reps."*

## How it works: code does the math, AI only writes the words

- **The numbers come from code** (`src/targets.js`). In a first fill the starting point is your latest session of each exercise in the last 180 days. Spotter uses double progression in an 8 to 12 rep range: when every working set at the top weight reaches 12 reps, the weight goes up (1 kg under 20 kg, 2.5 kg from 20 kg) and reps start again at 8. Otherwise the weight stays and the target is one more rep. For assisted exercises the weight is help, so progress means less of it. A personal record is spotted with the Epley one-rep-max estimate.
- **The AI only rewords the note** (`src/coach.js`). Cloudflare Workers AI (IBM Granite 4.0 H Micro) gets the code's facts, including how the session went, and writes two short sentences.
- **Every AI note is checked before it is used.** It must start with "Spotter:", fit on one line, contain the next weight and reps, and contain no number the code didn't compute. Praise must match the facts too: if the lifter is not at the top of the range yet, words like "nailed" or "crushed" are rejected. If any check fails, or the AI is slow or down, Spotter writes the plain template note instead. A bad AI answer can never change a suggested number.

## Safety design: you stay in control of every change

- **Only routines you pick.** Spotter changes a routine only after you pick it on the page, and you can unpick it any time. A workout from any other routine, or not started from a routine, changes nothing. Spotter never creates or deletes routines; the API client has no create or delete call.
- **Only what it has facts for.** After a workout, Spotter changes only the exercises you did that day; in a first fill, only the exercises you have history for. In each it changes only its own "Spotter:" line. Your sets, weights and reps, your own note lines, exercise order, rest times, other exercises, the title and the folder stay as they were.
- **Pinned notes kept.** Hevy stores exercise notes as pinned notes. Spotter sends every pinned note back word for word and in order, and replaces only its own "Spotter:" note. (A routine save through the API gives pinned notes new ids and dates; that can't be avoided.)
- **A copy before every write, and Undo.** Before each write Spotter saves the routine exactly as it was. The web page shows the last change and an Undo button that puts the routine back. The last 5 changes are kept, so you can undo several in a row.
- **Protected routines.** `PROTECTED_ROUTINE_IDS` lists routines Spotter never writes to, for any account. They show on the page but can't be picked.
- **Allow-list.** `WRITE_ALLOWLIST` limits an account to a list of routines. The builder uses it so that on their own account only a demo routine can be picked. The server checks both lists again when a pick is saved and before every write, whatever the page sends.
- **Disconnect.** One button deletes your sign-in tokens and undo copies, and Spotter stops changing your routines. If you remove Spotter in Hevy instead, Spotter deletes your data the next time Hevy refuses its token.
- **Web page safety.** Sign-in uses Hevy's OAuth with a one-time state value. The page keeps you signed in with an HttpOnly cookie; every button that changes something is a POST with a per-session token and an origin check. Pages are sent with a strict Content Security Policy and can't be framed.

The tests check each of these rules (`npm test`, 49 tests, no network: Hevy, KV and the AI are faked).

## Your data

- **What Spotter reads from Hevy:** your workouts and exercise history, your routines, exercise details, and your username.
- **What it keeps** (Cloudflare Workers KV): your Hevy account id, username and sign-in tokens while you're connected; which routines you picked; copies of the routines before Spotter's last 5 changes, for Undo; a sign-in cookie for 30 days; and a one-day mark per workout so a workout is never handled twice.
- **AI provider:** each note request (exercise name, weights and reps, from the workout you saved or, in a first fill, from your last session) goes to Cloudflare Workers AI, running IBM Granite. Cloudflare says it does not use this data to train models and keeps it only as long as needed to answer.
- **Deleting it:** press Disconnect on the page. To also remove Spotter's access on Hevy's side, go to Hevy's Settings, then "Apps and AI plugins".
- Spotter never sells or shares your data, and uses it only for your own coaching notes.

## Try it

Open the live page, press **Connect Hevy** and approve. Pick a routine and press **Save my pick**. Open that routine in Hevy: the exercises you've done before now have a "Spotter:" note from your history with the weight and reps to aim for. Your sets are unchanged. Train from it and save the workout; within a few seconds the notes are updated. The page shows each change and lets you undo it.

## Run your own copy

You need Node.js 22.19 or newer and a free Cloudflare account.

1. Download this repository and open the folder in a terminal. Run `npm install`.
2. Copy `wrangler.example.toml` to `wrangler.toml`. (`wrangler.toml` is in `.gitignore`, so your own ids stay on your computer.)
3. Run `npx wrangler login`, then `npx wrangler kv namespace create SPOTTER_KV`, and paste the id it prints into `wrangler.toml`.
4. Run `npx wrangler deploy`. Open `<your worker address>/health`; it should say `ok`.
5. In the Hevy Developer Portal (developers.hevy.com), create an OAuth app:
   - Redirect URI: `https://<your worker address>/oauth/callback`
   - Webhook URL: `https://<your worker address>/hevy-webhook`
   - Scopes: `read-workout`, `modify-routine`, `read-exercise`
6. Store the client id and secret as Worker secrets, never in a file:
   `npx wrangler secret put HEVY_CLIENT_ID` and `npx wrangler secret put HEVY_CLIENT_SECRET`
7. Optional: fill in `PROTECTED_ROUTINE_IDS` and `WRITE_ALLOWLIST` in `wrangler.toml` and deploy again.
8. Run `npm test` for the tests, and `npx wrangler tail` to watch the logs while you save a workout.

For local work, copy `.dev.vars.example` to `.dev.vars` (also in `.gitignore`) and run `npm run dev`.

## Files

| File | What it does |
|---|---|
| `src/index.js` | Routes: `/`, `/connect`, `/oauth/callback`, `/hevy-webhook`, `/routines`, `/undo`, `/disconnect`, `/signout`, `/health` |
| `src/site.js` | The one-page site: signed-out and signed-in views, the routine picker, Undo, Disconnect, sign out |
| `src/fill.js` | First fill: notes for a newly picked routine, from your history |
| `src/html.js` | Page layout, styles, security headers and the data notice |
| `src/oauth.js` | Hevy sign-in, code exchange and token refresh (refresh tokens work once, so the new one is saved first) |
| `src/webhook.js` | Checks the `Hevy-Signature`, answers 200 at once, skips duplicates, then plans and writes in the background |
| `src/targets.js` | The math, the template note, and how the note is written into a routine |
| `src/coach.js` | Asks Workers AI to reword each note and checks the answer |
| `src/policy.js` | Which routines Spotter may write to: protected routines and the allow-list |
| `src/hevy.js` | Hevy API client. No create or delete; every routine update goes through the policy |
| `src/undo.js` | Puts back the routine as it was before Spotter's last change |
| `src/store.js` | KV storage: tokens, sessions, picked routines, OAuth state, duplicate marks, the change log for Undo |
| `test/spotter.test.js` | The tests |

## Known limits

- Only new workouts trigger Hevy's webhook. Editing or deleting a workout doesn't, so Spotter doesn't react to those.
- Hevy refresh tokens work once, and KV is not a lock, so two webhooks for the same person in the same instant could clash on a refresh. Duplicate workouts are already skipped, so this is rare.
- Hevy's API doesn't return a routine's overall note when reading a routine, so Spotter leaves it out of its writes.
- Hevy allows 20 routine updates per 5 minutes per account; one workout or one picked routine causes one update.

## Why Cloudflare Workers

Free, always on with no cold start (Hevy wants a `200 OK` within 5 seconds), `ctx.waitUntil` to finish the slow work after answering, KV storage and Workers AI built in, and plain JavaScript with no build step.
