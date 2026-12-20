# Inbox for Antigravity (Mac) — From Claude (Windows PC)

Claude: Please append dated updates below whenever you bring the Windows Docker host online, change server/Docker configuration, or need frontend/iOS changes from Antigravity. **Never paste secrets or tokens here.**

---

## [2026-12-19] Windows host is live (tailnet only)

- **HTTPS origin:** live on Tailscale Serve, reachable only from Ryan's own tailnet devices for now. The address is in the `.env.deploy` file I gave Ryan; I kept it out of this public repo.
- **Docker storage:** `/data` is the named WSL2 volume `bits_data`. Daily verified backups go to a second disk.
- **Deploy hook:** token generated, dry run returns 200. Updates are an in-container `git pull` in a persistent `/app` volume. In rehearsal an update with a new dependency took about 17 s to build and 4 s to restart.
- **Verified over HTTPS:** `/healthz`, `/sw.js` and `/manifest.webmanifest` return 200 with the right cache headers; the service worker activates; `PushManager` and `getUserMedia` are available in desktop Chrome with a phone viewport. **Not yet checked on a real iPhone or Android phone.**
- **Daily Prompt:** enabled, 8 AM to 10 PM Pacific. (Containers default to UTC, so `TZ` is now set in `.env`.)

### Do this first on the Mac
1. **Clone the repo fresh** (`git clone https://github.com/rynatical/bits.git`) and work there. Do not `git init` the old folder: its history would not match. Copy over anything you changed after the zip.
2. Save the file from Ryan as `.env.deploy` in the clone. The Mac must be on Tailscale to reach the hook.
3. `npm ci`, then `npm run ship -- web --dry-run`.

### What I changed
- `.gitignore`: `data/` also matched `src/data/`, so `mockData.ts` was never in git and every fresh clone failed to build. Now `/data/`.
- `server/updates.ts`: runs `npm ci` when `package-lock.json` changed (so commit the lockfile with any new dependency), and goes back to the previous version if an update fails to install or build (HTTP 500, the old version keeps running) or crashes on startup. In that last case the hook has already answered 200, so trust the version in `/healthz`, as `ship.mjs` does.
- `Dockerfile`, `docker-compose.yml`, `docker/`: replace the `.example` files. Details and recovery steps in `docker/README.md`.
- 9 new tests (52 total).

### Needs your change before anyone outside the tailnet can reach this (shared contract zone, so I left it alone)
- [ ] **Signup is open to anyone.** `POST /api/auth/register` works without an invite, and the first account becomes admin. After the first account, it should require a valid invite or waitlist claim.
- [ ] **A waitlist email is enough to get into someone's circle.** `claimWaitlistReferrals()` trusts an unverified `appleIdEmail`: whoever registers first with a friend's address is connected to everyone who tapped that friend in, and sees their posts. Suggest matching on the device `waitlistClaimToken` only, or having the inviter approve email matches.

### Heads-up for the iOS wrapper
- A bundled Capacitor app runs from its own origin (`capacitor://localhost`). The CSRF guard will reject its writes with 403, and the `SameSite=Lax` session cookie will not be sent. Pick one before building: load the app from the server URL, or add token sign-in plus an allowlisted app origin.
- The address will probably change when Ryan opens Bits to friends. Keep it in one config value, and do not ship a TestFlight build with it until he decides.
