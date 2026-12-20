// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CommentsSheet } from '../../src/components/CommentsSheet.tsx';
import { ComposeSheet } from '../../src/components/ComposeSheet.tsx';
import type { InlineCameraViewfinder } from '../../src/components/InlineCameraViewfinder.tsx';
import { ProfileView } from '../../src/components/ProfileView.tsx';
import { PromptAnswerSheet } from '../../src/components/PromptAnswerSheet.tsx';
import { bitsApi } from '../../src/api/client.ts';
import { clearDrafts } from '../../src/utils/drafts.ts';
import * as mediaAuth from '../../src/utils/mediaAuth.ts';
import type { Friend } from '../../src/types.ts';
import { installFakeMicrophone } from './fakeMedia.ts';

const PHOTO = 'data:image/jpeg;base64,/9j/real';

/** The camera itself is tested in inline_camera.test.tsx. Here it only has to hand over a capture. */
vi.mock('../../src/components/InlineCameraViewfinder.tsx', () => ({
  canUseInlineCamera: () => true,
  InlineCameraViewfinder: ({
    mode,
    onCapture,
    onRecordingChange,
    onUpload,
    heading,
  }: React.ComponentProps<typeof InlineCameraViewfinder>) => (
    <div data-testid="camera">
      {heading}
      <button onClick={() => onCapture({ kind: 'photo', mediaUrl: PHOTO, proxyDataUrl: PHOTO })}>take {mode}</button>
      <button onClick={() => onRecordingChange?.(true)}>start recording</button>
      <button onClick={() => onRecordingChange?.(false)}>stop recording</button>
      {onUpload && <button onClick={onUpload}>Upload</button>}
    </div>
  ),
}));

const tap = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const button = (name: string | RegExp) => screen.queryByRole('button', { name });

beforeEach(() => {
  URL.createObjectURL = vi.fn(() => 'blob:http://localhost/fake');
  URL.revokeObjectURL = vi.fn();
  clearDrafts();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function compose(mode: 'discussion' | 'photo' | 'video', over: Record<string, unknown> = {}) {
  const props = {
    context: { mode },
    onClose: vi.fn(),
    onPublishDiscussion: vi.fn().mockResolvedValue(true),
    onPublishPhoto: vi.fn().mockResolvedValue(true),
    onPublishVideoQuick: vi.fn().mockResolvedValue(true),
    onOpenVideoStudio: vi.fn(),
    ...over,
  };
  return { ...props, ...render(<ComposeSheet {...(props as React.ComponentProps<typeof ComposeSheet>)} />) };
}

describe('making a new bit', () => {
  it('closes at once when there is nothing to lose', () => {
    const { onClose } = compose('photo');
    tap('Cancel');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('asks before typed words are lost, and keeps them if the person stays', async () => {
    const { onClose } = compose('discussion');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'A long thought' } });

    tap('Cancel');
    expect(onClose).not.toHaveBeenCalled();
    tap('Keep editing');
    await waitFor(() => expect(button('Discard')).toBeNull());
    expect(screen.getByRole('textbox')).toHaveValue('A long thought');

    await new Promise((done) => setTimeout(done, 550)); // sooner, it is the rest of a double tap
    fireEvent.click(document.body.lastElementChild!); // beside the sheet
    expect(onClose).not.toHaveBeenCalled();
    tap('Discard');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('asks before a photo is lost, also from another tab', () => {
    const { onClose } = compose('photo');
    tap('take photo');
    tap('Talk');
    tap('Cancel');
    expect(onClose).not.toHaveBeenCalled();
    tap('Discard');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('leaves only the camera on screen while recording', () => {
    compose('video');
    tap('start recording');
    expect(button('Cancel')).toBeNull();
    expect(button('Talk')).toBeNull();
    tap('stop recording');
    expect(button('Cancel')).not.toBeNull();
    expect(button('Talk')).not.toBeNull();
  });

  it('posts once, however often Post is tapped', async () => {
    const { onPublishPhoto, onClose } = compose('photo');
    tap('take photo');
    const post = screen.getByRole('button', { name: 'Post' });
    fireEvent.click(post);
    fireEvent.click(post);
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(onPublishPhoto).toHaveBeenCalledTimes(1);
  });

  it('posts words once, however often Post is tapped', async () => {
    const { onPublishDiscussion, onClose } = compose('discussion');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Dinner?' } });
    const post = screen.getByRole('button', { name: 'Post' });
    fireEvent.click(post);
    fireEvent.click(post);
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(onPublishDiscussion).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['cannot be read', () => vi.spyOn(mediaAuth, 'verifyMediaAuthenticity').mockRejectedValue(new Error('NotReadableError'))],
    ['cannot be shown on this phone', () => vi.spyOn(mediaAuth, 'downscaleImageTo720p').mockResolvedValue('blob:http://localhost/raw')],
  ])('says so when a chosen photo %s, instead of waiting forever', async (_why, breakIt) => {
    vi.spyOn(mediaAuth, 'verifyMediaAuthenticity').mockResolvedValue({ ok: true, source: 'phone-camera' });
    breakIt();
    const { container } = compose('photo');
    const input = container.querySelector('input[type="file"]:not([capture])') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(['x'], 'a.heic')] } });

    expect(await screen.findByText(/this photo can't be opened/i)).toBeInTheDocument();
    expect(button('Post')).toBeNull();
  });
});

describe('answering the Daily Prompt', () => {
  const sheet = (over: Record<string, unknown> = {}) => {
    const props = {
      mode: 'answer' as const,
      question: 'What is in front of you?',
      expiresAt: Date.now() + 60_000,
      onClose: vi.fn(),
      onSeeAnswers: vi.fn(),
      onCaptureComplete: vi.fn().mockResolvedValue(true),
      ...over,
    };
    return { ...props, ...render(<PromptAnswerSheet {...props} />) };
  };

  it('asks before a capture is lost', () => {
    const { onClose } = sheet();
    expect(screen.getByText('What is in front of you?')).toBeInTheDocument();
    tap('take photo');
    expect(button('Video')).toBeNull(); // switching would have thrown the photo away
    tap('Close');
    expect(onClose).not.toHaveBeenCalled();
    tap('Discard');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('sends once, and keeps the capture when it could not be sent', async () => {
    const { onCaptureComplete, onClose } = sheet({ onCaptureComplete: vi.fn().mockResolvedValue(false) });
    tap('take photo');
    const post = screen.getByRole('button', { name: /^Post/ });
    fireEvent.click(post);
    fireEvent.click(post);
    await waitFor(() => expect(button('Post')).not.toBeNull());
    expect(onCaptureComplete).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByAltText('Your photo')).toBeInTheDocument();
  });

  it('clears everything but the camera away while recording', () => {
    sheet();
    tap('Video');
    tap('start recording');
    expect(button('Close')).toBeNull();
    expect(button('Video')).toBeNull();
  });
});

const you: Friend = {
  id: 'me', handle: 'me', name: 'Sam', firstName: 'You', initials: 'S', bio: 'Old words', avatarGradient: '#222',
  metViaNfcDate: '', mutualFriendIds: [], isYou: true,
};

describe('comments', () => {
  const comments = (postId: string, onAddReply = vi.fn().mockResolvedValue(true)) => {
    const onClose = vi.fn();
    const view = render(
      <CommentsSheet
        draftKey={postId}
        authorFirstName="Kim"
        replies={[]}
        friendsMap={{ me: you }}
        onClose={onClose}
        onSelectFriend={vi.fn()}
        onAddReply={onAddReply}
        onShowToast={vi.fn()}
      />
    );
    return { ...view, onClose };
  };
  const box = () => screen.getByPlaceholderText(/Add a comment/i);

  it('has the unsent words again when the same comments are reopened', async () => {
    const first = comments('p1');
    fireEvent.change(box(), { target: { value: 'half a tho' } });
    first.unmount();

    const other = comments('p2');
    expect(box()).toHaveValue('');
    other.unmount();

    const again = comments('p1');
    expect(box()).toHaveValue('half a tho');
    tap('Post comment');
    await waitFor(() => expect(box()).toHaveValue(''));
    again.unmount();
    comments('p1');
    expect(box()).toHaveValue('');
  });

  it('sends a comment once, however often the button is tapped', async () => {
    const onAddReply = vi.fn().mockResolvedValue(true);
    comments('p3', onAddReply);
    fireEvent.change(box(), { target: { value: 'Yes!' } });
    const send = screen.getByRole('button', { name: 'Post comment' });
    fireEvent.click(send);
    fireEvent.click(send);
    await waitFor(() => expect(box()).toHaveValue(''));
    expect(onAddReply).toHaveBeenCalledTimes(1);
  });

  it('asks before a running recording is lost', async () => {
    const mic = installFakeMicrophone();
    const { onClose } = comments('p1');
    tap('Record voice comment');
    await screen.findByRole('button', { name: 'Stop voice comment' });
    tap('Close comments');
    expect(onClose).not.toHaveBeenCalled();
    tap('Discard');
    expect(onClose).toHaveBeenCalledTimes(1);
    mic.restore();
  });
});

describe('editing your profile', () => {
  const profile = () =>
    render(
      <ProfileView
        profile={you}
        isOwnProfile
        friendsMap={{ me: you }}
        onSelectFriend={vi.fn()}
        onUpdateProfile={vi.fn().mockResolvedValue(true)}
        onShowToast={vi.fn()}
      />
    );
  const about = () => screen.queryByRole('textbox', { name: 'About you' });

  it('never cuts your words off, and waits with saving while they are too long', async () => {
    vi.spyOn(bitsApi, 'getPostsBy').mockResolvedValue({ posts: [], nextCursor: null, hasMore: false, counts: { bits: 0, talk: 0 } });
    profile();
    tap('Edit profile');
    fireEvent.change(about()!, { target: { value: 'a'.repeat(225) } });
    expect(about()).toHaveValue('a'.repeat(225));
    expect(screen.getByText('5 characters too many')).toBeInTheDocument();
    expect(button('Save')).toBeDisabled();
    fireEvent.change(about()!, { target: { value: 'Short' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Right now' }), { target: { value: 'a'.repeat(41) } });
    expect(screen.getByText('1 character too many')).toBeInTheDocument();
    expect(button('Save')).toBeDisabled();
    await act(async () => {});
  });

  it('keeps unsaved words while the person looks at another page, and asks before dropping them', async () => {
    vi.spyOn(bitsApi, 'getPostsBy').mockResolvedValue({ posts: [], nextCursor: null, hasMore: false, counts: { bits: 0, talk: 0 } });
    const first = profile();
    tap('Edit profile');
    tap('Cancel'); // nothing changed
    expect(about()).toBeNull();
    tap('Edit profile');
    fireEvent.change(about()!, { target: { value: 'New words' } });
    await act(async () => {});
    first.unmount();

    profile();
    expect(about()).toHaveValue('New words');
    tap('Cancel');
    expect(about()).toHaveValue('New words');
    tap('Discard');
    expect(about()).toBeNull();
    expect(screen.getByText('Old words')).toBeInTheDocument();
    await act(async () => {});
  });
});
