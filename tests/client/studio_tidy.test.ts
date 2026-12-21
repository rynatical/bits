import { describe, expect, it } from 'vitest';
import { isWhole, tidyVideoFile } from '../../src/studio/tidyFile.ts';
import { measure, recordedBytes } from './recordedFile.ts';

// Files that Chrome's own recorder wrote, two seconds long. In one of them the picture stopped after 0.9 seconds.
const recorded = (name: string) => new Blob([recordedBytes(name) as BlobPart], { type: name.endsWith('webm') ? 'video/webm' : 'video/mp4' });
const inside = async (file: Blob) => measure(new Uint8Array(await file.arrayBuffer()));

describe('the file a browser recorded', () => {
  it.each(['recorded.mp4', 'recorded.webm'])('is packed up to where the edit ends, with picture and sound (%s)', async (name) => {
    const file = await tidyVideoFile(recorded(name), 1.5);
    expect(file.type).toBe(recorded(name).type);
    const { picture, sound } = await inside(file);
    for (const track of [picture!, sound!]) {
      expect(track.from).toBeLessThan(0.05);
      expect(track.to).toBeLessThanOrEqual(1.501);
      expect(track.to).toBeGreaterThan(1.4);
    }
    expect(await isWhole(file, 1.5)).toBe(true);
    expect(await isWhole(file, 2)).toBe(false);
  });

  it('is not whole when its picture stops halfway', async () => {
    const file = await tidyVideoFile(recorded('recorded-picture-stops.mp4'), 1.8);
    expect(await inside(file)).toMatchObject({ picture: { to: expect.closeTo(0.9, 1) }, sound: { to: expect.closeTo(1.8, 1) } });
    expect(await isWhole(file, 1.8)).toBe(false);
  });

  it('is refused when it is no video at all', async () => {
    const junk = new Blob(['nothing'], { type: 'video/mp4' });
    await expect(tidyVideoFile(junk, 1)).rejects.toThrow();
    await expect(isWhole(junk, 1)).rejects.toThrow();
  });

  it('accepts a video-only file when expectSound is false, while still rejecting missing video', async () => {
    const { recordedFile, steadily } = await import('./recordedFile.ts');
    const videoOnly = new Blob([(await recordedFile({ frames: steadily(2, 30), soundSec: 0 })) as BlobPart], {
      type: 'video/mp4',
    });
    const tidied = await tidyVideoFile(videoOnly, 1.5, { expectSound: false });
    expect(await isWhole(tidied, 1.5, { expectSound: false })).toBe(true);
    expect(await isWhole(tidied, 1.5, { expectSound: true })).toBe(false);
    expect(await isWhole(tidied, 2.5, { expectSound: false })).toBe(false);
  });
});
