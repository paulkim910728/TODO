# CLAUDE.md — MeGo v3.2.0 (Open Beta)

## Project Overview
**MeGo** ("Me + Go" / "Me + Ego") is a global-first, Local-first PWA personal AI daily companion featuring:
- Solaris Flow v3.0+ design system & Forward Path logo (`icon.svg`, `icon-512.png`, `apple-touch-icon.png`)
- 24-hour circular circadian SVG time-blocking dial, 4-card KPI strip, timeline cards, inline subtasks, and routine cancel
- Daily habit tracker with streak/weekly matrix & rhythm analytics
- Conversational voice/text AI diary + schedule parser (Gemini via authenticated Supabase Edge Function with daily quota)
- 1-click Obsidian Markdown export & owner-bound authenticated Supabase cloud sync (LWW tombstones + deterministic routine IDs)
- Open Beta mode (Pro/demo gates removed; full EN/KO i18n)

- **GitHub Repo**: `https://github.com/paulkim910728/TODO` (branch: `main`)
- **Live URL (GitHub Pages)**: `https://paulkim910728.github.io/TODO/`
- **Supabase Project**: `alghyflcgmmkshpdszil` (`ap-northeast-1`)

## Repository Structure
- `index.html` — Single-file frontend (HTML + CSS + JS, vanilla JS, no build step)
- `manifest.json` — PWA manifest (`MeGo`)
- `sw.js` — Service Worker (`mego-v3.2.0`, HTML network-first; bump `CACHE_NAME` on every release)
- `icon.svg`, `icon-512.png`, `apple-touch-icon.png` — Forward Path brand icons & OG image
- `supabase/functions/parse-daily-flow/index.ts` — Authenticated Deno Edge Function calling Gemini API with per-user daily quota (`GEMINI_API_KEY` stored in Supabase Secrets only)
- `supabase/migrations/20261226_mego_auth_rls.sql` — `public.mego_user_state` (owner-bound RLS) & `public.ai_usage_daily`

## Critical Invariants (DO NOT BREAK)
1. **Local Storage & Sync Isolation**: Keep `STORAGE_KEY = "daily_flow_todo_v1_1"`, backup key `"daily_flow_prev"`, owner-bound sync isolation, LWW tombstones, and deterministic routine IDs intact so multi-device sync and deletions stay consistent.
2. **Backend Identifiers**: Keep Supabase tables (`mego_user_state`, `ai_usage_daily`) and Edge Function slug (`parse-daily-flow`, JWT-verified) aligned across frontend and deployed Supabase resources.
3. **PWA Cache Busting**: Whenever editing `index.html`, `manifest.json`, or icons, bump `CACHE_NAME` in `sw.js` (e.g., `mego-v3.2.0` -> `mego-v3.2.1`) and match the version in `README.md`.
4. **Security**: Never hardcode API keys or secrets in frontend code. `GEMINI_API_KEY` must stay exclusively in Supabase Edge Function secrets.
5. **Bilingual (EN / KO)**: MeGo targets a global audience alongside Korean. Keep both `en` and `ko` i18n keys complete and natural for every UI change.

## Collaboration Rules (Claude Code + Antigravity)
The owner works with **both Claude Code and Google Antigravity** on this repository:
- Always run `git status` and `git diff --stat` before editing so you do not overwrite uncommitted changes from another agent.
- Finish each coherent task with a clean, verified commit (or PR with handoff summary) before handing off.
- Note any Supabase migration, Edge Function, or secret updates explicitly so they can be deployed and verified.

## Current Product Goal & Next Priorities
**Primary Goal**: Validate Open Beta with real users, then introduce lightweight paid tier (Polar.sh or Lemon Squeezy) to reach break-even revenue (~$50–$100/mo) covering AI subscriptions and Apple Developer Program ($99/yr).

1. **P0 — Open Beta Verification**
   - Verify first Google sign-in sync into `public.mego_user_state` (currently 0 rows) and test multi-device LWW sync + daily AI quota (`public.ai_usage_daily`).
   - Run cross-browser & mobile (390px) QA on the deployed GitHub Pages build.
2. **P1 — Global Beta Launch & Feedback**
   - Polish 30-second demo flow (voice/text -> circadian dial + diary + Obsidian export) for Reddit (`r/ObsidianMD`, `r/productivity`, `r/ADHD`) and Product Hunt.
3. **P2 — Monetization & Maintainability**
   - Connect server-side license verification (Polar.sh / Lemon Squeezy) once beta retention is confirmed.
   - Split `index.html` into modular CSS/JS files when adding major post-beta features.
