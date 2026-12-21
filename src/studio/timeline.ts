// The studio's edit, as plain data. Nothing here touches the browser, so the preview, the finished
// file and the tests all get their answer to "what is on screen and audible at second t" from one place.
//
// Timeline seconds are seconds of the person's own clip. The finished video is the part of the
// timeline the main track covers; whatever lies outside it is cut.

export const MAX_FINISHED_SEC = 30;
export const MIN_TRACK_SEC = 0.5;
export const PHOTO_SEC = 5;
export const MAX_OVERLAYS = 3;
/** Characters in one text over the video. */
export const MAX_TEXT = 60;
/** New text begins in the middle of the screen, below a layer that begins at the top. */
export const TEXT_STARTS_AT = 70;
/** The lanes never show more than this: beyond it, dragging gets too coarse for a finger. */
const VIEW_SEC = 36;

export type TrackKind = 'main' | 'overlay' | 'text' | 'sound';

export interface StudioTrack {
  id: string;
  kind: TrackKind;
  label: string;
  /** Where the track starts and ends on the timeline. */
  start: number;
  end: number;
  /** A picture or text that is hidden, or a sound that is muted. */
  hidden: boolean;
  /** The media behind the track. Text has none. */
  sourceId?: string;
  /** How long that media runs; Infinity for photos and text, which can be any length. */
  sourceSec: number;
  /** Which second of the media plays at `start`. */
  offset: number;
  /** Text tracks. */
  text?: string;
  /** From 0, the top of the part that is in view on every phone, to 100, its lower edge. */
  textY?: number;
  /** Sound tracks, 0 to 1. */
  volume?: number;
  /** For clip sound tracks in multi-clip edits, links the sound to its main clip so trimming & removing stay synced. */
  linkedMainId?: string;
}

export interface StudioProject {
  tracks: StudioTrack[];
  /** -40 to 40, 0 is unchanged. */
  brightness: number;
  contrast: number;
  /** The video answers a bit; the feed says so above the caption, which takes room. */
  isReply?: boolean;
}

export interface SoundCue {
  trackId: string;
  sourceId: string;
  /** Seconds after `from` at which the sound starts. */
  at: number;
  /** Second of the sound it starts with. */
  offset: number;
  duration: number;
  volume: number;
}

const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), Math.max(low, high));
const toTenths = (sec: number) => Math.round(sec * 10) / 10;

let lastId = 0;
export const newId = (prefix: string) => `${prefix}-${++lastId}`;

/** `soundSec` is how long the clip's sound runs, 0 without any. */
export function createProject(clip: { sourceId: string; durationSec: number; soundSec: number }): StudioProject {
  const isPhoto = !Number.isFinite(clip.durationSec);
  const end = isPhoto ? PHOTO_SEC : Math.min(clip.durationSec, MAX_FINISHED_SEC);
  const common = { sourceId: clip.sourceId, sourceSec: clip.durationSec, start: 0, end, offset: 0, hidden: false };
  const tracks: StudioTrack[] = [
    { ...common, id: newId('main'), kind: 'main', label: isPhoto ? 'Your photo' : 'Your clip' },
  ];
  if (clip.soundSec > 0) {
    // Covers the whole clip, so moving the trim later never uncovers a silent stretch.
    tracks.push({
      ...common,
      id: newId('sound'),
      kind: 'sound',
      label: 'Clip sound',
      sourceSec: clip.soundSec,
      end: clip.soundSec,
      volume: 1,
    });
  }
  return { tracks, brightness: 0, contrast: 0 };
}

export function mainTracks(project: StudioProject): StudioTrack[] {
  return project.tracks.filter((t) => t.kind === 'main').sort((a, b) => a.start - b.start);
}

export function mainTrack(project: StudioProject): StudioTrack {
  return mainTracks(project)[0]!;
}

/** Combined [start, end] span of all sequential main clips (the finished video). */
export function mainRange(project: StudioProject): { start: number; end: number } {
  const mains = mainTracks(project);
  return { start: mains[0].start, end: mains[mains.length - 1].end };
}

/** Which main clip is on screen at timeline second `t`. */
export function mainAt(project: StudioProject, t: number): StudioTrack {
  const mains = mainTracks(project);
  const hit = mains.find((m) => t >= m.start - 0.0001 && t < m.end);
  if (hit) return hit;
  return t < mains[0].start ? mains[0] : mains[mains.length - 1];
}

/** How many seconds the timeline lanes span. */
export function laneSec(project: StudioProject): number {
  const mains = mainTracks(project);
  if (mains.length === 1) {
    const { sourceSec } = mains[0];
    return Number.isFinite(sourceSec) ? sourceSec : MAX_FINISHED_SEC;
  }
  const maxEnd = Math.max(mainRange(project).end, ...project.tracks.map((t) => t.end));
  return Math.max(MIN_TRACK_SEC, maxEnd);
}

/** The stretch of the timeline the lanes show: all of it, or in a long clip the chosen part and some room around it. */
export function laneView(project: StudioProject): { start: number; end: number } {
  const whole = laneSec(project);
  if (whole <= VIEW_SEC) return { start: 0, end: whole };
  const range = mainRange(project);
  const start = clamp((range.start + range.end - VIEW_SEC) / 2, 0, whole - VIEW_SEC);
  return { start, end: start + VIEW_SEC };
}

export function finishedSec(project: StudioProject): number {
  const range = mainRange(project);
  return Math.max(0, toTenths(range.end - range.start));
}

/** What a track is called on its button, with a number when there are several like it. */
export function trackName(project: StudioProject, track: StudioTrack): string {
  const mainSourceIds = new Set(mainTracks(project).map((m) => m.sourceId));
  const nameOf = (t: StudioTrack) => {
    if (t.kind === 'main') return Number.isFinite(t.sourceSec) ? 'Clip' : 'Photo';
    if (t.kind === 'sound') return (t.sourceId && mainSourceIds.has(t.sourceId)) || t.linkedMainId ? 'Sound' : 'Voice';
    return t.kind === 'overlay' ? 'On top' : 'Text';
  };
  const name = nameOf(track);
  const alike = project.tracks.filter((t) => nameOf(t) === name);
  return alike.length > 1 ? `${name} ${alike.findIndex((t) => t.id === track.id) + 1}` : name;
}

const isOn = (track: StudioTrack, t: number) => !track.hidden && t >= track.start && t < track.end;

/** Which second of its media a track shows or plays at timeline second t. */
export const mediaTimeAt = (track: StudioTrack, t: number) => track.offset + (t - track.start);

/** The last moment that still belongs to the finished video is just before its end. */
export function clampToFinished(project: StudioProject, t: number): number {
  const range = mainRange(project);
  return clamp(t, range.start, range.end - 0.001);
}

/** Layers share one corner, so only the topmost one is shown. */
export function overlayAt(project: StudioProject, t: number): StudioTrack | undefined {
  const on = project.tracks.filter((track) => track.kind === 'overlay' && isOn(track, t));
  return on[on.length - 1];
}

/** The layers that can be seen, in the order in which they come. */
const seenLayers = (project: StudioProject): StudioTrack[] =>
  project.tracks.filter((t) => t.kind === 'overlay' && !t.hidden).sort((a, b) => a.start - b.start);

/** Whether one layer hides another for a while. */
export function layersOverlap(project: StudioProject): boolean {
  let takenTo = 0;
  return seenLayers(project).some((layer) => {
    const hides = layer.start < takenTo - 0.001;
    takenTo = Math.max(takenTo, layer.end);
    return hides;
  });
}

const LEAST_ROOM_SEC = 1;

/**
 * Where a new photo or clip of this length goes: from `at` on, or else the next place where no other layer
 * is. Only when there is no such place does it lie over the others.
 */
export function roomOnTop(project: StudioProject, at: number, lengthSec: number): { start: number; end: number } {
  const range = mainRange(project);
  const least = Math.min(LEAST_ROOM_SEC, lengthSec, range.end - range.start);
  const rooms: { start: number; end: number }[] = [];
  let free = range.start;
  for (const layer of [...seenLayers(project), { start: range.end, end: range.end }]) {
    rooms.push({ start: free, end: Math.min(layer.start, range.end) });
    free = Math.max(free, layer.end);
  }
  const isRoom = (room: { start: number; end: number }) => room.end - room.start >= least;
  const room =
    rooms.map(({ start, end }) => ({ start: Math.max(start, at), end })).find(isRoom) ??
    rooms.find(isRoom) ?? { start: range.end - at < least ? range.start : at, end: range.end };
  return { start: room.start, end: Math.min(room.end, room.start + lengthSec) };
}

export function textsAt(project: StudioProject, t: number): StudioTrack[] {
  return project.tracks.filter((track) => track.kind === 'text' && Boolean(track.text?.trim()) && isOn(track, t));
}

/** Every sound still to be heard when playing the finished video from timeline second `from`. */
export function soundCues(project: StudioProject, from: number): SoundCue[] {
  const range = mainRange(project);
  const cues: SoundCue[] = [];
  for (const track of project.tracks) {
    if (track.kind !== 'sound' || track.hidden || !track.sourceId) continue;
    const start = Math.max(track.start, range.start, from);
    const end = Math.min(track.end, range.end);
    if (end <= start) continue;
    cues.push({
      trackId: track.id,
      sourceId: track.sourceId,
      at: start - from,
      offset: mediaTimeAt(track, start),
      duration: end - start,
      volume: track.volume ?? 1,
    });
  }
  return cues;
}

const replace = (project: StudioProject, next: StudioTrack): StudioProject => ({
  ...project,
  tracks: project.tracks.map((t) => (t.id === next.id ? next : t)),
});

export function updateTrack(project: StudioProject, id: string, patch: Partial<StudioTrack>): StudioProject {
  return { ...project, tracks: project.tracks.map((t) => (t.id === id ? { ...t, ...patch } : t)) };
}

/** Packs sequential main clips tightly back-to-back and keeps linked clip sounds synced to each clip. */
function packMainClips(tracks: StudioTrack[], startAt?: number): StudioTrack[] {
  const mains = tracks.filter((t) => t.kind === 'main').sort((a, b) => a.start - b.start);
  if (mains.length === 0) return tracks;
  if (mains.length === 1 && startAt === undefined) return tracks;
  const updatedMains = new Map<string, StudioTrack>();
  let cursor = startAt ?? mains[0].start;
  for (const m of mains) {
    const dur = Math.max(Math.min(MIN_TRACK_SEC, m.sourceSec), toTenths(m.end - m.start));
    const packed: StudioTrack = { ...m, start: cursor, end: toTenths(cursor + dur) };
    updatedMains.set(m.id, packed);
    cursor = packed.end;
  }
  return tracks.map((t) => {
    if (t.kind === 'main') return updatedMains.get(t.id) ?? t;
    if (t.kind === 'sound' && t.linkedMainId) {
      const m = updatedMains.get(t.linkedMainId);
      if (m) {
        const soundDur = Math.min(Math.max(0, t.sourceSec - m.offset), m.end - m.start);
        return {
          ...t,
          start: m.start,
          end: toTenths(m.start + soundDur),
          offset: Math.min(t.sourceSec, m.offset),
        };
      }
    }
    return t;
  });
}

/**
 * Appends a video or photo clip directly to the end of the main video layer, extending the total
 * finished video length up to MAX_FINISHED_SEC (30s). Also adds the clip's audio when present.
 */
export function appendMainClip(
  project: StudioProject,
  clip: { sourceId: string; durationSec: number; soundSec: number; label?: string }
): { project: StudioProject; track: StudioTrack | null } {
  const used = finishedSec(project);
  const remaining = toTenths(MAX_FINISHED_SEC - used);
  const isPhoto = !Number.isFinite(clip.durationSec);
  const wanted = isPhoto ? PHOTO_SEC : clip.durationSec;
  const shortest = Math.min(MIN_TRACK_SEC, wanted);
  if (remaining < shortest) return { project, track: null };
  const clipDur = toTenths(Math.min(wanted, remaining));
  if (clipDur < shortest) return { project, track: null };

  const mains = mainTracks(project);
  const range = mainRange(project);

  // If transitioning from 1 clip to 2+ clips, link & clamp the first clip's own sound track so it
  // does not keep playing past Clip 1's end over Clip 2.
  let tracks = [...project.tracks];
  if (mains.length === 1) {
    const first = mains[0];
    tracks = tracks.map((t) => {
      if (t.kind === 'sound' && !t.linkedMainId && t.sourceId === first.sourceId) {
        const s = Math.max(t.start, first.start);
        const e = Math.min(t.end, first.end);
        const off = Math.max(0, t.offset + (s - t.start));
        return { ...t, start: s, end: Math.max(s, e), offset: off, linkedMainId: first.id };
      }
      return t;
    });
  }

  const addedMain: StudioTrack = {
    id: newId('main'),
    kind: 'main',
    label: clip.label ?? (isPhoto ? 'Photo' : 'Clip'),
    sourceId: clip.sourceId,
    sourceSec: clip.durationSec,
    start: range.end,
    end: toTenths(range.end + clipDur),
    offset: 0,
    hidden: false,
  };

  // Place right after the last main track
  let lastMainIdx = -1;
  for (let i = 0; i < tracks.length; i++) {
    if (tracks[i].kind === 'main') lastMainIdx = i;
  }
  tracks.splice(lastMainIdx + 1, 0, addedMain);

  if (clip.soundSec > 0) {
    const soundDur = toTenths(Math.min(clip.soundSec, clipDur));
    if (soundDur > 0) {
      tracks.push({
        id: newId('sound'),
        kind: 'sound',
        label: 'Clip sound',
        sourceId: clip.sourceId,
        sourceSec: clip.soundSec,
        start: addedMain.start,
        end: toTenths(addedMain.start + soundDur),
        offset: 0,
        hidden: false,
        volume: 1,
        linkedMainId: addedMain.id,
      });
    }
  }

  return { project: { ...project, tracks }, track: addedMain };
}

/** Drags one end of a track. A track can never run past its own media, nor the finished video past 30 seconds. */
export function trimTrack(project: StudioProject, id: string, edge: 'start' | 'end', toSec: number): StudioProject {
  const track = project.tracks.find((t) => t.id === id);
  if (!track) return project;
  const shortest = Math.min(MIN_TRACK_SEC, track.sourceSec);

  const mains = mainTracks(project);
  if (track.kind === 'main' && mains.length > 1) {
    const idx = mains.findIndex((m) => m.id === id);
    const curDur = track.end - track.start;
    const otherDur = Math.max(0, finishedSec(project) - curDur);
    const maxDurForCap = Math.max(shortest, toTenths(MAX_FINISHED_SEC - otherDur));

    let nextTrack: StudioTrack;
    if (edge === 'start') {
      if (idx === 0) {
        const earliest = Number.isFinite(track.sourceSec) ? Math.max(0, track.start - track.offset) : 0;
        const minStart = Math.max(earliest, toTenths(track.end - maxDurForCap));
        const start = clamp(toTenths(toSec), minStart, track.end - shortest);
        const offset = Number.isFinite(track.sourceSec) ? Math.max(0, toTenths(track.offset + (start - track.start))) : 0;
        if (start === track.start && offset === track.offset) return project;
        nextTrack = { ...track, start, offset };
      } else {
        const delta = toTenths(toSec - track.start);
        if (Number.isFinite(track.sourceSec)) {
          const maxOffset = toTenths(track.offset + curDur - shortest);
          const minOffset = Math.max(0, toTenths(track.offset + curDur - maxDurForCap));
          const offset = clamp(toTenths(track.offset + delta), minOffset, maxOffset);
          const dur = toTenths(curDur - (offset - track.offset));
          const end = toTenths(track.start + dur);
          if (offset === track.offset && end === track.end) return project;
          nextTrack = { ...track, end, offset };
        } else {
          const dur = clamp(toTenths(curDur - delta), shortest, maxDurForCap);
          const end = toTenths(track.start + dur);
          if (end === track.end) return project;
          nextTrack = { ...track, end, offset: 0 };
        }
      }
    } else {
      const maxBySource = Number.isFinite(track.sourceSec) ? toTenths(track.sourceSec - track.offset) : MAX_FINISHED_SEC;
      const maxDur = Math.max(shortest, Math.min(maxBySource, maxDurForCap));
      const dur = clamp(toTenths(toSec - track.start), shortest, maxDur);
      const end = toTenths(track.start + dur);
      if (end === track.end) return project;
      nextTrack = { ...track, end };
    }

    const replaced = project.tracks.map((t) => (t.id === id ? nextTrack : t));
    return { ...project, tracks: packMainClips(replaced) };
  }

  let { start, end } = track;
  if (edge === 'start') {
    const earliest = Number.isFinite(track.sourceSec) ? Math.max(0, track.start - track.offset) : 0;
    start = clamp(toTenths(toSec), earliest, end - shortest);
    if (track.kind === 'main') end = Math.min(end, start + MAX_FINISHED_SEC);
  } else {
    const latest = Math.min(laneSec(project), track.start + (track.sourceSec - track.offset));
    end = clamp(toTenths(toSec), start + shortest, latest);
    if (track.kind === 'main') start = Math.max(start, end - MAX_FINISHED_SEC);
  }
  const offset = Number.isFinite(track.sourceSec) ? Math.max(0, track.offset + (start - track.start)) : 0;
  if (start === track.start && end === track.end && offset === track.offset) return project;
  return replace(project, { ...track, start, end, offset });
}

/**
 * Picks another part of the clip. What was placed on the video comes along, so it stays at the same
 * moment of the finished video. The clip's own sound stays in step with the picture; only where it was
 * cut moves.
 */
function moveMain(project: StudioProject, main: StudioTrack, start: number): StudioProject {
  const by = start - main.start;
  const tracks = project.tracks.map((track) => {
    if (track.id === main.id) return { ...track, start, end: track.end + by, offset: start };
    const inStep = track.kind === 'sound' && track.sourceId === main.sourceId && Math.abs(track.offset - track.start) < 0.001;
    if (!inStep) return { ...track, start: track.start + by, end: track.end + by };
    const from = track.start === 0 ? 0 : Math.max(0, track.start + by);
    const to = track.end >= track.sourceSec ? track.end : Math.min(track.sourceSec, track.end + by);
    return { ...track, start: from, end: to, offset: from };
  });
  return { ...project, tracks };
}

/** Slides a track along the timeline. For a single main clip this picks a different part of it. */
export function moveTrack(project: StudioProject, id: string, toStart: number): StudioProject {
  const track = project.tracks.find((t) => t.id === id);
  if (!track) return project;
  const length = track.end - track.start;
  if (track.kind === 'main' && mainTracks(project).length > 1) {
    // Keep sequential clips seamlessly stitched together without creating black gaps.
    return project;
  }
  const start = clamp(toTenths(toStart), 0, laneSec(project) - length);
  if (start === track.start) return project;
  if (track.kind === 'main' && Number.isFinite(track.sourceSec)) return moveMain(project, track, start);
  return replace(project, { ...track, start, end: start + length });
}

/** Plays another part of a clip on top, without moving it. */
export function slipTrack(project: StudioProject, id: string, toOffset: number): StudioProject {
  const track = project.tracks.find((t) => t.id === id);
  if (!track || !Number.isFinite(track.sourceSec)) return project;
  const offset = clamp(toTenths(toOffset), 0, track.sourceSec - (track.end - track.start));
  if (offset === track.offset) return project;
  return replace(project, { ...track, offset });
}

/** Whether a non-main track can be split into two valid pieces at `atSec`. */
export function canSplitTrack(project: StudioProject, id: string, atSec: number): boolean {
  const track = project.tracks.find((t) => t.id === id);
  if (!track || track.kind === 'main') return false;
  if (track.kind === 'overlay' && project.tracks.filter((t) => t.kind === 'overlay').length >= MAX_OVERLAYS) return false;
  const cut = toTenths(atSec);
  return cut - track.start >= MIN_TRACK_SEC - 0.001 && track.end - cut >= MIN_TRACK_SEC - 0.001;
}

/** Splits a non-main track into two consecutive pieces at `atSec`, keeping media offset continuous. */
export function splitTrack(project: StudioProject, id: string, atSec: number): StudioProject {
  if (!canSplitTrack(project, id, atSec)) return project;
  const index = project.tracks.findIndex((t) => t.id === id);
  const track = project.tracks[index];
  const cut = toTenths(atSec);
  const first: StudioTrack = { ...track, end: cut };
  const second: StudioTrack = {
    ...track,
    id: newId(track.kind),
    start: cut,
    offset: Number.isFinite(track.sourceSec) ? track.offset + (cut - track.start) : 0,
  };
  const tracks = [...project.tracks];
  tracks.splice(index, 1, first, second);
  return { ...project, tracks };
}

/** Interesting timeline edges for subtle magnetic snapping while trimming or moving a track. */
export function snapPoints(project: StudioProject, excludeId: string, playhead: number): number[] {
  const range = mainRange(project);
  const raw = new Set<number>([toTenths(range.start), toTenths(range.end), toTenths(playhead)]);
  for (const track of project.tracks) {
    if (track.id === excludeId || track.hidden) continue;
    raw.add(toTenths(track.start));
    raw.add(toTenths(track.end));
  }
  return Array.from(raw).sort((a, b) => a - b);
}

/** Snaps `sec` to the nearest target within `thresholdSec` when close enough. */
export function snapSec(sec: number, points: number[], thresholdSec: number): { sec: number; snapped: boolean } {
  let best = sec;
  let bestDist = thresholdSec;
  let snapped = false;
  for (const pt of points) {
    const dist = Math.abs(sec - pt);
    if (dist < bestDist) {
      bestDist = dist;
      best = pt;
      snapped = true;
    }
  }
  return { sec: best, snapped };
}

/** A track whose file is damaged: everything before this second of the file can be shown or heard. */
export interface BrokenPart {
  trackId: string;
  goodSec: number;
}

/** The last tenth before the damage, where a track can be cut; null when nothing worth keeping comes before it. */
export function cutSecOf({ goodSec }: BrokenPart): number | null {
  const sec = Math.floor(goodSec * 10 + 0.001) / 10;
  return sec >= MIN_TRACK_SEC ? sec : null;
}

/** Whether the finished video needs more of the track's file than there is. */
export function reachesBreak(project: StudioProject, track: StudioTrack, goodSec: number): boolean {
  const range = mainRange(project);
  const from = Math.max(track.start, range.start);
  const to = Math.min(track.end, range.end);
  return !track.hidden && to > from && mediaTimeAt(track, to) > goodSec + 0.05;
}

/**
 * Treats a damaged file as if it ended before the damage, in every track that uses it. A track that began
 * after that plays its last good part instead. The clip itself gets shorter with it, and whatever lay on
 * the part that is gone moves onto what is left.
 */
export function cutAtBreak(project: StudioProject, broken: BrokenPart): StudioProject {
  const track = project.tracks.find((t) => t.id === broken.trackId);
  const cutSec = cutSecOf(broken);
  if (!track || cutSec === null) return project;
  const isSound = track.kind === 'sound';
  const cut = (t: StudioTrack): StudioTrack => {
    if (t.sourceId !== track.sourceId || (t.kind === 'sound') !== isSound || t.sourceSec <= cutSec) return t;
    const length = Math.min(t.end - t.start, cutSec);
    if (t.kind === 'main') {
      const start = t.start > cutSec - MIN_TRACK_SEC ? Math.max(0, cutSec - length) : t.start;
      return { ...t, sourceSec: cutSec, start, end: Math.min(t.end, cutSec), offset: start };
    }
    const offset = t.offset > cutSec - MIN_TRACK_SEC ? Math.max(0, cutSec - length) : t.offset;
    return { ...t, sourceSec: cutSec, offset, end: Math.min(t.end, t.start + cutSec - offset) };
  };
  const next = { ...project, tracks: project.tracks.map(cut) };
  const lane = laneSec(next);
  const fit = (t: StudioTrack): StudioTrack => {
    if (t.kind === 'main' || t.end <= lane) return t;
    if (t.kind === 'sound' && t.start < lane) return { ...t, end: lane };
    const length = Math.min(t.end - t.start, lane);
    const start = Math.min(t.start, lane - length);
    return { ...t, start, end: start + length };
  };
  return { ...next, tracks: next.tracks.map(fit) };
}

const ORDER: TrackKind[] = ['main', 'overlay', 'text', 'sound'];

/** Adds a track below the others of its kind, cut to the end of the timeline. */
export function addTrack(project: StudioProject, track: StudioTrack): StudioProject {
  const end = Math.min(track.end, laneSec(project));
  const rank = ORDER.indexOf(track.kind);
  const at = project.tracks.filter((t) => ORDER.indexOf(t.kind) <= rank).length;
  const tracks = [...project.tracks];
  tracks.splice(at, 0, { ...track, end });
  return { ...project, tracks };
}

/** Puts a copy right after the original, or as late as it still fits. The main clip has no copies. */
export function duplicateTrack(project: StudioProject, id: string): StudioProject {
  const index = project.tracks.findIndex((t) => t.id === id);
  const track = project.tracks[index];
  if (!track || track.kind === 'main') return project;
  const length = track.end - track.start;
  const start = clamp(track.end, 0, laneSec(project) - length);
  const tracks = [...project.tracks];
  tracks.splice(index + 1, 0, { ...track, id: newId(track.kind), start, end: start + length });
  return { ...project, tracks };
}

export function removeTrack(project: StudioProject, id: string): StudioProject {
  const target = project.tracks.find((t) => t.id === id);
  if (!target) return project;
  if (target.kind === 'main') {
    const prevMains = mainTracks(project);
    if (prevMains.length <= 1) return project;
    const remaining = project.tracks.filter((t) => t.id !== id && t.linkedMainId !== id);
    const nextMains = remaining.filter((t) => t.kind === 'main').sort((a, b) => a.start - b.start);
    const first = nextMains[0];
    const targetStart =
      nextMains.length === 1
        ? Number.isFinite(first.sourceSec)
          ? first.offset
          : 0
        : first.id !== prevMains[0].id
          ? 0
          : first.start;
    const shift = toTenths(first.start - targetStart);
    const packed = packMainClips(remaining, targetStart);
    const nextProject: StudioProject = { ...project, tracks: packed };
    const lane = laneSec(nextProject);
    return {
      ...nextProject,
      tracks: packed.map((t) => {
        if (t.kind === 'main' || (t.kind === 'sound' && t.linkedMainId)) return t;
        const shiftedStart = shift !== 0 ? toTenths(t.start - shift) : t.start;
        const shiftedEnd = shift !== 0 ? toTenths(t.end - shift) : t.end;
        if (shiftedStart >= 0 && shiftedEnd <= lane && shiftedEnd > shiftedStart) {
          return shift !== 0 ? { ...t, start: shiftedStart, end: shiftedEnd } : t;
        }
        const rawLength = Math.max(0.1, shiftedEnd - shiftedStart);
        const length = Math.min(rawLength, lane);
        const start = clamp(shiftedStart, 0, Math.max(0, lane - length));
        const end = toTenths(Math.min(lane, start + length));
        return { ...t, start, end };
      }),
    };
  }
  return { ...project, tracks: project.tracks.filter((t) => t.id !== id) };
}

/** Puts a removed track back where it stood, unless it is already there. */
export function restoreTrack(project: StudioProject, track: StudioTrack, index: number): StudioProject {
  if (project.tracks.some((t) => t.id === track.id)) return project;
  const tracks = [...project.tracks];
  tracks.splice(Math.min(Math.max(index, 0), tracks.length), 0, track);
  return { ...project, tracks };
}

/** 0:07 */
export function formatClock(sec: number): string {
  const whole = Math.max(0, Math.floor(sec + 0.0001));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}
