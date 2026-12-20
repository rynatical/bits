// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DailyPromptViewer } from '../../src/components/DailyPromptViewer.tsx';
import { PromptAnswerSheet } from '../../src/components/PromptAnswerSheet.tsx';
import type { Friend, PromptResponse } from '../../src/types.ts';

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

function renderViewer(opts: { minutesLeft: number; answered?: boolean; responses?: PromptResponse[] }) {
  const onOpenVisualReply = vi.fn();
  const onOpenPromptAnswer = vi.fn();
  render(
    <DailyPromptViewer
      prompt={{ id: 'p1', question: 'What is in front of you?', responses: opts.responses ?? [ANSWER] }}
      initialIndex={0}
      friendsMap={FRIENDS}
      hasUserAnswered={opts.answered ?? false}
      expiresAt={Date.now() + opts.minutesLeft * 60_000}
      onClose={vi.fn()}
      onSelectFriend={vi.fn()}
      onOpenPromptAnswer={onOpenPromptAnswer}
      onOpenVisualReply={onOpenVisualReply}
      onShowToast={vi.fn()}
    />
  );
  return { onOpenVisualReply, onOpenPromptAnswer };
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
      />
    );
    const camera = () => screen.queryByRole('button', { name: /open phone camera/i }); // there is none in this browser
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

  it('offers no pretend capture', () => {
    render(
      <PromptAnswerSheet
        mode="answer"
        question="?"
        expiresAt={Date.now() + 60_000}
        onClose={vi.fn()}
        onSeeAnswers={vi.fn()}
        onCaptureComplete={vi.fn()}
      />
    );
    expect(screen.queryByText(/simulate|demo/i)).toBeNull();
  });
});
