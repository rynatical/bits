// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ReplyLabel } from '../../src/components/ReplyLabel.tsx';
import { Friend, Reply } from '../../src/types.ts';
import { groupComments } from '../../src/utils/commentThreads.ts';

afterEach(cleanup);

const comment = (id: string, more: Partial<Reply> = {}): Reply => ({
  id,
  authorId: 'ben',
  type: 'text',
  text: id,
  timestamp: 'Just now',
  threadId: id,
  ...more,
});
const person = (id: string, firstName: string, isYou = false) => ({ id, firstName, isYou }) as Friend;
const people = { ana: person('ana', 'You', true), ben: person('ben', 'Ben') };

describe('groupComments', () => {
  it('puts every conversation at the place of its first comment, in time order', () => {
    const threads = groupComments([
      comment('a'),
      comment('b1', { threadId: 'thread_x', replyTo: { kind: 'hidden' } }),
      comment('c'),
      comment('a2', { threadId: 'a', replyTo: { kind: 'visible', commentId: 'a', authorId: 'ben' } }),
      comment('b2', { threadId: 'thread_x', replyTo: { kind: 'visible', commentId: 'b1', authorId: 'ben' } }),
    ]);
    expect(threads.map((t) => [t.id, ...t.comments.map((c) => c.id)])).toEqual([
      ['a', 'a', 'a2'],
      ['thread_x', 'b1', 'b2'],
      ['c', 'c'],
    ]);
  });

  it('still groups answers from a server that does not send threadId yet', () => {
    const old = [comment('a', { threadId: undefined }), comment('b', { threadId: undefined, replyToCommentId: 'a' })];
    expect(groupComments(old).map((t) => t.comments.length)).toEqual([2]);
  });
});

describe('ReplyLabel', () => {
  const label = (replyTo: Reply['replyTo']) => {
    const onShowOriginal = vi.fn();
    const view = render(<ReplyLabel replyTo={replyTo} friendsMap={people} onShowOriginal={onShowOriginal} />);
    return { ...view, onShowOriginal };
  };

  it('names a person you can see and leads to what they said', () => {
    const { onShowOriginal } = label({ kind: 'visible', commentId: 'c1', authorId: 'ben' });
    fireEvent.click(screen.getByRole('button', { name: 'replying to Ben' }));
    expect(onShowOriginal).toHaveBeenCalledWith('c1');
  });

  it('says "you" for your own comment', () => {
    label({ kind: 'visible', commentId: 'c1', authorId: 'ana' });
    expect(screen.getByRole('button', { name: 'replying to you' })).toBeInTheDocument();
  });

  it.each([
    [{ kind: 'hidden' } as const, 'replying to someone'],
    [{ kind: 'deleted' } as const, 'replying to a deleted comment'],
    [{ kind: 'visible', commentId: 'c1', authorId: 'gone' } as const, 'replying to someone'],
  ])('is quiet text without a tap for %o', (replyTo, text) => {
    label(replyTo);
    expect(screen.getByText(text)).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('shows nothing for a comment that answers nobody', () => {
    expect(label(undefined).container).toBeEmptyDOMElement();
  });
});
