# 013 · Open sign-up ("Create an account")

- **Removed:** 2026-12-18 (with Phase 2, teams)
- **Requested by:** the user. Asked who can invite people, they chose "Only you (Recommended)".

## What it was
Anyone who opened the app could create an account from the sign-in screen ("Create an account"). Each new account got its own empty workspace. CLAUDE.md said "Sign-up stays open by the user's choice ('keep it simple; if someone signs up, they just get their own space')".

## Why it was removed
The app became a team app: accounts can see the team list, and spaces can be shared with them. The user chose invite-only accounts, invited by them alone.

## What replaced it
- Invite links. The admin (the first account, `profiles.is_admin`) goes to Settings → Team → Invite, copies the one-time link (it works for 24 hours) and sends it. The new teammate opens it, chooses a password and is in.
- The `invite` Edge Function makes the link. The app reads `?invite=` and `?reset=` in `src/state/auth.ts`.
- Forgotten passwords: the admin makes a "New sign-in link". Supabase's free email reaches only the Supabase organisation's own members.
- In Supabase, `disable_signup` is on. The sign-in screen hides "Create an account" (it reads `/auth/v1/settings`) and says "Accounts are by invite".

## Bringing it back
Only if the user asks:
1. Set `disable_signup: false` with `PATCH /v1/projects/<ref>/config/auth`. The sign-up form comes back on its own.
2. Everyone who signs up joins the team list (`profiles` is readable by every account). Decide with the user whether that's wanted before reopening it.
3. Test accounts in `scripts/e2e-*.cjs` are created with the admin API, so they work either way.
