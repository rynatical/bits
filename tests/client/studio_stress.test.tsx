// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StudioEngine } from '../../src/studio/engine.ts';
import { Mixer } from '../../src/studio/mixer.ts';
import { drawFrame } from '../../src/studio/picture.ts';
import {
  addTrack,
  canSplitTrack,
  createProject,
  mainTrack,
  moveTrack,
  slipTrack,
  snapPoints,
  snapSec,
  soundCues,
  splitTrack,
  StudioProject,
  trimTrack,
  updateTrack,
} from '../../src/studio/timeline.ts';
import { FakeAudioContext, fakeBuffer, installStudioFakes } from './fakeStudio.ts';

describe('Video Studio stress, performance, and reliability tests', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  describe('timeline zero-allocation no-op drag protection', () => {
    it('returns identical project reference across 500 sub-tenth jitter drags (0 GC churn)', () => {
      let project = createProject({ sourceId: 'clip', durationSec: 20, soundSec: 20 });
      project = addTrack(project, {
        id: 'ov',
        kind: 'overlay',
        label: 'Clip',
        sourceId: 'ovSrc',
        sourceSec: 12,
        offset: 2,
        start: 3,
        end: 8,
        hidden: false,
      });

      let allocations = 0;
      for (let i = 0; i < 500; i++) {
        const jitter = ((i % 9) - 4) * 0.01; // -0.04 .. +0.04 (rounds to same tenth)
        if (trimTrack(project, mainTrack(project).id, 'start', 0 + jitter) !== project) allocations++;
        if (trimTrack(project, mainTrack(project).id, 'end', 20 + jitter) !== project) allocations++;
        if (moveTrack(project, 'ov', 3 + jitter) !== project) allocations++;
        if (slipTrack(project, 'ov', 2 + jitter) !== project) allocations++;
      }
      expect(allocations).toBe(0);
    });
  });

  describe('splitTrack and canSplitTrack exhaustive edge cases', () => {
    it('enforces minimum piece length, main-track prohibition, and overlay count limits', () => {
      let project = createProject({ sourceId: 'm', durationSec: 12, soundSec: 12 });
      const mainId = mainTrack(project).id;
      const soundId = project.tracks[1].id;

      // Main track can never be split
      expect(canSplitTrack(project, mainId, 6)).toBe(false);
      expect(splitTrack(project, mainId, 6)).toBe(project);

      // Too close to start or end (< 0.5s)
      expect(canSplitTrack(project, soundId, 0)).toBe(false);
      expect(canSplitTrack(project, soundId, 0.4)).toBe(false);
      expect(canSplitTrack(project, soundId, 11.6)).toBe(false);
      expect(canSplitTrack(project, soundId, 12)).toBe(false);

      // Exact boundary 0.5s from edge IS allowed
      expect(canSplitTrack(project, soundId, 0.5)).toBe(true);
      expect(canSplitTrack(project, soundId, 11.5)).toBe(true);

      // Overlays respect MAX_OVERLAYS (3)
      for (let i = 0; i < 3; i++) {
        project = addTrack(project, {
          id: `ov-${i}`,
          kind: 'overlay',
          label: 'Photo',
          sourceId: `p-${i}`,
          sourceSec: Infinity,
          offset: 0,
          start: i * 3,
          end: i * 3 + 3,
          hidden: false,
        });
      }
      expect(canSplitTrack(project, 'ov-0', 1.5)).toBe(false);
      expect(splitTrack(project, 'ov-0', 1.5)).toBe(project);
    });

    it('repeatedly splitting a 12s sound into 6 pieces preserves seamless offset & cue continuity', () => {
      let project = createProject({ sourceId: 'm', durationSec: 12, soundSec: 12 });
      project = updateTrack(project, project.tracks[1].id, { volume: 0.72 });

      for (const cut of [2, 4, 6, 8, 10]) {
        const target = project.tracks.find((t) => t.kind === 'sound' && cut > t.start && cut < t.end)!;
        expect(canSplitTrack(project, target.id, cut)).toBe(true);
        project = splitTrack(project, target.id, cut);
      }

      const sounds = project.tracks.filter((t) => t.kind === 'sound');
      expect(sounds).toHaveLength(6);
      expect(sounds.map((s) => [s.start, s.end, s.offset, s.volume])).toEqual([
        [0, 2, 0, 0.72],
        [2, 4, 2, 0.72],
        [4, 6, 4, 0.72],
        [6, 8, 6, 0.72],
        [8, 10, 8, 0.72],
        [10, 12, 10, 0.72],
      ]);

      // Audio cues cover the full 12 seconds seamlessly without gap or overlap
      const cues = soundCues(project, 0);
      expect(cues).toHaveLength(6);
      expect(cues.reduce((sum, c) => sum + c.duration, 0)).toBeCloseTo(12, 5);
    });

    it('preserves text content, textY, and photo infinite sourceSec on split', () => {
      let project = createProject({ sourceId: 'm', durationSec: 10, soundSec: 0 });
      project = addTrack(project, {
        id: 't1',
        kind: 'text',
        label: 'Text',
        start: 1,
        end: 7,
        hidden: false,
        sourceSec: Infinity,
        offset: 0,
        text: 'Morning coffee',
        textY: 32,
      });
      project = splitTrack(project, 't1', 4);
      const texts = project.tracks.filter((t) => t.kind === 'text');
      expect(texts).toHaveLength(2);
      expect(texts[0]).toMatchObject({ start: 1, end: 4, offset: 0, text: 'Morning coffee', textY: 32 });
      expect(texts[1]).toMatchObject({ start: 4, end: 7, offset: 0, text: 'Morning coffee', textY: 32 });
    });
  });

  describe('magnetic snapping helpers', () => {
    it('collects visible edges + playhead, excludes hidden & dragged tracks, and snaps within threshold', () => {
      let project = createProject({ sourceId: 'm', durationSec: 12, soundSec: 12 });
      project = addTrack(project, {
        id: 'ov1',
        kind: 'overlay',
        label: 'Photo',
        sourceId: 'p1',
        sourceSec: Infinity,
        offset: 0,
        start: 2.5,
        end: 6.5,
        hidden: false,
      });
      project = addTrack(project, {
        id: 'ov-hidden',
        kind: 'overlay',
        label: 'Photo',
        sourceId: 'p2',
        sourceSec: Infinity,
        offset: 0,
        start: 4,
        end: 8,
        hidden: true,
      });

      const pts = snapPoints(project, 'ov1', 9.2);
      expect(pts).toEqual([0, 9.2, 12]);
      expect(pts).not.toContain(2.5);
      expect(pts).not.toContain(4);

      expect(snapSec(9.12, pts, 0.15)).toEqual({ sec: 9.2, snapped: true });
      expect(snapSec(8.5, pts, 0.15)).toEqual({ sec: 8.5, snapped: false });
    });
  });

  describe('waveform peak extraction & offline mixing edge cases', () => {
    it('handles stereo, silent, single-sample, empty, and 5-minute buffers fast with caching', () => {
      const fakes = installStudioFakes();
      try {
        const mixer = new Mixer(document.createElement('div'), () => {});

        // Empty buffer -> null
        mixer.addBuffer('empty', {
          duration: 0,
          sampleRate: 48000,
          numberOfChannels: 1,
          length: 0,
          getChannelData: () => new Float32Array(0),
        } as unknown as AudioBuffer);
        expect(mixer.getWaveformPeaks('empty')).toBeNull();

        // Silent buffer -> flat 0.08 floor
        mixer.addBuffer('silent', fakeBuffer(4, 0) as unknown as AudioBuffer);
        const silentPeaks = mixer.getWaveformPeaks('silent', 16)!;
        expect(silentPeaks).toHaveLength(16);
        expect(silentPeaks.every((p) => p === 0.08)).toBe(true);

        // Stereo peaking buffer: peak in right channel on second half
        const left = new Float32Array(1000).fill(0.1);
        const right = new Float32Array(1000).fill(0.1);
        right.fill(0.8, 500, 1000);
        mixer.addBuffer('stereo', {
          duration: 1,
          sampleRate: 1000,
          numberOfChannels: 2,
          length: 1000,
          getChannelData: (c: number) => (c === 0 ? left : right),
        } as unknown as AudioBuffer);
        const p1 = mixer.getWaveformPeaks('stereo', 20)!;
        const p2 = mixer.getWaveformPeaks('stereo', 20)!;
        expect(p1).toBe(p2); // cached exact reference
        expect(Math.max(...p1.slice(10))).toBeCloseTo(1, 3);
        expect(Math.max(...p1.slice(0, 10))).toBeLessThan(0.2);

        // 5-minute 48kHz buffer (14.4M samples) computes cleanly in < 50ms thanks to bucket striding
        const big = new Float32Array(48_000 * 300);
        big[100_000] = 0.5;
        big[7_200_000] = 0.9;
        mixer.addBuffer('huge', {
          duration: 300,
          sampleRate: 48_000,
          numberOfChannels: 1,
          length: big.length,
          getChannelData: () => big,
        } as unknown as AudioBuffer);
        const t0 = performance.now();
        const hugePeaks = mixer.getWaveformPeaks('huge', 48)!;
        expect(performance.now() - t0).toBeLessThan(50);
        expect(hugePeaks).toHaveLength(48);

        mixer.dispose();
      } finally {
        fakes.restore();
      }
    });

    it('renders ultra-short cues (< 2 * FADE_SEC) offline without non-monotonic gain ramp errors', async () => {
      const fakes = installStudioFakes();
      const ramps: Array<[number, number]> = [];
      class FakeOfflineCtx {
        destination = {};
        createGain() {
          return {
            gain: {
              value: 1,
              setValueAtTime: (v: number, t: number) => ramps.push([v, t]),
              linearRampToValueAtTime: (v: number, t: number) => ramps.push([v, t]),
            },
            connect(dest: unknown) {
              return dest;
            },
          };
        }
        createWaveShaper() {
          return { curve: null, connect: () => {} };
        }
        createBufferSource() {
          return {
            buffer: null,
            connect(dest: unknown) {
              return dest;
            },
            start: vi.fn(),
          };
        }
        async startRendering() {
          return fakeBuffer(1) as unknown as AudioBuffer;
        }
      }
      vi.stubGlobal('OfflineAudioContext', FakeOfflineCtx);

      try {
        const mixer = new Mixer(document.createElement('div'), () => {});
        mixer.addBuffer('v', fakeBuffer(2, 0.5) as unknown as AudioBuffer);
        await mixer.mixOffline([{ trackId: 's1', sourceId: 'v', at: 0.1, offset: 0, duration: 0.004, volume: 1 }], 1);
        // Timestamps on gain automation must be strictly non-decreasing
        for (let i = 1; i < ramps.length; i++) {
          expect(ramps[i][1]).toBeGreaterThanOrEqual(ramps[i - 1][1]);
        }
        mixer.dispose();
      } finally {
        fakes.restore();
      }
    });
  });

  describe('engine idle rAF sleep, post-skipSec silence, and picture layout caching', () => {
    it('sleeps rAF when paused after drawing, and wakes immediately on seek or play', async () => {
      const fakes = installStudioFakes();
      const rafSpy = vi.spyOn(window, 'requestAnimationFrame');
      const canvas = document.createElement('canvas');
      const stage = document.body.appendChild(document.createElement('div'));
      const engine = new StudioEngine(canvas, stage, { onTime: vi.fn(), onPlaying: vi.fn() });
      try {
        const clip = await fakes.file('clip');
        let opened: StudioProject | undefined;
        void engine.open(clip).then((p) => (opened = p));
        await fakes.until(() => opened);
        await fakes.advance(0.2);

        // Once settled and paused, advancing 3 whole seconds should fire ZERO extra rAF ticks
        const beforeIdle = rafSpy.mock.calls.length;
        await fakes.advance(3);
        expect(rafSpy.mock.calls.length).toBe(beforeIdle);

        // Seeking immediately wakes rAF to paint the new frame, then sleeps again
        engine.seek(5);
        await fakes.advance(0.3);
        const afterSeek = rafSpy.mock.calls.length;
        expect(afterSeek).toBeGreaterThan(beforeIdle);
        await fakes.advance(2);
        expect(rafSpy.mock.calls.length).toBe(afterSeek);
      } finally {
        engine.dispose();
        fakes.restore();
        stage.remove();
      }
    });

    it('detects silence strictly after skipSec (ignoring microphone pre-roll click)', async () => {
      const fakes = installStudioFakes();
      const canvas = document.createElement('canvas');
      const stage = document.body.appendChild(document.createElement('div'));
      const engine = new StudioEngine(canvas, stage, { onTime: vi.fn(), onPlaying: vi.fn() });
      try {
        const clip = await fakes.file('clip');
        let opened = false;
        void engine.open(clip).then(() => (opened = true));
        await fakes.until(() => opened);

        // Noise ONLY in first 0.5s (pre-roll), complete silence from 0.5s to 3.0s
        const samples = new Float32Array(300);
        samples.fill(0.4, 0, 50);
        const preRollOnly = {
          duration: 3,
          sampleRate: 100,
          numberOfChannels: 1,
          getChannelData: () => samples,
        };
        FakeAudioContext.last.decodeAudioData.mockResolvedValueOnce(preRollOnly);
        const resSilent = await engine.addVoice(new Blob(['v']), 0.6);
        expect(resSilent.isSilent).toBe(true);

        // Voice present at 1.5s (after skipSec 0.6s) -> NOT silent
        const withVoice = samples.slice();
        withVoice.fill(0.3, 150, 200);
        FakeAudioContext.last.decodeAudioData.mockResolvedValueOnce({
          duration: 3,
          sampleRate: 100,
          numberOfChannels: 1,
          getChannelData: () => withVoice,
        });
        const resVoice = await engine.addVoice(new Blob(['v']), 0.6);
        expect(resVoice.isSilent).toBe(false);
      } finally {
        engine.dispose();
        fakes.restore();
        stage.remove();
      }
    });

    it('caches text layout across 100 identical drawFrame calls and invalidates on text or textY change', () => {
      const measureText = vi.fn((s: string) => ({ width: s.length * 10 }));
      const ctx = {
        drawImage: vi.fn(),
        fillRect: vi.fn(),
        save: vi.fn(),
        restore: vi.fn(),
        beginPath: vi.fn(),
        moveTo: vi.fn(),
        arcTo: vi.fn(),
        closePath: vi.fn(),
        clip: vi.fn(),
        fill: vi.fn(),
        stroke: vi.fn(),
        fillText: vi.fn(),
        measureText,
        globalCompositeOperation: 'source-over',
        globalAlpha: 1,
        fillStyle: '#000',
        strokeStyle: '#fff',
        lineWidth: 1,
        font: '',
        textAlign: 'center',
        textBaseline: 'middle',
      } as unknown as CanvasRenderingContext2D;

      let project = createProject({ sourceId: 'm', durationSec: 10, soundSec: 0 });
      project = addTrack(project, {
        id: 't1',
        kind: 'text',
        label: 'Text',
        start: 0,
        end: 10,
        hidden: false,
        sourceSec: Infinity,
        offset: 0,
        text: 'Unique cached phrase for stress benchmark 98765',
        textY: 55,
      });

      const frame = { width: 720, height: 1280 };
      const img = document.createElement('canvas');
      const picOf = () => ({ image: img, width: 720, height: 1280 });

      drawFrame(ctx, frame, project, 1, picOf);
      const afterFirst = measureText.mock.calls.length;
      expect(afterFirst).toBeGreaterThan(0);

      for (let i = 0; i < 100; i++) {
        drawFrame(ctx, frame, project, 1 + i * 0.05, picOf);
      }
      // 100 subsequent frames hit cache with ZERO measureText calls!
      expect(measureText.mock.calls.length).toBe(afterFirst);

      // Moving textY invalidates cache and recomputes layout
      const moved = updateTrack(project, 't1', { textY: 30 });
      drawFrame(ctx, frame, moved, 1, picOf);
      expect(measureText.mock.calls.length).toBeGreaterThan(afterFirst);
    });
  });

  describe('VideoStudioPage zero-rerender playback, waveforms, & 30-step Undo/Redo fuzzing', () => {
    const waitOpened = async (fakes: ReturnType<typeof installStudioFakes>) => {
      for (let i = 0; i < 60 && !screen.queryByRole('button', { name: 'Record Voiceover' }); i++) {
        await act(async () => {
          await fakes.advance(0.05);
        });
      }
      expect(screen.getByRole('button', { name: 'Record Voiceover' })).toBeInTheDocument();
    };

    it('drives 60fps playhead ticks via CSS var & DOM refs without churning track DOM nodes, and draws waveform canvas', async () => {
      const { VideoStudioPage } = await import('../../src/components/VideoStudioPage.tsx');
      const fakes = installStudioFakes();
      const clip = await fakes.file('clip');

      try {
        const { container } = render(
          <VideoStudioPage
            videoUrl="blob:clip"
            file={clip}
            onBack={vi.fn()}
            onPublish={vi.fn().mockResolvedValue(true)}
            onShowToast={vi.fn()}
          />
        );
        await waitOpened(fakes);

        // Sound track renders an in-bar <canvas> waveform (and zero <img> elements!)
        const bars = container.querySelectorAll('[data-track]');
        expect(bars).toHaveLength(2);
        expect(bars[1].querySelector('canvas')).not.toBeNull();
        expect(container.querySelector('img')).toBeNull();

        const mainBarBefore = bars[0];
        const scrubber = screen.getByLabelText('Position in the video') as HTMLInputElement;
        const tracksScroller = mainBarBefore.closest('.overflow-y-auto') as HTMLElement;

        // Play the video for 2 seconds with real StudioEngine ticks; verify CSS var + scrubber advance while bar DOM stays untouched
        const mixerCtx = FakeAudioContext.last;
        await act(async () => {
          fireEvent.click(screen.getByRole('button', { name: 'Play preview' }));
          // playSoftTap() lazily creates a second AudioContext; keep FakeAudioContext.last pointed at the studio mixer clock.
          FakeAudioContext.last = mixerCtx;
          await fakes.advance(2);
        });

        expect(container.querySelector('[data-track]')).toBe(mainBarBefore);
        const cssPct = parseFloat(tracksScroller.style.getPropertyValue('--studio-playhead'));
        expect(cssPct).toBeGreaterThan(10);
        expect(cssPct).toBeLessThan(35);
        expect(Number(scrubber.value)).toBeGreaterThan(1.5);
      } finally {
        cleanup();
        fakes.restore();
      }
    });

    it('survives a 35-step edit/undo/redo stress cycle while capping history at 30 steps', async () => {
      const { VideoStudioPage } = await import('../../src/components/VideoStudioPage.tsx');
      const fakes = installStudioFakes();
      const clip = await fakes.file('clip');

      try {
        render(
          <VideoStudioPage
            videoUrl="blob:clip"
            file={clip}
            onBack={vi.fn()}
            onPublish={vi.fn().mockResolvedValue(true)}
            onShowToast={vi.fn()}
          />
        );
        await waitOpened(fakes);

        const undoBtn = screen.getByRole('button', { name: 'Undo edit' });
        const redoBtn = screen.getByRole('button', { name: 'Redo edit' });
        expect(undoBtn).toBeDisabled();

        // Perform 35 distinct non-coalescing edits (alternating brightness and contrast)
        fireEvent.click(screen.getByRole('button', { name: 'Light' }));
        for (let step = 1; step <= 35; step++) {
          const isB = step % 2 === 1;
          fireEvent.change(screen.getByLabelText(isB ? 'Brightness' : 'Contrast'), {
            target: { value: String(step - 20) },
          });
        }
        expect(undoBtn).toBeEnabled();

        // Undo until disabled: must execute exactly 30 steps (capped at MAX_HISTORY)
        let undone = 0;
        while (!undoBtn.hasAttribute('disabled') && undone < 40) {
          fireEvent.click(undoBtn);
          undone++;
        }
        expect(undone).toBe(30);
        expect(undoBtn).toBeDisabled();
        expect(redoBtn).toBeEnabled();

        // Redo all 30 steps back to exact final values (step 35 -> Brightness = 15, step 34 -> Contrast = 14)
        let redone = 0;
        while (!redoBtn.hasAttribute('disabled') && redone < 40) {
          fireEvent.click(redoBtn);
          redone++;
        }
        expect(redone).toBe(30);
        expect((screen.getByLabelText('Brightness') as HTMLInputElement).value).toBe('15');
        expect((screen.getByLabelText('Contrast') as HTMLInputElement).value).toBe('14');
      } finally {
        cleanup();
        fakes.restore();
      }
    });
  });
});
