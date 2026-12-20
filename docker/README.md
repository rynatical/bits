# Bits host (Windows PC, Docker Desktop)

| Piece | What it is |
| :--- | :--- |
| `bits-server` container | Node 24 + git, runs as the non-root `node` user, listens on `127.0.0.1:${BITS_HOST_PORT}` only |
| `bits_app` volume → `/app` | The git checkout. Cloned from `BITS_REPO_URL` on first boot, then updated in place |
| `bits_data` volume → `/data` | SQLite database and media. Never bind-mount this to a Windows folder |
| `bits-backup` container | Daily verified database snapshot + media copy to `BITS_BACKUP_DIR`. No network access |
| HTTPS | `tailscale serve` on this PC forwards to the local port |

## Set up from scratch

```bash
cp .env.example .env        # fill in BITS_PUBLIC_ORIGIN, BITS_DEPLOY_TOKEN, BITS_BACKUP_DIR
docker compose up -d --build
tailscale serve --bg --https=443 http://127.0.0.1:3010
```

## Updates

`POST /api/updates/deploy` (what `npm run ship -- web` calls) and Settings → Server Updates both run
`git pull --ff-only`, `npm ci` if `package-lock.json` changed, `npm run build`, then exit with code 75 so
Docker restarts the server on the new version. If installing or building fails, the server goes back
to the previous commit and build and keeps running.

What this does not catch: a release that builds but crashes on startup. Docker then keeps restarting it
and the deploy hook is unreachable. Recover on the PC:

```bash
docker compose stop bits
docker run --rm -v bits_app:/app --entrypoint git bits-server reset --hard <good-commit>
docker compose start bits   # reinstalls and rebuilds as needed
```

The container keeps the code in its volume, so `docker compose up --build` does **not** change the app
version. Rebuild only for a newer Node, or after editing files in `docker/`.

## Restore a backup

```bash
docker compose down         # keeps the volumes
docker run --rm -v bits_data:/data -v "D:/bits-backup:/backup:ro" --entrypoint bash bits-server -c \
  'rm -f /data/bits.db* && cp /backup/bits-YYYY-MM-DD.db /data/bits.db && mkdir -p /data/media && cp /backup/media/* /data/media/'
docker compose up -d
```

## Switching the GitHub repo to private

Put a fine-grained token (this repo only, Contents: Read-only) in `.env` as `GITHUB_TOKEN`, then
`docker compose up -d`.
