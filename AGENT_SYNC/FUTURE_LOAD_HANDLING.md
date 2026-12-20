# Future update: handling demand on the backend

**Status:** design only, not started. Ryan asked for it on 2026-12-20 as a later update.
**Who:** Claude or Antigravity. Write your name in `STATUS.md` before you start, one stage per branch.
**Read first:** "What makes Bits different", then "Stages". Numbers marked *(estimate)* are there to be replaced by stage 0.

## What makes Bits different
Most apps see people drift in over the day. The Daily Prompt brings **everybody in the same minute**, and they all record video and upload it **within the same ten minutes**. The answers that arrive in that window are the product: losing one, or showing "too late" because the server was busy, is the worst thing that can happen. Everything else may be slow for a minute.

So we design for the prompt minute, not for the average.

## How it works today
One Node process, one SQLite file (WAL), media files on one disk, one computer behind a Cloudflare Tunnel.

| Part | Today | What happens as more people come |
|---|---|---|
| Upload | The whole file as base64 inside JSON (up to 20 MB), parsed in memory | Around 50 MB of memory for a full-size video *(estimate)*, and parsing blocks everybody else. About 20 at once could reach half of the 2 GB limit |
| Watching video | Streamed from our own disk through our own internet line | **Probably the first real limit.** On a 20 Mbit/s upload line, one 14 MB video takes about 6 s for one friend and about 3 minutes for 30 friends at once |
| Live updates | Every open app asks `/api/live` every 5 s (30 s in the background) | 1,000 open apps are 200 requests a second, and each one looks up the circle again |
| Events | The last 1,000, in memory | A busy minute can push events out before an app has asked; a restart forgets them |
| Feed and circle | Several small queries per post or friend, each blocking the process | Fine for small circles, grows with circle size times posts |
| Push | Sent by the same process, 8 people at a time, one batch after another | The last person gets the prompt late and has less than ten minutes. A restart halfway means the rest get nothing |
| Captions | A queue in the database, one worker | Already the right pattern: it survives restarts and only gets slower |
| Too much traffic | Limits per person, none for the whole server | Nothing protects prompt answers from a rush of video downloads |

## Rules for the design
1. **Never lose an answer.** The phone keeps the capture until the server confirms it.
2. **Slow down on purpose, in a fixed order.** Keep sign-in, prompt answers and text longest; delay captions, then video downloads, then live updates.
3. **Every slow job goes through a queue in the database**, can be repeated safely, and survives a restart.
4. **Privacy does not bend.** Circle checks stay on every read. No shortcut caches one person's answer for another.
5. **Measure, then change one thing.** No stage starts because it sounds useful.
6. **Stay simple.** SQLite and one process go a long way. No Kubernetes, message broker or microservices for an app between friends.

## Stages

### Stage 0: measure (small, worth doing first)
- An admin-only page or route with: requests and time per route (median and slowest 5%), event loop delay, memory, jobs waiting, bytes uploaded and served per hour, free disk space.
- `scripts/load.mjs`: creates N test accounts in a **throwaway container** and plays "the prompt minute" (see "Done when"). Never against the live server.
- Write the measured limits into this file.

### Stage 1: same computer, much more room
*Start when: more than about 50 people are active on a day (estimate), or a prompt minute is visibly slow.*
1. **Stream uploads.** `PUT /api/media/uploads/:id` with the raw bytes written straight to a temporary file; run the authenticity check on that file; then move it into place. Allow continuing after a broken connection (`Content-Range`). Keep the old JSON route until no app uses it.
2. **Upload ticket.** When somebody finishes recording, the app asks for a ticket. It is tiny and fast, and it carries the server's time. An answer whose ticket was issued inside the window counts, even if the bytes arrive a little later on a slow connection. It expires after 5 minutes. *Ryan's rule is "no late answers": this keeps it, because nothing recorded after the window can get a ticket. Confirm with him first.*
3. **One `jobs` table** for push, captions, file deletion and later video conversion: `kind, payload, unique_key, run_after, attempts, leased_until`. Workers take a job for a limited time, retry with growing pauses, and `unique_key` prevents duplicates (`prompt:<id>:<user>`). The prompt and its jobs are written in one transaction.
4. **Push faster.** Send 50 to 100 at a time instead of batches of 8, prompts before everything else. Goal: everyone within 20 seconds.
5. **Let the server set the pace.** `/api/live` returns `pollAfterMs`, and apps obey it with ±20% randomness. Under load it goes from 5 s to 15 or 30 s. After an error, apps wait longer each time, also with randomness, so they don't all come back together.
6. **Limits for the whole server**, per kind: for example 6 uploads being checked, 30 video streams, 200 waiting requests. Over the limit: `503` with `Retry-After`, shown as "Busy for a moment, trying again". Prompt answers have their own reserved share.
7. **Fewer queries.** Load the feed, comment counts and circle with one query each instead of one per post or friend. Keep each person's circle in memory and clear it when a connection changes. That must include removing a friend, immediately.
8. **Smaller files.** Convert video once after upload to 720p H.264 at about 2 Mbit/s, with a small preview picture. Show the original until that is done, and never convert during the prompt window.

### Stage 2: live connection and separate workers
*Start when: stage 1 is in and polling is still the largest share of requests, or background jobs slow down the app.*
- Replace polling with server-sent events (`/api/live/stream`), with a sign of life every 25 s so the tunnel keeps it open, and `Last-Event-ID` to catch up. Polling stays as the fallback.
- Store events in the database per receiver group with a short lifetime, so a restart or a busy minute loses nothing.
- Run push, captions and conversion as their own container from the same code, reading the `jobs` table.
- Move heavy reads into worker threads with their own read-only SQLite connections. WAL allows many readers beside one writer.

### Stage 3: leave the home computer
*Start when: our upload line is the limit, when Bits must stay up while the PC is off, or when it is no longer only for friends of friends.*
- **Media first:** object storage (for example Cloudflare R2 or S3), uploaded and read through links that are signed for one file and expire after a few minutes. The app server still checks the circle before it signs. This takes nearly all traffic off our line.
  - Needs Ryan's decision: friends' photos and videos would then be stored with another company, and a link works for anyone who has it until it expires. Encrypting before upload lowers the first risk.
  - Deleting a post must delete the file there too, with a job that retries and a weekly check for leftovers.
  - Check Cloudflare's current terms for serving video through the tunnel or CDN before relying on it, also for stage 1.
- **Then the server:** one rented machine with the same containers. Only if one machine is not enough: Postgres instead of SQLite, shared events, and several app servers. Expect this to be far away.

## What the app has to do (Antigravity)
- Keep an unsent capture on the phone (IndexedDB) and send it again by itself, also after the app was closed.
- Show the state in plain words: "Sending", "Waiting for a connection", "Sent".
- Obey `pollAfterMs` and `Retry-After`, with randomness.
- Load preview pictures first, the video only for the visible post and the next one.
- Native iOS: use a background `URLSession` for uploads. Same ticket, same route.

## Done when
A load test of the prompt minute passes three times in a row. Start with 200 accounts in circles of 20: everybody opens the app within 60 seconds, 60% send a 5 MB video, and everybody watches five answers.
- No answer is lost, and none with a valid ticket is refused.
- Every account gets exactly one prompt notification, all within 20 seconds, also when the server is restarted halfway.
- 95% of the normal requests take under 300 ms, and memory stays under 75% of its limit.
- A removed friend gets nothing new from the first request after removal, with all caches on.
- The test suite proves: a repeated job does nothing twice, an expired ticket is refused, and over the limit the answer is `503` with `Retry-After`, never a hang.
- It can be rolled back to the version before it without losing data.
