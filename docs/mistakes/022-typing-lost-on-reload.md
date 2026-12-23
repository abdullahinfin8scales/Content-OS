# 022 · Typing just before a reload was lost

- **Date:** 2026-12-21
- **Area:** editor / data

## What happened
Words typed less than about 0.7 seconds before reloading or closing the page were gone afterwards. Nobody had reported it; a browser test for live editing noticed. Typing a word and reloading, six times in a row, lost all six.

## Why
The editor saves 0.7 s after typing stops, and on `pagehide` it started that save early. But the save is an asynchronous IndexedDB transaction with several steps, and the browser doesn't wait for it once the page is closing.

## Rule
A save started while the page closes may never finish. At `pagehide`, also put what is unsaved in localStorage (it is immediate), and merge it in at the next start. Test it by typing and reloading at once.

The journal and notes (`RichNote`) still only start a normal save on `pagehide`; they have the same gap.

## Where
`src/live/unsaved.ts`, `onClose` in `src/editor/DocView.tsx`, `recoverUnsaved` in `src/App.tsx`
