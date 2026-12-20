import { describe, expect, it } from 'vitest';
import {
  addTrack,
  clampToFinished,
  createProject,
  cutAtBreak,
  duplicateTrack,
  finishedSec,
  formatClock,
  laneSec,
  laneView,
  mainTrack,
  moveTrack,
  slipTrack,
  overlayAt,
  removeTrack,
  restoreTrack,
  soundCues,
  StudioProject,
  StudioTrack,
  textsAt,
  layersOverlap,
  roomOnTop,
  trackName,
  trimTrack,
  updateTrack,
} from '../../src/studio/timeline.ts';

/** V1 is the clip itself, V2.. the layers on top, T1.. texts, A1.. sounds. */
const trackCode = (p: StudioProject, t: StudioProject['tracks'][number]) => {
  if (t.kind === 'main') return 'V1';
  const index = p.tracks.filter((other) => other.kind === t.kind).indexOf(t);
  return { overlay: `V${index + 2}`, text: `T${index + 1}`, sound: `A${index + 1}` }[t.kind];
};
const track = (p: StudioProject, code: string) => p.tracks.find((t) => trackCode(p, t) === code)!;

const overlay = (over: Partial<StudioTrack> = {}): StudioTrack => ({
  id: 'layer',
  kind: 'overlay',
  label: 'Clip',
  sourceId: 'b',
  sourceSec: 6,
  offset: 0,
  start: 3,
  end: 7,
  hidden: false,
  ...over,
});
const text = (over: Partial<StudioTrack> = {}): StudioTrack => ({
  id: 'text',
  kind: 'text',
  label: 'Text',
  sourceSec: Infinity,
  offset: 0,
  start: 2,
  end: 5,
  hidden: false,
  text: 'Sunday',
  textY: 50,
  ...over,
});
const voice = (over: Partial<StudioTrack> = {}): StudioTrack => ({
  id: 'voice',
  kind: 'sound',
  label: 'Voiceover',
  sourceId: 'v',
  sourceSec: 3,
  offset: 0.2,
  start: 4,
  end: 6.8,
  hidden: false,
  volume: 1,
  ...over,
});

const clip = (durationSec = 12, hasSound = true) => createProject({ sourceId: 'a', durationSec, soundSec: hasSound ? durationSec : 0 });

describe('a new edit', () => {
  it("holds only the person's clip and its own sound", () => {
    const p = clip();
    expect(p.tracks.map((t) => [trackCode(p, t), t.label, t.start, t.end])).toEqual([
      ['V1', 'Your clip', 0, 12],
      ['A1', 'Clip sound', 0, 12],
    ]);
    expect([p.brightness, p.contrast]).toEqual([0, 0]);
  });

  it('has no sound track when the clip is silent, and none for a photo', () => {
    expect(clip(12, false).tracks).toHaveLength(1);
    const photo = createProject({ sourceId: 'a', durationSec: Infinity, soundSec: 0 });
    expect(photo.tracks.map((t) => [t.kind, t.label, t.end])).toEqual([['main', 'Your photo', 5]]);
    expect(laneSec(photo)).toBe(30);
  });

  it('keeps the first 30 seconds of a longer clip', () => {
    const p = clip(80);
    expect(laneSec(p)).toBe(80);
    expect(finishedSec(p)).toBe(30);
  });
});

describe('trimming', () => {
  it('cuts the clip at both ends and plays on from the cut', () => {
    let p = clip();
    const id = mainTrack(p).id;
    p = trimTrack(p, id, 'start', 2.04);
    p = trimTrack(p, id, 'end', 9);
    expect(mainTrack(p)).toMatchObject({ start: 2, end: 9, offset: 2 });
    expect(finishedSec(p)).toBe(7);
  });

  it('never runs past the media, below half a second, or off the timeline', () => {
    const p = addTrack(clip(), overlay());
    expect(track(trimTrack(p, 'layer', 'start', -5), 'V2')).toMatchObject({ start: 3, offset: 0 });
    expect(track(trimTrack(p, 'layer', 'end', 99), 'V2').end).toBe(9); // 6 seconds of media from second 3
    expect(track(trimTrack(p, 'layer', 'start', 99), 'V2').start).toBe(6.5);
    expect(track(trimTrack(p, 'layer', 'end', 0), 'V2').end).toBe(3.5);
    const shortened = trimTrack(p, 'layer', 'start', 4);
    expect(track(shortened, 'V2')).toMatchObject({ start: 4, offset: 1 });
    expect(track(trimTrack(shortened, 'layer', 'start', 0), 'V2')).toMatchObject({ start: 3, offset: 0 });
  });

  it('keeps the exact end of a clip that is not a round number of tenths', () => {
    const p = clip(7.43);
    expect(mainTrack(trimTrack(p, mainTrack(p).id, 'end', 50)).end).toBe(7.43);
  });

  it('holds a long clip to 30 seconds by pulling the other end along', () => {
    const p = clip(80);
    const id = mainTrack(p).id;
    expect(mainTrack(trimTrack(p, id, 'end', 50))).toMatchObject({ start: 20, end: 50, offset: 20 });
    expect(mainTrack(trimTrack(moveTrack(p, id, 40), id, 'start', 10))).toMatchObject({ start: 10, end: 40, offset: 10 });
  });

  it('lets text and photos be any length', () => {
    const p = addTrack(clip(), text());
    const longer = trimTrack(trimTrack(p, 'text', 'start', 0), 'text', 'end', 12);
    expect(track(longer, 'T1')).toMatchObject({ start: 0, end: 12, offset: 0 });
  });

  it('works on a clip shorter than the shortest track', () => {
    const p = clip(0.3);
    expect(mainTrack(trimTrack(p, mainTrack(p).id, 'start', 0.2))).toMatchObject({ start: 0, end: 0.3 });
  });
});

describe('moving, copying and removing', () => {
  it('slides a sound without changing which part of it plays', () => {
    const p = addTrack(clip(), voice());
    expect(track(moveTrack(p, 'voice', 7), 'A2')).toMatchObject({ start: 7, offset: 0.2 });
    const end = track(moveTrack(p, 'voice', 50), 'A2');
    expect(end.end).toBeCloseTo(12);
    expect(track(moveTrack(p, 'voice', -3), 'A2').start).toBe(0);
  });

  it('slides the trimmed clip to another part of itself', () => {
    const p = clip(80);
    expect(mainTrack(moveTrack(p, mainTrack(p).id, 12))).toMatchObject({ start: 12, end: 42, offset: 12 });
  });

  it('takes everything placed on the video along to the other part, so nothing is cut off unseen', () => {
    let p = addTrack(addTrack(addTrack(clip(80), overlay({ start: 2, end: 5 })), text({ start: 0, end: 4 })), voice({ start: 6, end: 8.8 }));
    const id = mainTrack(p).id;
    p = moveTrack(p, id, 40);
    expect(track(p, 'V2')).toMatchObject({ start: 42, end: 45 });
    expect(track(p, 'T1')).toMatchObject({ start: 40, end: 44 });
    expect(track(p, 'A2')).toMatchObject({ start: 46, offset: 0.2 });
    // Back again, and everything is where it was.
    p = moveTrack(p, id, 0);
    expect(track(p, 'V2')).toMatchObject({ start: 2, end: 5 });
    expect(track(p, 'T1')).toMatchObject({ start: 0, end: 4 });
  });

  it("keeps the clip's own sound in step with the picture, with the cuts made to it", () => {
    const p = clip(80);
    const id = mainTrack(p).id;
    expect(track(moveTrack(p, id, 40), 'A1')).toMatchObject({ start: 0, end: 80, offset: 0 });
    // The first 2 seconds and everything after 20 were cut from the sound.
    const cut = trimTrack(trimTrack(p, track(p, 'A1').id, 'start', 2), track(p, 'A1').id, 'end', 20);
    expect(track(moveTrack(cut, id, 40), 'A1')).toMatchObject({ start: 42, end: 60, offset: 42 });
    // Cut only at the front: it still runs to the end of the clip.
    const front = trimTrack(p, track(p, 'A1').id, 'start', 2);
    expect(track(moveTrack(front, id, 40), 'A1')).toMatchObject({ start: 42, end: 80, offset: 42 });
  });

  it('plays another part of a long clip on top without moving it', () => {
    const p = addTrack(clip(), overlay({ sourceSec: 120 }));
    expect(track(slipTrack(p, 'layer', 60), 'V2')).toMatchObject({ start: 3, end: 7, offset: 60 });
    expect(track(slipTrack(p, 'layer', 119), 'V2')).toMatchObject({ offset: 116 });
    expect(track(slipTrack(p, 'layer', -4), 'V2')).toMatchObject({ offset: 0 });
  });

  it('puts a copy after the original, or as late as fits', () => {
    const p = duplicateTrack(addTrack(clip(), voice()), 'voice');
    expect(p.tracks.map((t) => trackCode(p, t))).toEqual(['V1', 'A1', 'A2', 'A3']);
    expect(track(p, 'A3').start).toBeCloseTo(6.8);
    const late = duplicateTrack(addTrack(clip(), voice({ start: 9, end: 11.8 })), 'voice');
    expect(track(late, 'A3').end).toBeCloseTo(12);
    expect(track(late, 'A3').id).not.toBe('voice');
  });

  it('never removes or copies the clip itself', () => {
    const p = clip();
    const id = mainTrack(p).id;
    expect(removeTrack(p, id).tracks).toHaveLength(2);
    expect(duplicateTrack(p, id).tracks).toHaveLength(2);
    expect(removeTrack(p, track(p, 'A1').id).tracks).toHaveLength(1);
  });

  it('restores a removed track at its exact place, and never twice', () => {
    const p = addTrack(addTrack(clip(), overlay({ id: 'first' })), overlay({ id: 'second' }));
    const removed = p.tracks[1];
    const without = removeTrack(p, removed.id);
    expect(without.tracks.map((t) => t.id)).toEqual([p.tracks[0].id, 'second', p.tracks[3].id]);
    const restored = restoreTrack(without, removed, 1);
    expect(restored.tracks).toEqual(p.tracks);
    expect(restoreTrack(restored, removed, 1)).toBe(restored);
  });

  it('lists layers, then texts, then sounds, and cuts a new track to the timeline', () => {
    let p = addTrack(clip(), text());
    p = addTrack(p, overlay());
    p = addTrack(p, voice({ start: 11, end: 13.8 }));
    expect(p.tracks.map((t) => trackCode(p, t))).toEqual(['V1', 'V2', 'T1', 'A1', 'A2']);
    expect(track(p, 'A2').end).toBe(12);
  });
});

describe('the part of a long clip the lanes show', () => {
  it('is the whole clip while that is short enough to work on', () => {
    expect(laneView(clip(12))).toEqual({ start: 0, end: 12 });
    expect(laneView(clip(36))).toEqual({ start: 0, end: 36 });
  });

  it('is the chosen part with some room around it in a long clip', () => {
    const p = clip(300);
    const id = mainTrack(p).id;
    expect(laneView(p)).toEqual({ start: 0, end: 36 });
    expect(laneView(moveTrack(p, id, 100))).toEqual({ start: 97, end: 133 });
    expect(laneView(moveTrack(p, id, 270))).toEqual({ start: 264, end: 300 });
  });
});

describe('what is on screen', () => {
  const p = addTrack(addTrack(clip(), overlay()), text());

  it('shows a layer and text only between their start and end', () => {
    expect([2.9, 3, 6.9, 7].map((t) => Boolean(overlayAt(p, t)))).toEqual([false, true, true, false]);
    expect([1.9, 2, 4.9, 5].map((t) => textsAt(p, t).length)).toEqual([0, 1, 1, 0]);
  });

  it('leaves out what is hidden, and text that says nothing', () => {
    expect(overlayAt(updateTrack(p, 'layer', { hidden: true }), 4)).toBeUndefined();
    expect(textsAt(updateTrack(p, 'text', { hidden: true }), 3)).toEqual([]);
    expect(textsAt(updateTrack(p, 'text', { text: '  ' }), 3)).toEqual([]);
  });

  it('shows the topmost of two layers at once', () => {
    const two = addTrack(p, overlay({ id: 'second', start: 5, end: 8 }));
    expect([4, 6, 7.5].map((t) => overlayAt(two, t)?.id)).toEqual(['layer', 'second', 'second']);
  });

  it('counts the very end as the last moment of the finished video', () => {
    const trimmed = trimTrack(p, mainTrack(p).id, 'end', 7);
    expect(overlayAt(trimmed, clampToFinished(trimmed, 7))?.id).toBe('layer');
    expect(clampToFinished(trimTrack(p, mainTrack(p).id, 'start', 3), 1)).toBe(3);
  });
});

describe('what is heard', () => {
  const p = addTrack(clip(), voice());
  const heard = (project: StudioProject, from: number) =>
    soundCues(project, from).map((c) => [c.trackId === 'voice' ? 'voice' : 'clip', ...[c.at, c.offset, c.duration].map((n) => +n.toFixed(3))]);

  it('plays every sound at its own time', () => {
    expect(heard(p, 0)).toEqual([
      ['clip', 0, 0, 12],
      ['voice', 4, 0.2, 2.8],
    ]);
  });

  it('picks sounds up in the middle and leaves out the ones already over', () => {
    expect(heard(p, 5)).toEqual([
      ['clip', 0, 5, 7],
      ['voice', 0, 1.2, 1.8],
    ]);
    expect(heard(p, 7).map(([name]) => name)).toEqual(['clip']);
  });

  it('cuts sounds to the part of the clip that is kept', () => {
    let cut = trimTrack(p, mainTrack(p).id, 'start', 4.5);
    cut = trimTrack(cut, mainTrack(p).id, 'end', 6);
    expect(heard(cut, 4.5)).toEqual([
      ['clip', 0, 4.5, 1.5],
      ['voice', 0, 0.7, 1.5],
    ]);
    // Even when asked from before the cut, nothing from before it is heard.
    expect(heard(cut, 0)).toEqual([
      ['clip', 4.5, 4.5, 1.5],
      ['voice', 4.5, 0.7, 1.5],
    ]);
  });

  it('leaves out a muted sound and passes its volume on', () => {
    expect(heard(updateTrack(p, 'voice', { hidden: true }), 0)).toHaveLength(1);
    expect(soundCues(updateTrack(p, 'voice', { volume: 0.4 }), 0)[1].volume).toBe(0.4);
  });
});

it('writes seconds as a clock', () => {
  expect([0, 7.9, 59.99999, 75].map(formatClock)).toEqual(['0:00', '0:07', '1:00', '1:15']);
});

describe('cutting a damaged clip at its last good moment', () => {
  const cut = (p: StudioProject, code: string, goodSec: number) => cutAtBreak(p, { trackId: track(p, code).id, goodSec });
  const times = (p: StudioProject) => p.tracks.map((t) => [trackCode(p, t), t.start, t.end, t.offset]);

  it('ends the clip there, and what lay on the rest moves onto what is left', () => {
    const p = [overlay({ start: 8, end: 11 }), text({ start: 0, end: 12 }), voice()].reduce(addTrack, clip());
    expect(times(cut(p, 'V1', 4.97))).toEqual([
      ['V1', 0, 4.9, 0],
      ['V2', 1.9000000000000004, 4.9, 0],
      ['T1', 0, 4.9, 0],
      ['A1', 0, 4.9, 0],
      ['A2', 4, 4.9, 0.2],
    ]);
  });

  it('picks the last good part when a later one was chosen', () => {
    const p = moveTrack(trimTrack(clip(60), track(clip(60), 'V1').id, 'end', 10), 'none', 0);
    const main = mainTrack(p);
    const later = moveTrack(trimTrack(p, main.id, 'end', 10), main.id, 40);
    expect(mainTrack(cutAtBreak(later, { trackId: main.id, goodSec: 30.04 }))).toMatchObject({ start: 20, end: 30, offset: 20 });
  });

  it('does the same inside a clip on top, and leaves the rest alone', () => {
    const p = addTrack(clip(), overlay({ start: 3, end: 9, sourceSec: 10, offset: 1 }));
    expect(times(cut(p, 'V2', 4.04))).toEqual([
      ['V1', 0, 12, 0],
      ['V2', 3, 6, 1],
      ['A1', 0, 12, 0],
    ]);
  });

  it('cuts only the sound when only that is damaged', () => {
    expect(times(cut(clip(), 'A1', 6.02))).toEqual([
      ['V1', 0, 12, 0],
      ['A1', 0, 6, 0],
    ]);
  });

  it('cuts nothing down to less than half a second', () => {
    const p = clip();
    expect(cut(p, 'V1', 0.4)).toBe(p);
  });
});

describe('what tracks are called', () => {
  const names = (p: StudioProject) => p.tracks.map((t) => trackName(p, t));

  it('is a plain word, with a number only where there are several', () => {
    let p = createProject({ sourceId: 'a', durationSec: 12, soundSec: 12 });
    p = addTrack(addTrack(p, overlay({ id: 'l1' })), voice({ id: 'v1' }));
    expect(names(p)).toEqual(['Clip', 'On top', 'Sound', 'Voice']);
    p = addTrack(addTrack(p, overlay({ id: 'l2' })), voice({ id: 'v2' }));
    p = addTrack(p, text());
    expect(names(p)).toEqual(['Clip', 'On top 1', 'On top 2', 'Text', 'Sound', 'Voice 1', 'Voice 2']);
  });

  it('tells a photo from a clip', () => {
    expect(names(createProject({ sourceId: 'a', durationSec: Infinity, soundSec: 0 }))).toEqual(['Photo']);
  });
});

describe('room for one more photo or clip on top', () => {
  const clip = (...layers: [start: number, end: number, hidden?: boolean][]) =>
    layers.reduce(
      (p, [start, end, hidden = false], i) =>
        addTrack(p, overlay({ id: `l${i}`, sourceSec: Infinity, start, end, hidden })),
      createProject({ sourceId: 'a', durationSec: 20, soundSec: 0 })
    );

  it.each([
    ['at the playhead', clip(), 4, { start: 4, end: 9 }],
    ['at the beginning when the playhead is almost at the end', clip(), 19.5, { start: 0, end: 5 }],
    ['after the one that is there', clip([0, 5]), 0, { start: 5, end: 10 }],
    ['after the one at the playhead', clip([3, 8]), 4, { start: 8, end: 13 }],
    ['up to the next one', clip([7, 12]), 4, { start: 4, end: 7 }],
    ['past a gap that is too small', clip([0, 5], [5.4, 10]), 0, { start: 10, end: 15 }],
    ['before it when nothing is left after it', clip([6, 20]), 7, { start: 0, end: 5 }],
    ['over one that is hidden', clip([0, 20, true]), 2, { start: 2, end: 7 }],
    ['over the others when there is no room at all', clip([0, 20]), 2, { start: 2, end: 7 }],
  ])('is %s', (_where, p, at, place) => {
    expect(roomOnTop(p, at, 5)).toEqual(place);
  });

  it('is looked for in the part that is kept', () => {
    const p = clip([4, 8]);
    const kept = { ...p, tracks: p.tracks.map((t) => (t.kind === 'main' ? { ...t, start: 4, end: 10, offset: 4 } : t)) };
    expect(roomOnTop(kept, 4, 5)).toEqual({ start: 8, end: 10 });
  });

  it('tells when two would hide each other', () => {
    expect(layersOverlap(clip([0, 5], [5, 10]))).toBe(false);
    expect(layersOverlap(clip([0, 5], [4, 10]))).toBe(true);
    expect(layersOverlap(clip([4, 10], [0, 5]))).toBe(true);
    expect(layersOverlap(clip([0, 5], [4, 10, true]))).toBe(false);
  });
});
