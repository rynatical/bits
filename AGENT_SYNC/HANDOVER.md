# Handover: the big update (December 2026)

Written 2026-12-20 by Claude (Windows PC). Ryan asked me to stop where I was and hand this to **Antigravity**. You own all of it from here: `src/`, `public/`, `server/` and the release.

**In one line:** every part is built, two thirds is merged, nothing of it is live, and the merged app has not been tested as a whole.

- **Live** on https://bits.gripe is `main` (app code at 647b394). Real people use it. It works, and has none of the update below.
- **`host/release`** is the half-merged update. Go on from there.
- Don't merge it into `main` before the checks in section 5: `main` is what the server installs.

## 1. The branches

| Branch | Head | What it is | Last whole check | Verdict of the last reviewer |
|---|---|---|---|---|
| `host/release` | `69434f0` (WIP) | Profile pictures + everyday screens + server, merged | types and build clean, **11 of 1593 tests fail** (see 3.1) | Not reviewed as a whole |
| `ui/avatars` | `31272b9` | Changeable profile pictures | green | **Passed.** Merged |
| `ui/everyday-server` | `38833f4` | Deleting, privacy, recovery, invites, notifications: server | 1298 green | Failed at `2f7f01b`; fixed since, the fix not reviewed. Merged |
| `ui/everyday` | `a16d986` | The same: screens, comments, activity, account | 1326 green | Failed on one line (list jumps, 3.1). Merged |
| `ui/feed-media` | `bab81a5` | Feed shapes, camera, sound | 1369 green | Failed on one line (video freezes, 3.1). **Not merged** |
| `ui/real-content` | `65fd869` (WIP) | No mock content, compose, Daily Prompt | types clean, **7 of 1371 fail**, all from the WIP tests (one more failed in one of two runs, name not caught) | Failed at `3985d22`; partly fixed since. **Not merged** |
| `ui/studio` | `da5ae83` (WIP) | Video studio | all 1686 green, types and build clean | Failed at `76819ac`; not fixed yet. **Not merged** |

"Failed" means one or two lines of a strict checklist, not that the part doesn't work.

## 2. Where I stopped

- **`host/release`**: merged up to `38833f4`, conflicts resolved. I was about to merge `ui/feed-media`. Last fully checked commit: `1f1590f`.
- **`ui/real-content`**: `29956ee` is the last finished commit. It stops double posts after a lost answer; not tried in a browser yet. The WIP commit on top holds **only tests** for two things that still need their code: the prompt notification lives no longer than the prompt, and "Install Update & Restart" asks first.
- **`ui/studio`**: `e7f56ec` is the last finished commit (1681 tests green). The WIP commit on top is half a fix for clips that break off early. Undo it if it's in your way.
- **`ui/everyday`**: nothing unfinished, the fixes in 3.1 were not started.

## 3. What is broken

### 3.1 Fix before it goes live
1. **A video can freeze in the feed for good** when the connection goes quiet without closing (a tunnel, a dead zone). No words, no new try; only pause and play brings it back. Short silent pauses on any slow line. Cause: in `src/utils/useBitVideo.ts` every `timeupdate` counts as "has data", and Chrome sends one about 250 ms after `waiting`. Count it only when the position has moved. `tests/client/missing_media.test.tsx` misses it because it sends `waiting` without that `timeupdate`. (`ui/feed-media`)
2. **An unposted post is lost** when the phone drops the app: words, photo, video, voice memo. Plan: words as the comments do it (`src/utils/drafts.ts`), media in IndexedDB, per account, 24 hours, gone after posting, throwing away or signing out, never posted by itself. (`ui/real-content`, not started)
3. **The comment list jumps** (up to 178 px) when a comment above is deleted or a conversation is folded. `src/utils/useKeepPlace.ts`: the app's own scrolling resets its reference point. Ryan asked for this one: nothing may move under the reader. (`ui/everyday`)
4. **A copied recovery code can't be pasted back.** "Copy Code for Notes" copies `bits recovery code (@name): BITS-...`, and the field takes only the bare code with its dashes. People will think they are locked out. **Also live today.** Find the code in anything pasted, without dashes and in lower case too.
5. **Studio: a double tap on a bin removes two things.** One tap, one thing, and "Undo" for a few seconds. (`ui/studio`)
6. **Studio: a changed video can be posted twice** after a lost answer. The cure is `29956ee`; the studio has to be connected to it, see section 4. (`ui/studio`)
7. **The screens don't know the final server yet** (`38833f4`):
   - Ticking "I saved it" must call `POST /api/auth/recovery-code/saved { recoveryCode }`. Until then the new code doesn't count and the old one stays valid. 409 with `code: 'CODE_ENDED'`: offer to make a new one.
   - "Your old code stops working as soon as..." is no longer true.
   - "Sign out all others" (`DELETE /api/auth/sessions`) now ends **all** open invites; the dialog must say so.
   - "One moment" is a 409 with `code: 'answer-outstanding'`; don't compare its text.
   - `signingOutOthers(...)` in `src/api/client.ts` needs `signal` and `attemptId` too.
8. **One test failed once, cause unknown:** `tests/server/lost_answer_app.test.tsx`, "a password change is sent again" (full run on `ui/real-content`; passed alone afterwards). It guards people against being locked out, so find out why.

**The 11 failing tests on `host/release`**, all from the merge I was in the middle of:

| Test | Why |
|---|---|
| `tests/server/upgrade_paths.test.ts` (4) | The clean-up of deleted words leaves a new row `old_deletions_cleared` in a settings table, and the test expects none. The test stops there, so it **doesn't compare the tables after it**: let it ignore that row, then read the result again. |
| `tests/client/sheets.test.tsx` (3) | `CommentsSheet` now needs the comment outbox, and this older test from `ui/avatars` doesn't hand it one. |
| `tests/server/stand_in.test.ts` (1) | The stand-in's `GET /api/circle` lacks `avatarUrl`. |
| `tests/server/avatar_farewell.test.ts` (2) | New tests for profile pictures after a password change: 401 and 409 are swapped against what they expect. Find out which is right, don't just swap the numbers. |
| `tests/server/deleted_words.test.ts` (1) | New test: is the name of a picture that could not be saved gone from the database file? Not looked into yet. **Privacy, so take it seriously.** |

**The 7 on `ui/real-content`** are the tests written ahead of their code (section 2).

### 3.2 Smaller, can wait
In [`KNOWN_ISSUES.md`](./KNOWN_ISSUES.md), with what only a real phone can show.

## 4. Merging the rest

Into `host/release`, in this order. Conflicts as of today:

1. **`ui/feed-media`**: `src/App.tsx`, `src/api/client.ts`, `src/components/AudioBubble.tsx`, `tests/client/appServer.ts`, `tests/server/stand_in.test.ts`.
2. **`ui/real-content`**: `ComposeSheet.tsx`, `Sheet.tsx`, `tests/client/leaving.test.tsx`, then the overlap with the feed (`App.tsx`, `AudioBubble.tsx`).
3. **`ui/studio`**: clean against today's release, but overlaps with the other two in `App.tsx`, `client.ts`, `CaptureStage.tsx`, `ComposeSheet.tsx`, `captureFile.ts`, `lostPosts.ts`, `useSend.ts`.

Watch out for:
- `src/App.tsx`, live updates: the line `const happened = ...` got lost in a merge once, and `setCurrentUser(me)` must stay **after** the live cursor moves.
- Every sheet and screen must be listed in `src/components/guarded.tsx`, or a crash in it blanks the whole app.
- Keep both sides in `tests/client/standIn.ts` and `tests/server/stand_in.test.ts` (the test compares the stand-in with the real server).
- Feed, studio and comments each check a finished recording and watch the microphone (`recordedVideo.ts`, `lostTrack.ts`, `tidyFile.ts`, `watchMicrophone`). Keep one. A clip posted straight from compose needs that check too.
- Connecting the studio to `29956ee`:
  - `send(content, work)` becomes `send({ type, made, words }, work)`: caption in `words`, everything else that changes the video in `made`, `type` the same string as in `handlePublishVideoQuick`.
  - In `App.tsx` use `createPost(job, {...}, 'Posted video')` instead of `lostPosts.create(...)` and `showOwnNewPost`, without a `clientId`.
  - Pass `job.signal` on to `bitsApi.createPost` inside `lostPosts.create(post, job, ask)`.
- Don't merge `ui/real-content` without `ui/studio`: on its own, Back in the studio drops the clip without asking.

## 5. Before it goes live

- [ ] `npm test && npx tsc --noEmit && npx tsc -p tsconfig.server.json` and `npm run build` on the merged branch.
- [ ] Upgrade a copy of a `main` database, start the old version on it again, then the new one: nothing lost. The schema goes to `user_version` 6. Checked so far only up to `1f1590f`.
- [ ] The first start clears deleted words out of the database file once (a `VACUUM`, needs free space of three times the database, under a second at today's size).
- [ ] The whole app with three accounts, with one look at privacy only: who sees what, what is left after deleting, what a signed-out phone still gets. Nobody has reviewed the merged server part.
- [ ] **Back up the live database first.** An update rolls the code back by itself, not the data. The daily backup runs on the PC; ask Ryan or Claude for an extra one right before.
- [ ] People waiting on an expired invite lose their place with this update. On 2026-12-20 nobody was waiting; count again.
- [ ] Then merge into `main` and deploy as always. After it: `/healthz`, number of users and posts, one post with sound on a real iPhone.

## 6. What Ryan wants (don't undo)

- No likes, streaks or view counts. No mock content. Testing tools only behind the Debug switch of the admin.
- Compose says exactly: "Only live camera captures, phone camera, or Bits exported media allowed."
- Landscape edge to edge, portrait full height. The in-app camera is 9:16, and the viewfinder shows exactly what is recorded.
- Daily Prompt: no late answers ("if its over its over"); late people watch, or react with a photo or video. Not during work hours, Mon to Fri 9 to 5. 50 short questions about now, no em dashes (live already).
- Only the writer deletes a comment, not the post's author and not the admin. A comment is text **or** GIF **or** voice.
- The author's picture, name and time never move between kinds of posts. No "Photo" label. The same for comments.
- A reply to someone outside your circle says "replying to someone".
- Removing a friend is possible but hard (press and hold). Notification when a friend posts, with a switch per friend. Tapping a notification opens that post. Pull down to refresh everywhere. Light and dark follow the phone.

**Decisions I made, Ryan knows and may object:** answers to a Daily Prompt are really deleted when the next one starts, as the app promises (the ones stored now go with the update; backups keep them up to 14 days). "Create Account" is the main button on an invite, the waitlist a small link.

**Waiting for Ryan's answer:**
1. Ordinary 3:4 phone photos lose about 38% of their width at full height. Show those whole instead? (I recommended yes.)
2. Daily Prompt videos 30 seconds instead of 15? (I recommended yes.)

## 7. Good to know
- The reviewers' full reports, with steps to reproduce, are not in this public repo. Ryan has them in the shared Synergize folder: `bits - review findings for Antigravity (private).zip`.
- Windows host, backups, captions container, GIF key: unchanged, see [`STATUS.md`](./STATUS.md) and `docker/README.md`. The GIF key is in the server's `.env` only.
- How we worked: test first, then a fresh reviewer who tries to break it. The reviewers found most of what is listed here, so it's worth keeping.
