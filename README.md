# Infin8 OS

**Live:** https://infin8-content-os.netlify.app

A personal OS in two sections:

- **Personal** — goals with deadlines, a daily timeline of tasks, daily non-negotiables that appear on every day at their time, a journal for the day's thoughts, and notes.
- **Content OS** — a private writing and archive space for social media content (below).

Pure black / pure white, set in Geist. Switch sections at the top of the sidebar.

## Personal

- **Today** (`#`): the day as a time grid, like Google Calendar's day view. Every task with a time is a block from its start to its end: drag it to move it, drag its top or bottom edge to change when it starts or ends, click it to edit **From / To** (to the minute, e.g. 9:22 – 10:07), or click an empty spot to add a task there. Overlapping tasks sit side by side. Non-negotiables sit at their time; "Call Sara at 3pm" lands at 3 PM, and tasks without a time go under **Anytime** (drag one onto the grid to give it a time). A "now" line marks the current time. Active goals show at the top as your daily reminder, with days left. Unfinished tasks from yesterday can be moved over in one click. The day's journal is at the bottom.
- **Non-negotiables**: add or remove them in one place. Changes apply to today and later days; past days keep their history. Each shows its last 7 days.
- **Goals**: a title, a date to reach it by, why it matters, and optionally a number to reach (e.g. 4,200 / 10,000 followers). Link any task to a goal; the goal page lists its steps.
- **Journal** and **Notes**: rich text, saved as you type.
- Shortcuts: **N** adds a task (in Content OS: a new document), **Shift N** a new note, **Ctrl K** searches notes, goals and documents.

## Content OS

A private writing and archive space for social media content, styled in the infin8scale identity. Write scripts and posts in a Google-Docs-style editor, organise them into **spaces → folders → documents**, track each piece from idea to posted, and keep an archive of everything you publish with its link and numbers.

You sign in with one private account. Your posts are kept **in your browser** (fast, works offline) and **synced to your account** in the cloud (Supabase), so clearing the browser or switching laptops never loses them. A nightly encrypted export of the database keeps one more copy (see [Restoring the database](#restoring-the-database)).

## Features

**Writing**
- Rich-text editor (TipTap/ProseMirror): headings, bold/italic/underline/strike, highlight, links, alignment, bulleted/numbered/check lists, quotes, code, dividers, images (paste, drop or upload).
- Autosave, word and character count, and **spoken time** for scripts (pace is configurable).
- Selection-aware length checks against platform limits (Instagram, X, LinkedIn). The platforms are Instagram, X, LinkedIn and Skool.
- **Templates** with ghost hints that vanish as you type: short-form script, carousel, text post (LinkedIn, X or Skool), thread, idea and note.
- **Copy as plain text** (and native ⌘C) produces one line per paragraph, so text pastes into social apps exactly as written.
- Export to Markdown with YAML front matter (Obsidian-friendly), plain text or print/PDF.
- **Teleprompter**: full-screen auto-scroll with countdown, speed, size, mirror and keyboard control.
- Focus mode, plus Sans, Serif and Mono document fonts.

**Organising**
- Unlimited spaces (icon and colour), nested folders, documents. Drag and drop to move. Right-click menus, inline rename and a Move dialog.
- Trash with cascading delete, restore (including undo from the toast) and permanent delete.
- ⌘K / Ctrl K command palette: searches titles, tags and the full text of every document, and runs commands.

**Tracking**
- Status pipeline (Idea → Drafting → Ready → Scheduled → Posted) as a drag-and-drop board.
- Calendar: drag ready posts onto a day to schedule them, or drag between days to reschedule.
- Each post records its platforms, publish date and time, live link, tags, and views, likes, comments, shares and saves, with an engagement rate.
- Overview: a greeting and your posting activity over the last six months, with your weekly streak.
- Notes (strategy, brand voice, research) stay out of the pipeline.

**Look**
- Dark-first monochrome UI built from the infin8scale mark and wordmark. Both are vectorised from the original PNGs (`src/brand/assets`) so they stay crisp and themeable.
- Light and system themes. Works on mobile.

**Keeping posts safe**
- **Account and cloud sync**: email + password sign-in. Every change uploads within seconds; other devices download it. Works offline and catches up when the connection is back. Only your account can read your rows (row-level security). The sidebar shows the sync state.
- **Nightly database export**: a GitHub Action copies the whole database every night into an encrypted file, kept for 30 days (`.github/workflows/db-export.yml`). Supabase's free plan keeps no backups of its own.

## Run it

Requires Node 20+.

```bash
npm install
```

```bash
npm run dev
```

Then open http://localhost:5173.

```bash
npm test               # unit tests (data layer, sync, text conversion, router)
npm run build          # type-check + production build into dist/
npm run preview        # serve the production build on http://localhost:4173
npm run build:preview  # single-file build for a claude.ai preview page
```

## Your data

- Your account (Supabase) holds everything. Each browser keeps a working copy in IndexedDB, so the app is fast and works offline; clearing it only means downloading again at the next sign-in.
- `npm run dev` stays local-only (no account): what you do there lives in that browser only, at that exact address. Use `npm run dev:cloud` to work against the real account setup.
- The nightly export is the safety copy. Restoring it is described below.

## Using it every day

1. Open https://infin8-content-os.netlify.app in Chrome or Edge and use **Install app** in the address bar, so it opens in its own window like a desktop app.
2. Sign in. A new account starts empty: create your first space from the sidebar.

Running it locally with `npm run build` then `npm run preview` also works, but that is a different address with its own, separate data.

## Deploy

Hosted on Netlify as `infin8-content-os` (production URL above). `netlify.toml` holds the build settings, so connecting this repository in Netlify gives automatic deploys on every push; until then, deploys upload the built `dist/` folder. `public/_headers` adds security headers (content security policy, no framing, no search indexing) and long-term caching for hashed assets.

**Don't rename the site or move it to another domain without a plan:** sign-in emails and redirects point at this address (Supabase's site URL and redirect list), and each browser's working copy is stored per address.

The build is a static site with hash routing (`#pipeline`, `#doc-<id>`), so any static host works with no rewrites. Every account gets its own private workspace — nobody else can see your posts.

`npm run build:preview` packs the app into one self-contained HTML file for a claude.ai preview page. It has no account, keeps nothing beyond that page's browser storage, and labels itself as a preview.

## Restoring the database

The nightly export (GitHub → Actions → "Nightly database export" → a run → Artifacts) is one encrypted file, `infin8-db-YYYY-MM-DD.tar.gz.gpg`, holding three SQL files:

- `schema.sql`: the app's tables, functions and access rules.
- `records.sql`: every record (spaces, documents, tasks, goals, journal, notes).
- `auth.sql`: the accounts the records belong to.

**Check a backup** (worth doing once a month): download the artifact (it comes as `db-export-N.zip`), then in a terminal in the project folder run:

```
powershell -ExecutionPolicy Bypass -File scripts\check-backup.ps1 "<path to db-export-N.zip>"
```

It asks for the `EXPORT_PASSPHRASE` (typed hidden) and shows what's inside: the accounts, the records by kind (spaces, documents, tasks…) and the newest change. Then it deletes the opened copy, because that copy holds your data and the accounts' password hashes. Add `-Keep` to keep the three `.sql` files for a restore. It uses the `gpg` that comes with Git for Windows.

By hand: unzip the artifact, then `gpg --decrypt infin8-db-YYYY-MM-DD.tar.gz.gpg > db.tar.gz` (it asks for the passphrase), then `tar -xzf db.tar.gz`.

- **Into a new Supabase project:** `psql "<new session pooler URL>" -f auth.sql`, then `-f schema.sql`, then `-f records.sql`.
- **Into the same project, after a bad delete:** restore only what is missing; ask Claude Code to do it with you, since devices that are signed in will sync the change.

The export needs two repository secrets, `SUPABASE_DB_URL` (Supabase → Connect → **Session pooler** string; the direct one can't be reached from GitHub) and `EXPORT_PASSPHRASE`. Scheduled runs only happen on the repository's default branch.

## Shortcuts

| Keys | Action |
| --- | --- |
| ⌘K / Ctrl K | Search and commands (with text selected in the editor: add a link) |
| N | New document from a template |
| ⌘S / Ctrl S | Save now |
| ⌘\ / Ctrl \ | Toggle sidebar |
| ⌘⇧F / Ctrl ⇧F | Focus mode (Esc to exit) |
| Space, ↑ ↓, + −, M, R | Teleprompter: play, speed, size, mirror, restart |

## Project layout

```
src/
  brand/        logo components + traced vector paths, original PNG assets
  lib/          data model, IndexedDB schema, repository (all writes), text/markdown
                conversion, templates, dates, router
  state/        live workspace query, UI and settings stores, high-level actions
  components/   sidebar tree, dialogs, command palette, shared UI
  editor/       document page, toolbar, details panel, teleprompter
  views/        overview, space/folder, pipeline, calendar, trash, personal/
tests/          Vitest suites for the data layer
docs/mistakes/          mistakes made while building, each turned into a rule
docs/removed-features/  features taken out, and why
CLAUDE.md       instructions every Claude Code session loads, including both logs above
```

Every write goes through `src/lib/repo.ts`, which owns the rules: cascading trash, no folder cycles, and moves across spaces that carry nested content along.

## Known limits / next steps

- Post numbers are typed in for now. Live Instagram metrics (a Metrics center fed by the official API) are planned next, after team accounts.
- No version history yet.
- Folders sort alphabetically, so prefix names (`01 Ideas`) to force an order.
