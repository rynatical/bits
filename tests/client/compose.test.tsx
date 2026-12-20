// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ComposeSheet } from '../../src/components/ComposeSheet.tsx';
import * as mediaAuth from '../../src/utils/mediaAuth.ts';
import { installFakeMicrophone } from './fakeMedia.ts';

const STATUS_TEXT = 'Only live camera captures, phone camera, or Bits exported media allowed.';
const TECHNICAL = /720p|med-light|\bKB\b|\bMB\b|EXIF|metadata|signature|demo|test |sample/i;

function renderCompose(mode: 'discussion' | 'photo' | 'video', overrides: Record<string, unknown> = {}) {
  const props = {
    context: { mode },
    onClose: vi.fn(),
    onPublishDiscussion: vi.fn().mockResolvedValue(true),
    onPublishPhoto: vi.fn().mockResolvedValue(true),
    onPublishVideoQuick: vi.fn().mockResolvedValue(true),
    onOpenVideoStudio: vi.fn(),
    ...overrides,
  };
  const view = render(<ComposeSheet {...(props as React.ComponentProps<typeof ComposeSheet>)} />);
  return { ...props, ...view };
}

const postButton = () => screen.getByRole('button', { name: /^Post/ }) as HTMLButtonElement;
const pickFile = (container: HTMLElement, accept: string, file: File) => {
  const input = container.querySelector(`input[type="file"][accept="${accept}"]:not([capture])`) as HTMLInputElement;
  fireEvent.change(input, { target: { files: [file] } });
};

beforeEach(() => {
  URL.createObjectURL = vi.fn(() => 'blob:http://localhost/fake');
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('ComposeSheet only ever posts something the person captured', () => {
  it.each(['photo', 'video'] as const)('starts a %s post with nothing captured and nothing to post', (mode) => {
    const { container, onPublishPhoto, onPublishVideoQuick } = renderCompose(mode);

    expect(container.querySelector('img, video')).toBeNull();
    // This browser has no camera: one plain sentence and the ways left, never an empty box
    expect(screen.getByText(/camera can't open inside bits here/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Open phone camera/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: new RegExp(`Upload ${mode}`, 'i') })).toBeInTheDocument();
    expect(screen.getByText(STATUS_TEXT)).toBeInTheDocument();
    expect(container.textContent).not.toMatch(TECHNICAL);
    expect(postButton().disabled).toBe(true);
    fireEvent.click(postButton());
    expect(onPublishPhoto).not.toHaveBeenCalled();
    expect(onPublishVideoQuick).not.toHaveBeenCalled();
  });

  it('posts the photo that was chosen, and closes only once it is really posted', async () => {
    vi.spyOn(mediaAuth, 'verifyMediaAuthenticity').mockResolvedValue({ ok: true, source: 'phone-camera' });
    vi.spyOn(mediaAuth, 'downscaleImageTo720p').mockResolvedValue('data:image/jpeg;base64,/9j/real');
    const onPublishPhoto = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const { container, onClose } = renderCompose('photo', { onPublishPhoto });

    pickFile(container, 'image/*', new File(['x'], 'photo.heic', { type: 'text/plain' }));
    await waitFor(() => expect(postButton().disabled).toBe(false));
    expect(container.textContent).not.toMatch(TECHNICAL);

    fireEvent.click(postButton());
    await waitFor(() => expect(onPublishPhoto).toHaveBeenCalledTimes(1));
    expect(onPublishPhoto.mock.calls[0][0]).toBe('data:image/jpeg;base64,/9j/real');
    await waitFor(() => expect(postButton().disabled).toBe(false));
    expect(onClose).not.toHaveBeenCalled(); // the upload failed: keep the photo so it can be retried

    fireEvent.click(postButton());
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('explains in plain words why a picked file was refused, and still has nothing to post', async () => {
    const { container } = renderCompose('photo');
    const png = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a])], 'shot.png', { type: 'image/png' });

    pickFile(container, 'image/*', png);

    expect(await screen.findByText(/Screenshots can't be shared/i)).toBeInTheDocument();
    expect(container.textContent).not.toMatch(TECHNICAL);
    expect(postButton().disabled).toBe(true);
  });

  it('refuses a video longer than the 30 seconds the app allows', async () => {
    vi.spyOn(mediaAuth, 'verifyMediaAuthenticity').mockResolvedValue({ ok: true, source: 'phone-camera' });
    vi.spyOn(mediaAuth, 'readCapturedVideo').mockResolvedValue({ posterUrl: undefined, durationSec: 48 });
    const { container } = renderCompose('video');

    pickFile(container, 'video/*', new File(['x'], 'long.mp4', { type: 'video/mp4' }));

    expect(await screen.findByText(/up to 30 seconds/i)).toBeInTheDocument();
    expect(postButton().disabled).toBe(true);
  });
});

describe('ComposeSheet opens the camera by itself', () => {
  const open: { video: boolean; audio: boolean; stopped: boolean }[] = [];
  const getUserMedia = vi.fn(async (wanted: MediaStreamConstraints) => {
    const entry = { video: Boolean(wanted.video), audio: Boolean(wanted.audio), stopped: false };
    open.push(entry);
    return {
      getTracks: () => [{ stop: () => (entry.stopped = true) }],
      getAudioTracks: () => [{}],
      getVideoTracks: () => [{ addEventListener: () => {} }],
    } as unknown as MediaStream;
  });

  beforeEach(() => {
    open.length = 0;
    getUserMedia.mockClear();
    Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
    Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia }, configurable: true });
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockReturnValue(undefined);
  });
  afterEach(() => {
    Object.defineProperty(window, 'isSecureContext', { value: undefined, configurable: true });
    Object.defineProperty(navigator, 'mediaDevices', { value: undefined, configurable: true });
  });

  it('is ready on both tabs without a tap, and only one camera is ever on', async () => {
    const { unmount } = renderCompose('video');
    const shutter = () => screen.getByRole('button', { name: /^(Record video|Snap photo)$/ }) as HTMLButtonElement;
    await waitFor(() => expect(open).toHaveLength(1));
    expect(shutter()).toHaveAccessibleName('Record video');
    expect(open).toEqual([{ video: true, audio: true, stopped: false }]);

    fireEvent.click(screen.getByRole('button', { name: 'Photo' }));
    await waitFor(() => expect(open).toHaveLength(2));
    expect(open).toEqual([
      { video: true, audio: true, stopped: true },
      { video: true, audio: false, stopped: false },
    ]);
    expect(shutter()).toHaveAccessibleName('Snap photo');

    fireEvent.click(screen.getByRole('button', { name: 'Talk' }));
    expect(open.every((s) => s.stopped)).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Video' }));
    await waitFor(() => expect(open).toHaveLength(3));
    unmount();
    expect(open.every((s) => s.stopped)).toBe(true);
  });

  it('turns the camera off for an uploaded photo and on again for a retake', async () => {
    vi.spyOn(mediaAuth, 'verifyMediaAuthenticity').mockResolvedValue({ ok: true, source: 'phone-camera' });
    vi.spyOn(mediaAuth, 'downscaleImageTo720p').mockResolvedValue('data:image/jpeg;base64,/9j/real');
    const { container } = renderCompose('photo');
    await waitFor(() => expect(open).toHaveLength(1));

    pickFile(container, 'image/*', new File(['x'], 'photo.heic', { type: 'text/plain' }));
    expect(await screen.findByAltText('Your photo')).toBeInTheDocument();
    expect(open.every((s) => s.stopped)).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: /Retake Photo/i }));
    await waitFor(() => expect(open.filter((s) => !s.stopped)).toHaveLength(1));
    expect(screen.queryByAltText('Your photo')).toBeNull();
    expect(postButton().disabled).toBe(true);
  });

  it('says so in one sentence when the camera is refused, with uploading still possible', async () => {
    getUserMedia.mockRejectedValueOnce(new DOMException('no', 'NotAllowedError'));
    renderCompose('photo');

    expect(await screen.findByText(/can't use the camera/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Upload Photo/i })).toBeInTheDocument();
  });
});

describe('ComposeSheet voice memo records the microphone', () => {
  it('attaches the recording itself, with no invented words', async () => {
    const mic = installFakeMicrophone();
    const { onPublishDiscussion } = renderCompose('discussion');

    fireEvent.click(screen.getByRole('button', { name: /Record Voice Memo/i }));
    const stop = await screen.findByRole('button', { name: /Tap to stop/i });
    await act(async () => mic.advance(3000));
    fireEvent.click(stop);

    await screen.findByRole('button', { name: /Remove voice memo/i });
    expect(screen.getByText(/caption is added after you post/i)).toBeInTheDocument();
    expect(vi.mocked(URL.createObjectURL).mock.calls[0][0]).toMatchObject({ type: 'audio/mp4' }); // no codec list
    fireEvent.click(postButton());
    await waitFor(() => expect(onPublishDiscussion).toHaveBeenCalledTimes(1));
    const [text, memo] = onPublishDiscussion.mock.calls[0];
    expect(text).toBe('');
    expect(memo.audioUrl).toBe('blob:http://localhost/fake');
    expect(memo.durationSec).toBe(3);
    expect(memo).not.toHaveProperty('autoCaption');
    expect(mic.stopped).toBe(true); // the microphone is released
    mic.restore();
  });

  it('says so when the microphone is not allowed instead of pretending to record', async () => {
    const mic = installFakeMicrophone({ denied: true });
    renderCompose('discussion');

    fireEvent.click(screen.getByRole('button', { name: /Record Voice Memo/i }));

    expect(await screen.findByText(/Allow the microphone/i)).toBeInTheDocument();
    expect(postButton().disabled).toBe(true);
    mic.restore();
  });

  it('says so when there is no microphone at all', async () => {
    const mic = installFakeMicrophone({ missing: true });
    renderCompose('discussion');

    fireEvent.click(screen.getByRole('button', { name: /Record Voice Memo/i }));

    expect(await screen.findByText(/no microphone/i)).toBeInTheDocument();
    mic.restore();
  });

  it('keeps nothing from a tap shorter than a second', async () => {
    const mic = installFakeMicrophone();
    renderCompose('discussion');

    fireEvent.click(screen.getByRole('button', { name: /Record Voice Memo/i }));
    const stop = await screen.findByRole('button', { name: /Tap to stop/i });
    await act(async () => mic.advance(400));
    fireEvent.click(stop);

    expect(await screen.findByText(/too short/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Remove voice memo/i })).toBeNull();
    expect(postButton().disabled).toBe(true);
    expect(mic.stopped).toBe(true);
    mic.restore();
  });

  it('throws the recording away and frees the microphone when the sheet is left', async () => {
    const mic = installFakeMicrophone();
    const { unmount, onPublishDiscussion } = renderCompose('discussion');

    fireEvent.click(screen.getByRole('button', { name: /Record Voice Memo/i }));
    await screen.findByRole('button', { name: /Tap to stop/i });
    await act(async () => mic.advance(3000));
    unmount();

    expect(mic.stopped).toBe(true);
    expect(onPublishDiscussion).not.toHaveBeenCalled();
    mic.restore();
  });
});
