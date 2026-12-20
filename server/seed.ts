import type { DatabaseSync } from 'node:sqlite';
import { hashSecret } from './auth.ts';
import { DEFAULT_NOTIF_PREFS, orderedPair } from './db.ts';

/** Tiny ~180B blurred JPEG-like SVG blur proxy data URLs so fast scrolling never flashes empty frames */
function makeBlurProxy(bg1: string, bg2: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 42"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${bg1}"/><stop offset="100%" stop-color="${bg2}"/></linearGradient></defs><rect width="32" height="42" fill="url(#g)"/></svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
}

export function seedDemoCircleIfEmpty(db: DatabaseSync) {
  const count = (db.prepare('SELECT COUNT(*) AS c FROM users').get() as { c: number }).c;
  if (count > 0) return;

  const now = Date.now();
  const min = 60_000;
  const hr = 60 * min;
  const day = 24 * hr;

  const defaultPass = hashSecret('bits-demo-123');
  const defaultRec = hashSecret('BITS-DEMO-DEMO-DEMO-DEMO');
  const prefs = JSON.stringify(DEFAULT_NOTIF_PREFS);

  const users = [
    {
      id: 'u_ryan',
      handle: 'ryan',
      name: 'Ryan',
      bio: 'Building small tools, late afternoon drives, trying to stay off the infinite scroll.',
      vibe: 'Working on bits',
      grad: 'linear-gradient(135deg, #27272A 0%, #3F3F46 100%)',
      role: 'admin',
    },
    {
      id: 'u_maya',
      handle: 'maya',
      name: 'Maya Lin',
      bio: 'Morning pour-overs, wheel throwing, and slow Sunday neighborhood walks.',
      vibe: 'In the studio',
      grad: 'linear-gradient(135deg, #3B4A3F 0%, #1F2922 100%)',
      role: 'member',
    },
    {
      id: 'u_devon',
      handle: 'devon',
      name: 'Devon Brooks',
      bio: 'Over-indexing on cast-iron chili recipes and fixing old keyboards.',
      vibe: 'Cooking tonight',
      grad: 'linear-gradient(135deg, #4B5563 0%, #1F2937 100%)',
      role: 'member',
    },
    {
      id: 'u_priya',
      handle: 'priya',
      name: 'Priya Nair',
      bio: 'Rainy-day pasta, houseplants, and trading book recs with real friends.',
      vibe: 'Home for the night',
      grad: 'linear-gradient(135deg, #2E4E4B 0%, #162B29 100%)',
      role: 'member',
    },
    {
      id: 'u_sam',
      handle: 'sam',
      name: 'Sam Torres',
      bio: 'Digging through $4 jazz bins and biking everywhere before dusk.',
      vibe: 'Spinning Bill Evans',
      grad: 'linear-gradient(135deg, #52433B 0%, #29201C 100%)',
      role: 'member',
    },
    {
      id: 'u_leo',
      handle: 'leo',
      name: 'Leo Vance',
      bio: 'Trail loops after rain, film snapshots, always up for last-minute coffee.',
      vibe: 'Out walking',
      grad: 'linear-gradient(135deg, #4C493A 0%, #26241C 100%)',
      role: 'member',
    },
    {
      id: 'u_hannah',
      handle: 'hannah',
      name: 'Hannah Park',
      bio: 'Reading fiction before bed again. Mostly posting my dog in sunbeams.',
      vibe: 'Reading',
      grad: 'linear-gradient(135deg, #464152 0%, #23202B 100%)',
      role: 'member',
    },
    {
      id: 'u_jordan',
      handle: 'jordan',
      name: 'Jordan Kim',
      bio: 'Not in Ryan’s circle — connected only with Priya.',
      vibe: '',
      grad: 'linear-gradient(135deg, #334155 0%, #0F172A 100%)',
      role: 'member',
    },
  ];

  const insertUser = db.prepare(
    `INSERT INTO users (id, handle, display_name, bio, current_vibe, avatar_gradient, password_hash, recovery_code_hash, role, notif_prefs_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  for (const u of users) {
    insertUser.run(u.id, u.handle, u.name, u.bio, u.vibe, u.grad, defaultPass, defaultRec, u.role, prefs, now - 30 * day);
  }

  // Mutual NFC connections (Ryan is connected to everyone EXCEPT u_jordan!)
  const edges: [string, string, string][] = [
    ['u_ryan', 'u_maya', 'Tapped phones at Blue Bottle'],
    ['u_ryan', 'u_devon', 'Tapped phones at Sunday dinner'],
    ['u_ryan', 'u_priya', 'Tapped phones after ceramics'],
    ['u_ryan', 'u_sam', 'Tapped phones at the record shop'],
    ['u_ryan', 'u_leo', 'Tapped phones on a trail walk'],
    ['u_ryan', 'u_hannah', 'Tapped phones at book club'],
    ['u_maya', 'u_devon', 'Tapped phones in person'],
    ['u_maya', 'u_priya', 'Tapped phones in person'],
    ['u_maya', 'u_sam', 'Tapped phones in person'],
    ['u_maya', 'u_hannah', 'Tapped phones in person'],
    ['u_devon', 'u_sam', 'Tapped phones in person'],
    ['u_devon', 'u_leo', 'Tapped phones in person'],
    ['u_priya', 'u_hannah', 'Tapped phones in person'],
    ['u_priya', 'u_jordan', 'Tapped phones at college reunion'],
  ];
  const insertConn = db.prepare(
    `INSERT INTO connections (user_a, user_b, met_via, met_context, created_at) VALUES (?, ?, 'nfc', ?, ?)`
  );
  for (const [a, b, ctx] of edges) {
    const [x, y] = orderedPair(a, b);
    insertConn.run(x, y, ctx, now - 14 * day);
  }

  // Sample NFC invite from Ryan so QR/link works immediately
  db.prepare(
    `INSERT INTO nfc_invites (code, creator_user_id, label, uses, max_uses, expires_at, created_at)
     VALUES ('ryan-circle', 'u_ryan', 'Ryan’s NFC tag', 0, 50, ?, ?)`
  ).run(now + 365 * day, now);

  // Seed Jordan's private post (so Priya's video reply to Jordan exercises outside-circle redaction!)
  const insertPost = db.prepare(
    `INSERT INTO posts (id, author_id, type, text, caption, media_url, proxy_data_url, video_url, duration_sec, voice_memo_json, replying_to_post_id, replying_to_author_id, auth_source, size_bytes, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  insertPost.run(
    'post_jordan_private',
    'u_jordan',
    'discussion',
    'Slow Saturday mornings with zero plans on the calendar are unbeatable.',
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    0,
    now - 5 * hr
  );

  // Today's rich showcase feed (all 3 Talk styles + 720p Photo + 720p Video + In-Circle & Outside-Circle Video Replies)
  insertPost.run(
    'post_1',
    'u_devon',
    'discussion',
    "Okay real question — is anyone actually cooking tonight or are we doing that thing where everyone makes sad toast at 9pm? Thinking about throwing together a pot of chili if anyone wants to swing by.",
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    0,
    now - 38 * min
  );

  insertPost.run(
    'post_2',
    'u_maya',
    'discussion',
    null,
    null,
    null,
    null,
    null,
    null,
    JSON.stringify({
      durationSec: 44,
      bars: [24, 40, 68, 52, 84, 92, 60, 44, 78, 88, 64, 38, 72, 96, 82, 54, 42, 76, 90, 62, 48, 80, 58, 36, 66, 50, 34, 24],
      autoCaption:
        "Just got back from the studio and my hands are still covered in clay — if anyone's free Sunday morning, I'm bringing fresh pastries over to the park around ten. No need to dress up, just bring coffee.",
    }),
    null,
    null,
    null,
    0,
    now - 52 * min
  );

  insertPost.run(
    'post_3',
    'u_hannah',
    'discussion',
    "Left my phone charging in the kitchen three nights in a row and actually finished two chapters before sleeping. What's one tiny habit that's actually stuck for you lately?",
    null,
    null,
    null,
    null,
    null,
    JSON.stringify({
      durationSec: 36,
      bars: [28, 44, 70, 88, 62, 76, 52, 94, 68, 46, 82, 58, 40, 66, 36, 52, 44, 74, 58, 38],
    }),
    null,
    null,
    null,
    0,
    now - 75 * min
  );

  insertPost.run(
    'post_4',
    'u_priya',
    'photo',
    null,
    'Garlic + blistered cherry tomatoes while the rain hits the window. Zero regrets staying in.',
    '/photos-720p/feed-cooking.jpg',
    makeBlurProxy('#4a2c1c', '#1c120d'),
    null,
    null,
    null,
    null,
    null,
    'bits-camera',
    115660,
    now - 2 * hr
  );

  insertPost.run(
    'post_5',
    'u_sam',
    'video',
    null,
    'Found an old Bill Evans pressing at the thrift shop for $4. Quick sound check.',
    '/photos-720p/feed-vinyl.jpg',
    makeBlurProxy('#2c2119', '#0e0b09'),
    '/videos-720p/vinyl-720p.mp4',
    10,
    null,
    null,
    null,
    'phone-camera',
    486086,
    now - 3 * hr
  );

  insertPost.run(
    'post_6',
    'u_leo',
    'video-reply',
    null,
    'Listening to this while walking home in the drizzle — absolute top-tier $4 find.',
    '/photos-720p/prompt-walk.jpg',
    makeBlurProxy('#26322b', '#0d120f'),
    '/videos-720p/walk-720p.mp4',
    10,
    null,
    'post_5',
    'u_sam',
    'bits-draft',
    1233537,
    now - 150 * min
  );

  insertPost.run(
    'post_7',
    'u_priya',
    'video-reply',
    null,
    'Okay yes I completely agree — slow weekend mornings beat everything.',
    '/photos-720p/feed-vinyl.jpg',
    makeBlurProxy('#2d2218', '#110d09'),
    '/videos-720p/vinyl-720p.mp4',
    10,
    null,
    'post_jordan_private',
    'u_jordan',
    'bits-camera',
    486086,
    now - 4 * hr
  );

  // Older posts (below "You're all caught up")
  insertPost.run(
    'post_old_1',
    'u_ryan',
    'photo',
    null,
    'Quiet morning sketching out ideas before the day picked up.',
    '/photos-720p/prompt-coffee.jpg',
    makeBlurProxy('#3c2f24', '#16120e'),
    null,
    null,
    null,
    null,
    null,
    'bits-camera',
    80513,
    now - 26 * hr
  );

  insertPost.run(
    'post_old_2',
    'u_maya',
    'photo',
    null,
    'Finally wired the warm brass lamp back up on the workbench.',
    '/photos-720p/prompt-desk.jpg',
    makeBlurProxy('#3a3026', '#14110e'),
    null,
    null,
    null,
    null,
    null,
    'phone-camera',
    83920,
    now - 50 * hr
  );

  insertPost.run(
    'post_old_3',
    'u_hannah',
    'photo',
    null,
    'Afternoon nap champion undefeated three weeks running.',
    '/photos-720p/prompt-dog.jpg',
    makeBlurProxy('#463829', '#181410'),
    null,
    null,
    null,
    null,
    null,
    'bits-camera',
    93842,
    now - 74 * hr
  );

  // Comments (including Instagram-style nested reply, @mention, voice comment without auto-caption, and autoplaying inline GIF!)
  const insertComment = db.prepare(
    `INSERT INTO comments (id, post_id, author_id, type, text, mentions_json, reply_to_comment_id, reply_to_name, audio_json, gif_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  insertComment.run(
    'cmt_1',
    'post_1',
    'u_sam',
    'text',
    "Count me in @devon! I'll grab sourdough from the bakery on the way over.",
    JSON.stringify(['devon']),
    null,
    null,
    null,
    null,
    now - 29 * min
  );
  insertComment.run(
    'cmt_2',
    'post_1',
    'u_maya',
    'audio',
    null,
    null,
    'cmt_1',
    'Sam',
    JSON.stringify({
      durationSec: 7,
      bars: [30, 52, 88, 66, 95, 76, 44, 86, 62, 50, 78, 42, 60, 28],
    }),
    null,
    now - 19 * min
  );
  insertComment.run(
    'cmt_3',
    'post_1',
    'u_priya',
    'gif',
    null,
    null,
    null,
    null,
    null,
    JSON.stringify({
      provider: 'bits-demo',
      id: 'demo_rainwalk',
      mp4Url: '/videos-720p/walk-720p.mp4',
      width: 220,
      height: 165,
      title: 'On My Way',
    }),
    now - 11 * min
  );
  insertComment.run(
    'cmt_4',
    'post_2',
    'u_priya',
    'text',
    'I am 100% there @maya, bringing a thermos of pour-over.',
    JSON.stringify(['maya']),
    null,
    null,
    null,
    null,
    now - 31 * min
  );
  insertComment.run(
    'cmt_5',
    'post_4',
    'u_devon',
    'text',
    'Okay never mind my chili, we should all be at your place instead.',
    null,
    null,
    null,
    null,
    null,
    now - 90 * min
  );

  // Daily Prompt (10-minute live window)
  db.prepare(
    `INSERT INTO daily_prompts (id, question, window_minutes, triggered_at, expires_at)
     VALUES ('prompt_today', ?, 10, ?, ?)`
  ).run("What's sitting right in front of you?", now - 90_000, now + 8.5 * min);

  const insertPr = db.prepare(
    `INSERT INTO prompt_responses (id, prompt_id, author_id, media_type, media_url, video_url, duration_sec, created_at)
     VALUES (?, 'prompt_today', ?, ?, ?, ?, ?, ?)`
  );
  insertPr.run('pr_1', 'u_maya', 'photo', '/photos-720p/prompt-coffee.jpg', null, null, now - 75_000);
  insertPr.run('pr_2', 'u_devon', 'photo', '/photos-720p/prompt-desk.jpg', null, null, now - 60_000);
  insertPr.run('pr_3', 'u_hannah', 'photo', '/photos-720p/prompt-dog.jpg', null, null, now - 45_000);
  insertPr.run('pr_4', 'u_leo', 'video', '/photos-720p/prompt-walk.jpg', '/videos-720p/walk-720p.mp4', 10, now - 30_000);

  db.prepare(
    `INSERT INTO prompt_visual_replies (id, response_id, author_id, media_type, media_url, video_url, created_at)
     VALUES ('pvr_1', 'pr_1', 'u_hannah', 'photo', '/photos-720p/prompt-dog.jpg', null, ?)`
  ).run(now - 20_000);
}
