// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InlineCameraViewfinder } from '../../src/components/InlineCameraViewfinder.tsx';
import { proxyPictureSize, savedPictureSize } from '../../src/utils/pictureShape.ts';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('saved picture size', () => {
  it('saves captures in their own shape, landscape wide enough for a full phone width', () => {
    expect(savedPictureSize({ width: 4032, height: 3024 })).toEqual({ width: 1280, height: 960 });
    expect(savedPictureSize({ width: 3024, height: 4032 })).toEqual({ width: 720, height: 960 });
    expect(savedPictureSize({ width: 640, height: 360 })).toEqual({ width: 640, height: 360 });
    expect(proxyPictureSize({ width: 1920, height: 1080 })).toEqual({ width: 32, height: 18 });
  });
});

describe('recording in the app', () => {
  const track = (kind: string) => ({ kind, stop: vi.fn() });
  const stream = (withSound: boolean) => {
    const audio = withSound ? [track('audio')] : [];
    const video = [track('video')];
    return { getTracks: () => [...video, ...audio], getAudioTracks: () => audio, getVideoTracks: () => video };
  };
  const getUserMedia = vi.fn();

  beforeEach(() => {
    getUserMedia.mockReset();
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
    Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia }, configurable: true });
    Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', { value: null, writable: true, configurable: true });
    URL.createObjectURL = vi.fn(() => 'blob:http://localhost/clip');
  });
  afterEach(() => vi.unstubAllGlobals());

  it('asks for the camera in its own landscape shape, so a phone held sideways is not cut to portrait', async () => {
    getUserMedia.mockResolvedValue(stream(true));
    render(<InlineCameraViewfinder mode="video" onCapture={vi.fn()} onFallbackNativeCamera={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Record video' })).toBeEnabled());
    const asked = getUserMedia.mock.calls[0][0];
    expect(asked.audio).toBe(true);
    expect(asked.video.width.ideal).toBeGreaterThan(asked.video.height.ideal);
    expect(screen.queryByText(/No sound/)).toBeNull();
  });

  it('still records when the microphone is refused, and says there is no sound', async () => {
    getUserMedia.mockImplementation(async (c: MediaStreamConstraints) => {
      if (c.audio) throw new DOMException('denied', 'NotAllowedError');
      return stream(false);
    });
    render(<InlineCameraViewfinder mode="video" onCapture={vi.fn()} onFallbackNativeCamera={vi.fn()} />);
    expect(await screen.findByText(/Microphone is off/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Record video' })).toBeEnabled();
  });

  it('hands over a file labelled with the plain type the server accepts', async () => {
    getUserMedia.mockResolvedValue(stream(true));
    class FakeRecorder {
      static isTypeSupported = () => true;
      state = 'inactive';
      mimeType = 'video/mp4;codecs=avc1.42001f,mp4a.40.2';
      ondataavailable?: (e: { data: Blob }) => void;
      onstop?: () => void;
      start() {
        this.state = 'recording';
      }
      stop() {
        this.state = 'inactive';
        this.ondataavailable?.({ data: new Blob(['clip']) });
        this.onstop?.();
      }
    }
    vi.stubGlobal('MediaRecorder', FakeRecorder);
    const onCapture = vi.fn();
    render(<InlineCameraViewfinder mode="video" onCapture={onCapture} onFallbackNativeCamera={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Record video' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Record video' }));
    fireEvent.click(screen.getByRole('button', { name: 'Stop recording' }));

    expect(onCapture).toHaveBeenCalledWith(expect.objectContaining({ kind: 'video' }));
    const file = vi.mocked(URL.createObjectURL).mock.calls.at(-1)![0] as Blob;
    expect(file.type).toBe('video/mp4');
  });
});
