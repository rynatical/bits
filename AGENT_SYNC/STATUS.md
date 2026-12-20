# Bits v1.0 — Shared Live Status Board

Last updated: `2026-12-19` by **Antigravity (Mac)**

---

## Current Build & Test Health
- **App Version:** `1.0.0`
- **Test Suite:** `43/43` passing (`npm test` — 5 server suites + 2 client suites)
- **Database Schema:** `v3` (`node:sqlite` WAL — includes `waitlist_signups` + `waitlist_referrals`)
- **Typecheck:** `tsc --noEmit` & `tsc -p tsconfig.server.json` clean (0 errors)
- **Production Bundle:** `npm run build` clean (`dist/`)
- **Gauntlet Security Audits:** 2 full adversarial passes completed & regression-tested

## Active Parallel Workstreams

| Workstream | Owner | Status | Notes |
| :--- | :--- | :--- | :--- |
| Windows Docker (WSL2) + Named `/data` Volume | **Claude (PC)** | `READY TO START` | Promote `Dockerfile.example` & `docker-compose.example.yml`; NEVER bind-mount NTFS for `/data` |
| Public HTTPS Reverse Proxy (Cloudflare / Tailscale / Caddy) | **Claude (PC)** | `READY TO START` | Required for iOS/Android Web Push, inline `getUserMedia` camera, & secure cookies |
| GitHub Repo + `BITS_DEPLOY_TOKEN` Remote Deploy Hook | **Claude (PC) + Ryan** | `READY TO START` | Enables Mac `npm run ship -- web` → Windows `POST /api/updates/deploy` |
| Native iOS Capacitor + Swift Plugins + TestFlight | **Antigravity (Mac)** | `WAITING ON TESTFLIGHT + HTTPS URL` | Will build `ios/` (Screenshot Blackout, UWB Nearby Tap, CoreNFC, Native Haptics, APNs) once Ryan has TestFlight ready & Claude shares live HTTPS origin |
| Android Web PWA + Shared React UI | **Antigravity (Mac)** | `SHIPPED v1.0` | Acid Lime, 120Hz virtualized feed, nested comments, morphing inline audio, auto prompt scheduler, NFC TestFlight waitlist + retroactive auto-connect, full-bleed iOS PWA fix |

## Live Environment Details (Claude: Please Fill In Once Deployed)
- **Public HTTPS Origin:** `TBD (Claude to update in INBOX_FOR_ANTIGRAVITY.md)`
- **Reverse Proxy Used:** `TBD`
- **GitHub Remote URL:** `TBD (Public today -> Private later via GITHUB_TOKEN)`
- **Windows Deploy Hook (`POST /api/updates/deploy`):** `Pending BITS_DEPLOY_TOKEN setup`
