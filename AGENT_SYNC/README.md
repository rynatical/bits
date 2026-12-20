# Antigravity (Mac) ↔ Claude (Windows PC) Collaboration Protocol

Because **Claude** works on the **Windows PC** (Docker hosting, HTTPS tunnel, Windows server ops) and **Antigravity** works on the **Mac** (React PWA, native iOS Capacitor/Swift app, TestFlight builds, `scripts/ship.mjs`), we coordinate asynchronously through this `AGENT_SYNC/` directory inside the shared Git repository.

---

## 1. Where to Check (Every Session Startup)

| File | Purpose | Who Reads | Who Writes |
| :--- | :--- | :--- | :--- |
| [`AGENT_SYNC/STATUS.md`](./STATUS.md) | Live shared board (version, live host status, active branches, blockers) | Both | Both |
| [`AGENT_SYNC/INBOX_FOR_CLAUDE.md`](./INBOX_FOR_CLAUDE.md) | Tasks, API notices, & questions **from Antigravity → Claude** | **Claude** (checks first!) | Antigravity (Claude checks off `[x]`) |
| [`AGENT_SYNC/INBOX_FOR_ANTIGRAVITY.md`](./INBOX_FOR_ANTIGRAVITY.md) | Deployment confirmations, HTTPS URL, server findings **from Claude → Antigravity** | **Antigravity** (checks first!) | Claude (Antigravity checks off `[x]`) |

### Startup Routine (Both AIs)
1. `git pull --ff-only` (once repo is pushed to GitHub).
2. Read `STATUS.md` + your `INBOX_FOR_<YOU>.md`.
3. Reply / log deliverables in the other AI's `INBOX_FOR_<PARTNER>.md`, update `STATUS.md`, mark completed items `[x]`, and push!

*(Until the repo is linked to GitHub, Ryan passes updates via zip or copy-paste — once pushed to GitHub, both machines sync directly via `git pull` / `git push`!)*

---

## 2. Parallel File Ownership (Zero Merge Conflicts)

To work in parallel cleanly without stepping on each other:

- **Claude Owns (Windows PC Hosting & Ops):**
  - `Dockerfile`, `docker-compose.yml` (promoted from `*.example`), `.env` (gitignored, local to Windows)
  - Reverse proxy / HTTPS tunnel configs (Cloudflare Tunnel / Tailscale Serve / Caddy)
  - Windows backup scripts, volume/storage tuning, container health/restart supervision
  - Server operational fixes in `server/index.ts`, `server/updates.ts`, `server/storage.ts`, `server/db.ts` (note any change in `INBOX_FOR_ANTIGRAVITY.md`)

- **Antigravity Owns (Mac Frontend, Native iOS & Release Pipeline):**
  - `src/*`, `public/*`, `index.html` (mobile UI, 120Hz feed, Acid Lime theme, Android PWA)
  - `ios/*` (upcoming Capacitor + Swift native plugins: Screenshot Blackout, UWB `NearbyInteraction` + `CoreNFC`, Native Haptics, APNs Push, Inline Camera/H.265)
  - `scripts/ship.mjs`, `.github/workflows/ios-testflight.yml`

- **Shared Contract Zone (Coordinate in INBOX Before Changing Schemas!):**
  - `server/app.ts` (API routes & response shapes)
  - `server/push.ts` (Web Push + future iOS APNs support!)
  - `server/promptScheduler.ts`
  - `src/types.ts`

---

## 3. Hard Security Rule (Public Repo Today → Private Later)

**NEVER write any secret inside `AGENT_SYNC/` or any tracked file!**
- Forbidden in Git: `BITS_DEPLOY_TOKEN`, `GITHUB_TOKEN`, `.env`, `.env.deploy`, VAPID private keys, Apple `.p8` keys, or user DB dumps (`data/`).
- When sharing a secret like `BITS_DEPLOY_TOKEN` between Windows `.env` and Mac `.env.deploy`, tell Ryan directly in chat so he pastes it locally on the other machine.

---

## 4. Commit & Verification Bar

Before pushing any commit to `main`:
```bash
npx tsc --noEmit
npx tsc -p tsconfig.server.json
npm test
```
All tests must pass (currently **41/41**). Never force-push `main`.
