# Removed features

Features taken out of the app, and why. Every agent session loads this list automatically through `CLAUDE.md`. **Don't bring any of these back unless the user asks**; if they do, read the entry first.

| # | Removed | What | Why | Replaced by |
| --- | --- | --- | --- | --- |
| [001](001-starter-content.md) | 2026-11-10 | Starter content on first run (demo space, folders, welcome note) | The user wants a clean workspace with only their own data | Guided empty state on Home |
| [002](002-floating-word-count-and-header-save-state.md) | 2026-11-09 | Floating word-count pill and top-bar "Saved" dot | The pill covered the text being written | Status bar under the editor |
| [003](003-static-privacy-line.md) | 2026-11-09 | Static "Private · stored on this device" sidebar line | Gave a false sense of safety | Live backup status line |
| [004](004-downloads-and-printing-in-preview.md) | 2026-11-09 | Downloads, printing and pop-up links (claude.ai preview only) | The preview sandbox blocks them | "Copy backup" and normal links; the real app keeps them all |
| [005](005-slash-path-links.md) | 2026-11-09 | `#/doc/<id>` style links | Hosts only pass plain `#name` hashes | `#doc-<id>` links (old ones still open) |
| [006](006-dashboard-on-empty-workspace.md) | 2026-11-10 | Full dashboard on an empty workspace | Rows of zeros on the first screen | First-space form and "How it fits together" until the first document exists |
| [007](007-michroma-labels-and-content-home.md) | 2026-11-20 | Michroma labels, Inter, near-black/off-white surfaces, Content OS as the start page | The user asked for soft fonts and pure black/white, and merged Task OS in | Geist, pure #000/#fff tokens, Today at `#`, Content OS Overview at `#content` |
| [008](008-hour-by-hour-task-list.md) | 2026-12-07 | Today's hour-by-hour task list (tasks as rows inside hour bands, "+ Add at 9 AM") | The user wanted Google-Calendar-style blocks from an exact start to an exact end | Time grid with blocks, drag to move or stretch, From / To editing, click an empty spot to add |
| [009](009-overview-dashboard-clutter.md) | 2026-12-16 | Content OS overview dashboard: quick-create cards, stat tiles, pinned, continue writing, up next, first-space form | The user found it cluttered and confusing | Greeting banner + posting activity; a new metrics overview is planned |
| [010](010-backups.md) | 2026-12-16 | Folder backups, JSON export/restore, backup status and reminder, "Protect from cleanup" | "We're going to be connecting Supabase for all the db work" | Supabase as the data home + nightly encrypted database export (GitHub Action) |
| [011](011-library-page.md) | 2026-12-16 | The Library page (`#library`) | Cleanup before team, metrics and calendar | Spaces tree, space/folder pages, Ctrl K; `#library` opens `#content` |
| [012](012-extra-platforms-and-templates.md) | 2026-12-16 | TikTok, YouTube, Threads, Facebook; add-a-platform-from-a-link; Long-form video and Log-a-published-post templates | The user posts on Instagram, X, LinkedIn and Skool only | Four platforms (Skool new); old posts keep their platforms; 7 templates |
| [013](013-open-sign-up.md) | 2026-12-18 | Open sign-up ("Create an account") | The user chose invite-only accounts, invited by them alone | Settings → Team → Invite: a one-time link the admin copies and sends |
| [014](014-typed-in-instagram-numbers.md) | 2026-12-23 | Typed-in Performance numbers on a document linked to a tracked Instagram post | Live numbers from Instagram took their place | Live numbers + Analytics link in Details; typed-in fields stay for other platforms |
| [015](015-teammates-own-instagram.md) | 2026-12-23 | Teammates connecting their own Instagram | One company account; the user wants the whole team to see the same numbers | Only the admin connects; everyone sees the dashboard, posts and numbers |

## Adding an entry

Whenever a feature is removed or hidden, in the same session:

1. Copy `_template.md` to the next number, e.g. `007-short-name.md`.
2. Fill in what it was, why it was removed (the user's words if they asked), what replaced it, and how to bring it back safely.
3. Add a row to the table above.
4. Commit it together with the removal.
