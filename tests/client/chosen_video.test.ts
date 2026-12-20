// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { verifyUploadedBufferAuthenticity } from '../../server/storage.ts';
import { prepareFile } from '../../src/utils/captureFile.ts';
import * as mediaAuth from '../../src/utils/mediaAuth.ts';
import { VIDEOS } from '../phoneLabels.ts';
import { box, bytesOf, hugeFile } from './hugeFile.ts';

const { verifyMediaAuthenticity } = mediaAuth;
const MB = 1024 * 1024;
const ftyp = box('ftyp', 'qt  ', 4);
const webm = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0]);
const words = (s: string) => new TextEncoder().encode(s);
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]);

const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe1]);

describe('where a photo for the top of a video comes from', () => {
  it.each([
    ['an iPhone photo', bytesOf(jpeg, words('Exif Apple iPhone 15')), 'image/jpeg', true],
    ['an iPhone photo in its own format', bytesOf(box('ftyp', 'heic', 4), words('Exif Apple iPhone 15')), 'image/heic', true],
    ['a photo saved from bits', bytesOf(jpeg, words('BITS_VERIFIED_V1|res=720p')), 'image/jpeg', true],
    ['a downloaded photo', bytesOf(jpeg, words('JFIF')), 'image/jpeg', false],
    ['a screenshot', bytesOf(png, words('Exif Apple iPhone')), 'image/png', false],
    ['a moving picture that claims to be from bits', words('GIF89a BITS_VERIFIED_V1|'), 'image/gif', false],
    ['a drawing that claims to be from a phone', words('<svg>Exif Apple iPhone BITS_VERIFIED_V1|</svg>'), 'image/svg+xml', false],
    ['something that only claims to be a photo', words('<svg>Exif Apple iPhone</svg>'), 'image/jpeg', false],
  ])('judges %s as the server does', async (_what, bytes, type, ok) => {
    expect(verifyUploadedBufferAuthenticity(Buffer.from(bytes), type, 'photo').ok).toBe(ok);
    const check = await verifyMediaAuthenticity(new File([bytes as BlobPart], 'photo', { type }));
    expect(check.ok).toBe(ok);
    if (!ok) expect(check.reason).toMatch(/\w/);
  });
});

describe('where a chosen video comes from', () => {
  // The studio signs what it makes, so whatever passes here is accepted by the server afterwards.
  it.each([
    ['an iPhone video', bytesOf(ftyp, box('moov', 'com.apple.quicktime.make Apple')), 'video/quicktime', true],
    ['an Android video', bytesOf(ftyp, box('moov', 'com.android.capture.fps')), 'video/mp4', true],
    ['a video saved from bits', bytesOf(ftyp, box('mdat', 20), box('free', 'BITS_VERIFIED_V1|source=bits_inline')), 'video/mp4', true],
    ['a downloaded video', bytesOf(ftyp, box('moov', 'Lavf60.3.100')), 'video/mp4', false],
    ['a video that has the word only inside another word', bytesOf(ftyp, box('moov', 'xGoogleyPixelated')), 'video/mp4', false],
    ['a kind of video the server does not take', bytesOf(webm, words(' com.apple.quicktime.make ')), 'video/x-matroska', false],
    ['something that only claims to be a video', words('<html> com.apple.quicktime.make BITS_VERIFIED_V1|'), 'video/mp4', false],
    ['a screenshot that claims to be a video', bytesOf(png, words('BITS_VERIFIED_V1|')), 'video/mp4', false],
  ])('judges %s as the server does', async (_what, bytes, type, ok) => {
    expect(verifyUploadedBufferAuthenticity(Buffer.from(bytes), type, 'video').ok).toBe(ok);
    const check = await verifyMediaAuthenticity(new File([bytes as BlobPart], 'clip.mp4', { type }));
    expect(check.ok).toBe(ok);
    if (!ok) expect(check.reason).toMatch(/\w/);
  });

  // The rule is the same on the phone, for a file too large for the server, and on the server.
  it.each(VIDEOS)('tells who made a video by the field for it, not by words anywhere: %s', async (_what, bytes, isAllowed) => {
    expect(verifyUploadedBufferAuthenticity(Buffer.from(bytes), 'video/mp4', 'video').ok).toBe(isAllowed);
    const file = new File([bytes as BlobPart], 'clip.mp4', { type: 'video/mp4' });
    expect((await verifyMediaAuthenticity(file)).ok).toBe(isAllowed);
    // The same with 40 MB of pictures before the index
    const start = bytesOf(box('ftyp', 'isom', 4), box('mdat'));
    const index = bytes.subarray(start.length + 4000);
    new DataView(start.buffer).setUint32(16, 40 * MB - 16 - index.length);
    expect((await verifyMediaAuthenticity(hugeFile(40 * MB, start, index, 'video/mp4').file)).ok).toBe(isAllowed);
  });

  it('does not take a screenshot for one of our own because of words in it', async () => {
    const shot = new File([png, 'BITS_VERIFIED_V1|'], 'shot.png', { type: 'image/png' });
    expect(await verifyMediaAuthenticity(shot)).toMatchObject({ ok: false, reason: expect.stringMatching(/Screenshots/) });
  });

  it("finds the camera's mark in a long video, however much comes before it, without reading the video", async () => {
    // With the index in front, the mark comes after hundreds of kilobytes of frame tables.
    const index = (mark: string) => box('moov', box('mvhd', 100), box('trak', 500_000), box('trak', 400_000), box('meta', 12, mark));
    const iphone = hugeFile(400 * MB, bytesOf(ftyp, index('com.apple.quicktime.make Apple'), box('mdat')));
    expect(await verifyMediaAuthenticity(iphone.file)).toMatchObject({ ok: true, source: 'phone-camera' });
    expect(iphone.seen.bytes).toBeLessThan(2 * MB);

    const download = hugeFile(400 * MB, bytesOf(ftyp, index('Lavf60.3.100'), box('mdat')));
    expect(await verifyMediaAuthenticity(download.file)).toMatchObject({ ok: false });
  });

  it('finds the mark at the end, where iPhones put it', async () => {
    const { file } = hugeFile(400 * MB, ftyp, box('moov', box('trak', 100_000), box('meta', 'com.apple.quicktime.make Apple')));
    expect(await verifyMediaAuthenticity(file)).toMatchObject({ ok: true });
  });

  it('gives up cleanly on a damaged index', async () => {
    const broken = bytesOf(ftyp, new Uint8Array([0, 0, 0, 0, 0x6d, 0x6f, 0x6f, 0x76]));
    expect(await verifyMediaAuthenticity(hugeFile(400 * MB, broken).file)).toMatchObject({ ok: false });
  });
});

describe('what happens with a chosen video', () => {
  const read = (over: object) =>
    vi.spyOn(mediaAuth, 'readCapturedVideo').mockResolvedValue({ posterUrl: 'data:image/jpeg;base64,/9j/p', ...over });
  const video = (size: number) => hugeFile(size, ftyp).file;

  beforeEach(() => {
    URL.createObjectURL = vi.fn(() => 'blob:http://localhost/clip');
    URL.revokeObjectURL = vi.fn();
  });
  afterEach(() => vi.restoreAllMocks());

  it.each([
    ['sends a short and small one as it is', 12, 9, undefined],
    ['lets a recording run a moment over, as before', 30.8, 9, undefined],
    ['makes a short but large one smaller', 12, 40, 'smaller'],
    ['lets the person choose from a long one', 60, 9, 'choose'],
    ['lets the person choose from a long and large one', 290, 480, 'choose'],
    ['never drops the last moment of a large one without asking', 30.8, 40, 'choose'],
  ])('%s', async (_what, durationSec, megabytes, fit) => {
    read({ durationSec });
    const file = video(megabytes * MB);
    const result = await prepareFile(file, 'video', { canEdit: true });
    expect(result).toMatchObject({ video: { videoUrl: 'blob:http://localhost/clip', file } });
    expect((result as { video: { fit?: string } }).video.fit).toBe(fit);
  });

  it.each([
    ['too long', 5 * 60 + 2, 100, /up to 5 minutes/],
    ['too big', 60, 501, /too big/],
  ])('refuses one that is %s for a phone, in plain words', async (_what, durationSec, megabytes, reason) => {
    read({ durationSec });
    const result = await prepareFile(video(megabytes * MB), 'video', { canEdit: true });
    expect(result).toMatchObject({ reason: expect.stringMatching(reason) });
    expect((result as { reason: string }).reason).not.toMatch(/\bMB\b|megabyte|codec/i);
  });

  it('says so when this phone cannot play it', async () => {
    read({ posterUrl: undefined, unreadable: true });
    expect(await prepareFile(video(9 * MB), 'video', { canEdit: true })).toMatchObject({
      title: "This video can't be opened",
      reason: expect.stringMatching(/phone cannot/),
    });
  });

  it('keeps the limits where nothing can be edited, as in the Daily Prompt', async () => {
    read({ durationSec: 48 });
    expect(await prepareFile(video(9 * MB), 'video')).toMatchObject({ reason: expect.stringMatching(/up to 30 seconds/) });
    read({ durationSec: 12 });
    expect(await prepareFile(video(40 * MB), 'video')).toMatchObject({ reason: expect.stringMatching(/too big/) });
  });
});
