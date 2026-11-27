# Motif

A chess opening **repertoire trainer** you host yourself. Drill your lines move
by move on a board or blindfold, attach flashcards to the moves you keep
forgetting, and let spaced repetition decide what to review and when. It installs
as an app (PWA), works offline, and keeps everything in your browser — with
**optional** passphrase sync so the same repertoire follows you across devices.

[![Deploy to Netlify](https://www.netlify.com/img/deploy/button.svg)](https://app.netlify.com/start/deploy?repository=https://github.com/rsljr/motif)

> One click deploys your own private copy to Netlify. During setup it asks for a
> `MOTIF_KEY` — a passphrase that protects cross-device sync. Pick four random
> words. (Leave it blank and the app still works fully; it just stays on one
> device.)

## Features

- **Repertoire by line** — paste PGN or type moves; the app plays your opponent's
  replies and quizzes you on your moves.
- **Variations, grouped** — cluster sidelines into named groups and drill a whole
  group, a single variation, or the entire line (main + every variation) at once.
- **Collections** — organise lines into folders, each with at-a-glance stats
  (recall, due count, accuracy).
- **Flashcards** — attach a prompt to any move for the ideas you need words for,
  not just the move.
- **Spaced repetition (FSRS)** — each variation is scheduled independently; set a
  per-line or per-variation **priority** so critical lines come back more often.
- **Blindfold mode** and **spoken opponent moves** (the browser reads them aloud).
- **Dashboard** — readiness, a sharpness target, a 7-day review forecast, and
  accuracy.
- **Optional cross-device sync** — one passphrase, last-write-wins merge per line,
  deletions carried as tombstones. No accounts, no database to run.

## Deploy

### Option A — one click

Use the **Deploy to Netlify** button above. It forks this repo into your GitHub,
creates a Netlify site, builds it, and prompts for `MOTIF_KEY`. Done.

### Option B — command line

You need [Node](https://nodejs.org) and the Netlify CLI.

```bash
git clone https://github.com/rsljr/motif.git
cd motif
npm install                      # pulls @netlify/blobs (the sync function needs it)

npm install -g netlify-cli       # once
netlify login                    # once
netlify init                     # create/link a Netlify site
netlify deploy --prod            # publishes deploy/ + the /api/sync function
```

Then set the passphrase:

1. Netlify dashboard → **Site configuration → Environment variables → Add a
   variable**: `MOTIF_KEY` = a long passphrase (four random words works well).
   Treat it like a password — it protects your repertoire.
2. Re-deploy once so the function picks it up: `netlify deploy --prod`.

Netlify Blobs (the storage) needs no setup; it's provisioned automatically the
first time the function writes. If `/api/sync` returns `not-configured`,
`MOTIF_KEY` isn't set on the site yet.

> **Why not Netlify Drop?** Motif 2 ships a serverless function for sync, and
> drag-and-drop deploys can't include functions. If you only want the trainer
> with no sync, you can still deploy by either method — just don't set `MOTIF_KEY`.

### Run it locally

```bash
npx serve deploy          # or: python3 -m http.server -d deploy 8080
```

Open the printed URL. Everything works except sync (there's no function running
locally).

## Turn sync on (per device)

Open the site → **Backup** tab → **Set up sync** → enter the passphrase. The first
device pushes your current repertoire up; the others pull and merge. The panel
shows `Synced · just now`, `Changes waiting to sync`, or an error.

**One thing to know:** the sync unit is the whole line. Edit the *same* line on
two devices before they sync and the newer save wins that line; edits to
*different* lines always merge. For a single user this collision is rare.

## Project layout

```
motif/
  deploy/              pre-built static site (index.html, sw.js, icons, manifest)
  netlify/functions/   sync.mjs      the /api/sync endpoint
  netlify/lib/         store.mjs     Netlify Blobs wrapper
  shared/              sync.js       merge logic (inlined into index.html at build)
  src/                 motif.template.html   the source template
  build_motif.py       injects sync.js, regenerates sw.js
  netlify.toml         publish=deploy, functions dir, shared/** bundled
  test/                test_sync.mjs (merge) + test_boot.mjs (client wiring)
```

The merge code that runs in the browser and in the function is the **same file**
(`shared/sync.js`), inlined into the page at build time so both sides always
agree.

## Develop

Edit `src/motif.template.html` (the whole app) or `shared/sync.js` (the merge),
then rebuild:

```bash
python3 build_motif.py      # writes deploy/index.html + a fresh sw.js cache version
netlify deploy --prod
```

The service-worker version is stamped on every build, so every device updates on
its next load.

## Test

```bash
npm test
# or individually:
MOTIF_KEY=test-pass node test/test_sync.mjs   # merge tests vs the real handler
node test/test_boot.mjs                        # client-wiring checks in jsdom
```

## License

[MIT](LICENSE) © Ronei Leonel
