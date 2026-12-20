// @vitest-environment jsdom
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkVideo } from '../../src/utils/recordedVideo.ts';
import { lengthsOf, videoFile } from './cameraRecorder.ts';

const video = async (pictureSec: number, soundSec: number, soundFrom?: number) =>
  new Blob([await videoFile(pictureSec, soundSec, soundFrom)], { type: 'video/mp4' });
const close = (sec: number) => expect.closeTo(sec, 0);

describe('a video the camera has recorded', () => {
  it('is left as it is when picture and sound are there for its whole length', async () => {
    const file = await video(4, 3.9);
    expect(await checkVideo(file, true)).toEqual({ file, sec: expect.closeTo(4, 1), silent: false, missing: null });
  });

  it.each([
    ['sound', 4, 1.45],
    ['picture', 1.45, 4],
  ] as const)('ends where its %s ends', async (missing, pictureSec, soundSec) => {
    const checked = (await checkVideo(await video(pictureSec, soundSec), true))!;
    expect(checked).toMatchObject({ sec: close(1), silent: false, missing });
    expect(checked.file.type).toBe('video/mp4');
    const { picture, sound } = await lengthsOf(checked.file);
    expect(Math.abs(picture! - sound!)).toBeLessThanOrEqual(0.2);
    expect(picture).toBeCloseTo(1.45, 0);
    expect(checked.sec).toBeCloseTo(Math.max(picture!, sound!), 2);
  });

  it('loses less than anybody would notice without a word about it', async () => {
    const checked = (await checkVideo(await video(4, 3.6), true))!;
    expect(checked.missing).toBeNull();
    const { picture, sound } = await lengthsOf(checked.file);
    expect(Math.abs(picture! - sound!)).toBeLessThanOrEqual(0.2);
  });

  it.each([
    ['sound', 1, 1],
    ['no sound', 1, 0],
  ])('is known to be cut off when the recorder had given up long before, with %s', async (_, pictureSec, soundSec) => {
    expect(await checkVideo(await video(pictureSec, soundSec), true, 8)).toMatchObject({ missing: 'picture', sec: expect.closeTo(1, 1) });
  });

  it('that Chrome wrote, with a picture that stopped halfway, ends there', async () => {
    const file = new Blob([fs.readFileSync('tests/client/fixtures/recorded-picture-stops.mp4')], { type: 'video/mp4' });
    const checked = (await checkVideo(file, true))!;
    expect(checked).toMatchObject({ missing: 'picture', sec: expect.closeTo(0.9, 0) });
    const { picture, sound } = await lengthsOf(checked.file);
    expect(Math.abs(picture! - sound!)).toBeLessThanOrEqual(0.2);
  });

  it.each([
    ['that should have sound', true, 'all sound'],
    ['without a microphone', false, null],
  ])('%s and has none is kept whole, and known to be silent', async (_, withSound, missing) => {
    const file = await video(3, 0);
    expect(await checkVideo(file, withSound)).toEqual({ file, sec: expect.closeTo(3, 1), silent: true, missing });
  });

  it('that has a bit of sound at the very beginning only is kept whole, not cut to nothing', async () => {
    const file = await video(3, 0.1);
    expect(await checkVideo(file, true)).toMatchObject({ file, silent: true, missing: 'all sound' });
  });

  it('whose sound begins late is kept, and it is known', async () => {
    const file = await video(3, 3, 1);
    expect(await checkVideo(file, true)).toMatchObject({ file, silent: false, missing: 'first sound' });
  });

  it.each([
    ['only sound', () => videoFile(0, 3)],
    ['something else', async () => 'nothing'],
  ])('with %s in it did not turn out', async (_, made) => {
    expect(await checkVideo(new Blob([await made()], { type: 'video/mp4' }), true)).toBeNull();
  });
});
