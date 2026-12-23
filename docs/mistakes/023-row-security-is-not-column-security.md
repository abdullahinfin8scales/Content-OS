# 023 · An editor could take over a document, or open any post's numbers

- **Date:** 2026-12-23
- **Area:** data / security

## What happened
Two holes, both found in review before anyone used them:

- **Teams (`0003_teams.sql`, on the live database from 2026-12-18 to 2026-12-23):** a teammate with edit access could send a hand-made request that changed a shared document's owner, kind or id. The document then left its owner's account. The app never sends such a request.
- **Metrics (`0005_metrics.sql`, fixed before it was applied):** teammates see a post's numbers when a shared document carries its link. An editor could paste the public link of any post of the owner's into a shared document and read its numbers.

## Why
Row-level security only asks "may this account touch this row, before and after?". It doesn't see which columns changed, so "after" being the editor's own row was fine. And the link that opened the numbers was a value the editor could write.

## Rule
Row-level security checks rows, not columns, and not who wrote a value. Grant devices `update` on named columns only, and never let a value a teammate can write decide what they may read. Test by calling the table directly as an editor, not only through the app.

## Where
`supabase/migrations/0005_metrics.sql`: `grant update (data, deleted, updated_at)` on `records`, and `records.post_code` (the link the owner made, set by a trigger).
