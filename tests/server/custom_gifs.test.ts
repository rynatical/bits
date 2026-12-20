import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BitsServerInstance, createBitsServer } from '../../server/app.ts';
import { jpeg, registerUnconnected, segment } from './helpers.ts';

function signedVideoBase64(): string {
  const ftyp = Buffer.concat([Buffer.from([0x00, 0x00, 0x00, 0x18]), Buffer.from('ftypisom00000000', 'ascii')]);
  const sig = Buffer.from('BITS_VERIFIED_V1|test-video', 'ascii');
  return Buffer.concat([ftyp, sig]).toString('base64');
}

function signedPhotoBase64(): string {
  return jpeg({ extra: [segment(0xfe, 'BITS_VERIFIED_V1|test-photo')] }).toString('base64');
}

describe('Custom GIFs clipped from circle videos (API, Privacy, Security & Cleanup)', () => {
  let tmpDir: string;
  let srv: BitsServerInstance;
  let ryanCookies: string[];
  let mayaCookies: string[];
  let samCookies: string[];
  let strangerCookies: string[];
  let ryanId: string;
  let mayaId: string;
  let samId: string;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bits-custom-gifs-'));
    srv = createBitsServer({ dataDir: tmpDir, pushOffline: true, enablePromptScheduler: false });

    const ryan = await request(srv.app)
      .post('/api/auth/register')
      .send({ handle: 'ryan', displayName: 'Ryan Mercer', password: 'Pass1234!' })
      .expect(201);
    ryanCookies = ryan.headers['set-cookie'] as unknown as string[];
    ryanId = ryan.body.user.id;

    // Maya and Sam are both connected to Ryan; stranger is connected to nobody
    const mayaInv = await request(srv.app).post('/api/nfc/invites').set('Cookie', ryanCookies).send({}).expect(201);
    const maya = await request(srv.app)
      .post('/api/auth/register')
      .send({ handle: 'maya', displayName: 'Maya Lin', password: 'Pass1234!', inviteCode: mayaInv.body.invite.code })
      .expect(201);
    mayaCookies = maya.headers['set-cookie'] as unknown as string[];
    mayaId = maya.body.user.id;

    const samInv = await request(srv.app).post('/api/nfc/invites').set('Cookie', ryanCookies).send({}).expect(201);
    const sam = await request(srv.app)
      .post('/api/auth/register')
      .send({ handle: 'sam', displayName: 'Sam Torres', password: 'Pass1234!', inviteCode: samInv.body.invite.code })
      .expect(201);
    samCookies = sam.headers['set-cookie'] as unknown as string[];
    samId = sam.body.user.id;

    // Also connect Maya and Sam so Sam can comment on Maya's post
    const inv = await request(srv.app).post('/api/nfc/invites').set('Cookie', mayaCookies).send({}).expect(201);
    await request(srv.app)
      .post(`/api/nfc/invites/${inv.body.invite.code}/accept`)
      .set('Cookie', samCookies)
      .expect(200);

    const stranger = await registerUnconnected(srv, {
      handle: 'stranger',
      displayName: 'Stranger',
      password: 'Pass1234!',
    });
    strangerCookies = stranger.headers['set-cookie'] as unknown as string[];
  });

  afterEach(async () => {
    await srv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  async function uploadSignedVideo(cookies: string[]): Promise<string> {
    const res = await request(srv.app)
      .post('/api/media/upload')
      .set('Cookie', cookies)
      .send({ kind: 'video', mimeType: 'video/mp4', dataBase64: signedVideoBase64() })
      .expect(201);
    return res.body.mediaKey as string;
  }

  async function uploadSignedPhoto(cookies: string[]): Promise<string> {
    const res = await request(srv.app)
      .post('/api/media/upload')
      .set('Cookie', cookies)
      .send({ kind: 'photo', mimeType: 'image/jpeg', dataBase64: signedPhotoBase64() })
      .expect(201);
    return res.body.mediaKey as string;
  }

  async function postVideo(cookies: string[], caption = 'Funny moment') {
    const videoKey = await uploadSignedVideo(cookies);
    const mediaKey = await uploadSignedPhoto(cookies);
    const res = await request(srv.app)
      .post('/api/posts')
      .set('Cookie', cookies)
      .send({ type: 'video', videoKey, mediaKey, durationSec: 8, caption })
      .expect(201);
    return res.body.post as { id: string; videoUrl: string };
  }

  it('creates a GIF from a friend video, lists it, and uses it in comments and nested replies', async () => {
    const mayaVideo = await postVideo(mayaCookies);

    // Ryan clips a GIF from Maya's video and uploads the silent MP4 + poster
    const gifVideoKey = await uploadSignedVideo(ryanCookies);
    const gifPosterKey = await uploadSignedPhoto(ryanCookies);

    const created = await request(srv.app)
      .post('/api/gifs')
      .set('Cookie', ryanCookies)
      .send({
        sourcePostId: mayaVideo.id,
        mediaKey: gifVideoKey,
        posterKey: gifPosterKey,
        width: 320,
        height: 240,
        title: 'Maya laugh',
      })
      .expect(201);

    const savedGif = created.body.gif;
    expect(savedGif).toMatchObject({
      provider: 'bits',
      mp4Url: `/media/${gifVideoKey}`,
      webpUrl: `/media/${gifPosterKey}`,
      width: 320,
      height: 240,
      title: 'Maya laugh',
    });

    // Appears in Ryan's saved GIF tray, NOT in Maya's tray
    const ryanList = await request(srv.app).get('/api/gifs').set('Cookie', ryanCookies).expect(200);
    expect(ryanList.body.gifs).toHaveLength(1);
    expect(ryanList.body.gifs[0].id).toBe(savedGif.id);

    const mayaList = await request(srv.app).get('/api/gifs').set('Cookie', mayaCookies).expect(200);
    expect(mayaList.body.gifs).toHaveLength(0);

    // Ryan posts the custom GIF as a top-level comment on Maya's post
    const topComment = await request(srv.app)
      .post(`/api/posts/${mayaVideo.id}/comments`)
      .set('Cookie', ryanCookies)
      .send({
        type: 'gif',
        // Attempt to tamper with URLs — server MUST ignore client URLs and use DB values
        gif: {
          provider: 'bits',
          id: savedGif.id,
          mp4Url: 'https://evil.example.com/spoof.mp4',
          title: 'Tampered',
        },
      })
      .expect(201);

    expect(topComment.body.comment.type).toBe('gif');
    expect(topComment.body.comment.gif).toMatchObject({
      provider: 'bits',
      id: savedGif.id,
      mp4Url: `/media/${gifVideoKey}`,
      webpUrl: `/media/${gifPosterKey}`,
      title: 'Maya laugh',
    });

    // Sam leaves a text comment on Sam's own post; Ryan replies to Sam's comment with the saved GIF!
    const samPost = await request(srv.app)
      .post('/api/posts')
      .set('Cookie', samCookies)
      .send({ type: 'discussion', text: 'Dinner tonight?' })
      .expect(201);
    const samCmt = await request(srv.app)
      .post(`/api/posts/${samPost.body.post.id}/comments`)
      .set('Cookie', samCookies)
      .send({ type: 'text', text: 'Tacos at 7!' })
      .expect(201);

    const replyWithGif = await request(srv.app)
      .post(`/api/posts/${samPost.body.post.id}/comments`)
      .set('Cookie', ryanCookies)
      .send({
        type: 'gif',
        replyToCommentId: samCmt.body.comment.id,
        gif: { provider: 'bits', id: savedGif.id },
      })
      .expect(201);

    expect(replyWithGif.body.comment.replyTo).toEqual({
      kind: 'visible',
      commentId: samCmt.body.comment.id,
      authorId: samId,
    });
    expect(replyWithGif.body.comment.gif.mp4Url).toBe(`/media/${gifVideoKey}`);

    // Connected friends (Maya and Sam) can stream the GIF media; stranger is strictly blocked (403)
    await request(srv.app).get(`/media/${gifVideoKey}`).set('Cookie', mayaCookies).expect(200);
    await request(srv.app).get(`/media/${gifVideoKey}`).set('Cookie', samCookies).expect(200);
    await request(srv.app).get(`/media/${gifVideoKey}`).set('Cookie', strangerCookies).expect(403);
  });

  it('enforces circle isolation, video-only source, ownership, and blocks forged custom GIFs', async () => {
    const mayaVideo = await postVideo(mayaCookies);
    const mayaPhoto = await request(srv.app)
      .post('/api/posts')
      .set('Cookie', mayaCookies)
      .send({ type: 'photo', mediaKey: await uploadSignedPhoto(mayaCookies) })
      .expect(201);

    // Stranger CANNOT make a GIF from Maya's video (returns 404, hiding post existence)
    const strVideoKey = await uploadSignedVideo(strangerCookies);
    await request(srv.app)
      .post('/api/gifs')
      .set('Cookie', strangerCookies)
      .send({ sourcePostId: mayaVideo.id, mediaKey: strVideoKey, width: 320, height: 240 })
      .expect(404);

    // Connected friend CANNOT make a GIF from a photo post
    const ryanVideoKey = await uploadSignedVideo(ryanCookies);
    await request(srv.app)
      .post('/api/gifs')
      .set('Cookie', ryanCookies)
      .send({ sourcePostId: mayaPhoto.body.post.id, mediaKey: ryanVideoKey, width: 320, height: 240 })
      .expect(400);

    // Cannot attach someone else's mediaKey when creating a GIF
    const mayaMediaKey = await uploadSignedVideo(mayaCookies);
    await request(srv.app)
      .post('/api/gifs')
      .set('Cookie', ryanCookies)
      .send({ sourcePostId: mayaVideo.id, mediaKey: mayaMediaKey, width: 320, height: 240 })
      .expect(400);

    // Ryan saves a legit GIF; Maya CANNOT post Ryan's saved GIF ID as her own comment
    const created = await request(srv.app)
      .post('/api/gifs')
      .set('Cookie', ryanCookies)
      .send({ sourcePostId: mayaVideo.id, mediaKey: ryanVideoKey, width: 320, height: 240 })
      .expect(201);

    await request(srv.app)
      .post(`/api/posts/${mayaVideo.id}/comments`)
      .set('Cookie', mayaCookies)
      .send({ type: 'gif', gif: { provider: 'bits', id: created.body.gif.id } })
      .expect(400);

    // Forged non-existent custom GIF ID is rejected
    await request(srv.app)
      .post(`/api/posts/${mayaVideo.id}/comments`)
      .set('Cookie', ryanCookies)
      .send({ type: 'gif', gif: { provider: 'bits', id: 'gif_0000000000000000', mp4Url: '/media/anything.mp4' } })
      .expect(400);
  });

  it('reference-counts GIF media across saved tray and comments on deletion', async () => {
    const mayaVideo = await postVideo(mayaCookies);
    const gifVideoKey = await uploadSignedVideo(ryanCookies);
    const gifPosterKey = await uploadSignedPhoto(ryanCookies);

    const created = await request(srv.app)
      .post('/api/gifs')
      .set('Cookie', ryanCookies)
      .send({ sourcePostId: mayaVideo.id, mediaKey: gifVideoKey, posterKey: gifPosterKey, width: 320, height: 240 })
      .expect(201);
    const gifId = created.body.gif.id as string;

    // Post it in a comment
    const cmt = await request(srv.app)
      .post(`/api/posts/${mayaVideo.id}/comments`)
      .set('Cookie', ryanCookies)
      .send({ type: 'gif', gif: { provider: 'bits', id: gifId } })
      .expect(201);
    const commentId = cmt.body.comment.id as string;

    // Remove the GIF from Ryan's saved tray — comment still references it, so file MUST stay alive!
    await request(srv.app).delete(`/api/gifs/${gifId}`).set('Cookie', ryanCookies).expect(200);
    expect((await request(srv.app).get('/api/gifs').set('Cookie', ryanCookies).expect(200)).body.gifs).toHaveLength(0);
    await request(srv.app).get(`/media/${gifVideoKey}`).set('Cookie', mayaCookies).expect(200);

    // Now delete the comment — nothing references the files anymore, so BOTH are scrubbed from disk & DB!
    await request(srv.app)
      .delete(`/api/posts/${mayaVideo.id}/comments/${commentId}`)
      .set('Cookie', ryanCookies)
      .expect(200);
    await request(srv.app).get(`/media/${gifVideoKey}`).set('Cookie', ryanCookies).expect(404);
    await request(srv.app).get(`/media/${gifPosterKey}`).set('Cookie', ryanCookies).expect(404);
    expect(fs.existsSync(path.join(srv.storage.mediaDir, gifVideoKey))).toBe(false);
    expect(fs.existsSync(path.join(srv.storage.mediaDir, gifPosterKey))).toBe(false);
    expect(ryanId).toBeTruthy();
    expect(mayaId).toBeTruthy();
  });

  it('scrubs unused GIF media immediately when deleted from tray without being commented', async () => {
    const ryanVideo = await postVideo(ryanCookies);
    const gifVideoKey = await uploadSignedVideo(ryanCookies);

    const created = await request(srv.app)
      .post('/api/gifs')
      .set('Cookie', ryanCookies)
      .send({ sourcePostId: ryanVideo.id, mediaKey: gifVideoKey, width: 300, height: 300 })
      .expect(201);

    await request(srv.app).delete(`/api/gifs/${created.body.gif.id}`).set('Cookie', ryanCookies).expect(200);
    expect(fs.existsSync(path.join(srv.storage.mediaDir, gifVideoKey))).toBe(false);
  });

  it('lets a friend save a Bits GIF from a comment as an independent copy, blocks GIPHY & strangers, and redacts stranger handles', async () => {
    const mayaVideo = await postVideo(mayaCookies);

    // Connect Maya with stranger briefly so Maya's GIF title has a real handle Ryan does not know
    const invM = await request(srv.app).post('/api/nfc/invites').set('Cookie', mayaCookies).send({}).expect(201);
    await request(srv.app)
      .post(`/api/nfc/invites/${invM.body.invite.code}/accept`)
      .set('Cookie', strangerCookies)
      .expect(200);

    // Maya clips a Bits GIF mentioning @stranger and comments it on Maya's post
    const mayaGifKey = await uploadSignedVideo(mayaCookies);
    const mayaPosterKey = await uploadSignedPhoto(mayaCookies);
    const mayaSaved = await request(srv.app)
      .post('/api/gifs')
      .set('Cookie', mayaCookies)
      .send({
        sourcePostId: mayaVideo.id,
        mediaKey: mayaGifKey,
        posterKey: mayaPosterKey,
        width: 300,
        height: 240,
        title: 'Classic @stranger moment',
      })
      .expect(201);

    const bitsCmt = await request(srv.app)
      .post(`/api/posts/${mayaVideo.id}/comments`)
      .set('Cookie', mayaCookies)
      .send({ type: 'gif', gif: { provider: 'bits', id: mayaSaved.body.gif.id } })
      .expect(201);

    // Also post a GIPHY GIF comment on the same post
    const giphyCmt = await request(srv.app)
      .post(`/api/posts/${mayaVideo.id}/comments`)
      .set('Cookie', mayaCookies)
      .send({
        type: 'gif',
        gif: {
          provider: 'giphy',
          id: 'g123',
          mp4Url: 'https://media.giphy.com/media/g123/200w.mp4',
          width: 200,
          height: 150,
          title: 'Official',
        },
      })
      .expect(201);

    // Ryan CANNOT save the GIPHY GIF via /api/gifs/save (only Bits GIFs!)
    await request(srv.app)
      .post('/api/gifs/save')
      .set('Cookie', ryanCookies)
      .send({ postId: mayaVideo.id, commentId: giphyCmt.body.comment.id })
      .expect(400);

    // Ryan saves Maya's Bits GIF -> gets his own independent mediaKey & redacted title!
    const ryanCopy = await request(srv.app)
      .post('/api/gifs/save')
      .set('Cookie', ryanCookies)
      .send({ postId: mayaVideo.id, commentId: bitsCmt.body.comment.id })
      .expect(201);

    expect(ryanCopy.body.gif.provider).toBe('bits');
    expect(ryanCopy.body.gif.id).not.toBe(mayaSaved.body.gif.id);
    expect(ryanCopy.body.gif.mp4Url).not.toBe(mayaSaved.body.gif.mp4Url);
    expect(ryanCopy.body.gif.title).toBe('Classic @someone moment');
    expect(ryanCopy.body.gif.title).not.toContain('stranger');

    // Maya deletes both her comment and her original saved GIF -> Ryan's saved copy STILL works!
    await request(srv.app)
      .delete(`/api/posts/${mayaVideo.id}/comments/${bitsCmt.body.comment.id}`)
      .set('Cookie', mayaCookies)
      .expect(200);
    await request(srv.app)
      .delete(`/api/gifs/${mayaSaved.body.gif.id}`)
      .set('Cookie', mayaCookies)
      .expect(200);

    await request(srv.app).get(ryanCopy.body.gif.mp4Url).set('Cookie', ryanCookies).expect(200);
    await request(srv.app).get(ryanCopy.body.gif.mp4Url).set('Cookie', samCookies).expect(200);

    // Ryan can immediately use the saved copy in a comment on Sam's post
    const samPost = await request(srv.app)
      .post('/api/posts')
      .set('Cookie', samCookies)
      .send({ type: 'discussion', text: 'Hey!' })
      .expect(201);
    const used = await request(srv.app)
      .post(`/api/posts/${samPost.body.post.id}/comments`)
      .set('Cookie', ryanCookies)
      .send({ type: 'gif', gif: { provider: 'bits', id: ryanCopy.body.gif.id } })
      .expect(201);
    expect(used.body.comment.gif.mp4Url).toBe(ryanCopy.body.gif.mp4Url);

    // Stranger (not connected to Ryan or Sam) cannot save Ryan's Bits GIF comment from Sam's post
    await request(srv.app)
      .post('/api/gifs/save')
      .set('Cookie', strangerCookies)
      .send({ postId: samPost.body.post.id, commentId: used.body.comment.id })
      .expect(404);
  });
});
