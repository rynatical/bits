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

export function mainTrack(project: StudioProject): StudioTrack {
  return project.tracks.find((t) => t.kind === 'main')!;
}

/** How many seconds the timeline lanes span. */
export function laneSec(project: StudioProject): number {
  const { sourceSec } = mainTrack(project);
  return Number.isFinite(sourceSec) ? sourceSec : MAX_FINISHED_SEC;
}

/** The stretch of the timeline the lanes show: all of it, or in a long clip the chosen part and some room around it. */
export function laneView(project: StudioProject): { start: number; end: number } {
  const whole = laneSec(project);
  if (whole <= VIEW_SEC) return { start: 0, end: whole };
  const main = mainTrack(project);
  const start = clamp((main.start + main.end - VIEW_SEC) / 2, 0, whole - VIEW_SEC);
  return { start, end: start + VIEW_SEC };
}

export function finishedSec(project: StudioProject): number {
  const main = mainTrack(project);
  return main.end - main.start;
}

/** What a track is called on its button, with a number when there are several like it. */
export function trackName(project: StudioProject, track: StudioTrack): string {
  const clip = mainTrack(project);
  const nameOf = (t: StudioTrack) => {
    if (t.kind === 'main') return Number.isFinite(t.sourceSec) ? 'Clip' : 'Photo';
    if (t.kind === 'sound') return t.sourceId === clip.sourceId ? 'Sound' : 'Voice';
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
  const main = mainTrack(project);
  return clamp(t, main.start, main.end - 0.001);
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
  const main = mainTrack(project);
  const least = Math.min(LEAST_ROOM_SEC, lengthSec, main.end - main.start);
  const rooms: { start: number; end: number }[] = [];
  let free = main.start;
  for (const layer of [...seenLayers(project), { start: main.end, end: main.end }]) {
    rooms.push({ start: free, end: Math.min(layer.start, main.end) });
    free = Math.max(free, layer.end);
  }
  const isRoom = (room: { start: number; end: number }) => room.end - room.start >= least;
  const room =
    rooms.map(({ start, end }) => ({ start: Math.max(start, at), end })).find(isRoom) ??
    rooms.find(isRoom) ?? { start: main.end - at < least ? main.start : at, end: main.end };
  return { start: room.start, end: Math.min(room.end, room.start + lengthSec) };
}

export function textsAt(project: StudioProject, t: number): StudioTrack[] {
  return project.tracks.filter((track) => track.kind === 'text' && Boolean(track.text?.trim()) && isOn(track, t));
}

/** Every sound still to be heard when playing the finished video from timeline second `from`. */
export function soundCues(project: StudioProject, from: number): SoundCue[] {
  const main = mainTrack(project);
  const cues: SoundCue[] = [];
  for (const track of project.tracks) {
    if (track.kind !== 'sound' || track.hidden || !track.sourceId) continue;
    const start = Math.max(track.start, main.start, from);
    const end = Math.min(track.end, main.end);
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

/** Drags one end of a track. A track can never run past its own media, nor the main clip past 30 seconds. */
export function trimTrack(project: StudioProject, id: string, edge: 'start' | 'end', toSec: number): StudioProject {
  const track = project.tracks.find((t) => t.id === id);
  if (!track) return project;
  const shortest = Math.min(MIN_TRACK_SEC, track.sourceSec);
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

/** Slides a track along the timeline. For the main clip this picks a different part of it. */
export function moveTrack(project: StudioProject, id: string, toStart: number): StudioProject {
  const track = project.tracks.find((t) => t.id === id);
  if (!track) return project;
  const length = track.end - track.start;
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
  const main = mainTrack(project);
  const raw = new Set<number>([toTenths(main.start), toTenths(main.end), toTenths(playhead)]);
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
  const main = mainTrack(project);
  const from = Math.max(track.start, main.start);
  const to = Math.min(track.end, main.end);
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
  return { ...project, tracks: project.tracks.filter((t) => t.id !== id || t.kind === 'main') };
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
