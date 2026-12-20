// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ComposeSheet } from '../../src/components/ComposeSheet.tsx';
import { PromptAnswerSheet } from '../../src/components/PromptAnswerSheet.tsx';
import { fakeCamera, FakeRecorder, FakeStream } from './cameraRecorder.ts';

const compose = (context: object) => (
  <ComposeSheet
    {...({ context, onClose: vi.fn(), onPublishDiscussion: vi.fn(), onPublishPhoto: vi.fn(), onPublishVideoQuick: vi.fn(), onOpenVideoStudio: vi.fn() } as unknown as React.ComponentProps<typeof ComposeSheet>)}
  />
);
const prompt = (mode: 'answer' | 'reply') => (
  <PromptAnswerSheet
    {...({ mode, question: 'What now?', expiresAt: Date.now() + 600_000, onClose: vi.fn(), onSeeAnswers: vi.fn(), onCaptureComplete: vi.fn(), onShowToast: vi.fn() } as unknown as React.ComponentProps<typeof PromptAnswerSheet>)}
  />
);

describe('the microphone is lost while recording', () => {
  let camera = fakeCamera(true);
  beforeEach(() => {
    FakeRecorder.reset();
    vi.stubGlobal('MediaRecorder', FakeRecorder);
    vi.stubGlobal('MediaStream', FakeStream);
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
    Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: async (c: MediaStreamConstraints) => (camera = fakeCamera(Boolean(c.audio))) }, configurable: true });
    Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', { value: null, writable: true, configurable: true });
    URL.createObjectURL = vi.fn(() => 'blob:http://localhost/clip');
    URL.revokeObjectURL = vi.fn();
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it.each([
    ['a video', () => compose({ mode: 'video' })],
    ['a video reply', () => compose({ mode: 'video-reply', replyingTo: { postId: 'p1', authorId: 'kim', authorName: 'Kim', snippet: 'Hi' } })],
    ['an answer to the Daily Prompt', () => prompt('answer')],
    ['a reply to an answer', () => prompt('reply')],
  ])('%s is offered up to there, with the reason', async (_, open) => {
    render(open());
    const tab = screen.queryByRole('button', { name: 'Video' });
    if (tab) fireEvent.click(tab);
    const picture = await waitFor(() => {
      const video = document.querySelector('video')!;
      expect(video.srcObject).toBe(camera);
      expect(camera.getAudioTracks()).not.toHaveLength(0);
      return video;
    });
    Object.defineProperty(picture, 'videoWidth', { value: 720, configurable: true });
    Object.defineProperty(picture, 'videoHeight', { value: 1280, configurable: true });
    fireEvent.loadedMetadata(picture);
    fireEvent.click(screen.getByRole('button', { name: 'Record video' }));
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 2000);
    act(() => camera.getAudioTracks()[0].end());
    expect(await screen.findByText('The recording ended because the microphone stopped.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retake' })).toBeInTheDocument();
  });
});
