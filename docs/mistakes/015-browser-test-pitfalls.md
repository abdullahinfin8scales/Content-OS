# 015 · Browser tests that lied

- **Date:** 2026-11-09 → 2026-11-10
- **Area:** testing

## What happened
Several Playwright runs failed or passed for the wrong reasons:
- waiting for an element that already existed on the previous page, so typing started before navigation finished;
- `text=Personal Brand` matched "personal brand" in help text, because `text=` is a case-insensitive substring match;
- Chromium crashed when reading a saved folder handle back from IndexedDB after a reload, but only in Playwright's default incognito-like contexts;
- screenshots taken mid-animation looked broken;
- hovering a sidebar tree item to reveal its buttons hovered the middle of the whole subtree (a child row), so the button never appeared (2026-11-10);
- a long Bash command that started the dev server and wrote the test through a heredoc was refused by the shell safety check, so nothing ran (2026-11-10).

## Rule
- Wait for the state you need (URL change plus focus), not just for an element.
- Use exact text (`text="…"`) in assertions.
- Test folder backups with `chromium.launchPersistentContext(…)`, not `browser.newContext()`.
- Wait out animations (~0.5 s) before screenshots that judge visuals.
- Check the database directly when asserting what was saved.
- Hover the row itself (e.g. `aside a[href^="#space-"]`), not a tree item that contains children.
- Write test scripts with the file-writing tool and keep Bash commands short and separate.
- Pass `exact: true` to `getByRole(…, { name })` and `getByLabel`: names match as substrings by default, so "Loss" also finds "Add a loss" (2026-11-20).
- Several toasts can be open at once: click the Undo inside the toast you mean, not `.first()`.
- Scroll an element into view before using its `boundingBox()` for mouse or touch actions: below the fold, the pointer lands on nothing and the test "passes" a check that never changed anything. Assert the before and the after, so a check can't pass with nothing happening (2026-11-24).
- Screenshots taken mid-drag need a short wait too: rows slide for ~150 ms, and a row hidden behind the dragged one looks missing.
- When you remove or rename a piece of UI, search `scripts/` for it too: `e2e-csp.cjs` still used the overview's first-space form removed in Phase 1, and only failed at the next deploy check (2026-12-18).
- Clean up test accounts twice, a few seconds apart, and give each run unique names: a step failed while an invite was still being made, its account was created after the cleanup, and the next run picked that leftover "Member M" instead of its own (2026-12-18).
- A name can match more than you think: an `aside` is also the Details panel, an aria-label "Link" is also the editor's toolbar button. Scope selectors to the region (`[aria-label="Spaces"]`) and the element type (`input[aria-label="Link"]`); menu entries are `menuitem`s, not buttons.
- Leave a human pause (~60–100 ms) between a click and the next navigation key in the editor: within a few milliseconds of a click ProseMirror hasn't read the new cursor yet. Keys Home and End go to the ends of the *visible* line, so keep test lines short enough not to wrap (2026-12-21).
- This PC runs low on memory: two full Chromium windows against the dev server crash or fail with `ERR_INSUFFICIENT_RESOURCES`. Use `chromium_headless_shell` and the production build under `netlify-sim` (2026-12-21).
- A step that waits for "a" row must name the one it means. `e2e-live.cjs` waited for any "large part deleted" version and opened an earlier one; it passed twice, then failed on the public site. Wait for the row with the text you expect, and record what the database held when a step fails before calling it flaky (2026-12-24).

## Where
Playwright test scripts
