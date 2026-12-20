// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ComposeSheet } from '../../src/components/ComposeSheet.tsx';
import { InlineCameraViewfinder } from '../../src/components/InlineCameraViewfinder.tsx';
import {
  createCameraZoomController,
  formatZoomLabel,
  probeCameraZoom,
  zoomedCrop,
} from '../../src/utils/cameraZoom.ts';
import { fakeCamera, FakeRecorder, FakeStream, FakeTrack } from './cameraRecorder.ts';

function withHardwareZoom(
  track: FakeTrack,
  opts: { min: number; max: number; step?: number; current?: number } = { min: 1, max: 10, step: 0.1, current: 2 }
) {
  let zoomVal = opts.current ?? opts.min;
  const extended = track as FakeTrack & {
    getCapabilities: () => { zoom: { min: number; max: number; step: number } };
    getSettings: () => { zoom: number };
  };
  extended.getCapabilities = () => ({ zoom: { min: opts.min, max: opts.max, step: opts.step ?? 0.1 } });
  extended.getSettings = () => ({ zoom: zoomVal });
  extended.applyConstraints = vi.fn(async (constraints?: MediaTrackConstraints) => {
    const adv = (constraints as { advanced?: Array<{ zoom?: number }>; zoom?: number } | undefined)?.advanced?.[0]?.zoom;
    const direct = (constraints as { zoom?: number } | undefined)?.zoom;
    const next = adv ?? direct;
    if (typeof next === 'number') zoomVal = next;
  });
  return extended;
}

function lastHardwareZoom(track: FakeTrack): number | undefined {
  const calls = vi.mocked(track.applyConstraints).mock.calls;
  for (let i = calls.length - 1; i >= 0; i--) {
    const c = calls[i][0] as { advanced?: Array<{ zoom?: number }>; zoom?: number } | undefined;
    const z = c?.advanced?.[0]?.zoom ?? c?.zoom;
    if (typeof z === 'number') return z;
  }
  return undefined;
}

describe('cameraZoom controller', () => {
  it('detects native iPhone triple-camera zoom range and keeps digitalScale at 1x', async () => {
    const track = withHardwareZoom(new FakeTrack('video'), { min: 1, max: 15, step: 0.1, current: 2 });
    const caps = probeCameraZoom(track as unknown as MediaStreamTrack);
    expect(caps).toMatchObject({ mode: 'hardware', min: 1, max: 15, neutral: 2 });

    const ctrl = createCameraZoomController(track as unknown as MediaStreamTrack);
    expect(ctrl.isHardware).toBe(true);
    expect(ctrl.displayZoom()).toBe(1);
    expect(ctrl.digitalScale()).toBe(1);

    // Zoom in to 2x display (= 4.0 hardware zoom factor)
    ctrl.zoomByFactor(ctrl.value, 2);
    expect(ctrl.displayZoom()).toBeCloseTo(2, 2);
    expect(ctrl.digitalScale()).toBe(1); // ZERO digital blur
    await waitFor(() => expect(lastHardwareZoom(track)).toBeCloseTo(4, 2));

    // Zoom out to 0.5x Ultra Wide (= 1.0 hardware zoom factor)
    ctrl.zoomByFactor(ctrl.value, 0.25);
    expect(ctrl.displayZoom()).toBeCloseTo(0.5, 2);
    await waitFor(() => expect(lastHardwareZoom(track)).toBeCloseTo(1, 2));
  });

  it('coalesces rapid 60fps hardware zoom calls to one in-flight applyConstraints at a time', async () => {
    const pendingResolves: Array<() => void> = [];
    const track = withHardwareZoom(new FakeTrack('video'), { min: 1, max: 8, step: 0.1, current: 1 });
    track.applyConstraints = vi.fn(
      () => new Promise<void>((resolve) => pendingResolves.push(resolve))
    );

    const ctrl = createCameraZoomController(track as unknown as MediaStreamTrack);
    ctrl.setZoom(1.5);
    ctrl.setZoom(2.0);
    ctrl.setZoom(2.5);
    ctrl.setZoom(3.2);

    // Only the first call is in flight; 2.0 and 2.5 were coalesced into 3.2
    expect(track.applyConstraints).toHaveBeenCalledTimes(1);
    pendingResolves.shift()!();
    await Promise.resolve();
    await Promise.resolve();

    expect(track.applyConstraints).toHaveBeenCalledTimes(2);
    expect(lastHardwareZoom(track)).toBeCloseTo(3.2, 2);
    pendingResolves.shift()!();
  });

  it('falls back to digital zoom when a camera track rejects zoom constraints', async () => {
    const track = withHardwareZoom(new FakeTrack('video'), { min: 1, max: 6, step: 0.1, current: 1 });
    track.applyConstraints = vi.fn().mockRejectedValue(new DOMException('nope', 'OverconstrainedError'));
    const onFallback = vi.fn();

    const ctrl = createCameraZoomController(track as unknown as MediaStreamTrack, onFallback);
    expect(ctrl.isHardware).toBe(true);
    ctrl.setZoom(2.5);
    await waitFor(() => expect(onFallback).toHaveBeenCalledTimes(1));
    expect(ctrl.isHardware).toBe(false);
    expect(ctrl.digitalScale()).toBeCloseTo(2.5, 2);
  });

  it('computes centered even-sided zoomedCrop and Apple-style zoom labels', () => {
    expect(zoomedCrop({ x: 0, y: 0, width: 720, height: 1280 }, 1)).toEqual({ x: 0, y: 0, width: 720, height: 1280 });
    expect(zoomedCrop({ x: 0, y: 0, width: 720, height: 1280 }, 2)).toEqual({ x: 180, y: 320, width: 360, height: 640 });
    expect(formatZoomLabel(0.5)).toBe('0.5x');
    expect(formatZoomLabel(1)).toBe('1x');
    expect(formatZoomLabel(1.84)).toBe('1.8x');
    expect(formatZoomLabel(3.02)).toBe('3x');
  });
});

describe('InlineCameraViewfinder hold-to-record, vertical slide zoom, and pinch-to-zoom', () => {
  const getUserMedia = vi.fn();
  let drawn: { box: number[]; canvas: number[] }[] = [];
  let canvasTrack = new FakeTrack('video');

  beforeEach(() => {
    getUserMedia.mockReset();
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
    Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia }, configurable: true });
    Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', { value: null, writable: true, configurable: true });
    URL.createObjectURL = vi.fn(() => 'blob:http://localhost/clip');
    URL.revokeObjectURL = vi.fn();
    FakeRecorder.reset();
    vi.stubGlobal('MediaRecorder', FakeRecorder);
    vi.stubGlobal('MediaStream', FakeStream);
    drawn = [];
    canvasTrack = new FakeTrack('video');
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
      return {
        translate: vi.fn(),
        scale: vi.fn(),
        drawImage: (_src: unknown, ...box: number[]) => drawn.push({ box, canvas: [this.width, this.height] }),
      } as unknown as CanvasRenderingContext2D;
    } as never);
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,/9j/4AAQ');
    HTMLCanvasElement.prototype.captureStream = () => ({ getVideoTracks: () => [canvasTrack] }) as never;
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const pictureArrives = async (container: HTMLElement, width = 720, height = 1280) => {
    const video = container.querySelector('video')!;
    await waitFor(() => expect(video.srcObject).not.toBeNull());
    Object.defineProperty(video, 'videoWidth', { value: width, configurable: true });
    Object.defineProperty(video, 'videoHeight', { value: height, configurable: true });
    fireEvent.loadedMetadata(video);
  };

  /** Dispatches a two-finger pinch gesture on the viewfinder root element. */
  const pinch = (target: Element, startHalfDist: number, endHalfDist: number) => {
    fireEvent.pointerDown(target, { pointerId: 10, clientX: 200 - startHalfDist, clientY: 300 });
    fireEvent.pointerDown(target, { pointerId: 11, clientX: 200 + startHalfDist, clientY: 300 });
    fireEvent.pointerMove(target, { pointerId: 10, clientX: 200 - endHalfDist, clientY: 300 });
    fireEvent.pointerMove(target, { pointerId: 11, clientX: 200 + endHalfDist, clientY: 300 });
    fireEvent.pointerUp(target, { pointerId: 10, clientX: 200 - endHalfDist, clientY: 300 });
    fireEvent.pointerUp(target, { pointerId: 11, clientX: 200 + endHalfDist, clientY: 300 });
  };

  it('pinches to zoom before taking a photo using actual hardware zoom (not CSS digital zoom)', async () => {
    const cam = fakeCamera(false);
    const hwTrack = withHardwareZoom(cam.getVideoTracks()[0], { min: 1, max: 10, step: 0.1, current: 2 });
    getUserMedia.mockResolvedValue(cam);

    const onCapture = vi.fn();
    const { container } = render(
      <InlineCameraViewfinder mode="photo" onCapture={onCapture} onFallbackNativeCamera={vi.fn()} />
    );
    await pictureArrives(container, 720, 1280);

    const root = container.firstElementChild!;
    const video = container.querySelector('video')!;

    // Pinch out 2x -> hardware zoom jumps from 2.0 (1x) to 4.0 (2x)
    pinch(root, 40, 80);
    await waitFor(() => expect(lastHardwareZoom(hwTrack)).toBeCloseTo(4, 1));
    expect(screen.getByTestId('camera-zoom-badge')).toHaveTextContent('2x');
    // Real optical zoom: ZERO artificial CSS transform on the <video> element!
    expect(video.style.transform).toBe('');

    // Snap photo: draws the full sensor frame (already optically zoomed, zero digital crop loss!)
    fireEvent.click(screen.getByRole('button', { name: 'Snap photo' }));
    expect(onCapture).toHaveBeenCalledWith(expect.objectContaining({ kind: 'photo' }));
    expect(drawn[0].box).toEqual([0, 0, 720, 1280, 0, 0, 720, 1280]);
  });

  it('pinches to zoom before taking a photo with baked-in sensor crop fallback when hardware zoom is unavailable', async () => {
    const cam = fakeCamera(false); // No getCapabilities -> digital fallback
    getUserMedia.mockResolvedValue(cam);

    const onCapture = vi.fn();
    const { container } = render(
      <InlineCameraViewfinder mode="photo" onCapture={onCapture} onFallbackNativeCamera={vi.fn()} />
    );
    await pictureArrives(container, 720, 1280);

    const root = container.firstElementChild!;
    const video = container.querySelector('video')!;

    pinch(root, 40, 80);
    expect(screen.getByTestId('camera-zoom-badge')).toHaveTextContent('2x');
    expect(video.style.transform).toContain('scale(2)');

    fireEvent.click(screen.getByRole('button', { name: 'Snap photo' }));
    expect(onCapture).toHaveBeenCalledWith(expect.objectContaining({ kind: 'photo' }));
    // Centered 2x crop baked directly into the saved photo
    expect(drawn[0].box).toEqual([180, 320, 360, 640, 0, 0, 720, 1280]);
  });

  it('records video by holding down the capture button, lifting up zooms in, lowering zooms out, releasing stops', async () => {
    const cam = fakeCamera(true);
    const hwTrack = withHardwareZoom(cam.getVideoTracks()[0], { min: 1, max: 10, step: 0.1, current: 2 });
    getUserMedia.mockResolvedValue(cam);

    const onCapture = vi.fn();
    const { container } = render(
      <InlineCameraViewfinder mode="video" onCapture={onCapture} onFallbackNativeCamera={vi.fn()} />
    );
    await pictureArrives(container, 720, 1280);

    const shutter = screen.getByRole('button', { name: 'Record video' });

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const startNow = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(startNow);

    // Hold down capture button -> after 220ms hold-recording starts
    fireEvent.pointerDown(shutter, { pointerId: 1, clientX: 180, clientY: 600 });
    act(() => void vi.advanceTimersByTime(250));
    expect(FakeRecorder.made).toHaveLength(1);
    expect(FakeRecorder.made[0].state).toBe('recording');

    // Lifting finger UP zooms IN
    fireEvent.pointerMove(shutter, { pointerId: 1, clientX: 180, clientY: 500 });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    const zoomedIn = lastHardwareZoom(hwTrack)!;
    expect(zoomedIn).toBeGreaterThan(2.5);

    // Lowering finger DOWN zooms OUT
    fireEvent.pointerMove(shutter, { pointerId: 1, clientX: 180, clientY: 660 });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    const zoomedOut = lastHardwareZoom(hwTrack)!;
    expect(zoomedOut).toBeLessThan(zoomedIn);
    expect(zoomedOut).toBeLessThan(2);

    // Releasing stops recording and hands over video
    vi.spyOn(Date, 'now').mockReturnValue(startNow + 2500);
    vi.useRealTimers();
    fireEvent.pointerUp(shutter, { pointerId: 1, clientX: 180, clientY: 660 });
    fireEvent.click(shutter); // trailing browser click must be suppressed!

    await waitFor(() => expect(onCapture).toHaveBeenCalledOnce());
    expect(onCapture.mock.calls[0][0]).toMatchObject({ kind: 'video', durationSec: 3 });
    expect(FakeRecorder.made).toHaveLength(1);
  });

  it('pinches to zoom while recording video via tap, but IGNORES pinch while recording by holding the capture button', async () => {
    const cam = fakeCamera(true);
    const hwTrack = withHardwareZoom(cam.getVideoTracks()[0], { min: 1, max: 10, step: 0.1, current: 2 });
    getUserMedia.mockResolvedValue(cam);

    const { container, unmount } = render(
      <InlineCameraViewfinder mode="video" onCapture={vi.fn()} onFallbackNativeCamera={vi.fn()} />
    );
    await pictureArrives(container, 720, 1280);
    const root = container.firstElementChild!;

    // 1) Hands-free recording (tap): pinch-to-zoom MUST zoom in
    fireEvent.click(screen.getByRole('button', { name: 'Record video' }));
    expect(FakeRecorder.made[0].state).toBe('recording');
    pinch(root, 40, 80);
    await waitFor(() => expect(lastHardwareZoom(hwTrack)).toBeCloseTo(4, 1));
    unmount();

    // 2) Hold-to-record: pinch-to-zoom MUST be ignored while holding the capture button!
    FakeRecorder.reset();
    const cam2 = fakeCamera(true);
    const hwTrack2 = withHardwareZoom(cam2.getVideoTracks()[0], { min: 1, max: 10, step: 0.1, current: 2 });
    getUserMedia.mockResolvedValue(cam2);

    const second = render(
      <InlineCameraViewfinder mode="video" onCapture={vi.fn()} onFallbackNativeCamera={vi.fn()} />
    );
    await pictureArrives(second.container, 720, 1280);
    const shutter2 = screen.getByRole('button', { name: 'Record video' });

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    fireEvent.pointerDown(shutter2, { pointerId: 1, clientX: 180, clientY: 600 });
    act(() => void vi.advanceTimersByTime(250));
    expect(FakeRecorder.made[0].state).toBe('recording');

    // Attempt pinch on viewfinder during hold-to-record -> ignored!
    pinch(second.container.firstElementChild!, 40, 120);
    expect(lastHardwareZoom(hwTrack2)).toBeUndefined();

    // Vertical finger lift on shutter STILL zooms in cleanly!
    fireEvent.pointerMove(shutter2, { pointerId: 1, clientX: 180, clientY: 500 });
    expect(lastHardwareZoom(hwTrack2)).toBeGreaterThan(2.5);
    vi.useRealTimers();
  });

  it('starts QuickTake video by holding capture in Photo mode and switches ComposeSheet to video preview', async () => {
    const cam = fakeCamera(false);
    withHardwareZoom(cam.getVideoTracks()[0], { min: 1, max: 8, step: 0.1, current: 1 });
    getUserMedia.mockImplementation(async (c: MediaStreamConstraints) => {
      if (c.audio && !c.video) return new FakeStream([new FakeTrack('audio')]);
      return cam;
    });

    const { container } = render(
      <ComposeSheet
        context={{ mode: 'photo' }}
        onClose={vi.fn()}
        onPublishDiscussion={vi.fn().mockResolvedValue(true)}
        onPublishPhoto={vi.fn().mockResolvedValue(true)}
        onPublishVideoQuick={vi.fn().mockResolvedValue(true)}
        onOpenVideoStudio={vi.fn()}
        onShowToast={vi.fn()}
      />
    );
    await pictureArrives(container, 720, 1280);

    const shutter = screen.getByRole('button', { name: 'Snap photo' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const startNow = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(startNow);

    fireEvent.pointerDown(shutter, { pointerId: 1, clientX: 180, clientY: 600 });
    act(() => void vi.advanceTimersByTime(250));
    vi.useRealTimers();
    await waitFor(() => expect(FakeRecorder.made).toHaveLength(1));

    vi.spyOn(Date, 'now').mockReturnValue(startNow + 2000);
    fireEvent.pointerUp(shutter, { pointerId: 1, clientX: 180, clientY: 600 });

    // ComposeSheet seamlessly switches to video preview with Video Studio & Post controls!
    expect(await screen.findByRole('button', { name: 'Edit in Video Studio' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Post' })).toBeEnabled();
  });

  it('supports native two-finger TouchEvent pinch on iOS Safari and resets zoom when flipping cameras', async () => {
    const back = fakeCamera(false);
    const backTrack = withHardwareZoom(back.getVideoTracks()[0], { min: 1, max: 10, step: 0.1, current: 2 });
    const front = fakeCamera(false);
    withHardwareZoom(front.getVideoTracks()[0], { min: 1, max: 3, step: 0.1, current: 1 });
    getUserMedia.mockResolvedValueOnce(back).mockResolvedValueOnce(front);

    const { container } = render(
      <InlineCameraViewfinder mode="photo" onCapture={vi.fn()} onFallbackNativeCamera={vi.fn()} />
    );
    await pictureArrives(container, 720, 1280);
    const root = container.firstElementChild!;

    fireEvent.touchStart(root, {
      touches: [
        { clientX: 160, clientY: 300 },
        { clientX: 240, clientY: 300 },
      ],
    });
    fireEvent.touchMove(root, {
      touches: [
        { clientX: 120, clientY: 300 },
        { clientX: 280, clientY: 300 },
      ],
    });
    fireEvent.touchEnd(root, { touches: [] });

    await waitFor(() => expect(lastHardwareZoom(backTrack)).toBeCloseTo(4, 1));
    expect(screen.getByTestId('camera-zoom-badge')).toHaveTextContent('2x');

    // Flipping camera resets zoom cleanly back to 1x
    fireEvent.click(screen.getByRole('button', { name: 'Flip camera' }));
    await waitFor(() => expect(container.querySelector('video')!.srcObject).toBe(front));
    await pictureArrives(container, 720, 1280);
    expect(screen.queryByTestId('camera-zoom-badge')).toBeNull();
  });
});
