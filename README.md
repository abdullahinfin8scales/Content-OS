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
- **Version history** for every document: open it → ⋯ → **Version history**, read an older version, and restore it. See [Going back to an older version](#going-back-to-an-older-version).
- ⌘K / Ctrl K command palette: searches titles, tags and the full text of every document, and runs commands.

**Tracking**
- Status pipeline (Idea → Drafting → Ready → Scheduled → Posted) as a drag-and-drop board.
- Calendar: drag ready posts onto a day to schedule them, or drag between days to reschedule.
- Each post records its platforms, publish date and time, live link, tags, and views, likes, comments, shares and saves, with an engagement rate.
- **Overview** (`#content`): the team's dashboard. Views, accounts reached, followers, interactions, profile visits and engagement for the last 7, 30 or 90 days or 12 months, each on a chart you can read day by day; the best posts, what works by kind, and who follows you. **Full screen** (or the F key) turns it into a wall screen that keeps itself fresh.
- **Posts** (`#posts`): every post of your Instagram account with its live views, likes, comments, watch time and engagement, updated by itself. Open one for all its numbers, a chart of how they grew, and the script it came from. See [Your Instagram numbers](#your-instagram-numbers).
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

## Your team

Accounts are by invite only. The first account is the team admin.

- **Invite someone:** Settings → Team → **Invite**, enter their name and email, then **Make invite link**. Copy the link and send it to them yourself (WhatsApp, email…). Nothing is emailed for you. The link works once, for 24 hours. They open it, choose a password and get their own empty Personal and Content OS.
- **Share a space:** its ⋯ menu → **Share…** → pick **Can view** or **Can edit** for each teammate. They find it in their sidebar under **Shared with me**.
  - Editors can add and change folders and documents. What they make stays in your space.
  - Viewers can read, copy and use the teleprompter, nothing more.
  - Only you rename, share or delete the space, or delete anything in it for good.
  - Documents never move between your spaces and a teammate's.
- **Stop sharing:** set them back to **No access**. The space leaves their laptop; nothing is deleted. A teammate can also **Leave** a space from its ⋯ menu.
- **Locked out?** Settings → Team → their ⋯ → **New sign-in link**. It lets them choose a new password; use it for a forgotten password too.
- **Remove someone:** their ⋯ → **Remove from team**. They can no longer sign in, and your spaces are unshared from them. Their own data is kept: invite the same email again to bring them back.
- **Working on the same document:** you see each other type as it happens. Round badges at the top show who has it open; each person's cursor carries their colour and, while they write, their name; the status bar says "Sara is writing…". You can both write at once, even in the same line, and nothing is overwritten. Undo only takes back your own typing. Viewers watch live too. If someone loses their connection, what they typed is merged in when they are back.
- **Everything else** (new documents, titles, status, dates, sharing) shows up on the other screen within a couple of seconds, without reloading.

### Going back to an older version

1. Open the document → **⋯** → **Version history**.
2. Pick a version on the right to read it. It says who wrote it and what came next, like "Before Sara's changes".
3. **Restore this version.** It comes back for everyone who has the document open. What you had is kept as a version too, and the message offers **Undo**.

- A version is kept each time someone starts editing (their first change in 10 minutes), every 10 minutes while they write, and right before a large part is deleted.
- Title, text and pictures come back. Status, dates, platforms and tags stay as they are.
- Everything is kept for a week. After that the ones made while writing go, and the rest stay for 90 days (at most 300 per document).
- The document's owner and the people who can edit its space can see and restore versions; people with view-only access can't. It needs an internet connection.
- Deleting a document for good deletes its versions.

## Your Instagram numbers

- **Connect once:** Posts → **Connect Instagram**. The dialog lists every click. In short: a professional Instagram account (free), a free Meta app with the `instagram_manage_insights` box ticked, then paste the token it gives you. The token is kept encrypted in Supabase and never shown again.
- **Updates by itself:** a new post shows up within the hour. Its numbers are read every hour on its first day, every 3 hours in its first week, once a day in its first month, then once a week. **Refresh now** reads everything recent right away. Instagram itself can be up to 48 hours behind.
- **Everyone on the team sees the same numbers:** only you (the admin) connect Instagram; every teammate gets the dashboard, the posts and their numbers, read-only. Someone taken off the team sees nothing any more.
- **History:** Instagram gives a post's totals only, so a single post's chart grows from the day you connect. The whole account comes day by day, up to a year back, filled in over the first hours. Its days follow US Pacific time and can be up to 48 hours late.
- **Link a post to its script:** open the post → **Link to a script**, or paste the post's link into a document's **Post link**. The document is then marked as posted, and its Details panel shows the live numbers.
- **Scripts:** a teammate's document with the post's link shows its numbers too, and the post shows the script to whoever may open it.
- **Taking someone off the team** also disconnects an Instagram of their own from before this rule, and deletes its token.
- **Only your own account:** Instagram gives nobody else's numbers. Posts from before the account became professional only have likes and comments.
- **Stop or erase:** Settings → Instagram. **Disconnect** keeps the numbers so far; **Erase** deletes them.
- **Switching to another Instagram account:** press **Erase** first, or the old account's posts stay in the list, marked as removed.
- **Deleting someone's whole account** in Supabase deletes their posts and numbers, but not the covers. Have them press **Erase** first.

Running it locally with `npm run build` then `npm run preview` also works, but that is a different address with its own, separate data.

## Deploy

Hosted on Netlify as `infin8-content-os` (production URL above). `netlify.toml` holds the build settings, so connecting this repository in Netlify gives automatic deploys on every push; until then, deploys upload the built `dist/` folder. `public/_headers` adds security headers (content security policy, no framing, no search indexing) and long-term caching for hashed assets.

**Don't rename the site or move it to another domain without a plan:** sign-in emails and redirects point at this address (Supabase's site URL and redirect list), and each browser's working copy is stored per address.

The build is a static site with hash routing (`#pipeline`, `#doc-<id>`), so any static host works with no rewrites. Every account gets its own private workspace: nobody else sees your posts unless you share a space with them.

`npm run build:preview` packs the app into one self-contained HTML file for a claude.ai preview page. It has no account, keeps nothing beyond that page's browser storage, and labels itself as a preview.

## Restoring the database

The nightly export (GitHub → Actions → "Nightly database export" → a run → Artifacts) is one encrypted file, `infin8-db-YYYY-MM-DD.tar.gz.gpg`, holding three SQL files:

- `schema.sql`: the app's tables, functions and access rules.
- `records.sql`: every record (spaces, documents, tasks, goals, journal, notes), the team list (`profiles`), who each space is shared with (`space_members`), and your Instagram posts with their numbers (`ig_…`). Not the Instagram token, the hourly job or the covers.
- `auth.sql`: the accounts the records belong to.

**Check a backup** (worth doing once a month): download the artifact (it comes as `db-export-N.zip`), then in a terminal in the project folder run:

```
powershell -ExecutionPolicy Bypass -File scripts\check-backup.ps1 "<path to db-export-N.zip>"
```

It asks for the `EXPORT_PASSPHRASE` (typed hidden) and shows what's inside: the accounts, the records by kind (spaces, documents, tasks…) and the newest change. Then it deletes the opened copy, because that copy holds your data and the accounts' password hashes. Add `-Keep` to keep the three `.sql` files for a restore. It uses the `gpg` that comes with Git for Windows.

By hand: unzip the artifact, then `gpg --decrypt infin8-db-YYYY-MM-DD.tar.gz.gpg > db.tar.gz` (it asks for the passphrase), then `tar -xzf db.tar.gz`.

- **Into a new Supabase project:** `psql "<new session pooler URL>" -f auth.sql`, then `-f schema.sql`, then `-f records.sql`. Then put back the one trigger that lives on Supabase's own `auth.users` table, which the export can't include (it gives every new account its team profile):
  `create trigger profiles_from_user after insert or update of email on auth.users for each row execute function public.profiles_from_user();`
  Also run `supabase/migrations/0004_live.sql` again: its two access rules for live documents sit on Supabase's own `realtime` schema, which the export can't include either. Without them everything still syncs, but once a minute instead of live.
  Run `supabase/migrations/0007_doc_versions.sql` again as well (it takes back access rights a restore opens up).
  For the Instagram numbers: put the new project's address in the schedule at the end of `supabase/migrations/0005_metrics.sql`, run that file again and then `0006_team_dashboard.sql` (they also take back access rights a restore opens up; 0005 alone hides the numbers from the team), deploy `supabase/functions/instagram`, connect Instagram again in the app, and run `update public.ig_posts set thumb_path = null;` so the covers are fetched again.
  Then deploy `supabase/functions/invite`, and set `disable_signup` and the 24-hour link expiry again (CLAUDE.md → Accounts).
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
  live/         live documents: merging, who is here, the Realtime connection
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

- Live numbers are Instagram only. For X, LinkedIn and Skool they are typed in by hand in a document's Details.
- No version history yet.
- Folders sort alphabetically, so prefix names (`01 Ideas`) to force an order.
