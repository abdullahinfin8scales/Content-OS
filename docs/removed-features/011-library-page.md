# 011 · The Library page

- **Removed:** 2026-12-16
- **Requested by:** the user

## What it was
`#library`: every document in one filterable list or grid (status, platform, type, tag, sort), in the Content OS sidebar and the command palette. It was the `library` scope of `ContentView`.

## Why it was removed
Part of the user's cleanup before the team, metrics and calendar work. The spaces tree and search already reach every document, and the planned Posts page (metrics center) will list all published posts.

## What replaced it
Space and folder pages (same `ContentView`, with "Include subfolders"), the sidebar tree and Ctrl K search. Old `#library` links open the Content OS overview. The Pipeline's "N more in Library" link became "Show N more" in place.

## Bringing it back
Only if the user asks. The `library` scope, route and nav item are in commit `12294e4` (`src/views/ContentView.tsx`, `src/lib/router.ts`, `src/components/sidebar/Sidebar.tsx`, `src/components/dialogs/CommandPalette.tsx`).
