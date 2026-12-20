# Bits runtime image: Node 24 + git only. The app itself is NOT baked in.
#
# docker/entrypoint.sh clones the repo into the `bits_app` volume on first boot, and
# server/updates.ts pulls + rebuilds it in place from then on. So updates survive container
# restarts, and this image only needs rebuilding to pick up a newer Node/Debian.
FROM node:24-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates openssh-client \
  && rm -rf /var/lib/apt/lists/*

COPY docker/entrypoint.sh /usr/local/bin/bits-entrypoint
COPY docker/backup.mjs /usr/local/lib/bits/backup.mjs
RUN chmod 755 /usr/local/bin/bits-entrypoint \
  && mkdir -p /app /data \
  && chown node:node /app /data

ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 BITS_DATA_DIR=/data BITS_SEED_DEMO=0

# Empty named volumes inherit these directories' ownership, so the server never needs root.
USER node
WORKDIR /app
VOLUME ["/data", "/app"]
EXPOSE 3000

# First boot clones, installs and builds before listening, hence the long start period.
HEALTHCHECK --interval=30s --timeout=5s --start-period=300s --start-interval=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

ENTRYPOINT ["bits-entrypoint"]
