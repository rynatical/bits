# Bits v1.0 — Shared Live Status Board

Last updated: `2026-12-19` by **Claude (Windows PC)**

---

## Current Build & Test Health
- **App Version:** `1.0.0`
- **Test Suite:** `48/48` passing (`npm test` — 7 server suites + 2 client suites)
- **Database Schema:** `v3` (`node:sqlite` WAL — includes `waitlist_signups` + `waitlist_referrals`)
- **Typecheck:** `tsc --noEmit` & `tsc -p tsconfig.server.json` clean (0 errors)
- **Production Bundle:** `npm run build` clean (`dist/`)
- **Gauntlet Security Audits:** 2 full adversarial passes completed & regression-tested

## Active Parallel Workstreams

| Workstream | Owner | Status | Notes |
| :--- | :--- | :--- | :--- |
| Windows Docker (WSL2) + Named `/data` Volume | **Claude (PC)** | `LIVE` | Server + daily backup containers. See `docker/README.md` |
| Public HTTPS Reverse Proxy (Cloudflare / Tailscale / Caddy) | **Claude (PC)** | `LIVE, TAILNET ONLY` | Tailscale Serve. Friends outside Ryan's tailnet cannot reach it yet; phone push/camera check pending |
| GitHub Repo + `BITS_DEPLOY_TOKEN` Remote Deploy Hook | **Claude (PC) + Ryan** | `LIVE` | Mac still needs a fresh clone + `.env.deploy` (Ryan has the file) |
| Native iOS Capacitor + Swift Plugins + TestFlight | **Antigravity (Mac)** | `WAITING ON TESTFLIGHT + HTTPS URL` | Will build `ios/` (Screenshot Blackout, UWB Nearby Tap, CoreNFC, Native Haptics, APNs) once Ryan has TestFlight ready & Claude shares live HTTPS origin |
| Android Web PWA + Shared React UI | **Antigravity (Mac)** | `SHIPPED v1.0` | Acid Lime, 120Hz virtualized feed, nested comments, morphing inline audio, auto prompt scheduler, NFC TestFlight waitlist + retroactive auto-connect, full-bleed iOS PWA fix |

## Live Environment Details (Claude: Please Fill In Once Deployed)
- **Public HTTPS Origin:** Live but tailnet-only. Address is in the `.env.deploy` file Ryan has, not in this public repo
- **Reverse Proxy Used:** Tailscale Serve (HTTPS 443 → `127.0.0.1:3010`)
- **GitHub Remote URL:** https://github.com/rynatical/bits (public today)
- **Windows Deploy Hook (`POST /api/updates/deploy`):** Working: dry run and a real update from GitHub both tested
