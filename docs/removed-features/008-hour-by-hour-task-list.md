# 008 · The hour-by-hour task list on Today

- **Removed:** 2026-12-07
- **Requested by:** the user

## What it was
Today's schedule was a list of hour rows (6 AM, 7 AM, …). Each hour held its tasks as ordinary rows, with a hover "+ Add at 9 AM" button per hour. A task only had a start time, and the only times a drag could give it were the hour on the hour or the time of the task just above it. "Move to top / up / down" worked inside one hour.

## Why it was removed
The user wanted Google Calendar's day view: "drag the task on a specific time … see a specific task blocking a time from x hour to x hour. Right now … we only have 5pm, 6pm, 7pm, not specific time slot." Hour rows cannot show a task covering 9:10 to 10:30.

## What replaced it
A time grid (`src/views/personal/Schedule.tsx`): tasks are blocks from a start to an end time (`Task.endTime`), dragged to move (5-minute steps) or stretched from their edges, edited with **From / To**, with overlapping tasks side by side. Clicking an empty spot adds a task there (replacing "+ Add at 9 AM"). Moving a task up or down inside an hour no longer exists, since tasks at the same time now sit side by side; the ⋯ menu's Move up / down still orders the Anytime list.

## Bringing it back
Only if the user asks. The old timeline is in commit `556acdf` (`Timeline` and `InlineAdd` in `src/views/personal/DayView.tsx`, `src/views/personal/taskSort.ts`). The data needs nothing: `endTime` is optional, and `placeTask` / `timeForDrop` still support dropping into an hour.
