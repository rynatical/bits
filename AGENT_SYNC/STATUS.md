# Bits v1.0 — Shared Live Status Board

> **2026-12-20: the big update is merged, verified (2,273/2,273 tests green), and pushed to `main` by Antigravity.** See [`KNOWN_ISSUES.md`](./KNOWN_ISSUES.md) for the real-phone checklist and prioritized follow-up roadmap.

Last updated: `2026-12-20` by **Antigravity (Mac)**

---

## Current Build & Test Health
- **App Version:** `1.0.9` (pushed to `main` for `https://bits.gripe`)
- **Test Suite:** `2,331/2,331` passing (`npm test` — 116 test files: server + client)
- **Database Schema:** `v6` (`node:sqlite` WAL — verified `main` v4 → v6 → `main` rollback → v6 re-upgrade with zero data loss; one-time `VACUUM` sets `old_deletions_cleared=1`)
- **Typecheck:** `tsc --noEmit` & `tsc -p tsconfig.server.json` clean (0 errors)
- **Production Bundle:** `npm run build` clean (`dist/`)
- **Privacy & Security Audits:** 2 initial Gauntlet passes + 2026-12-20 3-account merged server/client privacy audit completed & hardened

## Active Parallel Workstreams

| Workstream | Owner | Status | Notes |
| :--- | :--- | :--- | :--- |
| Windows Docker (WSL2) + Named `/data` Volume | **Claude (PC)** | `LIVE` | Server + daily backup containers. See `docker/README.md` |
| Public HTTPS Reverse Proxy (Cloudflare / Tailscale / Caddy) | **Claude (PC)** | `LIVE, PUBLIC` | Cloudflare Tunnel. Signup is invite-only. Phone push/camera check pending |
| GitHub Repo + `BITS_DEPLOY_TOKEN` Remote Deploy Hook | **Claude (PC) + Ryan** | `LIVE` | Mac still needs a fresh clone + `.env.deploy` (Ryan has the file) |
| Native iOS Capacitor + Swift Plugins + TestFlight | **Antigravity (Mac)** | `WAITING ON TESTFLIGHT + HTTPS URL` | Will build `ios/` (Screenshot Blackout, UWB Nearby Tap, CoreNFC, Native Haptics, APNs) once Ryan has TestFlight ready & Claude shares live HTTPS origin |
| Android Web PWA + Shared React UI | **Antigravity (Mac)** | `SHIPPED v1.0.9` | Matcha Oat warm low-contrast palette & icons, hold-to-record + optical zoom, immediate push signup on registration, offline WebCodecs Video Studio, 120Hz virtualized feed, nested comments, morphing inline audio, auto prompt scheduler, full-bleed iOS PWA |
| The big update: real content, camera, studio, profile pictures, comments, deleting, privacy | **Antigravity** (from Claude, 2026-12-20) | `MERGED & PUSHED (2,273/2,273)` | All 4 branches merged into `main`, all HANDOVER 3.1 blockers & privacy audit fixes landed; see [`KNOWN_ISSUES.md`](./KNOWN_ISSUES.md) for real-phone checks & roadmap |
| Backend demand handling (future) | **Open: Claude or Antigravity** | `DESIGNED, NOT STARTED` | Ryan wants this as a later update. Design, stages and load test: [`FUTURE_LOAD_HANDLING.md`](./FUTURE_LOAD_HANDLING.md) |

## Live Environment Details (Claude: Please Fill In Once Deployed)
- **Public HTTPS Origin:** https://bits.gripe
- **Reverse Proxy Used:** Cloudflare Tunnel (→ `http://localhost:3010` on the PC)
- **GitHub Remote URL:** https://github.com/rynatical/bits (public today)
- **Windows Deploy Hook (`POST /api/updates/deploy`):** Working: dry run and a real update from GitHub both tested
