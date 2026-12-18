# 010 · Backups inside the app (folder backups, export/restore, backup status and reminder)

- **Removed:** 2026-12-16
- **Requested by:** the user

## What it was
- Automatic folder backup (`src/state/backup.ts`, `src/lib/autoBackup.ts`): a full JSON copy to a folder the user picked shortly after each change, plus a dated snapshot per day (30 kept).
- Manual Export / Restore of one JSON file in Settings (`src/lib/backup.ts`), and "Copy backup" in the claude.ai preview.
- The sidebar's backup status line (`src/components/BackupStatus.tsx`), the overview's "not backed up" reminder, and Settings' "Protect from cleanup" row.

## Why it was removed
"Remove backup option, we're going to be connecting Supabase for all the db work."

## What replaced it
Supabase holds the data. A nightly GitHub Action exports the database into an encrypted file kept for 30 days (`.github/workflows/db-export.yml`; restore steps in the README), since the free Supabase plan keeps no backups. Settings keeps only "Erase everything" (`clearAllData` in `src/lib/db.ts`). The claude.ai preview now has no way to keep or carry data.

## Bringing it back
Only if the user asks. Everything is in commit `12294e4` (the files above, their tests `tests/backup.test.ts` and `tests/autoBackup.test.ts`, and the Settings rows). A restored importer must also accept `Task.endTime` (added in that commit's parent work).
