import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createBitsServer, BitsServerInstance } from '../../server/app.ts';
import { registerUnconnected, uploadVoice } from './helpers.ts';

function makeSignedFakeJpeg(): Buffer {
  // Minimal JPEG SOI + COM marker containing BITS_VERIFIED_V1 + EOI
  const markerText = Buffer.from('BITS_VERIFIED_V1|res=720p|ts=123456', 'ascii');
  const segLen = markerText.length + 2;
  return Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xfe, (segLen >> 8) & 0xff, segLen & 0xff]),
    markerText,
    Buffer.from([0xff, 0xd9]),
  ]);
}

describe('Feed, Lazy Comments, @Mentions, GIF Allowlist, Video Reply Privacy & Media Storage', () => {
  let tmpDir: string;
  let srv: BitsServerInstance;
  let ryanCookies: string[];
  let mayaCookies: string[];
  let strangerCookies: string[];
  let mayaId: string;
  let strangerId: string;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bits-feed-test-'));
    srv = createBitsServer({
      dataDir: tmpDir,
      pushOffline: true,
    });

    const r1 = await request(srv.app)
      .post('/api/auth/register')
      .send({ handle: 'ryan', displayName: 'Ryan', password: 'Password123!' })
      .expect(201);
    ryanCookies = r1.headers['set-cookie'];

    const r2 = await registerUnconnected(srv, { handle: 'maya', displayName: 'Maya Lin', password: 'Password123!' });
    mayaCookies = r2.headers['set-cookie'];
    mayaId = r2.body.user.id;

    const r3 = await registerUnconnected(srv, { handle: 'jordan', displayName: 'Jordan Outside', password: 'Password123!' });
    strangerCookies = r3.headers['set-cookie'];
    strangerId = r3.body.user.id;

    // Ryan <-> Maya connected; Maya <-> Jordan connected; Ryan NOT connected to Jordan!
    const inv1 = await request(srv.app)
      .post('/api/nfc/invites')
      .set('Cookie', ryanCookies)
      .send({})
      .expect(201);
    await request(srv.app)
      .post(`/api/nfc/invites/${inv1.body.invite.code}/accept`)
      .set('Cookie', mayaCookies)
      .expect(200);

    const inv2 = await request(srv.app)
      .post('/api/nfc/invites')
      .set('Cookie', mayaCookies)
      .send({})
      .expect(201);
    await request(srv.app)
      .post(`/api/nfc/invites/${inv2.body.invite.code}/accept`)
      .set('Cookie', strangerCookies)
      .expect(200);
  });

  afterEach(async () => {
    await srv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('returns instant commentCount without comment bodies on feed, lazily loads comments, parses @mentions, and never notifies on post shares', async () => {
    // Maya posts a Talk -> Ryan should NOT receive a notification for Maya sharing a post!
    const postRes = await request(srv.app)
      .post('/api/posts')
      .set('Cookie', mayaCookies)
      .send({
        type: 'discussion',
        text: 'Sunday coffee at 10am?',
      })
      .expect(201);
    const postId = postRes.body.post.id;

    const ryanNotifsBefore = await request(srv.app)
      .get('/api/notifications')
      .set('Cookie', ryanCookies)
      .expect(200);
    expect(
      ryanNotifsBefore.body.notifications.filter((n: { kind: string }) => n.kind !== 'nfc_connect')
    ).toHaveLength(0);

    // Ryan adds a comment mentioning @maya
    await request(srv.app)
      .post(`/api/posts/${postId}/comments`)
      .set('Cookie', ryanCookies)
      .send({ type: 'text', text: 'Count me in @maya!' })
      .expect(201);

    // Feed shows commentCount = 1 immediately, WITHOUT shipping the comments array!
    const feed = await request(srv.app).get('/api/feed?limit=10').set('Cookie', ryanCookies).expect(200);
    const card = feed.body.posts.find((p: { id: string }) => p.id === postId);
    expect(card).toBeDefined();
    expect(card.commentCount).toBe(1);
    expect(card.replies).toBeUndefined();

    // Lazy-loading comments returns the comment with parsed @maya mention
    const comments = await request(srv.app)
      .get(`/api/posts/${postId}/comments`)
      .set('Cookie', ryanCookies)
      .expect(200);
    expect(comments.body.comments).toHaveLength(1);
    expect(comments.body.comments[0].mentions).toContain('maya');

    // Maya received a mention/reply notification!
    const mayaNotifs = await request(srv.app)
      .get('/api/notifications')
      .set('Cookie', mayaCookies)
      .expect(200);
    expect(
      mayaNotifs.body.notifications.some(
        (n: { kind: string }) => n.kind === 'mention' || n.kind === 'comment_reply'
      )
    ).toBe(true);
  });

  it('strictly enforces official GIPHY/KLIPY allowlist on GIF comments and blocks arbitrary external image URLs', async () => {
    const postRes = await request(srv.app)
      .post('/api/posts')
      .set('Cookie', mayaCookies)
      .send({ type: 'discussion', text: 'Drop a reaction' })
      .expect(201);
    const postId = postRes.body.post.id;

    // Arbitrary external meme URL MUST be rejected (400)
    await request(srv.app)
      .post(`/api/posts/${postId}/comments`)
      .set('Cookie', ryanCookies)
      .send({
        type: 'gif',
        gif: {
          provider: 'giphy',
          id: 'evil123',
          mp4Url: 'https://evil-memes.example.com/stolen.mp4',
          webpUrl: 'https://evil-memes.example.com/stolen.webp',
          title: 'Bad',
        },
      })
      .expect(400);

    // Only the two official providers exist; a file served by the app itself is not a GIF
    await request(srv.app)
      .post(`/api/posts/${postId}/comments`)
      .set('Cookie', ryanCookies)
      .send({
        type: 'gif',
        gif: { provider: 'bits-demo', id: 'local_loop', mp4Url: '/videos-720p/walk-720p.mp4', title: 'Local' },
      })
      .expect(400);

    // Official GIPHY CDN URL MUST succeed
    const good = await request(srv.app)
      .post(`/api/posts/${postId}/comments`)
      .set('Cookie', ryanCookies)
      .send({
        type: 'gif',
        gif: {
          provider: 'giphy',
          id: 'l0MYt5jPR6QX5pnqM',
          mp4Url: 'https://media2.giphy.com/media/l0MYt5jPR6QX5pnqM/200w.mp4',
          webpUrl: 'https://media2.giphy.com/media/l0MYt5jPR6QX5pnqM/200w.webp',
          width: 200,
          height: 150,
          title: 'Celebrate',
        },
      })
      .expect(201);
    expect(good.body.comment.gif.provider).toBe('giphy');
    expect(good.body.comment.gif.mp4Url).toContain('giphy.com');
  });

  it('enforces Talk 60s audio cap and never keeps an auto-caption, which nothing in the app really makes', async () => {
    const audioKey = await uploadVoice(srv, ryanCookies);

    // Talk > 60s MUST be rejected
    await request(srv.app)
      .post('/api/posts')
      .set('Cookie', ryanCookies)
      .send({
        type: 'discussion',
        voiceMemo: { audioKey, durationSec: 65, bars: [40, 60], autoCaption: 'too long' },
      })
      .expect(400);

    // Audio-only Talk <= 60s succeeds, without the words an old app version sends along
    const audioTalk = await request(srv.app)
      .post('/api/posts')
      .set('Cookie', ryanCookies)
      .send({
        type: 'discussion',
        voiceMemo: { audioKey, durationSec: 45, bars: [30, 70, 50], autoCaption: 'Heading over soon!' },
      })
      .expect(201);
    expect(audioTalk.body.post.voiceMemo).toMatchObject({ audioUrl: `/media/${audioKey}`, durationSec: 45 });
    expect(audioTalk.body.post.voiceMemo).not.toHaveProperty('autoCaption');

    // Nor does one stored by an older server version ever reach a phone
    srv.db
      .prepare('UPDATE posts SET voice_memo_json = ? WHERE id = ?')
      .run(JSON.stringify({ durationSec: 45, bars: [30], autoCaption: 'Invented' }), audioTalk.body.post.id);
    const feed = await request(srv.app).get('/api/feed').set('Cookie', mayaCookies).expect(200);
    const old = feed.body.posts.find((p: { id: string }) => p.id === audioTalk.body.post.id);
    expect(old.voiceMemo).toEqual({ durationSec: 45, bars: [30] });

    // Audio comment reply NEVER stores autoCaption
    const audioComment = await request(srv.app)
      .post(`/api/posts/${audioTalk.body.post.id}/comments`)
      .set('Cookie', mayaCookies)
      .send({
        type: 'audio',
        audioKey: await uploadVoice(srv, mayaCookies),
        audioDurationSec: 8,
        audioBars: [20, 60, 80],
        autoCaption: 'should never be stored',
      })
      .expect(201);
    expect(audioComment.body.comment.autoCaption).toBeUndefined();
  });

  it('only accepts voice memos and voice comments that carry a recording the sender uploaded, and friends can play them', async () => {
    const ryanAudio = await uploadVoice(srv, ryanCookies);
    const mayaAudio = await uploadVoice(srv, mayaCookies);
    const photo = await request(srv.app)
      .post('/api/media/upload')
      .set('Cookie', ryanCookies)
      .send({ kind: 'photo', mimeType: 'image/jpeg', dataBase64: makeSignedFakeJpeg().toString('base64') })
      .expect(201);

    const talk = (voiceMemo: Record<string, unknown>) =>
      request(srv.app).post('/api/posts').set('Cookie', ryanCookies).send({ type: 'discussion', voiceMemo });
    await talk({ durationSec: 5, bars: [40] }).expect(400); // no sound
    await talk({ audioKey: mayaAudio, durationSec: 5, bars: [40] }).expect(400); // someone else's recording
    await talk({ audioKey: photo.body.mediaKey, durationSec: 5, bars: [40] }).expect(400); // not a recording
    const posted = await talk({ audioKey: ryanAudio, durationSec: 5, bars: [40] }).expect(201);
    expect(posted.body.post.voiceMemo.audioUrl).toBe(`/media/${ryanAudio}`);

    const heard = await request(srv.app).get(`/media/${ryanAudio}`).set('Cookie', mayaCookies).expect(200);
    expect(heard.headers['content-type']).toContain('audio/mp4');

    const reply = (extra: Record<string, unknown>) =>
      request(srv.app)
        .post(`/api/posts/${posted.body.post.id}/comments`)
        .set('Cookie', mayaCookies)
        .send({ type: 'audio', audioDurationSec: 3, audioBars: [50], ...extra });
    await reply({}).expect(400);
    await reply({ audioKey: ryanAudio }).expect(400);
    const replied = await reply({ audioKey: mayaAudio }).expect(201);
    expect(replied.body.comment.audioUrl).toBe(`/media/${mayaAudio}`);

    const listed = await request(srv.app)
      .get(`/api/posts/${posted.body.post.id}/comments`)
      .set('Cookie', ryanCookies)
      .expect(200);
    expect(listed.body.comments[0].audioUrl).toBe(`/media/${mayaAudio}`);
  });

  it('accepts the codec list a recorder adds to the file type, and still checks the type and the bytes', async () => {
    const upload = (kind: string, mimeType: string, bytes: Buffer) =>
      request(srv.app)
        .post('/api/media/upload')
        .set('Cookie', ryanCookies)
        .send({ kind, mimeType, dataBase64: bytes.toString('base64') });
    const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom00000000 BITS_VERIFIED_V1|', 'ascii')]);

    const voice = await upload('audio', 'audio/mp4;codecs=mp4a.40.2', mp4).expect(201);
    expect(voice.body.mediaKey).toMatch(/\.m4a$/);
    const clip = await upload('video', 'video/mp4;codecs=avc1.42001f,mp4a.40.2', mp4).expect(201);
    const served = await request(srv.app).get(`/media/${clip.body.mediaKey}`).set('Cookie', ryanCookies).expect(200);
    expect(served.headers['content-type']).toBe('video/mp4');

    await upload('audio', 'audio/ogg;codecs=opus', mp4).expect(400);
    await upload('audio', 'text/html;audio/mp4', mp4).expect(400);
    await upload('audio', 'audio/webm;codecs=opus', mp4).expect(400); // the bytes are not WebM
  });

  it("lists all of one author's posts with counts for their profile, only inside the circle", async () => {
    const me = (await request(srv.app).get('/api/auth/me').set('Cookie', ryanCookies).expect(200)).body.user.id;
    const before = await request(srv.app).get(`/api/feed?author=${me}`).set('Cookie', mayaCookies).expect(200);
    for (let i = 0; i < 4; i++) {
      await request(srv.app)
        .post('/api/posts')
        .set('Cookie', i === 3 ? mayaCookies : ryanCookies)
        .send({ type: 'discussion', text: `Thought ${i}` })
        .expect(201);
    }

    const first = await request(srv.app).get(`/api/feed?author=${me}&limit=2`).set('Cookie', mayaCookies).expect(200);
    expect(first.body.posts).toHaveLength(2);
    expect(first.body.posts.every((p: { authorId: string }) => p.authorId === me)).toBe(true);
    expect(first.body.hasMore).toBe(true);
    expect(first.body.counts).toEqual({ bits: before.body.counts.bits, talk: before.body.counts.talk + 3 });

    await request(srv.app).get(`/api/feed?author=${me}`).set('Cookie', strangerCookies).expect(403);
  });

  it('redacts video reply original poster when original poster is outside viewer circle', async () => {
    // Jordan (outside Ryan's circle) posts a Talk
    const jordanPost = await request(srv.app)
      .post('/api/posts')
      .set('Cookie', strangerCookies)
      .send({ type: 'discussion', text: 'Secret post only for Jordan circle' })
      .expect(201);

    // Maya (friends with BOTH Jordan and Ryan) posts a Video Reply to Jordan
    const upload = await request(srv.app)
      .post('/api/media/upload')
      .set('Cookie', mayaCookies)
      .send({
        kind: 'photo',
        mimeType: 'image/jpeg',
        dataBase64: makeSignedFakeJpeg().toString('base64'),
        proxyDataUrl: 'data:image/jpeg;base64,/9j/2wBD',
      })
      .expect(201);

    const mayaReply = await request(srv.app)
      .post('/api/posts')
      .set('Cookie', mayaCookies)
      .send({
        type: 'video-reply',
        mediaKey: upload.body.mediaKey,
        proxyDataUrl: upload.body.proxyDataUrl,
        durationSec: 10,
        caption: 'Totally agree with this!',
        replyingToPostId: jordanPost.body.post.id,
      })
      .expect(201);

    // Ryan sees Maya's video reply, but Jordan's identity & snippet are REDACTED!
    const ryanFeed = await request(srv.app).get('/api/feed').set('Cookie', ryanCookies).expect(200);
    const seenByRyan = ryanFeed.body.posts.find((p: { id: string }) => p.id === mayaReply.body.post.id);
    expect(seenByRyan).toBeDefined();
    expect(seenByRyan.replyingTo.originalInCircle).toBe(false);
    expect(seenByRyan.replyingTo.authorName).toBeUndefined();
    expect(seenByRyan.replyingTo.snippet).toBeUndefined();
    expect(seenByRyan.authorId).toBe(mayaId);

    // Ryan attempting to fetch Jordan's original post directly is BLOCKED (403)
    await request(srv.app)
      .get(`/api/posts/${jordanPost.body.post.id}`)
      .set('Cookie', ryanCookies)
      .expect(403);

    // Meanwhile Jordan sees the unredacted originalInCircle = true (it's Jordan's own post!)
    const jordanFeed = await request(srv.app)
      .get('/api/feed')
      .set('Cookie', strangerCookies)
      .expect(200);
    const seenByJordan = jordanFeed.body.posts.find(
      (p: { id: string }) => p.id === mayaReply.body.post.id
    );
    expect(seenByJordan.replyingTo.originalInCircle).toBe(true);
    expect(seenByJordan.replyingTo.authorId).toBe(strangerId);
  });

  it('rejects unverified PNG screenshots on media upload and supports HTTP Range streaming on verified media', async () => {
    const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
    await request(srv.app)
      .post('/api/media/upload')
      .set('Cookie', ryanCookies)
      .send({
        kind: 'photo',
        mimeType: 'image/png',
        dataBase64: fakePng.toString('base64'),
      })
      .expect(400);

    const goodBytes = makeSignedFakeJpeg();
    const up = await request(srv.app)
      .post('/api/media/upload')
      .set('Cookie', ryanCookies)
      .send({
        kind: 'photo',
        mimeType: 'image/jpeg',
        dataBase64: goodBytes.toString('base64'),
      })
      .expect(201);

    // Range request (206 Partial Content) + immutable caching
    const partial = await request(srv.app)
      .get(up.body.mediaUrl)
      .set('Cookie', ryanCookies)
      .set('Range', 'bytes=0-9')
      .expect(206);
    expect(partial.headers['content-range']).toMatch(/^bytes 0-9\//);
    expect(partial.headers['cache-control']).toContain('immutable');
  });

  it('refuses real photos and videos that show no sign of a phone camera or of bits', async () => {
    const jpeg = Buffer.concat([
      Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]),
      Buffer.from('JFIF saved from a web page', 'ascii'),
      Buffer.from([0xff, 0xd9]),
    ]);
    const mp4 = Buffer.concat([
      Buffer.from([0x00, 0x00, 0x00, 0x18]),
      Buffer.from('ftypmp42 a clip saved from a web page', 'ascii'),
    ]);
    const upload = (kind: string, mimeType: string, bytes: Buffer) =>
      request(srv.app)
        .post('/api/media/upload')
        .set('Cookie', ryanCookies)
        .send({ kind, mimeType, dataBase64: bytes.toString('base64') });

    const photo = await upload('photo', 'image/jpeg', jpeg).expect(400);
    expect(photo.body.error).toMatch(/phone camera or from bits/);
    const video = await upload('video', 'video/mp4', mp4).expect(400);
    expect(video.body.error).toMatch(/phone camera or from bits/);

    // The same photo with the marker that bits adds to its own captures is fine
    const signed = Buffer.concat([jpeg, Buffer.from('BITS_VERIFIED_V1|source=bits_inline', 'ascii')]);
    await upload('photo', 'image/jpeg', signed).expect(201);
  });

  it('nests comment replies cleanly under the root parent comment (Instagram-style 1-level threading)', async () => {
    const postRes = await request(srv.app)
      .post('/api/posts')
      .set('Cookie', mayaCookies)
      .send({ type: 'discussion', text: 'Dinner tonight?' })
      .expect(201);
    const postId = postRes.body.post.id;

    // Top-level comment by Ryan
    const root = await request(srv.app)
      .post(`/api/posts/${postId}/comments`)
      .set('Cookie', ryanCookies)
      .send({ type: 'text', text: 'Yes! Tacos?' })
      .expect(201);
    expect(root.body.comment.replyToCommentId).toBeUndefined();

    // Maya replies to Ryan's top-level comment
    const child1 = await request(srv.app)
      .post(`/api/posts/${postId}/comments`)
      .set('Cookie', mayaCookies)
      .send({ type: 'text', text: '@ryan 100%', replyToCommentId: root.body.comment.id, replyToName: 'Ryan' })
      .expect(201);
    expect(child1.body.comment.replyToCommentId).toBe(root.body.comment.id);

    // Ryan replies to Maya's nested reply -> anchors to the SAME root parent (Instagram 1-level nesting!)
    const child2 = await request(srv.app)
      .post(`/api/posts/${postId}/comments`)
      .set('Cookie', ryanCookies)
      .send({ type: 'text', text: '@maya see you at 7', replyToCommentId: child1.body.comment.id, replyToName: 'Maya' })
      .expect(201);
    expect(child2.body.comment.replyToCommentId).toBe(root.body.comment.id);

    const list = await request(srv.app)
      .get(`/api/posts/${postId}/comments`)
      .set('Cookie', ryanCookies)
      .expect(200);
    expect(list.body.comments.map((c: { replyToCommentId?: string }) => c.replyToCommentId)).toEqual([
      undefined,
      root.body.comment.id,
      root.body.comment.id,
    ]);
  });
});
