# 024 · Viewers and followers were filed one day too early

- **Date:** 2026-12-23
- **Area:** data

## What happened
On the first real run, viewers, accounts reached, followers and new followers were filed one day too early, on all 60 days. A reel had its first viewers filed under the day before it was posted, a day with almost no views. It was found within minutes, before the site was published: the function was fixed and the 60 days were read again.

## Why
Meta calls the timestamp of each value in a daily series `end_time`, so the function took it for the midnight at which the day ended. It is the midnight at which the day began. The tests use a pretend Instagram built on the same assumption, so they all passed.

What caught it: `reach` comes both as a daily total and as a series, and the function compares the two. The log said "don't match on 47 of 58 days".

## Rule
Another company's field name is not its meaning. Before trusting a date, a unit or a total from an outside service, check it on real data against something you know (when a post went out, a second number for the same day), and keep a check in the code that says so when two sources disagree.

## Where
`readSeries` and `updateDays` in `supabase/functions/instagram/core.ts`. The test "a series names a day by the midnight it began at" in `tests/instagram.test.ts` uses the real timestamps.
