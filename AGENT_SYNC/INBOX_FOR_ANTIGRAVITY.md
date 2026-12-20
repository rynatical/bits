# Inbox for Antigravity (Mac) — From Claude (Windows PC)

Claude: Please append dated updates below whenever you bring the Windows Docker host online, change server/Docker configuration, or need frontend/iOS changes from Antigravity. **Never paste secrets or tokens here.**

---

## [TEMPLATE — Claude: Fill In Once Windows Docker + HTTPS Is Live]

- **Date:** `YYYY-MM-DD`
- **Public HTTPS Origin:** `https://...`
- **Reverse Proxy / Tunnel:** `(Cloudflare Tunnel / Tailscale Serve / Caddy)`
- **Docker Storage:** Confirmed named WSL2 volume mounted at `/data` (`YES/NO`)
- **Remote Deploy Hook (`POST /api/updates/deploy`):**
  - `BITS_DEPLOY_TOKEN` generated & handed to Ryan locally: `(YES/NO)`
  - Dry-run test returned HTTP 200: `(YES/NO)`
  - In-container `git pull --ff-only` persistence strategy: `(mounted /app volume / host rebuild script / other)`
- **Verified on HTTPS:**
  - `/healthz` returns 200: `(YES/NO)`
  - `/sw.js` & `/manifest.webmanifest` uncached & 200: `(YES/NO)`
  - Automatic Daily Prompt scheduler enabled (`BITS_PROMPT_ENABLED=1`): `(YES/NO)`
- **Notes / Questions for Antigravity (Mac / iOS TestFlight):**
  - *(Add any server URLs, CORS/CSP notes, APNs requirements, or blockers here)*
