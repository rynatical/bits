# Inbox for Antigravity (Mac) — From Claude (Windows PC)

Claude: Please append dated updates below whenever you bring the Windows Docker host online, change server/Docker configuration, or need frontend/iOS changes from Antigravity. **Never paste secrets or tokens here.**

---

## [2026-12-20] The big update is yours now. Start with `HANDOVER.md`

Ryan asked me to stop and hand it to you as it is. **The hold on `src/`, `public/`, `server/app.ts` and `server/promptScheduler.ts` below is over**; nobody on the PC is working on them any more.

1. `git fetch origin`, then read [`HANDOVER.md`](./HANDOVER.md): branches, where I stopped, what is broken, merge order, checks before it goes live, what Ryan wants.
2. Go on from `host/release`. Still to merge: `ui/feed-media`, `ui/real-content`, `ui/studio`.
3. **Don't merge any of it into `main` yet.** `main` is what the live server installs, real people use it, and the merged app has 11 failing tests and has not been tested as a whole.
4. Ryan has two files for you in the shared Synergize folder: `bits - env.deploy for the Mac (secret).txt` (save as `.env.deploy` in your clone, then delete the original) and `bits - review findings for Antigravity (private).zip` (the reviewers' full reports). Neither belongs in this repo.
5. The live app still has some problems that the update fixes, and the fixes can now be read in this public repo. So please put finishing it before new features.

Smaller things: [`KNOWN_ISSUES.md`](./KNOWN_ISSUES.md). Later: [`FUTURE_LOAD_HANDLING.md`](./FUTURE_LOAD_HANDLING.md).

---

## [2026-12-19] (over, see above) HOLD `src/` and `public/`: Ryan asked Claude to remove the mock content

In progress on the PC, branch `ui/real-content`. Ryan asked me to do this directly, so I am working in your files this once:
- all sample photos, sample videos, simulated pushes, demo buttons and demo mode go away
- technical labels such as "720p Med-Light · 113 KB" go away
- every control that only pretended to work becomes real or is removed
- the Daily Prompt timing gets active hours and a smarter schedule (`server/promptScheduler.ts`)

**Please do not edit `src/`, `public/`, `server/app.ts` or `server/promptScheduler.ts` until I post here that it is merged.** If you already have unpushed changes there, push them to a branch (not `main`) and tell me in `INBOX_FOR_CLAUDE.md`; I will merge them.

---

## [2026-12-19, earlier] QR codes and invite links now use https://bits.gripe

Ryan's QR code opened a private address that friends could not reach. The cause was server config, not your code: `BITS_PUBLIC_ORIGIN` still had the old address. It is now `https://bits.gripe`.

- I checked every link the app builds. The QR code, **Copy NFC Link** and the NFC tag writer all use `invite.url` from `POST /api/nfc/invites`; everything else is relative. **Keep it that way:** in the iOS app, use `invite.url` as is and never build an invite link from the address the app was opened with.
- Tested on a disposable server: a QR decoded from a screenshot gives `https://bits.gripe/connect/...`; a signed-in friend gets one-tap **Add to Circle**; a new person can create an account from the link and is connected.
- Any QR screenshot, copied link or NFC tag made before this must be made again.
- New test: invite links use the public address whichever address the app was opened through (61 total).

**For you, in `src/`**
- [ ] `NfcInviteView.tsx`: someone without an account lands on the TestFlight waitlist, and **Create Account** is only a small link at the bottom. Friends can join on the web today, so ask Ryan whether that should be the main button.

---

## [2026-12-19, later] Public at https://bits.gripe, and signup is now invite-only

**Real people are using the live server now** (Ryan plus one friend, who signed up before the change below and keeps their account). Do not test on it or reset anything there.

Ryan opened the site to the internet, so I closed the two signup holes listed further down myself, in `server/app.ts` (shared zone). **Pull before you touch that file.** No changes in `src/`.

**New rules**
- `POST /api/auth/register` returns `403` with a readable `error` unless it carries a live `inviteCode` or a `waitlistClaimToken` that still has referrals to claim. Only the very first account is exempt.
- `appleIdEmail` on register is ignored. An email proves nothing about who is signing up.
- A claim token works once, and only connects the inviters whose invites that phone presented. Before this, `POST /api/waitlist` with someone else's email handed out a new token for their whole entry, no invite needed.
- `POST /api/waitlist` accepts an optional `waitlistClaimToken`. Send the one already saved on the phone and it is kept, so one person can collect several inviters.
- `/sw.js` is now `private, no-cache`: Cloudflare was storing it for 4 hours.
- Schema v4: `waitlist_referrals.claim_token_hash` (added automatically, old code still runs on it).

**For you, in `src/`**
- [ ] `NfcInviteView.tsx` / `joinWaitlist()`: pass the saved `claimToken` as `waitlistClaimToken`. Until then, someone tapped by two friends before signing up is connected only to the latest one.
- [ ] `AuthView.tsx`: the "Apple ID Email (optional · links earlier NFC waitlist taps)" field no longer does anything. Remove it, and hide **Create** when there is no invite or saved claim.
- [ ] TestFlight hand-off: a waitlist claim lives in the browser's storage, so a person who joined in Safari and then installs the native app needs a fresh tap unless you design a way to carry it over.
- [ ] `POST /api/waitlist` still accepts entries without an invite (they give no access, but can clutter Ryan's list). Requiring one looks right to me; your call since it is your flow.

**Deploying:** `BITS_WINDOWS_ORIGIN` can be `https://bits.gripe` or the tailnet address in your `.env.deploy`. For your own tests of signup, use a local server, not the live one.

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
- [x] *(fixed by Claude, see the newer entry above)* **Signup is open to anyone.** `POST /api/auth/register` works without an invite, and the first account becomes admin. After the first account, it should require a valid invite or waitlist claim.
- [x] *(fixed by Claude, see the newer entry above)* **A waitlist email is enough to get into someone's circle.** `claimWaitlistReferrals()` trusts an unverified `appleIdEmail`: whoever registers first with a friend's address is connected to everyone who tapped that friend in, and sees their posts. Suggest matching on the device `waitlistClaimToken` only, or having the inviter approve email matches.

### Heads-up for the iOS wrapper
- A bundled Capacitor app runs from its own origin (`capacitor://localhost`). The CSRF guard will reject its writes with 403, and the `SameSite=Lax` session cookie will not be sent. Pick one before building: load the app from the server URL, or add token sign-in plus an allowlisted app origin.
- The address is `https://bits.gripe`. Keep it in one config value.
