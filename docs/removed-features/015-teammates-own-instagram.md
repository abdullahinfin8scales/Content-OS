# 015 · Teammates connecting their own Instagram

- **Removed:** 2026-12-23 (before it was ever on the live site)
- **Area:** Posts, Settings → Instagram, the `instagram` function

## What it was
Every account of the app could connect an Instagram account of its own. Teammates saw someone else's posts only when a shared document was linked to them.

## Why it was removed
The user runs the company's content with a team: "any team member I add, I want them to see the dashboard", "everyone should have an access to view all the stats". There is one company Instagram, and an invited account that connects its own (this happened with a test account) splits the numbers in two.

## What replaced it
Only the admin connects Instagram (Posts → Connect Instagram, or Settings → Instagram). Everyone on the team sees its posts, numbers and dashboard. A teammate who still has a connection from before can disconnect it in Settings.

## How to bring it back safely
Drop the admin check in the function's `connect` and `refresh`, and show the connect button to members again (`NotConnected`, `InstagramSection`). Decide first whose numbers a person sees when both exist: `board` takes the admin's before your own.
