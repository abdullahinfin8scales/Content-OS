# 009 · The Content OS overview dashboard (all but the greeting and posting activity)

- **Removed:** 2026-12-16
- **Requested by:** the user

## What it was
The Content OS overview (`src/views/HomeView.tsx`, `#content`) showed, under the greeting banner: a backup reminder, the first-space form, "Start something" template cards, four glowing stat tiles (Ideas, In progress, Scheduled, Posted · 30 days), Pinned documents, Continue writing, Up next (with overdue warnings), and "How it fits together" for an empty workspace.

## Why it was removed
"There's a lot of clutter … a lot of confusion and a lot of stuff going on." The user asked to keep the greeting banner with the faint logo and the posting activity, and remove everything else, "since we're going to be adding analytics and metrics and a proper thing we can have an overview on".

## What replaced it
The greeting banner (date, greeting, faint mark, a one-line summary) and Posting activity, now half a year wide. A new overview dashboard (today's plate, this week, Instagram numbers, team activity) is planned as the last step of the team/metrics/calendar work. The first-space form from removed feature 006 is gone too; the sidebar's "Create your first space" button remains.

## Bringing it back
Only if the user asks. The old `HomeView.tsx` is in commit `12294e4`. Pieces can be lifted into the new dashboard rather than restored whole.
