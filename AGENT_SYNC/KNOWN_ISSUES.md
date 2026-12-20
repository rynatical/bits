# Known issues and fix roadmap

The December 2026 big update (`host/release` merged with `ui/feed-media`, `ui/real-content`, and `ui/studio`) passed all **2,273** automated tests (112 suites), typechecks, production build, `main` v4 → v6 → `main` rollback → v6 re-upgrade rehearsal, and a 3-account privacy audit. All Section 3.1 release blockers from [`HANDOVER.md`](./HANDOVER.md) are fixed (see **Done** below). Everything remaining here is non-blocking and prioritized with a concrete roadmap. Whoever picks an item up: write the test first, then move the line to **Done** with the commit.

## 1. Check on a real phone first
Nothing in this update has run on a real iPhone or Android phone yet.
- Camera and microphone: recording, sound and picture in step, selfie videos not mirrored wrongly, turning the phone, a call or a headset taken off while recording.
- "Open phone camera": the app tells a phone from a computer by `'capture' in HTMLInputElement.prototype`. Does that hold on iPhone and Android? Are videos from the phone's own camera ever refused because they carry no camera data?
- Notifications: arrive, open the right post, stop after signing out, come back after signing in.
- HEIC photos, HDR and HEVC videos, 5-minute clips in the studio (memory, heat), saving through the share sheet, adding an exported video again after iPhone has compressed it.
- Pinch on the profile picture, pulling down to refresh, the edge swipe for back, the keyboard over the comment field, the notch and the bar at the bottom.

## 2. Rough edges people may meet
- **Portrait photos** fill the whole height, so an ordinary 3:4 phone photo loses about 38% of its width. Waiting for Ryan: show those whole instead?
- **The counter at the top of the feed** counts only what has loaded: "1/15" on a day with 29 posts.
- **Nearly square portrait photos** (1000x1001) are cut to less than half their width, because they count as portrait.
- **A comment or caption change whose answer got lost** says "No connection" although it may have arrived. A comment typed under a post that is deleted meanwhile is gone.
- **Studio**: its late parts are loaded only when needed, and a missing one blames the phone. A clip that breaks off early starts over in the preview instead of being called damaged. Some Android makers' clips are refused (OnePlus, Xiaomi, some Motorola).
- **Daily Prompt**: the empty screen says "You missed the 10 minutes" to people who joined later too. Server Status says "scheduled" when the scheduler is off.
- **Compose** can't be cancelled while a post is being sent. A short clip posted directly is not checked for damage, as the studio does.
- **Messages about the connection**: some places still say "No connection. Check your internet" when the server had the problem. Comments, the activity list and the invite page don't try again by themselves (`src/utils/tryAgain.ts` is there for it).
- **Notices and the "New bits" / "New version" buttons** can cover the author's name in the feed until they are gone.
- **Small touch targets** under 44 px: Close in "Add a Friend", some names, "View replies", a few controls in the studio on very small phones.
- **Videos saved back from Google Photos' cloud** can be refused: they carry the same label as YouTube downloads.
- **A friend removed** in the second a notification goes out may still get that one notification.
- The sentence "Open phone camera" also shows on a computer, where it opens a file picker.

## 3. Under the hood
- **Uploads that never became a post** stay in the media folder. They need a careful clean-up: deleting something that is still used would be far worse than the space.
- **Deleted text**: overwritten in the database file and cleared once at the first start. SQLite can still leave a stray copy when it rearranges pages (3 of 18,466 texts in a stress test). A `VACUUM` once a day before the backup would close it.
- **Two ways of doing one thing**: feed and studio each check a finished recording and watch the microphone (`recordedVideo.ts` / `lostTrack.ts`, `tidyFile.ts` / `watchMicrophone`). Keep one.
- **Parts that load late** (studio, file check) have names that change with a new build. An app left open over an update may not find them until it is reloaded.
- `/api/live` hands out one running number for the whole server: it tells that something happened, not who or what.
- The check of where a photo or video comes from reads labels in the file. It keeps honest people to the rule; a file made by hand can get past it. Sound files sent straight to the server are not checked at all.
- Tests that failed once on a very busy PC and passed alone: `updates_apply`, `push_updates`, `upgrade_everyday`.

## 4. Wanted, not started
- Studio: undo for everything, pictures in the timeline strip, placing and resizing layers on the picture itself.
- Daily Prompt: video answers of 30 seconds instead of 15. Waiting for Ryan.
- Handling many people at once: see `FUTURE_LOAD_HANDLING.md`.

## 5. Privacy & Security Hardening Roadmap (from 2026-12-20 3-account audit)
- **P1 — Cap `DELETE /api/auth/sessions` old-cookie `'everything'` grace window (`server/account.ts`, `server/replacedTokens.ts`):** Cap `'everything'` on a replaced cookie (e.g. ≤15m) and/or require a non-replaced token for sensitive mutations (`DELETE /api/auth/sessions`, `POST /api/account/delete`) so a copied cookie cannot rotate and lock out an unused new cookie if the legitimate device goes offline immediately.
- **P1 — Hide removal oracle on `GET /api/nfc/invites/:code` (`server/app.ts`):** Currently returns `200` without `avatarUrl` when `wasRemoved` is true (preserving `avatar_farewell.test.ts:210`). Roadmap: align with `/accept` and `/avatar` by returning `404` (`INVITE_DOES_NOT_WORK`) for removed friends and updating `avatar_farewell.test.ts`.
- **P2 — Unify `403` vs `404` existence oracles for non-circle lookups (`server/app.ts`):** Return `404` instead of `403` on `/api/posts/:id`, `/api/posts/:id/comments`, non-avatar `/media/:key`, and prompt replies when the viewer is outside the author's circle (matching avatar/deletion routes; client already treats 403/404 identically).
- **P2 — Switch regular `/media/:mediaKey` from `immutable` to `private, no-cache` + ETag (`server/storage.ts`):** Keeps 304 bandwidth savings while forcing deletion/friend-removal revalidation without waiting for logout (`Clear-Site-Data`). Update `feed_comments_gif.test.ts:400` accordingly.
- **P2 — Garbage-collect orphaned unposted uploads & stale prompt/cross-friend notification rows (`server/app.ts`, `server/promptScheduler.ts`, `server/friends.ts`):** Safe periodic sweep for unreferenced `media_objects` older than 24h, plus deleting `notifications` rows tied to rolled-over prompts or removed friends' posts so zero residual rows remain in `bits.db`.
- **P3 — Daily `VACUUM` before backup (`docker/backup`):** Closes rare SQLite page-rearrangement deleted-text residue (3/18,466 in stress test).
- **P3 — Deduplicate recording/microphone helpers (`src/utils/recordedVideo.ts` / `lostTrack.ts` vs `src/studio/tidyFile.ts` / `voiceover.ts`)** and bring back 10-second rotating anti-screenshot QR codes when ready.

## Done (2026-12-20 — merged & verified by Antigravity)
- **HANDOVER 3.1 #1:** Fixed silent-stall video freeze in `src/utils/useBitVideo.ts` (ignore stationary `timeupdate` after `waiting`; 2 TDD tests in `missing_media.test.tsx`).
- **HANDOVER 3.1 #2:** Added per-account 24h IndexedDB + localStorage post drafts (`src/utils/postDrafts.ts`) across words, photo, video, and voice memo; cleared on post/discard/sign-out, never auto-posted (17 TDD tests in `post_drafts.test.tsx`).
- **HANDOVER 3.1 #3:** Fixed comment list jumps in `src/utils/useKeepPlace.ts` + `CommentRow.tsx` (6 TDD tests in `keep_place.test.tsx` & `comments_sheet.test.tsx`).
- **HANDOVER 3.1 #4:** Recovery code paste extraction & normalization on client (`src/utils/recoveryCode.ts`, `AuthView.tsx`) and server (`server/auth.ts`) — handles full Notes copy string, lowercase, spaces, and missing dashes (27 TDD tests).
- **HANDOVER 3.1 #5:** Added Studio bin 500ms double-tap guard + `restoreTrack()` + 5s in-Studio Undo pill (`VideoStudioPage.tsx`, `timeline.ts`; 8 TDD tests) and finished early-ended clip handling (`da5ae83` + `39844e9`).
- **HANDOVER 3.1 #6:** Connected Video Studio publish to `29956ee` (`send({ type, made, words })` + `createPost` + `job.signal` in `App.tsx`, `lostPosts.ts`, `useSend.ts`).
- **HANDOVER 3.1 #7:** Wired UI to `38833f4` server contract (`POST /api/auth/recovery-code/saved` + `409 CODE_ENDED`, updated copy, `"Sign out all others"` open-invites warning, `409 code === 'answer-outstanding'`, `signingOutOthers` forwarding `signal` & `attemptId`, plus `ask()` `AbortSignal` fix in `src/api/client.ts`).
- **HANDOVER 3.1 #8:** Fixed `lost_answer_app.test.tsx` race (`useLayoutEffect` + synchronous `noteCodeTrouble`, `onceSignedIn` / `useRequest` race guards, async save await; verified 10/10 sequential + 8/8 parallel).
- **All 11 `host/release` merge test failures + 7 `ui/real-content` WIP tests fixed**, including WAL privacy scrub in `server/deletion.ts` (`discardMedia` + `emptyWal` in `removeQueuedFiles`), `server/avatars.ts` `409` auth delegation, `ConfirmDialog` `AnimatePresence` re-entry fix, prompt notification TTL, and `"Install Update & Restart"` confirmation.
- **Privacy Audit Fixes (`570ba73`):** Global `Cache-Control: no-store` on `/api/*`, `Vary: Cookie` on invite preview, `private, no-store` on ephemeral Daily Prompt media, `Clear-Site-Data: "cache"` on logout & account delete, earliest-chain timestamp in `newTokenArrived`, and `codeIsSaved()` cleanup on sign-out.
