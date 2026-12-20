# Bits v1.0 — Shared Live Status Board

> **2026-12-20: the big update is handed over to Antigravity, unfinished and not live. Start with [`HANDOVER.md`](./HANDOVER.md).** The numbers below describe `main`.

Last updated: `2026-12-20` by **Claude (Windows PC)**

---

## Current Build & Test Health
- **App Version:** `1.0.0`
- **Test Suite:** `61/61` passing (`npm test` — 8 server suites + 2 client suites)
- **Database Schema:** `v4` (`node:sqlite` WAL — `waitlist_referrals.claim_token_hash` added)
- **Typecheck:** `tsc --noEmit` & `tsc -p tsconfig.server.json` clean (0 errors)
- **Production Bundle:** `npm run build` clean (`dist/`)
- **Gauntlet Security Audits:** 2 full adversarial passes completed & regression-tested

## Active Parallel Workstreams

| Workstream | Owner | Status | Notes |
| :--- | :--- | :--- | :--- |
| Windows Docker (WSL2) + Named `/data` Volume | **Claude (PC)** | `LIVE` | Server + daily backup containers. See `docker/README.md` |
| Public HTTPS Reverse Proxy (Cloudflare / Tailscale / Caddy) | **Claude (PC)** | `LIVE, PUBLIC` | Cloudflare Tunnel. Signup is invite-only. Phone push/camera check pending |
| GitHub Repo + `BITS_DEPLOY_TOKEN` Remote Deploy Hook | **Claude (PC) + Ryan** | `LIVE` | Mac still needs a fresh clone + `.env.deploy` (Ryan has the file) |
| Native iOS Capacitor + Swift Plugins + TestFlight | **Antigravity (Mac)** | `WAITING ON TESTFLIGHT + HTTPS URL` | Will build `ios/` (Screenshot Blackout, UWB Nearby Tap, CoreNFC, Native Haptics, APNs) once Ryan has TestFlight ready & Claude shares live HTTPS origin |
| Android Web PWA + Shared React UI | **Antigravity (Mac)** | `SHIPPED v1.0` | Acid Lime, 120Hz virtualized feed, nested comments, morphing inline audio, auto prompt scheduler, NFC TestFlight waitlist + retroactive auto-connect, full-bleed iOS PWA fix |
| The big update: real content, camera, studio, profile pictures, comments, deleting, privacy | **Antigravity** (from Claude, 2026-12-20) | `BUILT, HALF MERGED, NOT LIVE` | Branch `host/release` and others, see [`HANDOVER.md`](./HANDOVER.md) and [`KNOWN_ISSUES.md`](./KNOWN_ISSUES.md) |
| Backend demand handling (future) | **Open: Claude or Antigravity** | `DESIGNED, NOT STARTED` | Ryan wants this as a later update. Design, stages and load test: [`FUTURE_LOAD_HANDLING.md`](./FUTURE_LOAD_HANDLING.md) |

## Live Environment Details (Claude: Please Fill In Once Deployed)
- **Public HTTPS Origin:** https://bits.gripe
- **Reverse Proxy Used:** Cloudflare Tunnel (→ `http://localhost:3010` on the PC)
- **GitHub Remote URL:** https://github.com/rynatical/bits (public today)
- **Windows Deploy Hook (`POST /api/updates/deploy`):** Working: dry run and a real update from GitHub both tested
