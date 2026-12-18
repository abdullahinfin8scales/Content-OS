# 021 · Setup steps assumed tools and accounts the user didn't have

- **Date:** 2026-12-18
- **Area:** delivery / setup instructions

## What happened
After the Phase 1 cleanup, the "before Phase 2" list told the user to:
1. Have a Supabase access token ready "for the secure form". That form only exists in cloud sessions. On the user's PC there is none, so they asked where to find it and how to hand it over.
2. Create a Resend account and add its DNS records. Resend can only email other people from a domain you own, and nobody asked whether the user has one. Phase 2 doesn't need email at all: invites can be links the owner copies and sends. The user pointed out that Lovable never asked them for any of this.

## Why
I copied the cloud-session instructions from CLAUDE.md without checking which tools this session actually has. I also asked for a service before checking two things: that it was needed yet, and that the user had what it requires (a domain).

## Rule
Before giving the user a setup step, check that:
- it works in this session, with the tools available here (not the ones from cloud sessions);
- it is needed now;
- the user has what it requires (a domain, an account). If you don't know, ask first.

On the user's PC, the Supabase access token goes in `%USERPROFILE%\supabase-token.txt` (outside the repo). Commands read it without printing it. It is never pasted in chat.

## Where
CLAUDE.md (Cloud sync and accounts → Supabase admin), the Phase 2 plan (invites by copied link; email is set up in Phase 4).
