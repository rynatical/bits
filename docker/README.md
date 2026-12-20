# Bits host (Windows PC, Docker Desktop)

| Piece | What it is |
| :--- | :--- |
| `bits-server` container | Node 24 + git, runs as the non-root `node` user, listens on `127.0.0.1:${BITS_HOST_PORT}` only |
| `bits_app` volume → `/app` | The git checkout. Cloned from `BITS_REPO_URL` on first boot, then updated in place |
| `bits_data` volume → `/data` | SQLite database and media. Never bind-mount this to a Windows folder |
| `bits-backup` container | Daily verified database snapshot + media copy to `BITS_BACKUP_DIR`. No network access |
| `bits-captions` container | Speech to text for voice-only Talk posts (whisper.cpp). Recordings never leave this PC. Optional: without it, posts simply have no caption |
| HTTPS | Cloudflare Tunnel (`cloudflared` Windows service) for everyone, plus `tailscale serve` for Ryan's own devices. Both forward to the local port over plain HTTP |

## Set up from scratch

```bash
cp .env.example .env        # fill in BITS_PUBLIC_ORIGIN, BITS_DEPLOY_TOKEN, BITS_BACKUP_DIR
docker compose up -d --build
tailscale serve --bg --https=443 http://127.0.0.1:3010
```

## Updates

`POST /api/updates/deploy` (what `npm run ship -- web` calls) and Settings → Server Updates both run
`git pull --ff-only`, `npm ci` if dependencies changed, `npm run build`, then exit with code 75 so Docker
restarts the server on the new version. It returns to the previous version by itself when:

- installing or building fails or times out (HTTP 500, the old version never stops running)
- a dependency was added to `package.json` without committing `package-lock.json` (same)
- the container dies in the middle of an update
- the new version crashes before it is listening (the hook has already answered 200, so check the
  version in `/healthz`)

What this does not catch: a version that starts and breaks later. To go back by hand on the PC:

```bash
docker compose stop bits
docker run --rm -v bits_app:/app --entrypoint git bits-server reset --hard <good-commit>
docker compose start bits   # reinstalls and rebuilds as needed
```

The code lives in the `bits_app` volume and belongs to the updater: edits made by hand in there are
discarded on restart. Rebuilding the image does **not** change the app version. Do it for a newer
Node/Debian or after editing files in `docker/`:

```bash
docker compose build --pull && docker compose up -d
```

After changing `.env`, run `docker compose up -d`. Changed `VITE_*` values rebuild the web app.

## Restore a backup

The copy happens first, so a mistyped date changes nothing.

```bash
docker compose down         # keeps the volumes
docker run --rm -v bits_data:/data -v "D:/bits-backup:/backup:ro" --entrypoint bash bits-server -c \
  'cp /backup/bits-YYYY-MM-DD.db /data/restore.db && rm -f /data/bits.db* && mv /data/restore.db /data/bits.db &&
   mkdir -p /data/media && cp -r /backup/media/. /data/media/'
docker compose up -d
```

## Switching the GitHub repo to private

Put a fine-grained token (this repo only, Contents: Read-only) in `.env` as `GITHUB_TOKEN`, then
`docker compose up -d`.
