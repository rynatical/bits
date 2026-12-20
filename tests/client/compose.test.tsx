// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ComposeSheet } from '../../src/components/ComposeSheet.tsx';
import * as mediaAuth from '../../src/utils/mediaAuth.ts';
import { fakeCamera } from './cameraRecorder.ts';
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
  return { ...props, ...view, container: view.baseElement }; // a Talk lies over the app, not in it
}

const postButton = () => screen.getByRole('button', { name: /^Post/ }) as HTMLButtonElement;
const queryPostButton = () => screen.queryByRole('button', { name: /^Post/ });
const tap = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const captionBox = () => screen.queryByRole('textbox', { name: 'Caption' });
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

describe('ComposeSheet for a screen reader', () => {
  it('is a dialog with a name, also after changing to the camera, and gives the focus back', () => {
    const opener = document.body.appendChild(document.createElement('button'));
    opener.focus();
    const { onClose } = renderCompose('discussion');
    const dialog = () => screen.getByRole('dialog', { name: 'New Bit' });
    expect(dialog()).toHaveAttribute('aria-modal', 'true');
    expect(dialog()).toContainElement(screen.getByRole('textbox'));
    expect(screen.getByRole('textbox')).toHaveFocus();

    const photo = screen.getByRole('button', { name: 'Photo' });
    photo.focus();
    fireEvent.click(photo); // which takes this very button away
    expect(dialog()).toContainElement(document.activeElement as HTMLElement);

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    cleanup();
    expect(opener).toHaveFocus();
    opener.remove();
  });

  it('says that it is a video reply', () => {
    renderCompose('video', {
      context: { mode: 'video-reply', replyingTo: { postId: 'p1', authorId: 'kim', authorName: 'Kim', snippet: 'Hello' } },
    });
    expect(screen.getByRole('dialog', { name: 'Video Reply' })).toHaveFocus();
  });
});

describe('ComposeSheet only ever posts something the person captured', () => {
  it.each(['photo', 'video'] as const)('starts a %s post with nothing captured and nothing to post', (mode) => {
    const { container } = renderCompose(mode);

    expect(container.querySelector('img, video')).toBeNull();
    // This browser has no camera: one plain sentence and the ways left, never an empty box
    expect(screen.getByText(/camera can't open inside bits here/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Open phone camera/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Upload' })).toBeInTheDocument();
    expect(screen.getByText(STATUS_TEXT)).toBeInTheDocument();
    expect(container.textContent).not.toMatch(TECHNICAL);
    expect(queryPostButton()).toBeNull();
    expect(captionBox()).toBeNull();
  });

  it('posts the photo that was chosen, and closes only once it is really posted', async () => {
    vi.spyOn(mediaAuth, 'verifyMediaAuthenticity').mockResolvedValue({ ok: true, source: 'phone-camera' });
    vi.spyOn(mediaAuth, 'downscaleImageTo720p').mockResolvedValue('data:image/jpeg;base64,/9j/real');
    const onPublishPhoto = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const { container, onClose } = renderCompose('photo', { onPublishPhoto });

    pickFile(container, 'image/*', new File(['x'], 'photo.heic', { type: 'text/plain' }));
    expect(await screen.findByAltText('Your photo')).toBeInTheDocument();
    expect(container.textContent).not.toMatch(TECHNICAL);
    expect(screen.queryByRole('button', { name: /Upload/i })).toBeNull(); // Retake brings the choice back
    fireEvent.change(captionBox()!, { target: { value: ' Lake ' } });

    fireEvent.click(postButton());
    await waitFor(() => expect(onPublishPhoto).toHaveBeenCalledTimes(1));
    expect(onPublishPhoto.mock.calls[0].slice(0, 2)).toEqual(['data:image/jpeg;base64,/9j/real', 'Lake']);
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
    expect(queryPostButton()).toBeNull();
  });

  it('refuses a video longer than the 30 seconds the app allows', async () => {
    vi.spyOn(mediaAuth, 'verifyMediaAuthenticity').mockResolvedValue({ ok: true, source: 'phone-camera' });
    vi.spyOn(mediaAuth, 'readCapturedVideo').mockResolvedValue({ posterUrl: undefined, durationSec: 48 });
    const { container } = renderCompose('video');

    pickFile(container, 'video/*', new File(['x'], 'long.mp4', { type: 'video/mp4' }));

    expect(await screen.findByText(/up to 30 seconds/i)).toBeInTheDocument();
    expect(queryPostButton()).toBeNull();
  });

  it('posts a captured video as it is, or takes it to the studio with its caption', async () => {
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockReturnValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockReturnValue(undefined);
    vi.spyOn(mediaAuth, 'verifyMediaAuthenticity').mockResolvedValue({ ok: true, source: 'phone-camera' });
    vi.spyOn(mediaAuth, 'readCapturedVideo').mockResolvedValue({ posterUrl: 'data:image/jpeg;base64,/9j/p', durationSec: 11.6 });
    const { container, onOpenVideoStudio, onPublishVideoQuick } = renderCompose('video');

    const file = new File(['x'], 'clip.mp4', { type: 'video/mp4' });
    pickFile(container, 'video/*', file);
    fireEvent.change(await screen.findByRole('textbox', { name: 'Caption' }), { target: { value: 'Waves' } });
    const clip = { videoUrl: 'blob:http://localhost/fake', posterUrl: 'data:image/jpeg;base64,/9j/p', durationSec: 12, file };

    fireEvent.click(screen.getByRole('button', { name: /Video Studio/i }));
    expect(onOpenVideoStudio).toHaveBeenCalledWith({ ...clip, caption: 'Waves', replyingTo: undefined });

    fireEvent.click(postButton());
    await waitFor(() => expect(onPublishVideoQuick).toHaveBeenCalledWith(clip, 'Waves', undefined));
  });

  it('keeps a captured photo while the person looks at another tab', async () => {
    vi.spyOn(mediaAuth, 'verifyMediaAuthenticity').mockResolvedValue({ ok: true, source: 'phone-camera' });
    vi.spyOn(mediaAuth, 'downscaleImageTo720p').mockResolvedValue('data:image/jpeg;base64,/9j/real');
    const { container } = renderCompose('photo');
    pickFile(container, 'image/*', new File(['x'], 'photo.heic', { type: 'text/plain' }));
    await screen.findByAltText('Your photo');

    fireEvent.click(screen.getByRole('button', { name: 'Talk' }));
    expect(screen.queryByAltText('Your photo')).toBeNull();
    expect(postButton().disabled).toBe(true); // nothing said yet
    fireEvent.click(screen.getByRole('button', { name: 'Photo' }));
    expect(screen.getByAltText('Your photo')).toBeInTheDocument();
  });
});

describe('ComposeSheet keeps what is in every tab until it is posted or discarded', () => {
  const dialog = () => screen.queryByRole('alertdialog');
  const type = (text: string) => fireEvent.change(screen.getByRole('textbox'), { target: { value: text } });
  const take = async (container: HTMLElement, kind: 'photo' | 'video') => {
    pickFile(container, `${kind === 'photo' ? 'image' : 'video'}/*`, new File(['x'], 'mine', { type: 'text/plain' }));
    await screen.findByRole('textbox', { name: 'Caption' });
  };

  beforeEach(() => {
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockReturnValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockReturnValue(undefined);
    vi.spyOn(mediaAuth, 'verifyMediaAuthenticity').mockResolvedValue({ ok: true, source: 'phone-camera' });
    vi.spyOn(mediaAuth, 'downscaleImageTo720p').mockResolvedValue('data:image/jpeg;base64,/9j/real');
    vi.spyOn(mediaAuth, 'readCapturedVideo').mockResolvedValue({ posterUrl: 'data:image/jpeg;base64,/9j/p', durationSec: 9 });
  });

  it('asks before a photo is posted without the Talk that is waiting, and "Keep editing" loses nothing', async () => {
    const { container, onPublishPhoto, onClose } = renderCompose('discussion');
    type('A long thought');
    tap('Photo');
    await take(container, 'photo');
    tap(/^Post/);

    expect(dialog()).toHaveAccessibleName('Discard your Talk?');
    expect(dialog()).toHaveTextContent("Only this photo gets posted. Your Talk won't be kept.");
    expect(onPublishPhoto).not.toHaveBeenCalled();
    tap('Keep editing');
    await waitFor(() => expect(dialog()).toBeNull());
    tap('Talk');
    expect(screen.getByRole('textbox')).toHaveValue('A long thought');

    tap('Photo');
    tap(/^Post/);
    tap('Post and discard');
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(onPublishPhoto).toHaveBeenCalledTimes(1);
  });

  it('asks for a voice memo too, also one that was still being recorded', async () => {
    const mic = installFakeMicrophone();
    const { container, onPublishPhoto } = renderCompose('discussion');
    tap(/Record Voice Memo/i);
    await screen.findByText(/Tap to stop/i);
    mic.advance(3000);
    tap('Photo'); // ends the recording and keeps it
    await act(async () => {});
    mic.restore();
    await take(container, 'photo');
    tap(/^Post/);
    expect(dialog()).toHaveAccessibleName('Discard your Talk?');
    expect(onPublishPhoto).not.toHaveBeenCalled();
  });

  it('names everything that would go, and asks once: not again after a failure', async () => {
    const onPublishDiscussion = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const { container, onClose } = renderCompose('photo', { onPublishDiscussion });
    await take(container, 'photo');
    fireEvent.change(captionBox()!, { target: { value: 'Lake' } });
    tap('Video');
    await take(container, 'video');
    tap('Talk');
    type('Hello');
    tap('Post');
    expect(dialog()).toHaveAccessibleName('Discard your photo and video?');
    expect(dialog()).toHaveTextContent("Only this Talk gets posted. Your photo and video won't be kept.");
    tap('Post and discard');
    await waitFor(() => expect(onPublishDiscussion).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(postButton().disabled).toBe(false));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('textbox')).toHaveValue('Hello');
    tap('Post');
    expect(dialog()).toBeNull();
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('asks before the studio too, which only takes the video', async () => {
    const { container, onOpenVideoStudio } = renderCompose('discussion');
    type('A long thought');
    tap('Video');
    await take(container, 'video');
    tap(/Video Studio/);
    expect(dialog()).toHaveAccessibleName('Discard your Talk?');
    expect(dialog()).toHaveTextContent("Only this video goes on to the studio. Your Talk won't be kept.");
    expect(onOpenVideoStudio).not.toHaveBeenCalled();
    tap('Discard and go on');
    expect(onOpenVideoStudio).toHaveBeenCalledTimes(1);
  });

  it('posts at once when the other tabs are empty', async () => {
    const { container, onClose } = renderCompose('discussion');
    tap('Photo');
    await take(container, 'photo');
    tap(/^Post/);
    expect(dialog()).toBeNull();
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });
});

describe('ComposeSheet takes no more words while it is sending', () => {
  // They would not be part of the post, and go away with the sheet
  const never = () => vi.fn(() => new Promise<boolean>(() => {}));

  it('in a Talk', () => {
    renderCompose('discussion', { onPublishDiscussion: never() });
    const box = screen.getByPlaceholderText(/Write a thought/);
    fireEvent.change(box, { target: { value: 'Off it goes' } });
    expect(box).not.toHaveAttribute('readonly');
    fireEvent.click(postButton());
    expect(box).toHaveAttribute('readonly');
  });

  it('in a caption', async () => {
    vi.spyOn(mediaAuth, 'verifyMediaAuthenticity').mockResolvedValue({ ok: true, source: 'phone-camera' });
    vi.spyOn(mediaAuth, 'downscaleImageTo720p').mockResolvedValue('data:image/jpeg;base64,AAAA');
    const { container } = renderCompose('photo', { onPublishPhoto: never() });
    pickFile(container, 'image/*', new File(['x'], 'photo.heic', { type: 'text/plain' }));
    expect(await screen.findByAltText('Your photo')).toBeInTheDocument();
    expect(captionBox()).not.toHaveAttribute('readonly');
    fireEvent.click(postButton());
    expect(captionBox()).toHaveAttribute('readonly');
  });
});

describe('ComposeSheet shows the room that is left instead of cutting', () => {
  it('in a Talk', () => {
    const { onPublishDiscussion } = renderCompose('discussion');
    const type = (length: number) =>
      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'x'.repeat(length) } });
    type(900);
    expect(screen.queryByText(/characters? (left|too many)/)).toBeNull();
    type(1190);
    expect(screen.getByText('10 characters left')).toBeInTheDocument();
    expect(postButton().disabled).toBe(false);
    type(1201);
    expect(screen.getByText('1 character too many')).toBeInTheDocument();
    expect(screen.getByRole('textbox')).toHaveValue('x'.repeat(1201)); // nothing is cut
    expect(postButton().disabled).toBe(true);
    fireEvent.click(postButton());
    expect(onPublishDiscussion).not.toHaveBeenCalled();
  });

  it('in a caption', async () => {
    vi.spyOn(mediaAuth, 'verifyMediaAuthenticity').mockResolvedValue({ ok: true, source: 'phone-camera' });
    vi.spyOn(mediaAuth, 'downscaleImageTo720p').mockResolvedValue('data:image/jpeg;base64,/9j/real');
    const { container } = renderCompose('photo');
    pickFile(container, 'image/*', new File(['x'], 'photo.heic', { type: 'text/plain' }));
    fireEvent.change(await screen.findByRole('textbox', { name: 'Caption' }), { target: { value: 'x'.repeat(402) } });
    expect(screen.getByText('2 characters too many')).toBeInTheDocument();
    expect(postButton().disabled).toBe(true);
    fireEvent.change(captionBox()!, { target: { value: 'x'.repeat(400) } });
    expect(screen.getByText('0 characters left')).toBeInTheDocument();
    expect(postButton().disabled).toBe(false);
  });
});

describe('ComposeSheet opens the camera by itself', () => {
  const open: { video: boolean; audio: boolean; stopped: boolean }[] = [];
  const getUserMedia = vi.fn(async (wanted: MediaStreamConstraints) => {
    const entry = { video: Boolean(wanted.video), audio: Boolean(wanted.audio), stopped: false };
    open.push(entry);
    const camera = fakeCamera(entry.audio);
    camera.tracks[0].stop.mockImplementation(() => (entry.stopped = true));
    return camera as unknown as MediaStream;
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

    // What is already taken is never thrown away by a slip of the thumb
    fireEvent.click(screen.getByRole('button', { name: 'Retake' }));
    expect(screen.getByRole('alertdialog')).toHaveTextContent("Your photo isn't posted yet, and it won't be kept.");
    fireEvent.click(screen.getByRole('button', { name: 'Keep it' }));
    expect(screen.getByAltText('Your photo')).toBeInTheDocument();
    expect(open.every((s) => s.stopped)).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Retake' }));
    fireEvent.click(screen.getAllByRole('button', { name: 'Discard' }).at(-1)!);
    await waitFor(() => expect(open.filter((s) => !s.stopped)).toHaveLength(1));
    expect(screen.queryByAltText('Your photo')).toBeNull();
    expect(queryPostButton()).toBeNull();
  });

  it('says so in one sentence when the camera is refused, with uploading still possible', async () => {
    getUserMedia.mockRejectedValueOnce(new DOMException('no', 'NotAllowedError'));
    renderCompose('photo');

    expect(await screen.findByText(/can't use the camera/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Upload' })).toBeInTheDocument();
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
    expect(screen.queryByText(/caption/i)).toBeNull(); // this server has nothing that could write one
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

  it('keeps what was said when the microphone is taken away, and says why it stopped', async () => {
    const mic = installFakeMicrophone();
    renderCompose('discussion');
    fireEvent.click(screen.getByRole('button', { name: /Record Voice Memo/i }));
    await screen.findByRole('button', { name: /Tap to stop/i });
    await act(async () => mic.advance(3000));
    await act(async () => mic.end());
    expect(screen.getByRole('button', { name: /Remove voice memo/i })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('The microphone stopped');
    expect(mic.stopped).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: /Remove voice memo/i }));
    expect(screen.queryByText(/The microphone stopped/)).toBeNull();
    mic.restore();
  });

  it('lets go of the microphone on Cancel, whether it is recording or only just allowed', async () => {
    const mic = installFakeMicrophone();
    const { onClose, unmount } = renderCompose('discussion');
    fireEvent.click(screen.getByRole('button', { name: /Record Voice Memo/i }));
    await screen.findByRole('button', { name: /Tap to stop/i });
    tap('Cancel');
    tap('Discard');
    expect(onClose).toHaveBeenCalled();
    unmount(); // that is what closing does
    expect(mic.stopped).toBe(true);
    mic.restore();

    const slow = installFakeMicrophone();
    let allow = () => {};
    slow.asksFor(new Promise<void>((resolve) => (allow = resolve)));
    const again = renderCompose('discussion');
    fireEvent.click(screen.getByRole('button', { name: /Record Voice Memo/i }));
    tap('Cancel');
    again.unmount();
    await act(async () => allow());
    expect(slow.stopped).toBe(true);
    expect(slow.isRecording()).toBe(false);
    slow.restore();
  });

  it('does not start to record when you went to another tab before the microphone was allowed', async () => {
    const mic = installFakeMicrophone();
    let allow = () => {};
    mic.asksFor(new Promise<void>((resolve) => (allow = resolve)));
    renderCompose('discussion');
    fireEvent.click(screen.getByRole('button', { name: /Record Voice Memo/i }));
    tap('Photo');
    await act(async () => allow());
    expect(mic.isRecording()).toBe(false);
    expect(mic.stopped).toBe(true);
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
