# 012 · Extra platforms, adding a platform from a link, and two templates

- **Removed:** 2026-12-16
- **Requested by:** the user

## What it was
- Built-in platforms TikTok, YouTube, Threads and Facebook in every platform picker and filter.
- "Add a platform from a link" (`AddPlatformDialog`, `src/lib/platformDetect.ts`, the 5 MB logo catalogue `src/lib/brandCatalog.ts` from `simple-icons`) and the Settings list to rename or remove those platforms.
- The templates "Long-form video" (YouTube outline) and "Log a published post".

## Why it was removed
The user posts on Instagram, X, LinkedIn and Skool only, and asked to cut the extra platforms and templates as part of the cleanup.

## What replaced it
- Platforms are Instagram, X, LinkedIn and Skool (a letter badge: simple-icons has no Skool logo). Posts that already carry a retired platform (`RETIRED_PLATFORMS`) or a custom one still show it, and the Details panel still lists it so it can be taken off.
- A custom platform added from a skool.com link shows as the built-in Skool (`registry.canonical`); a post switches over for good the next time its platforms are edited. There is deliberately no automatic rewrite on load: a stale device could overwrite newer edits.
- Templates: Blank, Short-form script (Instagram), Carousel, Text post (was "LinkedIn post", id kept as `linkedin`), Thread (X), Idea, Note. Logging past posts moves to the planned metrics center.

## Bringing it back
Only if the user asks. All of it is in commit `12294e4`. Re-adding the link detector also means re-adding the `simple-icons` dependency and keeping its catalogue out of the main bundle (load it lazily).
