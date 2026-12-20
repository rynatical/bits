// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DailyPromptViewer } from '../../src/components/DailyPromptViewer.tsx';
import type { InlineCameraViewfinder } from '../../src/components/InlineCameraViewfinder.tsx';
import { PromptAnswerSheet } from '../../src/components/PromptAnswerSheet.tsx';
import * as phone from '../../src/utils/saveToPhone.ts';
import type { Friend, PromptResponse } from '../../src/types.ts';

const PICTURE = 'data:image/jpeg;base64,/9j/real';

/** The camera itself is tested in inline_camera.test.tsx. Here it only has to hand over a capture. */
vi.mock('../../src/components/InlineCameraViewfinder.tsx', () => ({
  canUseInlineCamera: () => true,
  InlineCameraViewfinder: ({ mode, onCapture }: React.ComponentProps<typeof InlineCameraViewfinder>) => (
    <button onClick={() => onCapture({ kind: 'photo', mediaUrl: PICTURE, proxyDataUrl: PICTURE })}>take {mode}</button>
  ),
}));

const friend = (id: string, firstName: string, isYou = false): Friend => ({
  id,
  handle: id,
  name: firstName,
  firstName,
  initials: firstName[0],
  bio: '',
  avatarGradient: '#222',
  metViaNfcDate: '',
  mutualFriendIds: [],
  isYou,
});
const FRIENDS = { me: friend('me', 'You', true), ana: friend('ana', 'Ana') };
const ANSWER: PromptResponse = {
  id: 'r1',
  authorId: 'ana',
  mediaType: 'photo',
  mediaUrl: '/media/r1.jpg',
  timestamp: '3m ago',
  isOwnPost: false,
  visualReplies: [],
};

function renderViewer(opts: { minutesLeft: number; answered?: boolean; responses?: PromptResponse[]; replyId?: string }) {
  const onOpenVisualReply = vi.fn();
  const onOpenPromptAnswer = vi.fn();
  const onShowToast = vi.fn();
  render(
    <DailyPromptViewer
      prompt={{
        id: 'p1',
        question: 'What is in front of you?',
        locked: opts.minutesLeft > 0 && !opts.answered,
        answeredBy: ['ana'],
        responses: opts.minutesLeft > 0 && !opts.answered ? [] : opts.responses ?? [ANSWER],
      }}
      initialIndex={0}
      initialReplyId={opts.replyId}
      friendsMap={FRIENDS}
      hasUserAnswered={opts.answered ?? false}
      expiresAt={Date.now() + opts.minutesLeft * 60_000}
      onClose={vi.fn()}
      onSelectFriend={vi.fn()}
      onOpenPromptAnswer={onOpenPromptAnswer}
      onOpenVisualReply={onOpenVisualReply}
      onShowToast={onShowToast}
    />
  );
  return { onOpenVisualReply, onOpenPromptAnswer, onShowToast };
}
const answerButton = () => screen.queryByRole('button', { name: /capture now/i });
const replyButton = () => screen.queryByRole('button', { name: /reply with photo \/ video/i });

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('Daily Prompt: ten minutes to answer, no late answers', () => {
  it('asks for an answer first while the window is open', () => {
    const { onOpenPromptAnswer } = renderViewer({ minutesLeft: 5 });

    expect(replyButton()).toBeNull();
    fireEvent.click(answerButton()!);
    expect(onOpenPromptAnswer).toHaveBeenCalledTimes(1);
  });

  it('shows the whole question above an answer', () => {
    renderViewer({ minutesLeft: -1 });
    expect(screen.getByText('What is in front of you?').className).not.toMatch(/truncate|line-clamp|nowrap/);
  });

  it('lets someone who missed it look and reply, but not answer', () => {
    const { onOpenVisualReply } = renderViewer({ minutesLeft: -1 });

    expect(answerButton()).toBeNull();
    expect(screen.getByText(/you missed the 10 minutes/i)).toBeInTheDocument();
    fireEvent.click(replyButton()!);
    expect(onOpenVisualReply).toHaveBeenCalledWith(ANSWER, 'Ana');
  });

  it('shows someone who answered no such line, and they can reply too', () => {
    renderViewer({ minutesLeft: -1, answered: true });

    expect(screen.queryByText(/you missed/i)).toBeNull();
    expect(replyButton()).not.toBeNull();
  });

  it('says nobody answered in time, without offering a late answer', () => {
    renderViewer({ minutesLeft: -1, responses: [] });

    expect(screen.getByText(/no one in your circle answered/i)).toBeInTheDocument();
    expect(screen.getByText(/you missed the 10 minutes/i)).toBeInTheDocument();
    expect(answerButton()).toBeNull();
  });

  it('closes the answer camera when the ten minutes run out, but not a reply', () => {
    vi.useFakeTimers();
    const sheet = (mode: 'answer' | 'visual-reply') => (
      <PromptAnswerSheet
        mode={mode}
        targetFriendName="Ana"
        question="What is in front of you?"
        expiresAt={Date.now() + 2000}
        onClose={vi.fn()}
        onSeeAnswers={vi.fn()}
        onCaptureComplete={vi.fn()}
        onShowToast={vi.fn()}
      />
    );
    const camera = () => screen.queryByRole('button', { name: 'take photo' });
    const { unmount } = render(sheet('answer'));
    expect(camera()).toBeInTheDocument();

    act(() => void vi.advanceTimersByTime(3000));
    expect(camera()).toBeNull();
    expect(screen.getByText(/the 10 minutes are up/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /see answers/i })).toBeInTheDocument();
    unmount();

    render(sheet('visual-reply'));
    act(() => void vi.advanceTimersByTime(3000));
    expect(camera()).toBeInTheDocument();
  });

  it('asks before a picture that is already taken makes room for another one', () => {
    render(
      <PromptAnswerSheet
        mode="answer"
        question="What is in front of you?"
        expiresAt={Date.now() + 60_000}
        onClose={vi.fn()}
        onSeeAnswers={vi.fn()}
        onCaptureComplete={vi.fn()}
        onShowToast={vi.fn()}
      />
    );
    const tap = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
    tap('take photo');
    tap('Retake');
    expect(screen.getByRole('alertdialog')).toHaveTextContent("It isn't sent yet, and it won't be kept.");
    expect(screen.getByAltText('Your photo')).toBeInTheDocument();
    tap('Discard');
    expect(screen.getByRole('button', { name: 'take photo' })).toBeInTheDocument();
  });

  it('offers no pretend capture', () => {
    render(
      <PromptAnswerSheet
        mode="answer"
        question="?"
        expiresAt={Date.now() + 60_000}
        onClose={vi.fn()}
        onSeeAnswers={vi.fn()}
        onCaptureComplete={vi.fn()}
        onShowToast={vi.fn()}
      />
    );
    expect(screen.queryByText(/simulate|demo/i)).toBeNull();
  });
});

describe('your own reply to an answer', () => {
  const reply = { authorId: 'me', timestamp: 'now' };
  const responses: PromptResponse[] = [{
    ...ANSWER,
    visualReplies: [
      { ...reply, id: 'photo', mediaType: 'photo', mediaUrl: '/media/v1.jpg' },
      { ...reply, id: 'video', mediaType: 'video', mediaUrl: '/media/v2.jpg', videoUrl: '/media/v2.mp4' },
      { ...reply, id: 'theirs', authorId: 'ana', mediaType: 'photo', mediaUrl: '/media/v3.jpg' },
    ],
  }];
  const saveButton = () => screen.queryByRole('button', { name: 'Save a copy of your reply' });

  beforeEach(() => {
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
    vi.spyOn(phone, 'fetchForSaving').mockResolvedValue(new File(['x'], 'bits.jpg', { type: 'image/jpeg' }));
    vi.spyOn(phone, 'saveToPhone').mockResolvedValue('saved');
  });
  afterEach(() => vi.restoreAllMocks());

  it.each([
    ['photo', '/media/v1.jpg', 'Photo saved'],
    ['video', '/media/v2.mp4', 'Video saved'],
  ])('can be saved to the phone: a %s', async (replyId, url, said) => {
    const { onShowToast } = renderViewer({ minutesLeft: 0, responses, replyId });
    await act(async () => void fireEvent.click(saveButton()!));
    expect(phone.fetchForSaving).toHaveBeenCalledWith(url, undefined);
    expect(onShowToast).toHaveBeenCalledWith(said);
  });

  it('is the only one that can: not the reply of a friend', () => {
    renderViewer({ minutesLeft: 0, responses, replyId: 'theirs' });
    expect(screen.getByRole('button', { name: 'Close reply' })).toBeInTheDocument();
    expect(saveButton()).toBeNull();
  });
});

describe('when an answer is deleted while somebody looks at it', () => {
  const reply = (id: string, authorId: string) => ({
    id, authorId, mediaType: 'photo' as const, mediaUrl: `/media/${id}.jpg`, timestamp: 'now',
  });
  const FIRST = { ...ANSWER, visualReplies: [reply('v1', 'me'), reply('v2', 'tom')] };
  const SECOND = { ...ANSWER, id: 'r2', authorId: 'tom', mediaUrl: '/media/r2.jpg' };
  const view = (onShowToast = vi.fn()) => {
    const viewer = (responses: PromptResponse[], promptId = 'p1') => (
      <DailyPromptViewer
        prompt={{ id: promptId, question: 'What is in front of you?', locked: false, answeredBy: [], responses }}
        initialIndex={0}
        friendsMap={{ ...FRIENDS, tom: friend('tom', 'Tom') }}
        hasUserAnswered={false}
        expiresAt={0}
        onClose={vi.fn()}
        onSelectFriend={vi.fn()}
        onOpenPromptAnswer={vi.fn()}
        onOpenVisualReply={vi.fn()}
        onShowToast={onShowToast}
      />
    );
    const { rerender, container } = render(viewer([FIRST, SECOND]));
    return { container, onShowToast, becomes: (responses: PromptResponse[], promptId?: string) => rerender(viewer(responses, promptId)) };
  };
  const stage = () => screen.queryByAltText('Daily prompt moment');
  const notice = () => screen.getByText('This answer was deleted').closest('[role="status"]');

  it('stays there and says so, instead of showing another answer', async () => {
    const { becomes } = view();
    fireEvent.click(screen.getByRole('button', { name: /Your reply/ }));
    expect(screen.getByText('Your reply')).toBeInTheDocument();

    becomes([SECOND]);
    expect(notice()).toHaveTextContent('The replies to it are gone too.');
    await waitFor(() => expect(stage()).toBeNull());
    await waitFor(() => expect(screen.queryByText('Your reply')).toBeNull());
    expect(replyButton()).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'See the other answers' }));
    expect(stage()).toHaveAttribute('src', '/media/r2.jpg');
    expect(screen.queryByText('This answer was deleted')).toBeNull();
  });

  it('says the same when it was the only one', () => {
    const { becomes } = view();
    becomes([SECOND]);
    becomes([]);
    expect(notice()).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'See the other answers' })).toBeNull();
    expect(screen.queryByText(/no one in your circle answered/i)).toBeNull();
  });

  it('starts afresh with the next prompt', () => {
    const { becomes } = view();
    becomes([SECOND], 'p2');
    expect(screen.queryByText('This answer was deleted')).toBeNull();
    expect(screen.getByText('1 / 1')).toBeInTheDocument();
  });

  it('says so when only the reply somebody looks at was deleted', () => {
    const { becomes, onShowToast } = view();
    fireEvent.click(screen.getByRole('button', { name: /Reply from Tom/ }));
    becomes([{ ...FIRST, visualReplies: [reply('v1', 'me')] }, SECOND]);
    expect(onShowToast).toHaveBeenCalledWith('This reply was deleted');
    expect(onShowToast).toHaveBeenCalledTimes(1);
    expect(stage()).toHaveAttribute('src', '/media/r1.jpg');
  });

  it('shows no flame beside the replies: nothing here is a streak', () => {
    const { container } = view();
    expect(screen.getByText(/^Replies \(2\)/)).toBeInTheDocument();
    expect(container.querySelector('[class*="flame"]')).toBeNull();
  });
});

describe('the screens of the Daily Prompt for a screen reader', () => {
  it('are dialogs with a name, and the focus goes in and back out', () => {
    const opener = document.body.appendChild(document.createElement('button'));
    opener.focus();
    renderViewer({ minutesLeft: -1 });
    expect(screen.getByRole('dialog', { name: 'Daily Prompt' })).toHaveFocus();
    cleanup();
    expect(opener).toHaveFocus();

    render(
      <PromptAnswerSheet
        mode="answer"
        question="What is in front of you?"
        expiresAt={Date.now() + 60_000}
        onClose={vi.fn()}
        onSeeAnswers={vi.fn()}
        onCaptureComplete={vi.fn()}
        onShowToast={vi.fn()}
      />
    );
    expect(screen.getByRole('dialog', { name: 'Answer: What is in front of you?' })).toHaveFocus();
    cleanup();
    expect(opener).toHaveFocus();
    opener.remove();
  });
});

describe('a finished answer when the time runs out', () => {
  const tap = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
  const button = (name: string | RegExp) => screen.queryByRole('button', { name });
  const sheet = (over: Record<string, unknown> = {}) => {
    const props = {
      mode: 'answer' as const,
      question: 'What is in front of you?',
      expiresAt: Date.now() + 2000,
      onClose: vi.fn(),
      onSeeAnswers: vi.fn(),
      onCaptureComplete: vi.fn(),
      onShowToast: vi.fn(),
      ...over,
    };
    render(<PromptAnswerSheet {...props} />);
    return props;
  };
  const timeRunsOut = () => act(() => void vi.advanceTimersByTime(3000));
  let saved: File[];

  beforeEach(() => {
    vi.useFakeTimers();
    saved = [];
    vi.spyOn(phone, 'fetchForSaving').mockResolvedValue(new File(['x'], 'bits.jpg', { type: 'image/jpeg' }));
    vi.spyOn(phone, 'saveToPhone').mockImplementation(async (file) => (saved.push(file), 'saved'));
  });
  afterEach(() => vi.restoreAllMocks());

  it('says so, cannot be posted any more, and can be saved to the phone', async () => {
    const { onCaptureComplete, onShowToast, onSeeAnswers } = sheet();
    tap('take photo');
    timeRunsOut();

    expect(screen.getByText('The 10 minutes are up')).toBeInTheDocument();
    expect(screen.getByText(/can't be posted any more/)).toBeInTheDocument();
    expect(button('Post')).toBeNull();
    expect(screen.getByAltText('Your photo')).toBeInTheDocument();

    await act(async () => tap('Save to your phone'));
    expect(phone.fetchForSaving).toHaveBeenCalledWith(PICTURE, undefined);
    expect(saved).toHaveLength(1);
    expect(onShowToast).toHaveBeenCalledWith('Photo saved');
    tap('See answers'); // it is on the phone: nothing to ask
    expect(onSeeAnswers).toHaveBeenCalledTimes(1);
    expect(onCaptureComplete).not.toHaveBeenCalled();
  });

  it.each(['Close', 'See answers'])('is not thrown away without a question: %s', (way) => {
    const { onClose, onSeeAnswers } = sheet();
    tap('take photo');
    timeRunsOut();
    tap(way);
    expect(onClose).not.toHaveBeenCalled();
    expect(onSeeAnswers).not.toHaveBeenCalled();
    tap('Discard');
    expect(onClose.mock.calls.length + onSeeAnswers.mock.calls.length).toBe(1);
  });

  it('asks nothing and offers nothing to save when there is no answer yet', () => {
    const { onClose } = sheet();
    timeRunsOut();
    expect(button('Save to your phone')).toBeNull();
    tap('Close');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('is offered for saving too when it was on its way and came too late', async () => {
    let refuse!: (ok: boolean) => void;
    sheet({ onCaptureComplete: () => new Promise<boolean>((done) => (refuse = done)) });
    tap('take photo');
    tap('Post');
    timeRunsOut();
    expect(screen.queryByText('The 10 minutes are up')).toBeNull(); // still on its way
    await act(async () => refuse(false));
    expect(screen.getByText('The 10 minutes are up')).toBeInTheDocument();
    expect(button('Save to your phone')).toBeInTheDocument();
  });
});
