# 014 · Typed-in Performance numbers on documents linked to a tracked Instagram post

- **Removed:** 2026-12-23
- **Requested by:** the agent (part of the metrics center the user asked for)

## What it was
Every posted document's Details panel had five fields (views, likes, comments, shares, saves) to type numbers into, whatever the platform.

## Why it was removed
The metrics center reads these numbers from Instagram itself. Two sets of numbers for one post, one of them old, would be confusing.

## What replaced it
When a document's Post link points to a tracked Instagram post, Details shows the live numbers with a link to the post's analytics page. The typed-in fields stay for documents that aren't linked to a tracked post, and appear as "Typed in by hand" when the document also went out on X, LinkedIn or Skool, or already has typed-in numbers.

## Bringing it back
Only if the user asks. Nothing was deleted: typed-in numbers are still stored in `Doc.metrics` and show again as soon as the post is unlinked. The condition is in `src/editor/DetailsPanel.tsx` (`LivePerformance` and the section below it).
