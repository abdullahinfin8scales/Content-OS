# Mistakes log

Mistakes made while building this project, each turned into a rule. Every agent session loads this list automatically through `CLAUDE.md`. Follow these rules; open the linked file for the full story before working in that area.

## Rules

1. **Check push access first.** Run `git push --dry-run origin HEAD` before significant work; if refused, tell the user immediately and keep a downloadable copy of the commits. → [001](001-push-access-not-checked.md)
2. **No demo or sample data** in the user's workspace unless they ask. Guide with empty states instead. → [002](002-demo-content-without-asking.md)
3. **Check a font's digits before using it for numbers.** Numbers and times use Geist with `tabular-nums`; times go through `clockLabel` (locale 12/24-hour). → [003](003-display-font-for-numbers.md)
4. **Check CSS specificity before broad resets** in `src/styles/index.css`, then look at a template document in a real browser. → [004](004-css-specificity-wiped-heading-spacing.md)
5. **Title → body focus lands on the first empty paragraph** after leading headings (`focusBodyFromTitle`). Test the editor with templates, not just blank docs. → [005](005-enter-from-title-into-heading.md)
6. **TipTap's focus command is async.** Call `editor.view.focus()` synchronously before `editor.commands.focus(...)`. → [006](006-tiptap-focus-is-async.md)
7. **Text for posting goes through `toPlainText`:** one line per paragraph, empty list items dropped; keep the editor's `clipboardTextSerializer`. Verify by pasting. → [007](007-copy-paste-not-social-friendly.md)
8. **Nothing floats over document text.** Editor status lives in the status bar. → [008](008-floating-ui-over-text.md)
9. **Desktop preferences and phone overlays are separate state.** Phone buttons never write desktop preferences. → [009](009-desktop-and-mobile-shared-state.md)
10. **Let `color-scheme` style native controls**; no filter hacks. → [010](010-styling-native-controls.md)
11. **Read a host's constraints before shipping to it** and test in a faithful simulation. Preview-only differences go behind `IS_PREVIEW`; routes stay plain `#name`. → [011](011-host-constraints-not-checked.md)
12. **Never change the app's address** (dev/preview ports, Netlify site name, domain) without an export → restore plan the user agreed to. Data is stored per address. → [012](012-data-tied-to-address.md)
13. **One home for real posts:** https://infin8-content-os.netlify.app. Any other build must say so loudly or be removed. → [013](013-two-homes-for-data.md)
14. **Dialog autofocus skips hidden and file inputs;** check focus after reordering a dialog. → [014](014-autofocus-hit-hidden-input.md)
15. **Browser tests:** wait for real state (URL + focus), assert exact text, use `launchPersistentContext` for folder-backup tests, wait out animations before screenshots, check the database for saved data, hover the row (not its subtree), write scripts with the file tool, match role names with `exact: true`, scope selectors to a region, search `scripts/` when UI is removed, clean up test accounts twice with unique names per run. → [015](015-browser-test-pitfalls.md)
16. **A new kind of container must be checked everywhere a destination is chosen:** remembered location, location pickers, drop targets, repo create/move. Threads are never a default location. → [016](016-new-container-leaked-into-defaults.md)
17. **Short, structured messages:** one-line summary, then numbered steps or bullets; bold what the user must do; never drop an important detail to save space. → [017](017-long-messages-hid-details.md)
18. **Times use `TimePicker`, never `<input type="time">`** (its segments are fiddly to type into). Hover buttons must not cover another control in the row. → [018](018-native-time-input.md)
19. **Clear an add box and move focus before any `await`,** never after the save; test add flows typing at full speed. → [019](019-focus-moved-after-async-save.md)
20. **A drag must be a real drag:** the item lands where it is dropped and its time/order is set for the user; show the landing spot and time before the drop. Never send the user to a form to finish it. → [020](020-drag-limited-to-same-time.md)
21. **Setup steps must work in this session and be needed now:** check the tools you actually have (the secure credential form is cloud-only), ask about prerequisites (a domain) first. On another company's site, write settings as a check ("should say Never; if not, change it"), because it may already be set. Say which account to sign in with. On the user's PC the Supabase token lives in `%USERPROFILE%\supabase-token.txt`, read by commands, never printed. → [021](021-setup-steps-assumed-missing-tools.md)
22. **A save started while the page closes may never finish.** Anything still unsaved at `pagehide` also goes to localStorage (immediate) and is merged at the next start. Test by typing and reloading at once. → [022](022-typing-lost-on-reload.md)
23. **Row-level security checks rows, not columns, and not who wrote a value.** Grant devices `update` on named columns only, and never let a value a teammate can write decide what they may read. Test by calling the table directly as an editor. → [023](023-row-security-is-not-column-security.md)
24. **Another company's field name is not its meaning.** Instagram's `end_time` is the moment a day *begins*. Before trusting a date, a unit or a total from an outside service, check it on real data against something you know (when a post went out, a second number for the same day), and keep a check in the code that says so when two sources disagree. → [024](024-end-time-is-the-start-of-the-day.md)

## Adding a mistake

Add an entry in the same session whenever you ship a bug, act on a wrong assumption, or the user has to correct you:

1. Copy `_template.md` to the next number, e.g. `018-short-title.md`.
2. Fill in what happened, why, the rule, and where.
3. Add the rule as one line to the list above, in the same style.
4. Commit it with the fix.

Keep rules short and specific. If a new mistake repeats an old one, update the old entry instead of adding a duplicate, and make its rule sharper.
