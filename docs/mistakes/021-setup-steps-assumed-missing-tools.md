# 021 · Setup steps assumed tools and accounts the user didn't have

- **Date:** 2026-12-18
- **Area:** delivery / setup instructions

## What happened
After the Phase 1 cleanup, the "before Phase 2" list told the user to:
1. Have a Supabase access token ready "for the secure form". That form only exists in cloud sessions. On the user's PC there is none, so they asked where to find it and how to hand it over.
2. Create a Resend account and add its DNS records. Resend can only email other people from a domain you own, and nobody asked whether the user has one. Phase 2 doesn't need email at all: invites can be links the owner copies and sends. The user pointed out that Lovable never asked them for any of this.

**Again on 2026-12-23 (Meta setup).** The steps said "Set the expiration to Never" and "Press Use this configuration". On the user's page Meta had already done both, so there was nothing to press and they got stuck looking. The steps came from documentation and guides, not from the real page.

The same day the steps said "open localhost:5174 and sign in", without saying which account. That browser was signed in to a teammate's account, so the user's Instagram was connected there and not to the account with their documents.

## Why
I copied the cloud-session instructions from CLAUDE.md without checking which tools this session actually has. I also asked for a service before checking two things: that it was needed yet, and that the user had what it requires (a domain).

## Rule
Before giving the user a setup step, check that:
- it works in this session, with the tools available here (not the ones from cloud sessions);
- it is needed now;
- the user has what it requires (a domain, an account). If you don't know, ask first.

For another company's website, write settings as a check ("Expiration should say Never; if not, change it"), say what to do when it is already set, and when the user sends a screenshot, answer from what it shows, step by step.

Name the account to sign in with whenever the user has more than one, and show the signed-in account on any screen that ties data to it.

On the user's PC, the Supabase access token goes in `%USERPROFILE%\supabase-token.txt` (outside the repo). Commands read it without printing it. It is never pasted in chat.

## Where
CLAUDE.md (Cloud sync and accounts → Supabase admin), the Phase 2 plan (invites by copied link; email is set up in Phase 4).
