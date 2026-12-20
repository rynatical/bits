# Bits v1.0 — Architecture & Claude Windows Docker Handoff Guide

> **🤝 WORKING IN PARALLEL WITH ANTIGRAVITY (MAC):**
> Start every session by reading [`AGENT_SYNC/README.md`](./AGENT_SYNC/README.md), [`AGENT_SYNC/STATUS.md`](./AGENT_SYNC/STATUS.md), and [`AGENT_SYNC/INBOX_FOR_CLAUDE.md`](./AGENT_SYNC/INBOX_FOR_CLAUDE.md). Post updates back in [`AGENT_SYNC/INBOX_FOR_ANTIGRAVITY.md`](./AGENT_SYNC/INBOX_FOR_ANTIGRAVITY.md) (never put secrets in `AGENT_SYNC/`!).

This document is written specifically so **Claude** (or any future maintainer) can immediately grasp how **Bits v1.0** works end-to-end, take over hosting on a **Windows PC running Docker Desktop (WSL2)**, coordinate with Antigravity's Mac release shipper (`scripts/ship.mjs`), and switch from a public GitHub repo today to a **private GitHub repo** later without breaking in-app graceful updates.

---

## 1. Product Philosophy & Non-Negotiable Rules

**Bits** is a mobile-only PWA supplement to daily life for close in-person friends — never a doomscroll feed.

1. **Mobile-only**: No desktop chrome (`MobileShell` constrains to mobile portrait width if opened on desktop).
2. **Final Brand & Theme**:
   - **Logo**: `bits` lowercase wordmark where the **`i`** is the logo mark (clean vertical ink bar + separated circular dot in active accent color). Notification & Home Screen PWA icons use the **whole `bits` logo** (`public/icons/app-192.png`, `app-512.png`, `apple-touch-icon-180.png`, `badge-96.png`).
   - **Theme**: **01 · Acid Lime** (`#C8F542` on True OLED `#000000` / GC Carbon `#0D0D0D`, and WCAG AA `#3F6A00` on Crisp Neutral Light `#FFFFFF` / `#F4F4F6` — zero warm cream, zero Facebook blue).
   - **Platform Chrome**: Auto-detected **iPhone** native WebKit GPU-composited Liquid Glass (`-webkit-backdrop-filter`, zero JS blur) vs **Android** crisp flat surfaces (`.glass-*` and `[class*="backdrop-blur"]` disabled on `data-platform="android"` for locked 120Hz scrolling).
3. **Strict Ethics & Privacy**:
   - Zero likes, zero follower counts — **mutual in-person circle only**.
   - **Hidden comments** (80% sheet, lazy-loaded on tap; feed ships instant `commentCount` only).
   - **Silent authenticity checking**: No visible "Verified" badges on feed cards. Binary EXIF / QuickTime / `BITS_VERIFIED_V1` checks happen silently during upload/import (with a brief checking/explainer modal and a clear blocked popup on failure), enforced on **both** client and server.
   - **Only outside media allowed**: Official **GIPHY** (or **KLIPY**) inline autoplaying, non-pausable GIFs in **comments only** (direct mobile-to-CDN, strictly server-allowlisted).
   - **No post-share notifications**: Push notifications fire ONLY for direct interactions (**replies, `@` mentions, video replies, NFC connects**) and the **Daily 10-minute Prompt**.
   - **Daily Prompt**: Random 10-minute window; question NEVER leaked in advance or in push text (`"Time to share a bit of yourself — 10 minutes left"`); no late posting (`See answers` only after expiry); raw live camera photo/video only; ephemeral visual replies deleted on next prompt; never shown on profile.
   - **Talk Posts**: Text-only, Voice Memo-only (giant morphing Play ↔ flattened waveform + hold-to-scrub + on-device auto-caption underneath), or Both (no duplicate auto-caption). Audio capped at **60s**. Audio **replies** are **NEVER** auto-captioned.
   - **Video Replies Privacy**: If original poster is in viewer's circle → tappable `Video reply to Sam · View original →` (`< Back`). If NOT in viewer's circle → still shows friend's full video reply, redacts original poster as `Priya's video reply to someone`, and server returns `403` on `/api/posts/:id`.

---

## 2. Repository Architecture Map

```
bits/
├── server/
│   ├── index.ts                 # HTTP server entrypoint + re-entrant graceful shutdown (exit 75 for updates)
│   ├── app.ts                   # Express 5 API, CSRF guard, auth, circle, media, feed, comments, prompt, push, updates, SPA
│   ├── db.ts                    # Built-in Node `node:sqlite` (WAL mode), schema v3 (incl. NFC waitlist + referrals), mutual circle helpers, WAL checkpoint
│   ├── auth.ts                  # Async scrypt hashing, SHA-256 sessions, Notes recovery code generator, bounded LRU rate limiter
│   ├── storage.ts               # Hardened async media store: magic bytes, random 128-bit keys, optional PQC at-rest, 32MB LRU, RFC 9110 Range
│   ├── gifValidator.ts          # Strict official GIPHY / KLIPY CDN URL allowlist (blocks arbitrary external images/memes)
│   ├── promptScheduler.ts       # Automatic random awake-hours Daily Prompt scheduler (SQLite-persisted, no double-fires)
│   ├── push.ts                  # GC Hub-pattern Web Push: atomic VAPID row, SSRF + private-IP DNS agent, 16-hex endpointKey masking, 404/410 pruning
│   ├── updates.ts               # GC Hub-pattern LiveEventBus (in-memory) + GitUpdateManager (env-var GITHUB_TOKEN, dirty/busy/blocking guards)
│   ├── seed.ts                  # Opt-in demo circle seeder (ONLY runs when BITS_SEED_DEMO=1)
│   └── crypto/pqc.ts            # Hybrid ML-KEM-768 (FIPS-203) + X25519 + HKDF-SHA256 + AES-256-GCM handshake & at-rest envelope
│
├── AGENT_SYNC/                  # Shared async coordination folder between Antigravity (Mac) & Claude (Windows PC)
├── scripts/
│   └── ship.mjs                 # Unified Mac CLI (`npm run ship -- web|ios|all`) -> Windows PC deploy hook & TestFlight
├── .github/workflows/
│   └── ios-testflight.yml.example # Cloud macOS TestFlight builder + 80-day auto-refresh cron
├── CLAUDE.md                    # Auto-loaded Claude Code startup instructions -> points to AGENT_SYNC/
│
├── src/
│   ├── App.tsx                  # Mobile shell router (/welcome, /connect/:code), 120Hz virtualized detent feed, isolated 1Hz prompt pill, live poller
│   ├── theme.ts                 # Acid Lime + palettes, OLED/Carbon/Light, iOS/Android auto-detection, dynamic <meta name="theme-color">
│   ├── index.css                # Surface variables, iOS GPU Liquid Glass vs Android flat overrides, .detent-feed GPU compositing
│   ├── types.ts                 # Shared TypeScript interfaces
│   ├── api/client.ts            # Proxy-resilient API client (X-Bits-App: 1 check, X-Bits-Client: 1 CSRF header)
│   ├── crypto/pqcClient.ts      # Browser hybrid ML-KEM-768 + X25519 handshake client
│   ├── utils/
│   │   ├── mediaCache.ts        # `active ± 2` mount window + `active + 1` preload + LRU eviction + 1.2KB low-res blur proxy generator
│   │   ├── mediaAuth.ts         # Client binary EXIF / QuickTime / BITS_VERIFIED_V1 verifier + 720p medium-light on-device downscaler
│   │   ├── gifClient.ts         # Direct mobile-to-GIPHY / KLIPY API search client (zero GIF traffic on server!)
│   │   └── pushClient.ts        # iOS standalone PWA gate, Android Chrome push, SW ready sync, stale subscription recovery
│   └── components/              # FeedCard, AudioBubble (HeroAudioPlayer), CommentsSheet, GifKeyboardDrawer, ComposeSheet,
│                                # VideoStudioPage, PromptAnswerSheet, DailyPromptViewer, NfcConnectSheet, NfcInviteView,
│                                # LandingPage, AuthView, ProfileView, CircleTab, SettingsSheet, AuthenticityModal, BitsLogos
│
├── public/
│   ├── sw.js                    # Zero-fetch-caching Service Worker: Web Push, notificationclick, pushsubscriptionchange
│   ├── manifest.webmanifest     # Standalone PWA manifest (separate `any` and `maskable` icons)
│   ├── icons/                   # Opaque 180×180 Apple Touch Icon, 192/512 PWA icons, 96×96 white-on-transparent Android badge
│   ├── photos-720p/             # Local 720p medium-light sample photos (used only when BITS_SEED_DEMO=1)
│   └── videos-720p/             # Local 720p medium-light sample MP4 clips (used only when BITS_SEED_DEMO=1)
│
├── tests/
│   ├── server/                  # 30 backend tests (PQC, Auth/NFC/Waitlist, Feed/Comments/Nested/GIF/Range, Push/Updates/Scheduler/DeployHook, Gauntlet)
│   └── client/                  # 13 client tests (120Hz mount window/cache, Theme/WCAG, FeedCard, HeroAudioPlayer, CommentsSheet nested, DailyPromptViewer, NfcWaitlist, AuthModal, Landing)
│
├── .env.example                 # Complete Windows server environment variable reference
├── .env.deploy.example          # Mac `scripts/ship.mjs` local deployment env reference (gitignored)
├── Dockerfile                   # Node 24 + git runtime image (the app is cloned into a volume, not baked in)
├── docker-compose.yml           # Windows Docker Desktop host: server + daily backup
└── docker/                      # Entrypoint, backup script and host notes (README.md)
```

---

## 3. Running Locally & Testing (Mac / Linux / Windows)

Requires **Node.js >= 22.13** (developed on **Node 24 / 26** using built-in `node:sqlite` — zero native C++ addons!).

```bash
npm install
npm test                                  # Runs all 43 server + client TDD tests (Vitest)
npx tsc --noEmit && npx tsc -p tsconfig.server.json
npm run build                             # Builds production mobile PWA into dist/

# Local test run with pre-seeded demo circle (@ryan / bits-demo-123):
BITS_SEED_DEMO=1 PORT=5173 npm run server

# Clean production run (first signup automatically becomes host admin!):
BITS_SEED_DEMO=0 PORT=3000 npm run server
```

---

## 4. Windows Docker Deployment Checklist (For Claude)

> **Done 2026-12-19.** How the host actually runs, updates, backs up and recovers: [`docker/README.md`](./docker/README.md).

When setting up the Windows home server:

1. **Create `.env`**:
   - Copy `.env.example` → `.env` and fill in `BITS_PUBLIC_ORIGIN`, `BITS_VAPID_SUBJECT`, and optional `VITE_GIPHY_API_KEY`.
2. **CRITICAL — SQLite WAL Volume on Windows Docker Desktop**:
   - **ALWAYS** mount `/data` to a **named Docker volume** (`bits_data:/data`, which lives on WSL2 Linux ext4) — **NEVER** bind-mount `C:\Users\...\data:/data` over Windows NTFS/9p, because SQLite WAL shared-memory (`-shm`) locking can corrupt or throw `SQLITE_IOERR` on NTFS bind mounts.
   - To back up `/data` to Windows safely, periodically copy from the container (`docker exec bits-server ...` or sqlite online backup) rather than live-mounting NTFS.
3. **HTTPS Reverse Proxy (REQUIRED for iPhone & Android Web Push + NFC + Camera)**:
   - Mobile browsers **require HTTPS** for `navigator.serviceWorker`, `PushManager`, `NDEFReader` (Android NFC), and live `getUserMedia` camera access.
   - Recommended zero-port-forwarding options on Windows:
     - **Cloudflare Tunnel (`cloudflared`)** pointing `https://bits.yourdomain.com` → `http://localhost:3000`, OR
     - **Tailscale Serve / Funnel** (`tailscale serve --bg 3000`), OR
     - **Caddy** with automatic Let's Encrypt TLS.
   - Set `BITS_TRUST_PROXY=1` and `BITS_PUBLIC_ORIGIN=https://your-domain.example` in `.env` so secure cookies, NFC invite links, and CSRF Origin checks match your HTTPS domain.
   - **Do NOT cache `/sw.js`, `/manifest.webmanifest`, `/healthz`, or `/api/*`** at the proxy/CDN layer!
4. **In-App Graceful Git Updates & Mac Remote Deploy Hook (`POST /api/updates/deploy`)**:
   - The server polls git cleanly via `server/updates.ts`:
     - Uses `git fetch origin -- <branch>` and `git pull --ff-only origin -- <branch>`, then rebuilds `dist/` and triggers a clean HTTP drain + WAL checkpoint + `process.exit(75)`.
     - Docker's `restart: always` immediately restarts the container onto the new build.
     - Connected phones (both Android Web PWA AND upcoming iPhone TestFlight shell) polling `/api/live` detect the new `version` / `bootId` without losing open UI and display the non-blocking **`New bits vX.Y.Z ready · Tap to reload`** pill.
   - **Mac Remote Ship Trigger (`npm run ship -- web`):**
     - Set a random `BITS_DEPLOY_TOKEN` (>= 24 chars) in Windows `.env` and share it with Ryan locally for Mac `.env.deploy`.
     - Mac calls `POST https://<host>/api/updates/deploy` with `Authorization: Bearer <BITS_DEPLOY_TOKEN>` (validated with constant-time SHA-256 `timingSafeEqual`) to run `checkForUpdates()` + `applyUpdate()` automatically after pushing to GitHub!
   - **Note for Docker containers**: If you want in-app `git pull` to persist across container restarts (instead of rebuilding the Docker image), mount the git checkout in a Linux WSL2 volume at `/app` (or run `docker compose up -d --build` from a host script triggered by GitHub webhook/cron).
5. **Switching from Public GitHub Repo → Private GitHub Repo Later**:
   - Today while public: leave `GITHUB_TOKEN` empty in `.env`.
   - When switching the GitHub repo to **Private**:
     1. Create a GitHub **Fine-Grained Personal Access Token** scoped ONLY to the `bits` repository with **Contents: Read-only** (or add a read-only SSH Deploy Key).
     2. Add `GITHUB_TOKEN=github_pat_...` to `.env` (or Docker secret) and restart the container.
     3. `GitUpdateManager` injects it ephemerally via `GIT_CONFIG_COUNT`/`GIT_CONFIG_VALUE_0` environment variables — it is **never** passed in `argv`, **never** written into `.git/config`, and scrubbed from any error strings.
6. **Official Mobile GIF Keyboard Key**:
   - By default (when `VITE_GIPHY_API_KEY` is blank), the GIF drawer shows built-in verified demo loops so everything works offline/out-of-the-box.
   - For the full live GIPHY library on phones: create a free GIPHY Developer App API key, set `VITE_GIPHY_API_KEY=...` before `npm run build` (or Docker build arg). To swap to KLIPY, set `VITE_GIF_PROVIDER=klipy` + `VITE_KLIPY_API_KEY=...`.
   - Zero GIF bytes ever touch the Windows server — phones fetch MP4/WebP directly from official GIPHY/KLIPY CDNs, and `server/gifValidator.ts` enforces strict CDN hostname allowlisting on every submitted GIF comment.

---

## 5. Key Security & Performance Invariants (Verified by Gauntlet)

Do not weaken any of these invariants in future edits:
- **Media Access Control (`server/app.ts`, `server/storage.ts`)**: `GET /media/:mediaKey` requires session auth + `areConnected(viewer, owner)`; uploads validate strict MIME allowlist + binary magic bytes + authenticity markers; files use unpredictable 128-bit random keys and serve with `Cache-Control: private, immutable`, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`. Set `BITS_AT_REST_PQC=1` to wrap every media file on disk in a Hybrid ML-KEM-768 + X25519 AES-256-GCM envelope.
- **Post-Quantum Cryptography (`server/crypto/pqc.ts`)**: Hybrid ML-KEM-768 (FIPS-203) + X25519 with all-zero point rejection, transcript-bound HKDF-SHA256 combiner, AES-256-GCM AEAD, and secret buffer zeroing.
- **Auth & Recovery (`server/auth.ts`)**: Async non-blocking `scrypt` with constant-time dummy verification on unknown handles; one-time `BITS-XXXX-XXXX-XXXX-XXXX` Notes recovery code stored hashed only; password recovery rotates both password + recovery code and revokes all prior sessions.
- **CSRF Guard (`server/app.ts`)**: Cookie-authenticated mutations on `/api/*` verify `Sec-Fetch-Site`, `Origin`, and `X-Bits-Client: 1` (sent by `src/api/client.ts` and `public/sw.js`).
- **Web Push SSRF & IDOR Hardening (`server/push.ts`)**: Exact browser push host allowlist + custom `https.Agent` DNS IP validation blocking loopback/RFC1918/link-local/CGNAT/ULA/IPv4-mapped IPv6; all subscribe/unsubscribe/test/devices queries strictly scoped to `user_id`; raw endpoints never exposed in API responses (only 16-hex SHA-256 `endpointKey`).
- **NFC TestFlight Waitlist (`POST /api/waitlist`, `GET /api/admin/waitlist`, `server/db.ts`)**: Unauthenticated NFC taps (`/connect/:code`) require a valid Apple ID email, persist every inviter in `waitlist_referrals`, and retroactively create mutual circle connections on future `POST /api/auth/register` via email or saved `waitlistClaimToken`. Admin-only export produces formula-safe App Store Connect TestFlight CSV (`First Name,Last Name,Email`).
- **120Hz Mobile Rendering (`src/App.tsx`, `src/components/FeedCard.tsx`, `src/utils/mediaCache.ts`)**: Mount window `active ± 2`, preload `active + 1`, explicit `<video>` hardware decoder teardown on unmount (`pause() + removeAttribute('src') + load()`), GPU `transform` dock shift (zero layout reflow), isolated 1Hz `<PromptCountdownPill>` leaf so `<App>` never ticks every second.
