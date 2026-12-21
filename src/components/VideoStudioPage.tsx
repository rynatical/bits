import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ChevronLeft,
  Download,
  Layers,
  Mic,
  Pause,
  Play,
  Plus,
  Redo2,
  Square,
  SunMedium,
  Type,
  Undo2,
} from 'lucide-react';
import { ClipStrip } from '../studio/ClipStrip';
import { FinishedVideo, MakeError, MakeProblem, RefusedFile, StudioEngine } from '../studio/engine';
import { LightPanel } from '../studio/LightPanel';
import { saveVideo, usesShareSheet } from '../studio/saveVideo';
import { StudioPanel } from '../studio/StudioPanel';
import { TextPanel } from '../studio/TextPanel';
import {
  addTrack,
  appendMainClip,
  BrokenPart,
  canSplitTrack,
  cutAtBreak,
  cutSecOf,
  duplicateTrack,
  finishedSec,
  formatClock,
  laneView,
  layersOverlap,
  mainRange,
  mainTrack,
  mainTracks,
  MAX_FINISHED_SEC,
  MAX_OVERLAYS,
  MAX_TEXT,
  MIN_TRACK_SEC,
  moveTrack,
  newId,
  removeTrack,
  restoreTrack,
  roomOnTop,
  slipTrack,
  snapPoints,
  splitTrack,
  StudioProject,
  StudioTrack,
  TEXT_STARTS_AT,
  trackName,
  trimTrack,
  updateTrack,
} from '../studio/timeline';
import { DragMode, TrackRow, TrimBar } from '../studio/TrackRow';
import { startVoiceover, VoiceError, VoiceTake } from '../studio/voiceover';
import { MAX_VIDEO_BYTES } from '../utils/mediaAuth';
import { useBackLayer } from '../utils/backStack';
import { pictureFit } from '../utils/pictureShape';
import { playDetentClick, playSoftTap } from '../utils/sound';
import { isTooLong, TEXT_LIMITS } from '../utils/textLimits';
import { SendState } from '../utils/useSend';
import { useHangs } from '../studio/useHangs';
import { useScreenSize } from '../studio/useScreenSize';
import { useAskBeforeLeaving } from './DiscardDialog';
import { CharactersLeft } from './FormParts';

export interface StudioPublishPayload {
  /** blob: URL of the finished video, with every edit in it. Valid until onPublish settles. */
  videoUrl: string;
  /** Its first frame. */
  posterUrl: string;
  durationSec: number;
  caption: string;
}

export interface VideoStudioPageProps {
  /** The clip or photo to edit. */
  videoUrl: string;
  /** The file behind videoUrl, if it was chosen from the phone: it can be too large to copy. */
  file?: Blob;
  /** Shown while the clip opens. */
  posterUrl?: string;
  initialCaption?: string;
  /** The video answers a bit. */
  isReply?: boolean;
  /** How far sending is, or why it failed. */
  sendStatus?: SendState;
  onBack: () => void;
  /** Resolves to whether the post went out; the studio stays open if it did not. */
  onPublish: (payload: StudioPublishPayload) => Promise<boolean>;
  /** Gives up sending; onPublish then resolves to false. */
  onStopSending?: () => void;
  onShowToast: (msg: string) => void;
}

type Purpose = 'publish' | 'save';

type Panel =
  | { kind: 'making'; done: number }
  | { kind: 'posting' }
  | { kind: 'silent' }
  | { kind: 'broken'; broken: BrokenPart }
  | { kind: 'ready'; video: FinishedVideo }
  | { kind: 'not-posted'; stopped: boolean }
  | { kind: 'problem'; title: string; detail: string; action: string; next: Purpose };

interface VoiceState {
  phase: 'starting' | 'recording' | 'keeping';
  startSec: number;
}

interface RemovedTrack {
  track: StudioTrack;
  index: number;
  name: string;
  before: StudioProject;
  after: StudioProject;
}

type PlayheadSubscribe = (fn: (t: number) => void) => () => void;

const TOOL_TABS = [
  { id: 'tracks', label: 'Tracks', icon: Layers },
  { id: 'light', label: 'Light', icon: SunMedium },
  { id: 'text', label: 'Text', icon: Type },
] as const;

const NEW_LAYER_SEC = 5;
/** Ignores a second tap on a bin right after removing a track, so the item shifting into its spot stays. */
const REMOVE_GUARD_MS = 500;
/** How long Undo stays available after removing a track. */
const UNDO_MS = 5000;
/** Maximum undo/redo history snapshots kept in memory. */
const MAX_HISTORY = 30;
/** Coalesces rapid continuous slider ticks into one undo step. */
const SLIDER_COALESCE_MS = 450;
/** A slim button that still takes a tap 44 px high. */
const TALL_TAP = 'relative after:absolute after:inset-x-0 after:-inset-y-1.5';

const MAKE_PROBLEMS: Record<Exclude<MakeProblem, 'cancelled' | 'broken'>, string> = {
  left: 'bits has to stay open on your screen while it makes the video. Your edit is still here.',
  sound: 'Another app is using the sound. Close it and try again. Your edit is still here.',
  incomplete:
    'A part of the picture or the sound is missing in it, so bits did not use it. Your edit is still here. Close other apps and try again.',
  failed: 'Something went wrong on this phone. Your edit is still here, so you can try again.',
};

const VOICE_PROBLEMS: Record<VoiceError['problem'], string> = {
  refused: 'Allow the microphone for bits in your browser settings, then try again.',
  missing: 'bits found no microphone on this device.',
  silent: 'The microphone gave no sound, so nothing was kept. Check that it is switched on and that no other app is using it.',
  failed: 'Your voice could not be recorded. Try again.',
};

/** Re-renders at most once per second as the displayed clock second changes. */
const PreviewClock: React.FC<{
  mainStart: number;
  durationSec: number;
  initialPlayhead: number;
  subscribe: PlayheadSubscribe;
}> = React.memo(({ mainStart, durationSec, initialPlayhead, subscribe }) => {
  const [clock, setClock] = useState(() => formatClock(initialPlayhead - mainStart));
  useEffect(() => {
    setClock(formatClock(initialPlayhead - mainStart));
  }, [mainStart, initialPlayhead]);
  useEffect(
    () =>
      subscribe((t) => {
        const next = formatClock(t - mainStart);
        setClock((prev) => (prev === next ? prev : next));
      }),
    [subscribe, mainStart]
  );
  return (
    <span className="tabular-nums">
      {clock} / {formatClock(Math.round(durationSec))}
    </span>
  );
});

/** Scrubber row aligned directly over the timeline lanes; updates DOM directly during playback (zero re-renders). */
const ScrubRow: React.FC<{
  mainStart: number;
  mainEnd: number;
  durationSec: number;
  initialPlayhead: number;
  disabled: boolean;
  subscribe: PlayheadSubscribe;
  onSeek: (sec: number) => void;
}> = React.memo(({ mainStart, mainEnd, durationSec, initialPlayhead, disabled, subscribe, onSeek }) => {
  const inputRef = useRef<HTMLInputElement>(null);
  const elapsedRef = useRef<HTMLSpanElement>(null);

  const paint = useCallback(
    (t: number) => {
      const clamped = Math.min(Math.max(t, mainStart), mainEnd);
      if (inputRef.current) inputRef.current.value = String(clamped);
      if (elapsedRef.current) elapsedRef.current.textContent = `${Math.max(0, clamped - mainStart).toFixed(1)}s`;
    },
    [mainStart, mainEnd]
  );

  useEffect(() => {
    paint(initialPlayhead);
  }, [paint, initialPlayhead]);

  useEffect(() => subscribe(paint), [subscribe, paint]);

  const initialClamped = Math.min(Math.max(initialPlayhead, mainStart), mainEnd);

  return (
    <div className="flex items-center gap-1.5 shrink-0">
      <span
        ref={elapsedRef}
        className="w-[54px] text-center text-[10.5px] font-mono text-white/65 tabular-nums shrink-0"
      >
        {Math.max(0, initialClamped - mainStart).toFixed(1)}s
      </span>
      <div className="flex-1 flex items-center px-5 min-w-0">
        <input
          ref={inputRef}
          type="range"
          min={mainStart}
          max={mainEnd}
          step={0.05}
          defaultValue={initialClamped}
          disabled={disabled}
          aria-label="Position in the video"
          onChange={(e) => onSeek(Number(e.target.value))}
          className="relative z-10 flex-1 accent-[var(--warm-accent-dark)] h-11 -my-2.5 cursor-pointer"
        />
      </div>
      <span
        data-testid="studio-total-duration"
        className="w-9 text-center text-[10.5px] font-mono text-white/55 tabular-nums shrink-0"
      >
        {durationSec.toFixed(1)}s
      </span>
    </div>
  );
});

/** Live growing voiceover lane aligned with the other tracks and scrolled into view automatically. */
const LiveVoiceRow: React.FC<{
  startSec: number;
  initialPlayhead: number;
  view: { start: number; end: number };
  kept: { start: number; end: number };
  subscribe: PlayheadSubscribe;
}> = React.memo(({ startSec, initialPlayhead, view, kept, subscribe }) => {
  const rowRef = useRef<HTMLDivElement>(null);
  const [end, setEnd] = useState(() => Math.max(initialPlayhead, startSec));

  useEffect(() => {
    rowRef.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
  }, []);

  useEffect(
    () =>
      subscribe((t) => {
        const next = Math.max(t, startSec);
        setEnd((prev) => (Math.abs(prev - next) < 0.04 ? prev : next));
      }),
    [subscribe, startSec]
  );

  return (
    <div ref={rowRef} className="flex items-center gap-1.5">
      <span className="h-10 w-[54px] rounded-[10px] text-[10.5px] font-bold flex items-center justify-center gap-1 border border-[#ff5733]/60 bg-[#ff5733]/20 text-[#ff8266] shrink-0">
        <span className="w-1.5 h-1.5 rounded-full bg-[#ff5733] animate-pulse" />
        Voice
      </span>
      <TrimBar
        track={{
          id: 'recording',
          kind: 'sound',
          label: 'Recording…',
          start: startSec,
          end,
          hidden: false,
          sourceSec: Infinity,
          offset: 0,
        }}
        label="Recording…"
        view={view}
        kept={kept}
        locked
        live
        onDrag={() => {}}
      />
      <span className="w-9 shrink-0" aria-hidden="true" />
    </div>
  );
});

/** Elapsed seconds readout inside the Stop Voiceover button so only this span updates while recording. */
const VoiceStopSeconds: React.FC<{
  startSec: number;
  initialPlayhead: number;
  subscribe: PlayheadSubscribe;
}> = React.memo(({ startSec, initialPlayhead, subscribe }) => {
  const [shown, setShown] = useState(() => Math.max(0, initialPlayhead - startSec).toFixed(1));
  useEffect(
    () =>
      subscribe((t) => {
        const next = Math.max(0, t - startSec).toFixed(1);
        setShown((prev) => (prev === next ? prev : next));
      }),
    [subscribe, startSec]
  );
  return <>{shown}</>;
});

/**
 * Full-page Video Studio. The preview is the finished video: the same engine plays it, publishes it
 * and saves it. Everything happens on the phone; nothing is uploaded before Publish.
 */
export const VideoStudioPage: React.FC<VideoStudioPageProps> = ({
  videoUrl,
  file,
  posterUrl,
  initialCaption = '',
  isReply = false,
  sendStatus,
  onBack,
  onPublish,
  onStopSending,
  onShowToast,
}) => {
  const [project, setProject] = useState<StudioProject | null>(null);
  const [cannotOpen, setCannotOpen] = useState<string | null>(null);
  /** The stretch of the lanes while a bar is dragged. */
  const [heldView, setHeldView] = useState<ReturnType<typeof laneView> | null>(null);
  const [toolTab, setToolTab] = useState<(typeof TOOL_TABS)[number]['id']>('tracks');
  const [playing, setPlaying] = useState(false);
  const [caption, setCaption] = useState(initialCaption);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [expandedCanSplit, setExpandedCanSplit] = useState(false);
  const [textId, setTextId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [voice, setVoice] = useState<VoiceState | null>(null);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [removed, setRemoved] = useState<RemovedTrack | null>(null);
  const [historyState, setHistoryState] = useState({ canUndo: false, canRedo: false });
  const [dragHint, setDragHint] = useState<{ text: string; snapped: boolean } | null>(null);
  const [tapPulse, setTapPulse] = useState<'play' | 'pause' | null>(null);
  const [textCenterGuide, setTextCenterGuide] = useState(false);

  const pageRef = useRef<HTMLDivElement>(null);
  const screen = useScreenSize(pageRef);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const mainClipInputRef = useRef<HTMLInputElement>(null);
  const tracksContainerRef = useRef<HTMLDivElement>(null);
  const textTimingRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<StudioEngine | null>(null);
  const projectRef = useRef<StudioProject | null>(null);
  const untouchedRef = useRef<StudioProject | null>(null);
  const playheadRef = useRef(0);
  const playheadSubsRef = useRef(new Set<(t: number) => void>());
  const heldViewRef = useRef<ReturnType<typeof laneView> | null>(null);
  const playingRef = useRef(false);
  const expandedIdRef = useRef<string | null>(null);
  const removedRef = useRef<RemovedTrack | null>(null);
  const historyRef = useRef<{ past: StudioProject[]; future: StudioProject[] }>({ past: [], future: [] });
  const historyMetaRef = useRef<{ group: string | null; at: number }>({ group: null, at: 0 });
  const undoTimerRef = useRef(0);
  const tapPulseTimerRef = useRef(0);
  const removeLockedRef = useRef(false);
  const removeLockTimerRef = useRef(0);
  const dragBaseRef = useRef<StudioProject | null>(null);
  const previewDragRef = useRef<{
    x: number;
    y: number;
    startY: number;
    height: number;
    draggingText: boolean;
    trackId: string | null;
    snappedCenter: boolean;
  } | null>(null);
  const takeRef = useRef<VoiceTake | null>(null);
  const finishTakeRef = useRef<() => void>(() => {});
  const makingRef = useRef<AbortController | null>(null);
  const handingOverRef = useRef(false);
  /** The person did not want to wait for sending any longer. */
  const stoppedRef = useRef(false);
  /** Kept with its address until it is posted or the edit changes, so sending again never posts twice. */
  const finishedRef = useRef<{ project: StudioProject; video: FinishedVideo; url: string } | null>(null);

  const subscribePlayhead = useCallback<PlayheadSubscribe>((fn) => {
    playheadSubsRef.current.add(fn);
    return () => {
      playheadSubsRef.current.delete(fn);
    };
  }, []);

  const syncPlayheadCss = useCallback((t: number) => {
    const p = projectRef.current;
    if (!p) return;
    const view = heldViewRef.current ?? laneView(p);
    const span = Math.max(0.0001, view.end - view.start);
    const pct = Math.min(100, Math.max(0, ((t - view.start) / span) * 100));
    const val = `${pct}%`;
    tracksContainerRef.current?.style.setProperty('--studio-playhead', val);
    textTimingRef.current?.style.setProperty('--studio-playhead', val);
  }, []);

  const syncExpandedCanSplit = useCallback((p: StudioProject | null, expId: string | null, t: number) => {
    const next = Boolean(p && expId && canSplitTrack(p, expId, t));
    setExpandedCanSplit((prev) => (prev === next ? prev : next));
  }, []);

  const syncHistoryState = useCallback(() => {
    const canUndo = historyRef.current.past.length > 0;
    const canRedo = historyRef.current.future.length > 0;
    setHistoryState((prev) => (prev.canUndo === canUndo && prev.canRedo === canRedo ? prev : { canUndo, canRedo }));
  }, []);

  const pushHistory = useCallback(
    (snapshot: StudioProject, group?: string) => {
      const now = performance.now();
      const meta = historyMetaRef.current;
      if (group && meta.group === group && now - meta.at < SLIDER_COALESCE_MS && historyRef.current.past.length > 0) {
        meta.at = now;
        return;
      }
      historyRef.current.past.push(snapshot);
      if (historyRef.current.past.length > MAX_HISTORY) historyRef.current.past.shift();
      historyRef.current.future = [];
      historyMetaRef.current = { group: group ?? null, at: now };
      syncHistoryState();
    },
    [syncHistoryState]
  );

  const clearRemoved = useCallback(() => {
    window.clearTimeout(undoTimerRef.current);
    undoTimerRef.current = 0;
    removedRef.current = null;
    setRemoved(null);
  }, []);

  const unlockRemove = useCallback(() => {
    window.clearTimeout(removeLockTimerRef.current);
    removeLockTimerRef.current = 0;
    removeLockedRef.current = false;
  }, []);

  const setExpanded = useCallback(
    (id: string | null) => {
      if (id !== null) unlockRemove();
      expandedIdRef.current = id;
      setExpandedId(id);
      syncExpandedCanSplit(projectRef.current, id, playheadRef.current);
    },
    [unlockRemove, syncExpandedCanSplit]
  );

  const apply = useCallback(
    (next: StudioProject, opts?: { keepRemoved?: boolean; recordHistory?: boolean; group?: string }) => {
      const prev = projectRef.current;
      if (prev && next === prev) return;
      if (!opts?.keepRemoved) {
        if (removedRef.current) clearRemoved();
        if (removeLockedRef.current) unlockRemove();
      }
      if (opts?.recordHistory !== false && prev) {
        pushHistory(prev, opts?.group);
      }
      projectRef.current = next;
      engineRef.current?.setProject(next);
      setProject(next);
      syncExpandedCanSplit(next, expandedIdRef.current, playheadRef.current);
    },
    [clearRemoved, unlockRemove, pushHistory, syncExpandedCanSplit]
  );

  const edit = useCallback(
    (change: (p: StudioProject) => StudioProject, group?: string) => {
      if (projectRef.current) apply(change(projectRef.current), group ? { group } : undefined);
    },
    [apply]
  );

  const undoEdit = useCallback(() => {
    const prev = historyRef.current.past.pop();
    const current = projectRef.current;
    if (!prev || !current) return;
    playSoftTap();
    clearRemoved();
    unlockRemove();
    historyRef.current.future.push(current);
    if (historyRef.current.future.length > MAX_HISTORY) historyRef.current.future.shift();
    historyMetaRef.current = { group: null, at: 0 };
    syncHistoryState();
    if (expandedIdRef.current && !prev.tracks.some((t) => t.id === expandedIdRef.current)) {
      expandedIdRef.current = null;
      setExpandedId(null);
    }
    apply(prev, { recordHistory: false });
  }, [apply, clearRemoved, unlockRemove, syncHistoryState]);

  const redoEdit = useCallback(() => {
    const next = historyRef.current.future.pop();
    const current = projectRef.current;
    if (!next || !current) return;
    playSoftTap();
    clearRemoved();
    unlockRemove();
    historyRef.current.past.push(current);
    if (historyRef.current.past.length > MAX_HISTORY) historyRef.current.past.shift();
    historyMetaRef.current = { group: null, at: 0 };
    syncHistoryState();
    apply(next, { recordHistory: false });
  }, [apply, clearRemoved, unlockRemove, syncHistoryState]);

  const dropFinished = () => {
    if (finishedRef.current) URL.revokeObjectURL(finishedRef.current.url);
    finishedRef.current = null;
  };

  useEffect(() => {
    heldViewRef.current = heldView;
    syncPlayheadCss(playheadRef.current);
  }, [project, heldView, toolTab, syncPlayheadCss]);

  useEffect(() => {
    const engine = new StudioEngine(canvasRef.current!, stageRef.current!, {
      onTime: (t) => {
        playheadRef.current = t;
        syncPlayheadCss(t);
        if (expandedIdRef.current && projectRef.current) {
          syncExpandedCanSplit(projectRef.current, expandedIdRef.current, t);
        }
        playheadSubsRef.current.forEach((fn) => fn(t));
      },
      onPlaying: (isPlaying) => {
        playingRef.current = isPlaying;
        setPlaying(isPlaying);
        // A take ends with the clip, or when a call or another app interrupts it.
        if (!isPlaying) finishTakeRef.current();
      },
      onBroken: (broken) => {
        clearRemoved();
        setPanel({ kind: 'broken', broken });
      },
    });
    engineRef.current = engine;
    let open = true;
    (async () => {
      try {
        const opened = await engine.open(file ?? (await (await fetch(videoUrl)).blob()), isReply);
        if (!open) return;
        projectRef.current = opened;
        untouchedRef.current = opened;
        playheadRef.current = mainTrack(opened).start;
        historyRef.current = { past: [], future: [] };
        historyMetaRef.current = { group: null, at: 0 };
        syncHistoryState();
        setProject(opened);
        if (engine.soundLost) setPanel({ kind: 'silent' });
        if (engine.broken) setPanel({ kind: 'broken', broken: engine.broken });
      } catch (err) {
        if (!open) return;
        setCannotOpen(
          err instanceof RefusedFile ? err.message : "This phone can't open that clip. Go back and choose another one."
        );
      }
    })();
    return () => {
      open = false;
      window.clearTimeout(undoTimerRef.current);
      window.clearTimeout(removeLockTimerRef.current);
      window.clearTimeout(tapPulseTimerRef.current);
      takeRef.current?.discard();
      takeRef.current = null;
      makingRef.current?.abort();
      dropFinished();
      engine.dispose();
      engineRef.current = null;
    };
  }, [videoUrl, file, isReply, clearRemoved, syncHistoryState, syncPlayheadCss, syncExpandedCanSplit]);

  // --- voiceover ---------------------------------------------------------------------------------

  const startVoice = async () => {
    const engine = engineRef.current;
    if (!engine || !projectRef.current || voice) return;
    playSoftTap();
    clearRemoved();
    engine.pause();
    setExpanded(null);
    setVoice({ phase: 'starting', startSec: playheadRef.current });
    const gone = () => engineRef.current !== engine;
    try {
      const take = await startVoiceover(engine, gone);
      if (!take) return;
      takeRef.current = take;
      setVoice({ phase: 'recording', startSec: take.startSec });
      void take.lost.then(() => {
        if (takeRef.current === take) void finishVoice(true);
      });
    } catch (err) {
      if (gone()) return;
      setVoice(null);
      onShowToast(VOICE_PROBLEMS[err instanceof VoiceError ? err.problem : 'failed']);
    }
  };

  const finishVoice = async (isLost = false) => {
    const take = takeRef.current;
    const engine = engineRef.current;
    if (!take || !engine) return;
    takeRef.current = null;
    engine.pause();
    setVoice({ phase: 'keeping', startSec: take.startSec });
    try {
      const { sourceId, sourceSec, skipSec } = await take.finish();
      if (engineRef.current !== engine || !projectRef.current) return;
      const range = mainRange(projectRef.current);
      const start = Math.min(take.startSec, range.end);
      const end = Math.min(range.end, start + Math.max(0, sourceSec - skipSec));
      if (end - start < 0.05) {
        onShowToast(VOICE_PROBLEMS.silent);
      } else {
        edit((p) =>
          addTrack(p, {
            id: newId('sound'),
            kind: 'sound',
            label: 'Voiceover',
            sourceId,
            sourceSec,
            offset: skipSec,
            start,
            end: Math.min(mainRange(p).end, start + Math.max(0, sourceSec - skipSec)),
            hidden: false,
            volume: 1,
          })
        );
        engine.seek(start);
        if (isLost) {
          onShowToast(`The microphone stopped. The first ${(sourceSec - skipSec).toFixed(1)} seconds of your voice are kept.`);
        }
      }
    } catch (err) {
      if (engineRef.current !== engine) return;
      onShowToast(VOICE_PROBLEMS[err instanceof VoiceError ? err.problem : 'failed']);
    }
    setVoice(null);
  };
  finishTakeRef.current = () => void finishVoice();

  // --- tracks ------------------------------------------------------------------------------------

  const addPicture = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const input = e.target;
    const picked = input.files?.[0];
    const engine = engineRef.current;
    if (!picked || !engine) return;
    engine.pause();
    setAdding(true);
    try {
      const { sourceId, sourceSec } = await engine.addPicture(picked);
      const isPhoto = !Number.isFinite(sourceSec);
      edit((p) => {
        const place = roomOnTop(p, playheadRef.current, Math.min(sourceSec, NEW_LAYER_SEC));
        return addTrack(p, {
          id: newId('overlay'),
          kind: 'overlay',
          label: isPhoto ? 'Photo' : 'Clip',
          sourceId,
          sourceSec,
          offset: 0,
          ...place,
          hidden: false,
        });
      });
      if (!isPhoto) onShowToast('Added on top. It plays without its own sound.');
    } catch (err) {
      if (engineRef.current === engine) {
        onShowToast(err instanceof RefusedFile ? err.message : "This phone can't open that file.");
      }
    } finally {
      setAdding(false);
      input.value = '';
    }
  };

  const addEndClip = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const input = e.target;
    const picked = input.files?.[0];
    const engine = engineRef.current;
    const current = projectRef.current;
    if (!picked || !engine || !current) return;
    if (MAX_FINISHED_SEC - finishedSec(current) < MIN_TRACK_SEC) {
      onShowToast(`Videos can be up to ${MAX_FINISHED_SEC} seconds. Trim a clip to make room.`);
      input.value = '';
      return;
    }
    engine.pause();
    setAdding(true);
    try {
      const { sourceId, durationSec, soundSec, soundLost } = await engine.addMainClip(picked);
      if (engineRef.current !== engine) return;
      let added: StudioTrack | null = null;
      let trimmedToFit = false;
      edit((p) => {
        const remaining = MAX_FINISHED_SEC - finishedSec(p);
        const res = appendMainClip(p, { sourceId, durationSec, soundSec });
        added = res.track;
        if (res.track && Number.isFinite(durationSec) && durationSec > remaining + 0.05) {
          trimmedToFit = true;
        }
        return res.project;
      });
      if (!added) {
        onShowToast(`Videos can be up to ${MAX_FINISHED_SEC} seconds. Trim a clip to make room.`);
      } else {
        engine.seek((added as StudioTrack).start);
        if (soundLost) {
          onShowToast('Added to the end without its sound.');
        } else if (trimmedToFit) {
          onShowToast(`Added to the end, trimmed to fit ${MAX_FINISHED_SEC} seconds.`);
        } else {
          onShowToast('Added to the end.');
        }
      }
    } catch (err) {
      if (engineRef.current === engine) {
        onShowToast(err instanceof RefusedFile ? err.message : "This phone can't open that file.");
      }
    } finally {
      setAdding(false);
      input.value = '';
    }
  };

  const addText = () => {
    const id = newId('text');
    edit((p) => {
      const { start, end } = mainRange(p);
      const always = { hidden: false, sourceSec: Infinity, offset: 0 };
      return addTrack(p, { ...always, id, kind: 'text', label: 'Text', start, end, text: '', textY: TEXT_STARTS_AT });
    });
    setTextId(id);
  };

  /** Removes one track and offers Undo for a few seconds; ignores a rapid second tap on a bin. */
  const remove = (trackId: string, onlyIfExpanded = false) => {
    if (removeLockedRef.current) return;
    if (onlyIfExpanded && expandedIdRef.current !== trackId) return;
    const current = projectRef.current;
    if (!current) return;
    const index = current.tracks.findIndex((t) => t.id === trackId);
    const track = current.tracks[index];
    if (!track || (track.kind === 'main' && mainTracks(current).length <= 1)) return;
    removeLockedRef.current = true;
    window.clearTimeout(removeLockTimerRef.current);
    removeLockTimerRef.current = window.setTimeout(() => {
      removeLockedRef.current = false;
    }, REMOVE_GUARD_MS);
    playSoftTap();
    setExpanded(null);
    const after = removeTrack(current, track.id);
    const nextRemoved: RemovedTrack = { track, index, name: trackName(current, track), before: current, after };
    setPanel((prev) => (prev?.kind === 'broken' && prev.broken.trackId === track.id ? null : prev));
    apply(after, { keepRemoved: true });
    removedRef.current = nextRemoved;
    setRemoved(nextRemoved);
    window.clearTimeout(undoTimerRef.current);
    undoTimerRef.current = window.setTimeout(clearRemoved, UNDO_MS);
  };

  const undoRemoved = () => {
    const item = removedRef.current;
    const current = projectRef.current;
    if (!item || !current) return;
    playSoftTap();
    clearRemoved();
    unlockRemove();
    const isExact = current === item.after;
    if (isExact && historyRef.current.past[historyRef.current.past.length - 1] === item.before) {
      historyRef.current.past.pop();
      historyMetaRef.current = { group: null, at: 0 };
      syncHistoryState();
      apply(item.before, { recordHistory: false });
    } else {
      apply(restoreTrack(current, item.track, item.index));
    }
    if (item.track.kind === 'text') {
      setTextId(item.track.id);
      showText(item.track);
    }
  };

  /** Moves the preview to the text being changed, if it is not on screen there. */
  const showText = (track: StudioTrack) => {
    if (playheadRef.current < track.start || playheadRef.current >= track.end) {
      engineRef.current?.seek(track.start);
    }
  };

  /** Every step of a drag changes the edit as it was when the drag began. */
  const dragFrom = (isFirst: boolean): StudioProject => {
    if (isFirst || !dragBaseRef.current) {
      engineRef.current?.pause();
      dragBaseRef.current = projectRef.current;
    }
    return dragBaseRef.current!;
  };

  const commitDragHistory = () => {
    const base = dragBaseRef.current;
    dragBaseRef.current = null;
    if (base && projectRef.current && base !== projectRef.current) {
      pushHistory(base);
    }
  };

  const cancelDrag = () => {
    const base = dragBaseRef.current;
    dragBaseRef.current = null;
    setHeldView(null);
    setDragHint(null);
    if (base && projectRef.current && base !== projectRef.current) {
      apply(base, { recordHistory: false });
    }
  };

  const dragTrack = (id: string) => (mode: DragMode, toSec: number, isFirst: boolean, snapped = false) => {
    const engine = engineRef.current;
    if (!engine || !projectRef.current) return;
    const base = dragFrom(isFirst);
    const next = mode === 'move' ? moveTrack(base, id, toSec) : trimTrack(base, id, mode, toSec);
    apply(next, { recordHistory: false });
    const track = next.tracks.find((t) => t.id === id)!;
    const dur = Math.max(0, track.end - track.start);
    const hintText =
      mode === 'move'
        ? `${track.start.toFixed(1)}s to ${track.end.toFixed(1)}s`
        : mode === 'start'
          ? `Start ${track.start.toFixed(1)}s (${dur.toFixed(1)}s)`
          : `End ${track.end.toFixed(1)}s (${dur.toFixed(1)}s)`;
    setDragHint({ text: hintText, snapped });
    engine.seek(mode === 'end' ? track.end - 0.001 : track.start);
  };

  const slipLayer = (id: string) => (toSec: number, isFirst: boolean) => {
    if (!projectRef.current) return;
    const next = slipTrack(dragFrom(isFirst), id, toSec);
    apply(next, { recordHistory: false });
    engineRef.current?.seek(next.tracks.find((t) => t.id === id)!.start);
  };

  const barFor = (p: StudioProject, track: StudioTrack) => ({
    track,
    label: track.kind === 'text' && track.text?.trim() ? `"${track.text.trim()}"` : track.label,
    view: heldView ?? laneView(p),
    held: heldView !== null,
    kept: mainRange(p),
    peaks: track.kind === 'sound' && track.sourceId ? engineRef.current?.getWaveformPeaks?.(track.sourceId) ?? null : null,
    getSnapTargets: () =>
      projectRef.current ? snapPoints(projectRef.current, track.id, playheadRef.current) : [],
    onDrag: (mode: DragMode, toSec: number, isFirst: boolean, snapped?: boolean) => {
      if (isFirst) setHeldView(laneView(p));
      dragTrack(track.id)(mode, toSec, isFirst, snapped);
    },
    onDragEnd: () => {
      setHeldView(null);
      setDragHint(null);
      commitDragHistory();
    },
    onDragCancel: cancelDrag,
  });

  // --- preview tap & direct vertical text drag ---------------------------------------------------

  const togglePlayback = () => {
    if (!projectRef.current || voice !== null || adding || panel !== null) return;
    playSoftTap();
    const nextPulse: 'play' | 'pause' = playingRef.current ? 'pause' : 'play';
    if (playingRef.current) engineRef.current?.pause();
    else void engineRef.current?.play();
    setTapPulse(nextPulse);
    window.clearTimeout(tapPulseTimerRef.current);
    tapPulseTimerRef.current = window.setTimeout(() => setTapPulse(null), 500);
  };

  const onPreviewPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!projectRef.current || voice !== null || adding || panel !== null) return;
    const active =
      toolTab === 'text'
        ? projectRef.current.tracks.find((t) => t.kind === 'text' && t.id === textId) ??
          projectRef.current.tracks.find((t) => t.kind === 'text')
        : undefined;
    previewDragRef.current = {
      x: e.clientX,
      y: e.clientY,
      startY: active?.textY ?? TEXT_STARTS_AT,
      height: e.currentTarget.clientHeight || 320,
      draggingText: false,
      trackId: active?.id ?? null,
      snappedCenter: false,
    };
    if (active) {
      try {
        e.currentTarget.setPointerCapture?.(e.pointerId);
      } catch {
        // ignore non-active pointer id
      }
    }
  };

  const onPreviewPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = previewDragRef.current;
    if (!drag || !drag.trackId || !projectRef.current) return;
    const dy = e.clientY - drag.y;
    if (!drag.draggingText && Math.abs(dy) < 8) return;
    if (!drag.draggingText) {
      drag.draggingText = true;
      engineRef.current?.pause();
      dragBaseRef.current = projectRef.current;
    }
    const rawY = Math.round(Math.min(100, Math.max(0, drag.startY + (dy / drag.height) * 100)));
    const snapped = Math.abs(rawY - 50) <= 2;
    const nextY = snapped ? 50 : rawY;
    if (snapped && !drag.snappedCenter) {
      playDetentClick();
    }
    drag.snappedCenter = snapped;
    setTextCenterGuide(snapped);
    const base = dragBaseRef.current ?? projectRef.current;
    const next = updateTrack(base, drag.trackId, { textY: nextY });
    apply(next, { recordHistory: false });
    const updated = next.tracks.find((t) => t.id === drag.trackId);
    if (updated) showText(updated);
  };

  const onPreviewPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = previewDragRef.current;
    previewDragRef.current = null;
    setTextCenterGuide(false);
    if (!drag) return;
    if (drag.draggingText) {
      commitDragHistory();
      return;
    }
    if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 8) {
      togglePlayback();
    }
  };

  const onPreviewPointerCancel = () => {
    const drag = previewDragRef.current;
    previewDragRef.current = null;
    setTextCenterGuide(false);
    if (drag?.draggingText) {
      cancelDrag();
    }
  };

  // --- the finished video ------------------------------------------------------------------------

  /** Publish, Export and Save run one at a time, so a double tap never posts or saves twice. */
  const once = (work: () => Promise<void>) => async () => {
    if (handingOverRef.current) return;
    handingOverRef.current = true;
    try {
      await work();
    } finally {
      handingOverRef.current = false;
    }
  };

  /** Makes the video, or takes the one already made from exactly this edit. */
  const makeVideo = async (purpose: Purpose): Promise<{ video: FinishedVideo; url: string } | null> => {
    const engine = engineRef.current;
    const current = projectRef.current;
    if (!engine || !current || makingRef.current) return null;
    clearRemoved();
    if (finishedRef.current?.project === current) return finishedRef.current;
    const abort = new AbortController();
    makingRef.current = abort;
    setPanel({ kind: 'making', done: 0 });
    try {
      const video = await engine.make({
        signal: abort.signal,
        onProgress: (done) => setPanel((p) => (p?.kind === 'making' ? { kind: 'making', done } : p)),
      });
      dropFinished();
      if (engineRef.current !== engine) return null;
      finishedRef.current = { project: current, video, url: URL.createObjectURL(video.file) };
      return finishedRef.current;
    } catch (err) {
      const problem = err instanceof MakeError ? err.problem : 'failed';
      if (problem === 'broken') setPanel({ kind: 'broken', broken: (err as MakeError).broken! });
      else
        setPanel(
          problem === 'cancelled'
            ? null
            : {
                kind: 'problem',
                title: 'The video was not finished',
                detail: MAKE_PROBLEMS[problem],
                action: 'Try again',
                next: purpose,
              }
        );
      return null;
    } finally {
      makingRef.current = null;
    }
  };

  /** Opens the text that has to be shortened, if there is one. */
  const hasTextTooLong = () => {
    const text = projectRef.current?.tracks.find((t) => t.kind === 'text' && !t.hidden && isTooLong(t.text ?? '', MAX_TEXT));
    if (!text) return false;
    setToolTab('text');
    setTextId(text.id);
    onShowToast(`This text is too long. Keep it to ${MAX_TEXT} characters.`);
    return true;
  };

  const publish = once(async () => {
    playSoftTap();
    if (hasTextTooLong()) return;
    const finished = await makeVideo('publish');
    if (!finished) return;
    const { video, url } = finished;
    if (video.file.size > MAX_VIDEO_BYTES) {
      setPanel({
        kind: 'problem',
        title: 'This video is too long to post',
        detail: 'Trim it a little and try again. You can also save it to your phone as it is.',
        action: 'Save it',
        next: 'save',
      });
      return;
    }
    setPanel({ kind: 'posting' });
    stoppedRef.current = false;
    const posted = await onPublish({
      videoUrl: url,
      posterUrl: video.posterUrl,
      durationSec: video.durationSec,
      caption: caption.trim(),
    }).catch(() => false);
    if (!posted) setPanel({ kind: 'not-posted', stopped: stoppedRef.current });
  });

  const exportVideo = once(async () => {
    playSoftTap();
    if (hasTextTooLong()) return;
    const finished = await makeVideo('save');
    if (finished) setPanel({ kind: 'ready', video: finished.video });
  });

  const saveToPhone = (video: FinishedVideo) =>
    once(async () => {
      const result = await saveVideo(video.file);
      if (result === 'tap-again') onShowToast('It is ready. Tap Save again.');
      if (result === 'tap-again' || result === 'cancelled') return;
      setPanel(null);
      if (result === 'saved') onShowToast('Saved to your phone');
    })();

  const edited =
    project !== null && (project !== untouchedRef.current || caption !== initialCaption || voice !== null);
  const { leave, question } = useAskBeforeLeaving(edited, 'Your clip is kept, but the changes you made here are not.');
  const goBack = () => {
    engineRef.current?.pause();
    leave(onBack);
  };
  // A slip of the thumb must not end a recording.
  useBackLayer(() => voice === null && goBack());

  /** What to say about a damaged file, and what can be done. */
  const aboutBroken = (p: StudioProject, broken: BrokenPart): Pick<React.ComponentProps<typeof StudioPanel>, 'title' | 'detail' | 'buttons'> => {
    const keep = { label: 'Keep editing', onClick: () => setPanel(null) };
    const change = (label: string, next: (from: StudioProject) => StudioProject) => ({
      label,
      primary: true,
      onClick: () => {
        edit(next);
        setPanel(null);
      },
    });
    const kind = p.tracks.find((t) => t.id === broken.trackId)?.kind;
    const cutSec = cutSecOf(broken);
    if (kind === 'sound') {
      return {
        title: 'The sound of your clip breaks off',
        detail: `The file is damaged: after ${broken.goodSec.toFixed(1)} seconds it has no more sound. The picture goes on without it.`,
        buttons: [{ label: 'Go back', onClick: onBack }, change('Go on', (from) => cutAtBreak(from, broken))],
      };
    }
    const isMain = kind === 'main';
    if (cutSec === null) {
      return {
        title: isMain ? "Your clip can't be read" : "The clip on top can't be read",
        detail: 'The file is damaged, or it is no longer on this phone.',
        buttons: isMain
          ? [keep, { label: 'Go back', onClick: onBack, primary: true }]
          : [keep, change('Remove it', (from) => removeTrack(from, broken.trackId))],
      };
    }
    return {
      title: isMain ? 'Your clip breaks off' : 'The clip on top breaks off',
      detail: `The file is damaged after ${cutSec.toFixed(1)} seconds. Cut it there to keep the good part.`,
      buttons: [keep, change('Cut it there', (from) => cutAtBreak(from, broken))],
    };
  };

  // As in the feed: a tall video is as high as this phone's screen, and its sides are cut off.
  const { width = 0, height = 0 } = (project && canvasRef.current) || {};
  const cropRatio = screen && pictureFit({ width, height }) === 'full-height' ? Math.min(width / height, screen.width / screen.height) : null;

  const main = project && mainTrack(project);
  const mains = project ? mainTracks(project) : [];
  const range = project ? mainRange(project) : null;
  const isLong =
    mains.length === 1 && main !== null && Number.isFinite(main.sourceSec) && main.sourceSec > MAX_FINISHED_SEC + 0.1;
  const canAppendMain = project !== null && MAX_FINISHED_SEC - finishedSec(project) >= MIN_TRACK_SEC;
  const sendingHangs = useHangs(panel?.kind === 'posting', sendStatus?.kind === 'sending' ? sendStatus.progress : null);
  const recording = voice?.phase === 'recording';
  const failure = sendStatus?.kind === 'failed' ? sendStatus : null;
  const busy = voice !== null || adding;
  const overlayCount = project?.tracks.filter((t) => t.kind === 'overlay').length ?? 0;
  const texts = project?.tracks.filter((t) => t.kind === 'text') ?? [];
  const activeText = texts.find((t) => t.id === textId) ?? texts[0];
  const currentView = project ? (heldView ?? laneView(project)) : null;

  const handleScrub = useCallback((sec: number) => {
    engineRef.current?.seek(sec);
  }, []);

  const handleLightChange = useCallback(
    (light: { brightness?: number; contrast?: number }) => {
      const group = light.brightness !== undefined && light.contrast !== undefined ? undefined : light.brightness !== undefined ? 'brightness' : 'contrast';
      edit((p) => ({ ...p, ...light }), group);
    },
    [edit]
  );

  return (
    <motion.div
      ref={pageRef}
      initial={{ x: '100%' }}
      animate={{ x: 0 }}
      exit={{ x: '100%' }}
      transition={{ type: 'spring', stiffness: 360, damping: 36 }}
      className="absolute inset-0 z-[58] bg-[#1b1a17] text-white flex flex-col overflow-hidden"
    >
      <input
        ref={fileInputRef}
        type="file"
        accept="video/*,image/*"
        aria-label="Photo or clip to put on top"
        onChange={(e) => void addPicture(e)}
        className="hidden"
      />
      <input
        ref={mainClipInputRef}
        type="file"
        accept="video/*,image/*"
        aria-label="Video or photo to add to the end"
        onChange={(e) => void addEndClip(e)}
        className="hidden"
      />

      <header className="shrink-0 px-3 pt-2.5 pb-2 flex items-center justify-between gap-1.5 safe-top border-b border-white/10">
        <div className="flex items-center gap-1.5 shrink-0">
          <motion.button
            type="button"
            whileTap={{ scale: 0.92 }}
            onClick={() => {
              playSoftTap();
              goBack();
            }}
            className={`${TALL_TAP} h-8 px-2.5 rounded-full bg-white/10 text-white text-[13px] font-semibold flex items-center gap-0.5 cursor-pointer shrink-0`}
          >
            <ChevronLeft className="w-4 h-4 -ml-0.5" />
            <span>Back</span>
          </motion.button>

          {project && (
            <div className="flex items-center gap-1">
              <motion.button
                type="button"
                whileTap={{ scale: 0.9 }}
                disabled={!historyState.canUndo || busy}
                onClick={undoEdit}
                aria-label="Undo edit"
                className={`${TALL_TAP} w-8 h-8 rounded-full bg-white/10 text-white flex items-center justify-center cursor-pointer disabled:opacity-30`}
              >
                <Undo2 className="w-3.5 h-3.5" />
              </motion.button>
              <motion.button
                type="button"
                whileTap={{ scale: 0.9 }}
                disabled={!historyState.canRedo || busy}
                onClick={redoEdit}
                aria-label="Redo edit"
                className={`${TALL_TAP} w-8 h-8 rounded-full bg-white/10 text-white flex items-center justify-center cursor-pointer disabled:opacity-30`}
              >
                <Redo2 className="w-3.5 h-3.5" />
              </motion.button>
            </div>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <motion.button
            type="button"
            whileTap={{ scale: 0.92 }}
            disabled={!project || busy}
            onClick={() => void exportVideo()}
            className={`${TALL_TAP} h-8 px-2.5 rounded-full bg-white/12 text-white text-[12px] font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-40`}
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export</span>
          </motion.button>
          <motion.button
            type="button"
            whileTap={{ scale: 0.92 }}
            disabled={!project || busy || isTooLong(caption, TEXT_LIMITS.caption)}
            onClick={() => void publish()}
            className={`${TALL_TAP} h-8 px-3.5 rounded-full bg-white text-[#141413] text-[12.5px] font-bold cursor-pointer disabled:opacity-40`}
          >
            Publish
          </motion.button>
        </div>
      </header>

      {/* Preview: the finished video, live */}
      <div className="relative flex-1 min-h-[196px] mx-3 mt-2.5 rounded-[22px] overflow-hidden bg-black border border-white/10">
        {/* The videos the picture is drawn from; they have to be on the page to keep running. */}
        <div
          ref={stageRef}
          aria-hidden="true"
          className="absolute inset-0 [&>video]:absolute [&>video]:inset-0 [&>video]:w-full [&>video]:h-full"
        />
        {/* Over the stage, also where a picture with its sides cut off leaves room */}
        <div
          onPointerDown={onPreviewPointerDown}
          onPointerMove={onPreviewPointerMove}
          onPointerUp={onPreviewPointerUp}
          onPointerCancel={onPreviewPointerCancel}
          className={`absolute inset-0 bg-black ${toolTab === 'text' && activeText ? 'touch-none' : ''}`}
        >
          <canvas
            ref={canvasRef}
            width={2}
            height={2}
            role="img"
            aria-label="Preview of your video"
            style={cropRatio ? { aspectRatio: String(cropRatio) } : undefined}
            className={`h-full ${cropRatio ? 'mx-auto object-cover' : 'w-full object-contain'}`}
          />
        </div>

        {textCenterGuide && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-4 top-1/2 -translate-y-px h-[1.5px] bg-[var(--warm-accent-dark)]/80 z-10"
          />
        )}

        <AnimatePresence>
          {tapPulse && (
            <motion.div
              key={tapPulse}
              initial={{ opacity: 0.95, scale: 0.85 }}
              animate={{ opacity: 0, scale: 1.2 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.45, ease: 'easeOut' }}
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 flex items-center justify-center z-10"
            >
              <div className="w-14 h-14 rounded-full bg-black/65 border border-white/20 flex items-center justify-center text-white">
                {tapPulse === 'play' ? (
                  <Play className="w-6 h-6 fill-current ml-0.5" />
                ) : (
                  <Pause className="w-6 h-6 fill-current" />
                )}
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {!project && (
          <div className="absolute inset-0 bg-black flex items-center justify-center">
            {posterUrl && (
              <img src={posterUrl} alt="" className="absolute inset-0 w-full h-full object-contain opacity-50" />
            )}
            <p className="relative px-8 text-center text-[13px] text-white/80">
              {cannotOpen ?? 'Opening your clip…'}
            </p>
          </div>
        )}

        {voice && (
          <div className="absolute top-3 left-3 px-2.5 py-1 rounded-full bg-[var(--warm-accent-dark)] text-[var(--warm-accent-dark-fg)] text-[11px] font-bold flex items-center gap-1.5 shadow-md">
            <span className="w-2 h-2 rounded-full bg-current animate-pulse" />
            {recording ? 'Recording your voice' : 'One moment…'}
          </div>
        )}

        <div className="pointer-events-none absolute top-3 inset-x-3 z-20 flex justify-center">
          <AnimatePresence>
            {removed && (
              <motion.div
                key={removed.track.id}
                initial={{ opacity: 0, y: -12, scale: 0.94 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -10, scale: 0.94 }}
                transition={{ type: 'spring', stiffness: 460, damping: 32 }}
                role="status"
                className="pointer-events-auto flex items-center gap-2 pl-3.5 pr-1.5 py-1 rounded-full bg-[#24221e]/95 border border-white/15 shadow-lg text-[12.5px] font-medium text-white max-w-full"
              >
                <span className="truncate">Removed {removed.name}</span>
                <motion.button
                  type="button"
                  whileTap={{ scale: 0.92 }}
                  onClick={undoRemoved}
                  className={`${TALL_TAP} h-8 px-3 rounded-full bg-white text-[#141413] text-[12px] font-bold flex items-center gap-1 cursor-pointer shrink-0`}
                >
                  <Undo2 className="w-3.5 h-3.5" />
                  <span>Undo</span>
                </motion.button>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {project && main && (
          <div className="absolute bottom-[54px] right-3">
            <CharactersLeft text={caption} max={TEXT_LIMITS.caption} overPicture />
          </div>
        )}
        {project && main && (
          <div className="absolute bottom-2.5 inset-x-3 flex items-center justify-between gap-2">
            <motion.button
              type="button"
              whileTap={{ scale: 0.9 }}
              disabled={busy}
              onClick={() => {
                playSoftTap();
                if (playingRef.current) engineRef.current?.pause();
                else void engineRef.current?.play();
              }}
              aria-label={playing ? 'Pause preview' : 'Play preview'}
              className={`${TALL_TAP} h-9 px-3 rounded-full bg-black/75 border border-white/12 text-white text-[12px] font-semibold flex items-center gap-1.5 cursor-pointer`}
            >
              {playing ? <Pause className="w-3.5 h-3.5 fill-current" /> : <Play className="w-3.5 h-3.5 fill-current" />}
              <PreviewClock
                mainStart={range ? range.start : main.start}
                durationSec={finishedSec(project)}
                initialPlayhead={playheadRef.current}
                subscribe={subscribePlayhead}
              />
            </motion.button>

            <label className="flex-1 max-w-[190px] py-1 -my-1 cursor-text">
              <input
                type="text"
                value={caption}
                readOnly={panel !== null}
                onChange={(e) => {
                  if (removedRef.current) clearRemoved();
                  setCaption(e.target.value);
                }}
                placeholder="Caption (optional)..."
                aria-label="Caption"
                className="block w-full h-9 px-3 rounded-full bg-black/75 border border-white/12 text-[16px] leading-none text-white placeholder:text-white/75 outline-none"
              />
            </label>
          </div>
        )}
      </div>

      {/* Deck: tool tabs and the active panel */}
      <div className="shrink-0 px-3 pt-2.5 pb-4 safe-bottom space-y-2.5 max-h-[54%] flex flex-col">
        <div className="grid grid-cols-3 p-1 rounded-[13px] bg-white/10 shrink-0">
          {TOOL_TABS.map(({ id, label, icon: Icon }) => {
            const active = toolTab === id;
            return (
              <button
                key={id}
                type="button"
                disabled={voice !== null}
                onClick={() => {
                  playSoftTap();
                  unlockRemove();
                  setToolTab(id);
                }}
                className={`${TALL_TAP} z-10 py-2 text-[12px] font-semibold rounded-[9px] flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
                  active ? 'text-[#141413]' : 'text-white/70'
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="studio-tool-pill"
                    transition={{ type: 'spring', stiffness: 480, damping: 34 }}
                    className="absolute inset-0 -z-10 rounded-[9px] bg-white"
                  />
                )}
                <Icon className="w-3.5 h-3.5" />
                <span>{label}</span>
              </button>
            );
          })}
        </div>

        {toolTab === 'tracks' && project && main && currentView && (
          <div className="relative flex-1 min-h-0 flex flex-col gap-2 pt-2.5 -mt-2.5 overflow-hidden">
            {isLong && (
              <div className="shrink-0 space-y-1.5">
                <div className="flex items-baseline justify-between gap-2 px-1">
                  <p className="text-[13px] font-semibold">Choose up to 30 seconds</p>
                  <p className="text-[12px] text-white/75 tabular-nums">
                    {formatClock(main.start)} to {formatClock(main.end)} of {formatClock(main.sourceSec)}
                  </p>
                </div>
                <ClipStrip
                  label="Which part of your clip"
                  clipSec={main.sourceSec}
                  start={main.start}
                  length={main.end - main.start}
                  disabled={busy}
                  onMove={(toSec, isFirst) => {
                    dragTrack(main.id)('move', toSec, isFirst);
                    setDragHint(null);
                  }}
                  onMoveEnd={commitDragHistory}
                />
              </div>
            )}

            <ScrubRow
              mainStart={range ? range.start : main.start}
              mainEnd={range ? range.end : main.end}
              durationSec={finishedSec(project)}
              initialPlayhead={playheadRef.current}
              disabled={busy}
              subscribe={subscribePlayhead}
              onSeek={handleScrub}
            />

            <AnimatePresence>
              {dragHint && (
                <motion.div
                  initial={{ opacity: 0, y: 4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: 4 }}
                  transition={{ duration: 0.1 }}
                  aria-live="off"
                  className="pointer-events-none self-center px-2.5 py-0.5 rounded-full bg-white text-[#141413] text-[11px] font-bold tabular-nums shadow flex items-center gap-1.5 shrink-0"
                >
                  {dragHint.snapped && <span className="w-1.5 h-1.5 rounded-full bg-[var(--warm-accent-dark)]" />}
                  <span>{dragHint.text}</span>
                </motion.div>
              )}
            </AnimatePresence>

            <div className="relative flex-1 min-h-0 flex flex-col">
              <div
                ref={tracksContainerRef}
                className="flex-1 min-h-0 overflow-y-auto no-scrollbar space-y-2 pr-0.5 pb-4"
              >
                <p className="text-[11px] text-white/60 px-1">
                  {voice
                    ? 'The sound is off while you speak, so only your voice is recorded.'
                    : layersOverlap(project)
                      ? 'Photos and clips on top show one at a time. Where two overlap, you see the lower one in this list.'
                      : 'Drag the ends to trim, the middle to move. Tap + to add more to a layer.'}
                </p>
                {project.tracks.map((track, idx) => {
                  const isLastOfKind = !project.tracks.slice(idx + 1).some((other) => other.kind === track.kind);
                  const appendConfig = !isLastOfKind
                    ? {}
                    : track.kind === 'main'
                      ? {
                          onAppend: () => mainClipInputRef.current?.click(),
                          appendLabel: 'Add clip to end',
                          appendDisabled: !canAppendMain,
                        }
                      : track.kind === 'overlay'
                        ? {
                            onAppend: () => fileInputRef.current?.click(),
                            appendLabel: 'Add another photo or clip on top',
                            appendDisabled: overlayCount >= MAX_OVERLAYS,
                          }
                        : track.kind === 'text'
                          ? {
                              onAppend: () => {
                                addText();
                                setToolTab('text');
                              },
                              appendLabel: 'Add another text',
                            }
                          : {
                              onAppend: () => void startVoice(),
                              appendLabel: 'Record another voiceover',
                              appendDisabled: recording,
                            };

                  return (
                    <TrackRow
                      key={track.id}
                      {...barFor(project, track)}
                      locked={busy}
                      name={trackName(project, track)}
                      expanded={expandedId === track.id}
                      canSplit={expandedId === track.id ? expandedCanSplit : false}
                      canRemove={track.kind !== 'main' || mains.length > 1}
                      reserveAppendSpace
                      {...appendConfig}
                      onToggleExpanded={() => {
                        playSoftTap();
                        setExpanded(expandedId === track.id ? null : track.id);
                      }}
                      onToggleHidden={() => {
                        playSoftTap();
                        edit((p) => updateTrack(p, track.id, { hidden: !track.hidden }));
                      }}
                      onSplit={
                        track.kind === 'main'
                          ? undefined
                          : () => {
                              playSoftTap();
                              setExpanded(null);
                              edit((p) => splitTrack(p, track.id, playheadRef.current));
                            }
                      }
                      onDuplicate={
                        track.kind === 'main' || (track.kind === 'overlay' && overlayCount >= MAX_OVERLAYS)
                          ? undefined
                          : () => {
                              playSoftTap();
                              setExpanded(null);
                              edit((p) => duplicateTrack(p, track.id));
                            }
                      }
                      onEditText={
                        track.kind === 'text'
                          ? () => {
                              playSoftTap();
                              setExpanded(null);
                              setTextId(track.id);
                              setToolTab('text');
                              showText(track);
                            }
                          : undefined
                      }
                      onRemove={() => remove(track.id, true)}
                      onSlip={slipLayer(track.id)}
                      onSlipEnd={commitDragHistory}
                      onVolume={(volume) => edit((p) => updateTrack(p, track.id, { volume }), `vol:${track.id}`)}
                    />
                  );
                })}
                {recording && (
                  <LiveVoiceRow
                    startSec={voice.startSec}
                    initialPlayhead={playheadRef.current}
                    view={currentView}
                    kept={range ?? main}
                    subscribe={subscribePlayhead}
                  />
                )}
              </div>
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 bottom-0 h-4 bg-gradient-to-t from-[#1b1a17] to-transparent"
              />
            </div>

            <div className="flex items-center gap-2 pt-1 shrink-0">
              <motion.button
                type="button"
                whileTap={{ scale: 0.96 }}
                disabled={adding || (voice !== null && !recording)}
                onClick={() => (recording ? void finishVoice() : void startVoice())}
                className={`flex-1 h-11 px-3 rounded-full text-[12px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap ${
                  recording ? 'bg-[var(--warm-accent-dark)] text-[var(--warm-accent-dark-fg)]' : 'bg-white/14 text-white'
                }`}
              >
                {recording ? (
                  <>
                    <Square className="w-3 h-3 fill-current shrink-0" />
                    <span>
                      Stop Voiceover (
                      <VoiceStopSeconds
                        startSec={voice.startSec}
                        initialPlayhead={playheadRef.current}
                        subscribe={subscribePlayhead}
                      />
                      s)
                    </span>
                  </>
                ) : (
                  <>
                    <Mic className="w-3.5 h-3.5 shrink-0" />
                    <span>Record Voiceover</span>
                  </>
                )}
              </motion.button>
              <motion.button
                type="button"
                whileTap={{ scale: 0.96 }}
                disabled={busy || overlayCount >= MAX_OVERLAYS}
                onClick={() => fileInputRef.current?.click()}
                className="h-11 px-3.5 rounded-full bg-white/14 text-white text-[12px] font-semibold flex items-center gap-1 cursor-pointer whitespace-nowrap disabled:opacity-40"
              >
                <Plus className="w-3.5 h-3.5 shrink-0" />
                <span>{adding ? 'One moment…' : 'Photo or clip on top'}</span>
              </motion.button>
            </div>
          </div>
        )}

        {toolTab === 'light' && project && (
          <LightPanel
            brightness={project.brightness}
            contrast={project.contrast}
            onChange={handleLightChange}
          />
        )}

        {toolTab === 'text' && project && (
          <TextPanel
            texts={texts.map((track) => ({ track, name: trackName(project, track) }))}
            active={activeText}
            timing={
              activeText && (
                <div ref={textTimingRef} className="flex flex-1 min-w-0">
                  <TrimBar {...barFor(project, activeText)} />
                </div>
              )
            }
            onSelect={(track) => {
              unlockRemove();
              setTextId(track.id);
              showText(track);
            }}
            onChange={(track, patch) => {
              const group = patch.textY !== undefined ? `textY:${track.id}` : `text:${track.id}`;
              edit((p) => updateTrack(p, track.id, patch), group);
              showText(track);
            }}
            onAdd={addText}
            onRemove={(track) => remove(track.id)}
          />
        )}
      </div>

      <AnimatePresence>
        {panel?.kind === 'making' && project && (
          <StudioPanel
            key="making"
            title="Making your video"
            detail={`Usually a few seconds (up to about ${Math.ceil(finishedSec(project))} seconds on older phones). Keep bits open until it is done.`}
            progress={panel.done}
            buttons={[{ label: 'Cancel', onClick: () => makingRef.current?.abort() }]}
          />
        )}
        {panel?.kind === 'silent' && (
          <StudioPanel
            key="silent"
            title="This phone can't play the sound of your clip"
            detail="You can go on with the picture only, and add your own voice to it."
            buttons={[
              { label: 'Go back', onClick: onBack },
              { label: 'Go on without it', onClick: () => setPanel(null), primary: true },
            ]}
          />
        )}
        {panel?.kind === 'broken' && project && (
          <StudioPanel key="broken" isProblem {...aboutBroken(project, panel.broken)} />
        )}
        {panel?.kind === 'posting' && (
          <StudioPanel
            key="posting"
            title="Posting your video"
            progress={sendStatus?.kind === 'sending' ? (sendStatus.progress ?? 0) : 0}
            progressName="Sending"
            detail={sendingHangs.hangs ? 'This is taking long. Your video is finished and stays here, whatever you choose.' : undefined}
            buttons={
              sendingHangs.hangs
                ? [
                    { label: 'Keep waiting', onClick: sendingHangs.wait },
                    {
                      label: 'Stop sending',
                      onClick: () => {
                        stoppedRef.current = true;
                        onStopSending?.();
                      },
                    },
                  ]
                : []
            }
          />
        )}
        {panel?.kind === 'not-posted' && (
          <StudioPanel
            key="not-posted"
            title={panel.stopped ? 'Sending was stopped' : 'Your video was not posted'}
            isProblem
            detail={
              panel.stopped
                ? 'Your video is still here. It may have gone out all the same; trying again never posts it twice.'
                : [
                    failure?.message,
                    failure?.final
                      ? 'Your video is finished, so you can save it to your phone.'
                      : 'Your video is finished and still here, so trying again is quick.',
                  ]
                    .filter(Boolean)
                    .join(' ')
            }
            buttons={[
              { label: 'Keep editing', onClick: () => setPanel(null) },
              failure?.final && !panel.stopped
                ? { label: 'Save your video', onClick: () => void exportVideo(), primary: true }
                : { label: 'Try again', onClick: () => void publish(), primary: true },
            ]}
          />
        )}
        {panel?.kind === 'ready' && (
          <StudioPanel
            key="ready"
            title="Your video is ready"
            detail={usesShareSheet() ? 'Tap Save, then choose "Save Video" to keep it in Photos.' : undefined}
            buttons={[
              { label: 'Not now', onClick: () => setPanel(null) },
              { label: 'Save', onClick: () => void saveToPhone(panel.video), primary: true },
            ]}
          />
        )}
        {panel?.kind === 'problem' && (
          <StudioPanel
            key="problem"
            title={panel.title}
            isProblem
            detail={panel.detail}
            buttons={[
              { label: 'Keep editing', onClick: () => setPanel(null) },
              {
                label: panel.action,
                onClick: () => void (panel.next === 'publish' ? publish() : exportVideo()),
                primary: true,
              },
            ]}
          />
        )}
      </AnimatePresence>
      {question}
    </motion.div>
  );
};
