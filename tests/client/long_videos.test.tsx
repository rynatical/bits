// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ComposeSheet } from '../../src/components/ComposeSheet.tsx';
import { MakeError } from '../../src/studio/engine.ts';
import { makeSmaller } from '../../src/studio/makeSmaller.ts';
import * as mediaAuth from '../../src/utils/mediaAuth.ts';
import type { SendState } from '../../src/utils/useSend.ts';

// Choosing a video from the library in a new bit and in a video reply. Making it smaller is stood in for.
vi.mock('../../src/studio/makeSmaller.ts', () => ({ makeSmaller: vi.fn() }));

type Options = Parameters<typeof makeSmaller>[1];
const making = vi.mocked(makeSmaller);
const MB = 1024 * 1024;
const REPLY = { postId: 'p1', authorName: 'Maya', snippet: 'Look at this' };
const SMALLER = { file: new Blob(['smaller'], { type: 'video/mp4' }), posterUrl: 'data:image/jpeg;base64,/9j/first', durationSec: 12.2 };
const modes = [
  ['a new bit', { mode: 'video' as const }, undefined],
  ['a video reply', { mode: 'video-reply' as const, replyingTo: REPLY }, REPLY],
] as const;

const button = (name: string | RegExp) => screen.queryByRole('button', { name });
const tap = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));

function compose(
  context: React.ComponentProps<typeof ComposeSheet>['context'] = { mode: 'video' },
  sendStatus?: SendState
) {
  const props = {
    context,
    sendStatus,
    onClose: vi.fn(),
    onPublishDiscussion: vi.fn(),
    onPublishPhoto: vi.fn(),
    onPublishVideoQuick: vi.fn().mockResolvedValue(true),
    onOpenVideoStudio: vi.fn(),
  };
  const view = render(<ComposeSheet {...props} />);
  const inputs = [...view.container.querySelectorAll<HTMLInputElement>('input[type="file"]')];
  return { ...props, ...view, upload: inputs.find((i) => !i.hasAttribute('capture'))!, phoneCamera: inputs.find((i) => i.hasAttribute('capture'))! };
}
/** A video from the library with this size and length. */
function video(megabytes: number, durationSec: number): File {
  const file = new File(['x'], 'IMG_1.MOV', { type: 'video/quicktime' });
  Object.defineProperty(file, 'size', { value: megabytes * MB });
  vi.spyOn(mediaAuth, 'readCapturedVideo').mockResolvedValue({ posterUrl: 'data:image/jpeg;base64,/9j/p', durationSec });
  return file;
}
const choose = (input: HTMLInputElement, file: File) => fireEvent.change(input, { target: { files: [file] } });
const caption = () => screen.findByRole('textbox', { name: 'Caption' });

beforeEach(() => {
  let urls = 0;
  URL.createObjectURL = vi.fn((blob: Blob) => (blob === SMALLER.file ? 'blob:smaller' : `blob:clip-${++urls}`));
  URL.revokeObjectURL = vi.fn();
  for (const name of ['play', 'pause', 'load'] as const) vi.spyOn(HTMLMediaElement.prototype, name).mockReturnValue(undefined as never);
  vi.spyOn(mediaAuth, 'verifyMediaAuthenticity').mockResolvedValue({ ok: true, source: 'phone-camera' });
  making.mockReset().mockResolvedValue(SMALLER);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe.each(modes)('a long video in %s', (_where, context, replyingTo) => {
  it('goes to the studio at once, and can never be posted as it is', async () => {
    const { upload, onOpenVideoStudio, onPublishVideoQuick } = compose(context);
    const file = video(200, 64);
    choose(upload, file);
    await waitFor(() => expect(onOpenVideoStudio).toHaveBeenCalledTimes(1));
    expect(onOpenVideoStudio.mock.calls[0][0]).toMatchObject({ file, durationSec: 64, replyingTo });

    // Back from the studio, the way on is the studio again.
    expect(button(/^Post/)).toBeNull();
    fireEvent.change(await caption(), { target: { value: 'Waves' } });
    tap('Choose up to 30 seconds');
    expect(onOpenVideoStudio.mock.calls[1][0]).toMatchObject({ file, caption: 'Waves' });
    expect(onPublishVideoQuick).not.toHaveBeenCalled();
  });

  it('is not offered to "Try again" because something before it could not be sent', async () => {
    const { upload } = compose(context, { kind: 'failed', message: 'No connection.', final: false });
    choose(upload, video(5, 12));
    await waitFor(() => expect(button('Try again')).toBeInTheDocument());
    tap('Retake');
    choose(upload, video(200, 64));
    await waitFor(() => expect(button('Choose up to 30 seconds')).toBeInTheDocument());
    expect(button('Try again')).toBeNull();
  });
});

describe.each(modes)('a short but large video in %s', (_where, context, replyingTo) => {
  it('is made smaller by itself on Post, with progress, and posted', async () => {
    let options!: Options;
    let finish!: () => void;
    making.mockImplementation((_file, given) => {
      options = given;
      return new Promise((resolve) => (finish = () => resolve(SMALLER)));
    });
    const { upload, onOpenVideoStudio, onPublishVideoQuick, onClose } = compose(context);
    const file = video(40, 12);
    choose(upload, file);
    fireEvent.change(await caption(), { target: { value: 'Waves' } });
    expect(making).not.toHaveBeenCalled();

    const post = screen.getByRole('button', { name: 'Post' });
    // Two taps before the screen could change.
    act(() => {
      post.click();
      post.click();
    });
    expect(making).toHaveBeenCalledTimes(1);
    expect(making.mock.calls[0][0]).toBe(file);
    expect(screen.getByRole('dialog', { name: 'Getting your video ready' })).toBeInTheDocument();
    act(() => options.onProgress(0.42));
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '42');

    await act(async () => finish());
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(onPublishVideoQuick).toHaveBeenCalledTimes(1);
    expect(onPublishVideoQuick).toHaveBeenCalledWith(
      { videoUrl: 'blob:smaller', posterUrl: SMALLER.posterUrl, durationSec: 12 },
      'Waves',
      replyingTo
    );
    expect(onOpenVideoStudio).not.toHaveBeenCalled();
  });
});

const progressDialog = () =>
  screen.queryByRole('dialog', { name: /Getting your video ready|play the sound|not ready yet/i });

describe('making a large video smaller', () => {
  async function chosen() {
    const view = compose();
    choose(view.upload, video(40, 12));
    fireEvent.change(await caption(), { target: { value: 'Waves' } });
    return view;
  }

  it('can be cancelled, and then nothing is posted and nothing is lost', async () => {
    making.mockImplementationOnce(
      (_file, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new MakeError('cancelled'))))
    );
    const { onPublishVideoQuick, onClose } = await chosen();
    tap('Post');
    fireEvent.click(within(progressDialog()!).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(progressDialog()).toBeNull());
    expect(onPublishVideoQuick).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(await caption()).toHaveValue('Waves');

    tap('Post');
    await waitFor(() => expect(onPublishVideoQuick).toHaveBeenCalledTimes(1));
  });

  it('is not done again when only the sending failed', async () => {
    const { onPublishVideoQuick, onClose } = await chosen();
    onPublishVideoQuick.mockResolvedValueOnce(false);
    tap('Post');
    await waitFor(() => expect(onPublishVideoQuick).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(button('Post')).toBeEnabled());
    expect(onClose).not.toHaveBeenCalled();
    tap('Post');
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(making).toHaveBeenCalledTimes(1);
    expect(onPublishVideoQuick.mock.calls[1][0].videoUrl).toBe('blob:smaller');
  });

  it('says in plain words when the phone stopped it', async () => {
    making.mockRejectedValueOnce(new MakeError('left'));
    const { onPublishVideoQuick } = await chosen();
    tap('Post');
    expect(await screen.findByText(/stay open on your screen/)).toBeInTheDocument();
    tap('OK');
    await waitFor(() => expect(progressDialog()).toBeNull());
    expect(onPublishVideoQuick).not.toHaveBeenCalled();
    expect(button('Post')).toBeEnabled();
  });

  it.each([
    [new MakeError('broken', { trackId: 'main', goodSec: 4.9 }), /damaged after 4\.9 seconds.*Video Studio/],
    [new MakeError('incomplete'), /part of the picture or the sound was missing/],
  ])('posts nothing that is not whole, and says why (%s)', async (problem, words) => {
    making.mockRejectedValueOnce(problem);
    const { onPublishVideoQuick } = await chosen();
    tap('Post');
    expect(await screen.findByText(words)).toBeInTheDocument();
    expect(onPublishVideoQuick).not.toHaveBeenCalled();
  });

  it('asks before posting a video without its sound', async () => {
    making.mockImplementation(async (_file, { goOnWithoutSound }) => {
      if (!(await goOnWithoutSound())) throw new MakeError('cancelled');
      return SMALLER;
    });
    const { onPublishVideoQuick } = await chosen();
    tap('Post');
    expect(await screen.findByText(/can't play (its|the) sound/)).toBeInTheDocument();
    fireEvent.click(within(progressDialog()!).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(progressDialog()).toBeNull());
    expect(onPublishVideoQuick).not.toHaveBeenCalled();

    tap('Post');
    fireEvent.click(await screen.findByRole('button', { name: 'Post without sound' }));
    await waitFor(() => expect(onPublishVideoQuick).toHaveBeenCalledTimes(1));
  });

  it('is stopped when the screen goes away', async () => {
    let signal!: AbortSignal;
    making.mockImplementation((_file, options) => {
      signal = options.signal;
      return new Promise(() => {});
    });
    const { unmount } = await chosen();
    tap('Post');
    unmount();
    expect(signal.aborted).toBe(true);
  });

  it('is not done to a video that is small enough already', async () => {
    const { upload, onPublishVideoQuick } = compose();
    choose(upload, video(9, 12));
    await caption();
    tap('Post');
    await waitFor(() => expect(onPublishVideoQuick.mock.calls[0][0].videoUrl).toBe('blob:clip-1'));
    expect(making).not.toHaveBeenCalled();
  });
});

describe('a video from somewhere else', () => {
  // On a computer, and on some phones, the input for the phone's camera lets any file be picked.
  it.each(['upload', 'phoneCamera'] as const)('never reaches the studio or Post, chosen through %s', async (way) => {
    vi.mocked(mediaAuth.verifyMediaAuthenticity).mockResolvedValue({ ok: false, reason: "Downloaded videos can't be shared here." });
    const view = compose();
    choose(view[way], video(200, 64));
    expect(await screen.findByText(/Downloaded videos can't be shared/)).toBeInTheDocument();
    expect(view.onOpenVideoStudio).not.toHaveBeenCalled();
    expect(button(/^Post|Choose/)).toBeNull();
  });
});

describe('a chosen clip', () => {
  it('is let go of when it is replaced, and when the sheet closes', async () => {
    const { upload, unmount } = compose();
    choose(upload, video(5, 12));
    await caption();
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
    tap('Retake');
    tap('Discard');
    await waitFor(() => expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:clip-1'));
    choose(document.querySelector<HTMLInputElement>('input[type="file"]:not([capture])')!, video(5, 12));
    await caption();
    unmount();
    expect(URL.revokeObjectURL).toHaveBeenLastCalledWith('blob:clip-2');
  });

  it('is let go of when it was chosen for a photo', async () => {
    const { upload } = compose({ mode: 'photo' });
    choose(upload, video(5, 12));
    await screen.findByText('This is a video');
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:clip-1');
  });
});
