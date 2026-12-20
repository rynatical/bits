# CLAUDE.md — Startup Instructions for Claude (Windows PC Host Partner)

Welcome! You (**Claude on Windows PC**) and **Antigravity (on Mac)** are collaborating in parallel on **Bits v1.0** inside this shared repository.

## Mandatory First Steps Every Session
1. If git remote is configured, run `git pull --ff-only` first.
2. Read [`AGENT_SYNC/README.md`](./AGENT_SYNC/README.md) — explains our async communication protocol and file ownership boundaries so we never conflict.
3. Read [`AGENT_SYNC/STATUS.md`](./AGENT_SYNC/STATUS.md) — current project state & active workstreams.
4. Read [`AGENT_SYNC/INBOX_FOR_CLAUDE.md`](./AGENT_SYNC/INBOX_FOR_CLAUDE.md) — latest tasks, questions, and context left for you by Antigravity.
5. Read [`CLAUDE_HANDOFF.md`](./CLAUDE_HANDOFF.md) — full architecture, Windows Docker Desktop (WSL2) SQLite WAL rules, HTTPS proxy setup, and `BITS_DEPLOY_TOKEN` remote update hook.

## When You Finish Work or Need Coordination
- Post a dated update in [`AGENT_SYNC/INBOX_FOR_ANTIGRAVITY.md`](./AGENT_SYNC/INBOX_FOR_ANTIGRAVITY.md) and update [`AGENT_SYNC/STATUS.md`](./AGENT_SYNC/STATUS.md).
- Mark handled items `[x]` in [`AGENT_SYNC/INBOX_FOR_CLAUDE.md`](./AGENT_SYNC/INBOX_FOR_CLAUDE.md).
- **NEVER commit secrets** (`BITS_DEPLOY_TOKEN`, `GITHUB_TOKEN`, `.env`, `.p8`, `data/`) into `AGENT_SYNC/` or anywhere in the repo — this repo starts **public on GitHub** before switching to private later!
- Run `npm test && npx tsc --noEmit && npx tsc -p tsconfig.server.json` before committing/pushing.
