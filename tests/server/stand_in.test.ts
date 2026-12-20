import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Answer, ask, asked, happens, loseAnswer, person, post, resetServer, routes, server, talk } from '../client/standIn.ts';
import { jpeg } from './helpers.ts';
import { FILES, PASSWORD, Person, World } from './world.ts';

/**
 * The tests of the app talk to a stand-in (tests/client/standIn.ts). Here Sam asks it and the real server the
 * very same things, one after the other, and every answer has to be the same: status, fields and values.
 */
const PROXY = 'data:image/jpeg;base64,/9j/AAAA';
const GIF = {
  provider: 'giphy',
  id: 'abc123',
  mp4Url: 'https://media.giphy.com/media/abc123/giphy.mp4',
  webpUrl: 'https://media.giphy.com/media/abc123/giphy.webp',
  width: 200,
  height: 150,
  title: 'Wave',
};
const BARS = [20, 40, 60];
const base64 = (kind: keyof typeof FILES) => FILES[kind].bytes().toString('base64');
const aMoment = () => new Promise((done) => setTimeout(done, 3)); // so nothing has the same time as something else

interface Side {
  /** The ids on this side, by a name that is the same on both */
  ids: Record<string, string>;
  /** `isLost`: the answer never gets to the phone, nor does the cookie in it */
  ask(method: string, url: string, body?: object, isLost?: boolean): Promise<Answer>;
}

let world: World;
let sam: Person;
let kim: Person;
let cleo: Person;
const real: Side = {
  ids: {},
  async ask(method, url, body, isLost) {
    const req = world.call(isLost ? { ...sam } : sam, method.toLowerCase() as 'get', url);
    if (body instanceof Uint8Array) req.set('Content-Type', 'image/jpeg');
    const res = await (body ? req.send(body) : req);
    await aMoment();
    return { status: res.status, body: Buffer.isBuffer(res.body) ? 'a file' : res.body };
  },
};
const standIn: Side = {
  ids: {},
  async ask(method, url, body, isLost) {
    const answer = (isLost ? loseAnswer : ask)(method, url, body);
    await aMoment();
    return answer;
  },
};

/** What friends do while Sam watches: on the real server through its routes, in the stand-in as a test would say it. */
async function friendsShare() {
  world = await World.create();
  sam = await world.join('sam', 'Sam');
  kim = await world.join('kim', 'Kim');
  cleo = await world.join('cleo2', 'Cleo');
  const stranger = await world.join('dan2', 'Dan');
  await world.befriend(kim, sam); // Kim's link, so Sam has none open
  await world.befriend(kim, cleo);
  await world.call(kim, 'put', '/api/profile/avatar').set('Content-Type', 'image/jpeg').send(jpeg()).expect(200);
  const up = (kind: keyof typeof FILES) => world.upload(kim, kind);
  const made = async (id: Promise<string>) => (await aMoment(), await id);
  const file = await up('photo');
  const theirs = await world.upload(stranger, 'photo');
  const photo = await made(world.post(kim, { type: 'photo', mediaKey: file, proxyDataUrl: PROXY, caption: 'Low tide' }));
  const clip = await made(
    world.post(kim, { type: 'video', mediaKey: await up('photo'), videoKey: await up('video'), durationSec: 4, caption: 'Waves' })
  );
  const voice = await made(
    world.post(kim, { type: 'discussion', voiceMemo: { audioKey: await up('audio'), durationSec: 5, bars: BARS } })
  );
  const thought = await made(world.post(kim, { type: 'discussion', text: 'Who is in for Friday?' }));
  const hidden = await made(world.post(stranger, { type: 'discussion', text: 'Not for Sam' }));
  const hello = await made(world.comment(kim, photo, 'Hello @sam'));
  await made(world.comment(cleo, photo, 'A friend of Kim only'));
  const answer = await made(world.comment(kim, photo, { type: 'text', text: 'And again', replyToCommentId: hello }));
  const spoken = await made(
    world.comment(kim, photo, { type: 'audio', audioKey: await up('audio'), audioDurationSec: 3, audioBars: BARS })
  );
  const moving = await made(world.comment(kim, photo, { type: 'gif', gif: GIF }));
  const cleos = await made(world.comment(cleo, photo, 'Nobody Sam knows'));
  const toCleo = await made(world.comment(kim, photo, { type: 'text', text: 'To her', replyToCommentId: cleos }));
  const toKim = await made(world.comment(kim, photo, { type: 'text', text: 'To myself', replyToCommentId: toCleo }));
  world.srv.db.prepare('DELETE FROM notifications').run();
  const noFile = `${'0'.repeat(32)}.jpg`;
  real.ids = { sam: sam.id, kim: kim.id, file, theirs, noFile, photo, clip, voice, thought, hidden, hello, answer, spoken, moving, toCleo, toKim };

  resetServer();
  server.circle = [{ ...person('kim', 'Kim'), avatarUrl: '/media/kim.jpg' }];
  server.posts = [
    talk('p9', 'Not for Sam', { authorId: 'dan' }),
    talk('p4', 'Who is in for Friday?'),
    talk('p3', undefined as never, { voiceMemo: { audioUrl: '/media/m.m4a', durationSec: 5, bars: BARS } }),
    post('p2', { type: 'video', mediaUrl: '/media/c.jpg', videoUrl: '/media/c.mp4', durationSec: 4, caption: 'Waves' }),
    post('p1', { mediaUrl: '/media/p.jpg', proxyDataUrl: PROXY, caption: 'Low tide' }),
  ].map((p) => ({ ...p, createdAt: p.createdAt! + 3_590_000 })); // just now, as on the other side
  const now = Date.now();
  server.comments.p1 = [
    { id: 'c1', authorId: 'kim', type: 'text', text: 'Hello @sam', createdAt: now },
    { id: 'c2', authorId: 'cleo', type: 'text', text: 'A friend of Kim only', createdAt: now },
    { id: 'c3', authorId: 'kim', type: 'text', text: 'And again', replyToCommentId: 'c1', createdAt: now },
    { id: 'c4', authorId: 'kim', type: 'audio', audioUrl: '/media/s.m4a', audioDurationSec: 3, audioBars: BARS, createdAt: now },
    { id: 'c5', authorId: 'kim', type: 'gif', gif: GIF, createdAt: now },
    { id: 'c6', authorId: 'cleo', type: 'text', text: 'Nobody Sam knows', createdAt: now },
    { id: 'c7', authorId: 'kim', type: 'text', text: 'To her', replyToCommentId: 'c6', createdAt: now },
    { id: 'c9', authorId: 'kim', type: 'text', text: 'To myself', replyToCommentId: 'c6', answers: 'c7', createdAt: now },
  ];
  standIn.ids = {
    sam: 'sam', kim: 'kim', photo: 'p1', clip: 'p2', voice: 'p3', thought: 'p4', hidden: 'p9',
    hello: 'c1', answer: 'c3', spoken: 'c4', moving: 'c5', toCleo: 'c7', toKim: 'c9',
    file: 'p.jpg', theirs: 'd.jpg', noFile: 'x.jpg',
  };
  server.files = { '/media/d.jpg': 'not yours', '/media/x.jpg': 'gone' };
}

async function promptStarts() {
  const prompt = await world.startPrompt();
  const picture = await world.answer(kim, prompt);
  Object.assign(real.ids, { prompt, kimsAnswer: picture.id });
  server.prompt = {
    id: 'q1', question: 'What now?', windowMinutes: 10, secondsRemaining: 599,
    responses: [{ id: 'a1', authorId: 'kim', mediaType: 'photo', mediaUrl: '/media/a1.jpg', createdAt: Date.now() }],
  };
  const body = 'Time to share a bit of yourself.';
  server.activity = [{ id: 'n0', kind: 'daily_prompt', body, url: '/prompt', createdAt: Date.now() }];
  server.unread = 1;
  happens('prompt.triggered', { promptId: 'q1' });
  happens('prompt.answers', { promptId: 'q1', authorId: 'kim' });
  Object.assign(standIn.ids, { prompt: 'q1', kimsAnswer: 'a1' });
}

async function kimReplies() {
  const toPost = await world.comment(kim, real.ids.myPhoto, 'Where is this?');
  await aMoment();
  const toAnswer = await world.replyToAnswer(kim, real.ids.myAnswer);
  Object.assign(real.ids, { kimsComment: toPost, kimsReply: toAnswer.id });
  (await world.activity(sam)).notifications.forEach((n, i) => (real.ids[`note${i + 1}`] = n.id));

  const { myPhoto, myAnswer } = standIn.ids;
  const now = Date.now();
  server.comments[myPhoto] = [{ id: 'c8', authorId: 'kim', type: 'text', text: 'Where is this?', createdAt: now }];
  happens('post.comments', { postId: myPhoto, authorId: 'sam' });
  const reply = { id: 'v8', authorId: 'kim', mediaType: 'photo', mediaUrl: '/media/v8.jpg', createdAt: now };
  server.prompt!.responses.find((r: { id: string }) => r.id === myAnswer).visualReplies = [reply];
  happens('prompt.answers', { promptId: 'q1', authorId: 'sam' });
  server.activity = [
    {
      id: 'n2', kind: 'comment_reply', actorId: 'kim', targetResponseId: myAnswer, targetReplyId: 'v8', createdAt: now,
      body: 'Kim sent a photo reply to your Daily Prompt', url: `/prompt?answer=${myAnswer}&reply=v8`,
    },
    {
      id: 'n1', kind: 'comment_reply', actorId: 'kim', targetPostId: myPhoto, targetCommentId: 'c8', createdAt: now,
      body: 'Kim commented: "Where is this?"', url: `/post/${myPhoto}?comment=c8`,
    },
    ...server.activity,
  ];
  server.unread = 2;
  Object.assign(standIn.ids, { kimsComment: 'c8', kimsReply: 'v8', note1: 'n2', note2: 'n1', note3: 'n0' });
}

async function promptEnds() {
  world.closePrompt(real.ids.prompt);
  server.prompt!.secondsRemaining = 0;
}

/** Sam has a second phone, and somebody waits to join with Sam's invite. */
async function samHasMore() {
  await world.signInAgain(sam);
  await world.call(null, 'post', '/api/waitlist').send({ appleIdEmail: 'nora@example.com', inviteCode: real.ids.invite }).expect(201);
  server.otherPhones = 1;
  server.invites[0].waiting = 1;
}

async function kimInvites() {
  real.ids.kimsInvite = await world.invite(kim);
  server.invitesFrom.link1 = { ...person('kim', 'Kim'), avatarUrl: '/media/kim.jpg' };
  standIn.ids.kimsInvite = 'link1';
}

const later = (minutes: number) => async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + minutes * 60_000 + 1 });
};
const aMinuteLater = later(1); // so many passwords and codes in one minute look like guessing

/** `keep` remembers an id from the answer under a name, for the questions after it. */
interface Question {
  isLost?: boolean;
  ask: string;
  body?: (ids: Record<string, string>) => object;
  keep?: [string, (body: any) => string];
}
const q = (asks: string, body?: object | Question['body'], keep?: Question['keep']): Question => ({
  ask: asks,
  body: typeof body === 'function' ? (body as Question['body']) : body && (() => body),
  keep,
});
const lost = (...question: Parameters<typeof q>): Question => ({ ...q(...question), isLost: true });
const postId = (body: any) => body.post.id;
const commentId = (body: any) => body.comment.id;
const key = (body: any) => body.mediaKey;
const code = (body: any) => body.recoveryCode;

const NEXT = 'A new one 1';
const newPassword = { currentPassword: PASSWORD, newPassword: NEXT, attemptId: 'the-first-attempt' };
const recovery = (more: object = {}) => (ids: Record<string, string>) => ({
  handle: 'sam', recoveryCode: ids.code, newPassword: PASSWORD, attemptId: 'the-second-attempt', ...more,
});
const signUp = (more: object = {}) => (ids: Record<string, string>) => ({
  handle: 'nora', displayName: 'Nora', password: PASSWORD, inviteCode: ids.kimsInvite, attemptId: 'the-third-attempt', ...more,
});

const script: Array<Question | (() => Promise<void>)> = [
  friendsShare,
  q('GET /healthz'),
  q('GET /api/auth/me'),
  q('GET /api/circle'),
  q('GET /api/live', undefined, ['live', (b) => `${b.bootId}:${b.seq}`]),
  q('GET /api/live?since=long-ago:3'),
  q('GET /api/notifications'),

  // Reading
  q('GET /api/feed?limit=15'),
  q('GET /api/feed?limit=2', undefined, ['next', (b) => String(b.nextCursor)]),
  q('GET /api/feed?limit=2&cursor={next}'),
  q('GET /api/feed?author={kim}&limit=20'),
  q('GET /api/feed?author={kim}&limit=1'),
  q('GET /api/feed?author={sam}&limit=20'),
  q('GET /api/feed?author=somebody'),
  ...['photo', 'clip', 'voice', 'thought', 'hidden'].map((id) => q(`GET /api/posts/{${id}}`)),
  q('GET /api/posts/nothing'),
  ...['file', 'theirs', 'noFile'].map((id) => q(`GET /media/{${id}}`)),
  q('GET /api/posts/{photo}/comments'),
  q('GET /api/posts/{clip}/comments'),
  q('GET /api/posts/{hidden}/comments'),

  // Uploading and posting
  q('POST /api/media/upload', { kind: 'photo', mimeType: 'image/jpeg', dataBase64: base64('photo'), proxyDataUrl: PROXY }, ['photoKey', key]),
  q('POST /api/media/upload', { kind: 'video', mimeType: 'video/mp4', dataBase64: base64('video') }, ['videoKey', key]),
  q('POST /api/media/upload', { kind: 'audio', mimeType: 'audio/mp4', dataBase64: base64('audio') }, ['audioKey', key]),
  q('POST /api/media/upload', { kind: 'picture' }),
  q('POST /api/media/upload', { kind: 'photo', mimeType: 'image/jpeg' }),
  q('POST /api/posts', (ids) => ({ type: 'photo', mediaKey: ids.photoKey, proxyDataUrl: PROXY, caption: ' My street ' }), ['myPhoto', postId]),
  q('POST /api/posts', (ids) => ({ type: 'video', mediaKey: ids.photoKey, videoKey: ids.videoKey, durationSec: 3.4, clientId: 'send-number-1' }), ['myVideo', postId]),
  q('POST /api/posts', (ids) => ({ type: 'video', mediaKey: ids.photoKey, videoKey: ids.videoKey, durationSec: 3.4, clientId: 'send-number-1' })),
  q('POST /api/posts', (ids) => ({ type: 'video', mediaKey: ids.photoKey, videoKey: ids.videoKey, caption: 'Changed', clientId: 'send-number-1-v2' })),
  q('GET /api/posts/sent/send-number-1-v2'),
  q('GET /api/posts/sent/send-number-2'),
  q('POST /api/posts', (ids) => ({
    type: 'video-reply', mediaKey: ids.photoKey, videoKey: ids.videoKey, durationSec: 60, caption: 'Same here', replyingToPostId: ids.photo,
    videoEdit: { brightness: 5, contrast: -5, overlayText: ' Hi ', overlayTextY: 40, secondLayerUrl: undefined },
  }), ['myReply', postId]),
  q('POST /api/posts', { type: 'discussion', text: 'Dinner?' }, ['myTalk', postId]),
  q('POST /api/posts', (ids) => ({ type: 'discussion', voiceMemo: { audioKey: ids.audioKey, durationSec: 2, bars: BARS } }), ['myVoice', postId]),
  q('POST /api/posts', { type: 'story' }),
  q('POST /api/posts', { type: 'photo' }),
  q('POST /api/posts', { type: 'video' }),
  q('POST /api/posts', { type: 'discussion', text: ' ' }),
  q('POST /api/posts', (ids) => ({ type: 'photo', mediaKey: ids.videoKey })),
  q('POST /api/posts', (ids) => ({ type: 'video', videoKey: ids.photoKey })),
  q('POST /api/posts', (ids) => ({ type: 'discussion', voiceMemo: { durationSec: 2, audioKey: ids.photoKey } })),
  q('POST /api/posts', { type: 'discussion', voiceMemo: { durationSec: 2 } }),
  q('POST /api/posts', { type: 'discussion', text: 'x'.repeat(1201) }),
  q('POST /api/posts', (ids) => ({ type: 'photo', mediaKey: ids.photoKey, caption: 'x'.repeat(405) })),
  q('POST /api/posts', (ids) => ({ type: 'video', videoKey: ids.videoKey, videoEdit: { overlayText: 'x'.repeat(121) } })),
  q('POST /api/posts', { type: 'discussion', voiceMemo: { durationSec: 70 } }),
  q('POST /api/posts', (ids) => ({ type: 'video-reply', videoKey: ids.videoKey, replyingToPostId: ids.hidden })),
  q('GET /api/feed?limit=15'),

  // Changing and deleting posts
  q('PATCH /api/posts/{myPhoto}', { caption: 'My own street' }),
  q('PATCH /api/posts/{myTalk}', { text: 'Dinner at eight?' }),
  q('PATCH /api/posts/{myTalk}', { text: 'Dinner at eight?' }),
  q('PATCH /api/posts/{myTalk}', { text: '' }),
  q('PATCH /api/posts/{myTalk}', { text: 'x'.repeat(1300) }),
  q('PATCH /api/posts/{myPhoto}', { caption: 'x'.repeat(401) }),
  q('PATCH /api/posts/{myTalk}', { caption: 'Wrong field' }),
  q('PATCH /api/posts/{photo}', { caption: 'Not mine' }),
  q('DELETE /api/posts/{photo}'),
  q('DELETE /api/posts/{hidden}'),
  q('DELETE /api/posts/{myTalk}'),
  q('DELETE /api/posts/{myTalk}'),

  // Comments
  q('POST /api/posts/{photo}/comments', { type: 'text', text: ' Hi @kim ', clientId: 'comment-nr-1' }, ['mine', commentId]),
  q('POST /api/posts/{photo}/comments', { type: 'text', text: 'Hi @kim', clientId: 'comment-nr-1' }),
  q('POST /api/posts/{photo}/comments', (ids) => ({ type: 'text', text: 'To the answer', replyToCommentId: ids.answer }), ['deeper', commentId]),
  q('POST /api/posts/{photo}/comments', (ids) => ({ type: 'audio', audioKey: ids.audioKey, audioDurationSec: 2, audioBars: BARS }), ['said', commentId]),
  q('POST /api/posts/{photo}/comments', { type: 'gif', gif: GIF }, ['waved', commentId]),
  q('POST /api/posts/{photo}/comments', { type: 'text', text: ' ' }),
  q('POST /api/posts/{photo}/comments', { type: 'text', text: 'x'.repeat(601) }),
  q('POST /api/posts/{photo}/comments', { type: 'picture' }),
  q('POST /api/posts/{photo}/comments', { type: 'audio', audioDurationSec: 2 }),
  q('POST /api/posts/{photo}/comments', { type: 'audio', audioDurationSec: 0 }),
  q('POST /api/posts/{hidden}/comments', { type: 'text', text: 'Hello?' }),
  q('GET /api/posts/{photo}/comments'),
  q('GET /api/posts/{photo}'),
  q('DELETE /api/posts/{photo}/comments/{said}'),
  q('DELETE /api/posts/{photo}/comments/{said}'),
  q('DELETE /api/posts/{photo}/comments/{hello}'),
  // The first comment of a conversation goes, and the answers to it stay together
  q('POST /api/posts/{photo}/comments', (ids) => ({ type: 'text', text: 'Same', replyToCommentId: ids.mine }), ['under', commentId]),
  q('POST /api/posts/{photo}/comments', (ids) => ({ type: 'text', text: 'Again', replyToCommentId: ids.under }), ['deeperStill', commentId]),
  q('DELETE /api/posts/{photo}/comments/{mine}'),
  q('GET /api/posts/{photo}/comments'),
  q('POST /api/posts/{photo}/comments', (ids) => ({ type: 'text', text: 'Joining in', replyToCommentId: ids.under }), ['joined', commentId]),
  q('POST /api/posts/{photo}/comments', (ids) => ({ type: 'text', text: 'Too late', replyToCommentId: ids.mine }), ['tooLate', commentId]),
  q('GET /api/posts/{photo}/comments'),

  // The Daily Prompt
  q('GET /api/prompt/today'),
  promptStarts,
  q('GET /api/prompt/today'),
  q('POST /api/prompt/responses/{kimsAnswer}/replies', (ids) => ({ mediaType: 'photo', mediaKey: ids.photoKey })),
  q('POST /api/prompt/nothing/responses', { mediaType: 'photo' }),
  q('POST /api/prompt/{prompt}/responses', { mediaType: 'text' }),
  q('POST /api/prompt/{prompt}/responses', { mediaType: 'photo' }),
  q('POST /api/prompt/{prompt}/responses', (ids) => ({ mediaType: 'video', mediaKey: ids.photoKey, videoKey: ids.videoKey, durationSec: 4 }), ['myAnswer', (b) => b.response.id]),
  q('POST /api/prompt/{prompt}/responses', (ids) => ({ mediaType: 'video', mediaKey: ids.photoKey, videoKey: ids.videoKey, durationSec: 4 })),
  q('POST /api/prompt/{prompt}/responses', (ids) => ({ mediaType: 'photo', mediaKey: ids.videoKey })),
  q('POST /api/prompt/responses/{kimsAnswer}/replies', (ids) => ({ mediaType: 'video', mediaKey: ids.photoKey, videoKey: ids.videoKey, clientId: 'reply-number-1' }), ['myPromptReply', (b) => b.reply.id]),
  q('POST /api/prompt/responses/{kimsAnswer}/replies', (ids) => ({ mediaType: 'video', mediaKey: ids.photoKey, videoKey: ids.videoKey, clientId: 'reply-number-1' })),
  q('POST /api/prompt/responses/{kimsAnswer}/replies', (ids) => ({ mediaType: 'photo', mediaKey: ids.photoKey, clientId: 'reply-number-1-v2' })),
  q('POST /api/prompt/responses/{kimsAnswer}/replies', { mediaType: 'text' }),
  q('POST /api/prompt/responses/{kimsAnswer}/replies', { mediaType: 'photo' }),
  q('POST /api/prompt/responses/nothing/replies', { mediaType: 'photo' }),
  kimReplies,
  q('GET /api/prompt/today'),
  q('DELETE /api/prompt/replies/{kimsReply}'),
  q('DELETE /api/prompt/replies/nothing'),
  q('DELETE /api/prompt/replies/{myPromptReply}'),

  // What friends did
  q('GET /api/notifications'),
  q('POST /api/notifications/read', {}),
  q('POST /api/notifications/read', (ids) => ({ postId: ids.myPhoto })),
  q('POST /api/notifications/read', (ids) => ({ ids: [ids.note1] })),
  q('POST /api/notifications/read', { all: true }),
  q('DELETE /api/prompt/responses/{kimsAnswer}'),
  q('DELETE /api/prompt/responses/{myAnswer}'),
  promptEnds,
  q('GET /api/prompt/today'),
  q('POST /api/prompt/{prompt}/responses', (ids) => ({ mediaType: 'photo', mediaKey: ids.photoKey })),

  // Yourself, your friends and this phone
  q('GET /api/notifications/prefs'),
  q('PATCH /api/notifications/prefs', { newPosts: false }),
  q('GET /api/notifications/prefs'),
  q('GET /api/push/devices'),
  q('GET /api/push/devices?here=0123456789abcdef'),
  q('POST /api/push/unsubscribe', { endpoint: 'https://push.example/nothing' }),
  q('GET /api/nfc/invites'),
  q('POST /api/nfc/invites', { reuse: true }, ['invite', (b) => b.invite.code]),
  q('POST /api/nfc/invites', { reuse: true }),
  q('GET /api/nfc/invites'),
  q('PATCH /api/profile', { bio: ' Hello ', currentVibe: 'sunny' }),
  q('PATCH /api/profile', { displayName: 'Samantha Lee' }),
  q('PATCH /api/profile', { displayName: ' ' }),
  q('PATCH /api/profile', { displayName: 'x'.repeat(41) }),
  q('PATCH /api/profile', { bio: 'x'.repeat(222) }),
  q('PATCH /api/profile', { currentVibe: 'x'.repeat(50) }),
  q('GET /api/profile/avatar'),
  q('PUT /api/profile/avatar', { not: 'a picture' }),
  q('DELETE /api/profile/avatar'),
  q('PUT /api/profile/avatar', jpeg()),
  q('GET /api/profile/avatar'),
  q('PATCH /api/profile', { bio: 'With a picture' }),
  q('GET /api/auth/me'),
  q('DELETE /api/profile/avatar'),
  q('GET /api/live?since={live}'),
  q('DELETE /api/circle/{kim}'),
  q('DELETE /api/circle/{kim}'),
  q('GET /api/circle'),
  q('GET /api/feed?limit=15'),
  q('GET /api/posts/{photo}'),

  // A new password. The answer gets lost, so this phone has its old cookie until the same is sent again
  samHasMore,
  q('GET /api/nfc/invites'),
  q('POST /api/auth/password', { ...newPassword, newPassword: 'short' }),
  q('POST /api/auth/password', { ...newPassword, currentPassword: 'not mine' }),
  lost('POST /api/auth/password', newPassword, ['lostCode', code]),
  q('GET /api/auth/me'),
  q('GET /api/live'),
  q('GET /api/push/devices'),
  q('POST /api/push/unsubscribe', { id: 'dev_1' }),
  q('POST /api/push/unsubscribe', { endpoint: 'https://push.example/nothing' }),
  q('POST /api/auth/password', { ...newPassword, attemptId: 'another-attempt-' }),
  q('POST /api/auth/password', { ...newPassword, attemptId: undefined }),
  q('POST /api/auth/password', { ...newPassword, newPassword: 'Something else 1' }),
  lost('POST /api/auth/password', newPassword),
  q('GET /api/live'),
  q('POST /api/auth/password', newPassword),
  q('GET /api/nfc/invites'),
  q('POST /api/auth/password', newPassword, ['code', code]), // the cookie arrived, the words did not
  q('GET /api/circle'),
  q('POST /api/auth/password', { currentPassword: PASSWORD, newPassword: NEXT }),
  lost('POST /api/auth/password', { currentPassword: NEXT, newPassword: PASSWORD, attemptId: 'the-fourth-attempt' }, ['code', code]),
  q('POST /api/auth/logout'),
  q('GET /api/auth/me'),

  // A new recovery code, and the one before until it is saved
  aMinuteLater,
  q('POST /api/auth/login', { handle: 'sam', password: PASSWORD }),
  q('POST /api/auth/recovery-code', { password: 'not mine' }),
  lost('POST /api/auth/recovery-code', { password: PASSWORD, attemptId: 'the-sixth-attempt' }, ['lostNewCode', code]),
  q('POST /api/auth/recovery-code', { password: PASSWORD, attemptId: 'the-sixth-attempt' }, ['newCode', code]),
  q('POST /api/auth/recovery-code/saved', (ids) => ({ recoveryCode: ids.lostNewCode })),
  q('POST /api/auth/recovery-code/saved', (ids) => ({ recoveryCode: ids.code })),
  q('POST /api/auth/recovery-code/saved', (ids) => ({ recoveryCode: ids.newCode })),
  q('POST /api/auth/recovery-code/saved', (ids) => ({ recoveryCode: ids.newCode })),
  q('POST /api/auth/recovery-code/saved', (ids) => ({ recoveryCode: ids.code })),
  q('POST /api/auth/recovery-code', { password: PASSWORD }, ['notSaved', code]),
  q('POST /api/auth/logout'),
  q('POST /api/auth/recover', (ids) => recovery({ recoveryCode: ids.code, attemptId: undefined })(ids)),
  q('POST /api/auth/recover', (ids) => recovery({ recoveryCode: ids.newCode, attemptId: undefined })(ids)),
  q('POST /api/auth/recovery-code', { password: PASSWORD }, ['newCode', code]),
  q('POST /api/auth/logout'),
  q('POST /api/auth/recover', (ids) => recovery({ recoveryCode: ids.notSaved, attemptId: undefined })(ids)),
  q('POST /api/auth/recover', (ids) => recovery({ recoveryCode: ids.newCode, attemptId: undefined })(ids), ['code', code]),

  // All other devices are signed out
  q('POST /api/nfc/invites', { reuse: true }, ['secondInvite', (b) => b.invite.code]),
  async () => {
    await world.signInAgain(sam);
    server.otherPhones = 1;
  },
  lost('DELETE /api/auth/sessions', { pushEndpoint: null }),
  q('GET /api/nfc/invites'),
  q('DELETE /api/auth/sessions', { pushEndpoint: 'https://push.example/nothing' }),
  q('GET /api/circle'),
  q('POST /api/auth/logout'),

  // A recovery whose answer gets lost
  aMinuteLater,
  q('POST /api/auth/recover', recovery({ newPassword: 'short' })),
  q('POST /api/auth/recover', (ids) => recovery({ recoveryCode: ids.lostCode })(ids)),
  lost('POST /api/auth/recover', recovery()),
  q('GET /api/auth/me'),
  q('POST /api/auth/recover', recovery({ attemptId: 'another-attempt-' })),
  q('POST /api/auth/recover', recovery({ attemptId: undefined })),
  q('POST /api/auth/recover', recovery({ newPassword: 'Something else 1' })),
  q('POST /api/auth/recover', recovery({ handle: ' @Sam' })),
  q('GET /api/auth/me'),

  // Leaving
  q('POST /api/auth/logout'),
  q('GET /api/feed?limit=15'),
  async () => {
    sam = await world.signInAgain(sam);
  },
  q('POST /api/auth/login', { handle: 'sam', password: PASSWORD }),
  q('POST /api/account/delete', { password: PASSWORD }),
  q('GET /api/auth/me'),

  // Somebody new signs up on this phone, and that answer gets lost
  kimInvites,
  q('POST /api/auth/register', signUp({ handle: 'x' })),
  q('POST /api/auth/register', signUp({ displayName: ' ' })),
  q('POST /api/auth/register', signUp({ password: 'short' })),
  q('POST /api/auth/register', signUp({ inviteCode: undefined })),
  q('POST /api/auth/register', signUp({ inviteCode: 'nothing' })),
  q('POST /api/auth/register', signUp({ handle: '@Sam' })),
  lost('POST /api/auth/register', signUp(), ['nora', (b) => b.user.id]),
  q('GET /api/auth/me'),
  q('POST /api/auth/register', signUp({ attemptId: 'another-attempt-' })),
  q('POST /api/auth/register', signUp({ password: 'Something else 1' })),
  q('POST /api/auth/register', signUp()),
  q('GET /api/auth/me'),
  q('GET /api/circle'),
  q('POST /api/auth/recovery-code', { password: 'not mine' }),
  q('POST /api/auth/recovery-code', { password: PASSWORD }),
  q('POST /api/auth/password', newPassword),
  q('POST /api/auth/password', { currentPassword: NEXT, newPassword: PASSWORD }),
  q('POST /api/auth/password', newPassword), // too late: the password has changed again since
  lost('POST /api/auth/password', { ...newPassword, attemptId: 'the-fifth-attempt' }),
  later(16),
  q('GET /api/live'),
  q('POST /api/auth/password', { ...newPassword, attemptId: 'the-fifth-attempt' }),
];

/** Only these may differ: times, random names, and what the host decides. Their kind has to be the same. */
const BY_KIND = new Set(
  ('createdAt editedAt expiresAt readAt startedAt refreshedAt uptimeSec at seq nextCursor bootId version mediaKey authSource ' +
    'recoveryCode avatarGradient metViaNfcDate secondsRemaining question enabled startHour endHour awakeHoursLabel todayState').split(' ')
);

/**
 * An answer with the names of things instead of their ids, so both sides can be compared. A conversation
 * without a first comment has a made-up name: which comments share one counts, not what it is.
 */
function readable(value: unknown, ids: Record<string, string>, field = '', threads: string[] = []): unknown {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) return value.map((item) => readable(item, ids, field, threads));
  if (typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, readable(v, ids, k, threads)])
    );
  }
  if (BY_KIND.has(field)) return `(${typeof value})`;
  if (field === 'threadId' && /^thread_\w{12}$/.test(String(value))) {
    if (!threads.includes(String(value))) threads.push(String(value));
    return `<thread ${threads.indexOf(String(value)) + 1}>`;
  }
  if (typeof value !== 'string' || field === 'handle' || field === 'mentions') return value;
  const byLength = Object.entries(ids).sort(([, a], [, b]) => b.length - a.length);
  const named = byLength.reduce((text, [name, id]) => (text === id || /[/=]/.test(text) ? text.replace(id, `<${name}>`) : text), value);
  return named.replace(/^https?:\/\/[^/]+/, '').replace(/^\/media\/.+/, '/media/…');
}

describe('the stand-in server that the app is tested with', () => {
  const answers: Array<{ ask: string; real: unknown; standIn: unknown }> = [];
  beforeAll(async () => {
    for (const step of script) {
      if (typeof step === 'function') {
        await step();
        continue;
      }
      const both = [];
      for (const side of [real, standIn]) {
        const filled = step.ask.replace(/\{(\w+)\}/g, (_, name) => side.ids[name]);
        const [method, url] = [filled.slice(0, filled.indexOf(' ')), filled.slice(filled.indexOf(' ') + 1)];
        const { status, body } = await side.ask(method, url, step.body?.(side.ids), step.isLost);
        if (step.keep) side.ids[step.keep[0]] = step.keep[1](body);
        both.push(readable({ status, body }, side.ids));
      }
      answers.push({ ask: step.ask, real: both[0], standIn: both[1] });
    }
  }, 60_000);
  afterAll(() => {
    vi.useRealTimers();
    return world.close();
  });

  it('answers everything like the real one, field by field', () => {
    for (const { ask: question, real: want, standIn: got } of answers) {
      expect.soft(got, question).toEqual(want);
    }
  });

  it('has no route that was not compared', () => {
    expect(Object.keys(routes).filter((route) => !asked.has(route))).toEqual([]);
  });
});
