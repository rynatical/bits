# Known issues and what's left

The smaller things in the big update of December 2026, which is **not live yet**. What must be fixed before it goes live is in [`HANDOVER.md`](./HANDOVER.md), section 3.1. Everything here was found by testing in Chrome on a PC. Whoever picks something up: write the test first, then move the line to "Done" with the commit.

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

## Done
(nothing yet)
