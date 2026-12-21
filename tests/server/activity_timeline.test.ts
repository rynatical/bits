import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { World } from './world.ts';

describe('chronological group-chat Activity timeline (/api/notifications)', () => {
  let w: World;

  beforeEach(async () => {
    w = await World.create();
  });
  afterEach(async () => {
    await w.close();
  });

  it('returns circle posts and comments chronologically with iMessage reply targets and marks unread items', async () => {
    const benVideoKey = await w.upload(w.ben, 'video');
    const benPhotoKey = await w.upload(w.ben, 'photo');
    const benPostId = await w.post(w.ben, {
      type: 'video',
      videoKey: benVideoKey,
      mediaKey: benPhotoKey,
      durationSec: 9,
      caption: 'Skate park clip',
    });

    const anaPostId = await w.post(w.ana, {
      type: 'discussion',
      text: 'Dinner plans tonight?',
    });

    const benCommentId = await w.comment(w.ben, anaPostId, 'Tacos at 7!');
    const anaReplyId = await w.comment(w.ana, anaPostId, {
      type: 'text',
      text: 'Count me in',
      replyToCommentId: benCommentId,
    });

    const res = await w.call(w.ana, 'get', '/api/notifications?timeline=1').expect(200);
    const timeline = res.body.timeline as Array<Record<string, any>>;
    expect(Array.isArray(timeline)).toBe(true);

    // Must be sorted chronologically ascending
    for (let i = 1; i < timeline.length; i++) {
      expect(timeline[i].createdAt).toBeGreaterThanOrEqual(timeline[i - 1].createdAt);
    }

    const benPost = timeline.find((e) => e.kind === 'post' && e.postId === benPostId);
    const anaPost = timeline.find((e) => e.kind === 'post' && e.postId === anaPostId);
    const benComment = timeline.find((e) => e.kind === 'comment' && e.commentId === benCommentId);
    const anaReply = timeline.find((e) => e.kind === 'comment' && e.commentId === anaReplyId);

    expect(benPost).toMatchObject({
      authorId: w.ben.id,
      isYou: false,
      postType: 'video',
      durationSec: 9,
      caption: 'Skate park clip',
      url: `/post/${benPostId}`,
    });
    expect(anaPost).toMatchObject({
      authorId: w.ana.id,
      isYou: true,
      postType: 'discussion',
      text: 'Dinner plans tonight?',
      commentCount: 2,
    });
    expect(benComment).toMatchObject({
      authorId: w.ben.id,
      isYou: false,
      text: 'Tacos at 7!',
      isUnread: true,
      url: `/post/${anaPostId}?comment=${benCommentId}`,
      target: {
        postId: anaPostId,
        postAuthorId: w.ana.id,
        snippet: 'Dinner plans tonight?',
      },
    });
    expect(anaReply).toMatchObject({
      authorId: w.ana.id,
      isYou: true,
      text: 'Count me in',
      target: {
        postId: anaPostId,
        parentAuthorId: w.ben.id,
        parentSnippet: 'Tacos at 7!',
      },
    });
  });

  it('never leaks non-circle people, stranger comments, stranger handles, or deleted posts in the timeline', async () => {
    // Dan is NOT in Ana's circle, but IS in Ben's circle!
    await w.befriend(w.ben, w.dan);

    const danPostId = await w.post(w.dan, { type: 'discussion', text: 'Dan secret post' });
    const benPostId = await w.post(w.ben, { type: 'discussion', text: 'Ben post mentioning @dan' });
    const danCommentId = await w.comment(w.dan, benPostId, 'Dan secret comment');
    const benReplyToDan = await w.comment(w.ben, benPostId, {
      type: 'text',
      text: 'Agreed @dan!',
      replyToCommentId: danCommentId,
    });

    const res = await w.call(w.ana, 'get', '/api/notifications?timeline=1').expect(200);
    const serialized = JSON.stringify(res.body.timeline);

    // Nothing about Dan ever appears in Ana's timeline
    expect(serialized).not.toContain('Dan secret post');
    expect(serialized).not.toContain('Dan secret comment');
    expect(serialized).not.toContain(danPostId);
    expect(serialized).not.toContain(w.dan.id);
    expect(serialized).not.toContain('@dan');

    // Ben's visible post and reply appear cleanly with @dan redacted and no stranger parent snippet
    const benEntry = (res.body.timeline as Array<Record<string, any>>).find(
      (e) => e.kind === 'comment' && e.commentId === benReplyToDan
    );
    expect(benEntry).toBeDefined();
    expect(benEntry.text).toBe('Agreed @someone!');
    expect(benEntry.target.parentAuthorId).toBeUndefined();
    expect(benEntry.target.parentSnippet).toBeUndefined();

    // Deleting Ben's post removes it and its comments from Ana's timeline immediately
    await w.call(w.ben, 'delete', `/api/posts/${benPostId}`).expect(200);
    const afterDelete = await w.call(w.ana, 'get', '/api/notifications?timeline=1').expect(200);
    const ids = (afterDelete.body.timeline as Array<Record<string, any>>).map((e) => e.postId);
    expect(ids).not.toContain(benPostId);
  });
});
