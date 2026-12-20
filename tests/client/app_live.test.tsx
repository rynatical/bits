// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MotionGlobalConfig } from 'framer-motion';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/App.tsx';
import { happens, installServer, server, talk, wait } from './appServer.ts';

beforeAll(() => {
  vi.useFakeTimers();
  MotionGlobalConfig.skipAnimations = true; // sheets slide out by a share of their height, and there is none here
});
afterAll(() => {
  vi.useRealTimers();
  MotionGlobalConfig.skipAnimations = false;
});
beforeEach(async () => {
  window.localStorage.clear();
  installServer();
  render(<App />);
  await wait(3000);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the open app follows what friends do', () => {
  it('offers a new post instead of moving the feed', async () => {
    server.posts = [talk('p4', 'Just now'), ...server.posts];
    happens('feed.new_post', { postId: 'p4', authorId: 'kim' });
    await wait(6000);
    expect(screen.queryByText('Just now')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'New bits' }));
    await wait(100);
    expect(screen.getByText('Just now')).toBeInTheDocument();
    await wait(2000);
    expect(screen.queryByRole('button', { name: 'New bits' })).toBeNull();
  });

  it('shows a change to one post in place', async () => {
    server.posts = server.posts.map((p) => (p.id === 'p2' ? { ...p, text: 'Second thought, with its caption' } : p));
    happens('post.updated', { postId: 'p2', authorId: 'kim' });
    const feedLoads = server.calls.filter((c) => c.startsWith('GET /api/feed')).length;
    await wait(6000);
    expect(screen.getByText('Second thought, with its caption')).toBeInTheDocument();
    expect(server.calls.filter((c) => c.startsWith('GET /api/feed'))).toHaveLength(feedLoads);
  });

  it('takes a deleted post away, also from under its open comments', async () => {
    fireEvent.click(screen.getAllByRole('button', { name: /comment/i })[0]);
    await wait(500);
    expect(screen.getByPlaceholderText(/Add a comment/i)).toBeInTheDocument();
    server.posts = server.posts.slice(1);
    happens('post.deleted', { postId: 'p3', authorId: 'kim' });
    await wait(5500);
    expect(screen.queryByText('Newest thought')).toBeNull();
    expect(screen.getByText('Second thought')).toBeInTheDocument();
    expect(screen.queryByPlaceholderText(/Add a comment/i)).toBeNull();
    expect(screen.getByText('This post was deleted')).toBeInTheDocument();
  });

  it('keeps comment counts right, and the list too while it is open', async () => {
    const hello = { id: 'c1', authorId: 'kim', type: 'text', text: 'Hello from Kim', timestamp: 'now' };
    fireEvent.click(screen.getAllByRole('button', { name: /comment/i })[0]);
    await wait(500);
    expect(screen.queryByText('Hello from Kim')).toBeNull();
    server.posts = server.posts.map((p) => (p.id === 'p3' ? { ...p, commentCount: 1 } : p));
    server.comments.p3 = [hello];
    happens('post.comments', { postId: 'p3', authorId: 'kim' });
    await wait(6000);
    expect(screen.getByText('Hello from Kim')).toBeInTheDocument();
  });

  it('never asks for testing tools as a member', async () => {
    await wait(20_000);
    expect(server.calls.length).toBeGreaterThan(5);
    expect(server.calls.filter((c) => /\/api\/(pqc|admin|updates)|push\/test|prompt\/trigger/.test(c))).toEqual([]);
  });

  it("shows a friend's answer to the Daily Prompt while the app stays open", async () => {
    const responses = (...ids: string[]) =>
      ids.map((id) => ({ id, authorId: id === 'mine' ? 'sam' : 'kim', mediaType: 'photo', mediaUrl: `/media/${id}.jpg`, timestamp: 'Just now', visualReplies: [] }));
    const prompt = { id: 'q1', question: 'What are you avoiding?', windowMinutes: 10, secondsRemaining: 500, locked: false, answeredBy: ['sam'] };
    server.prompt = { ...prompt, responses: responses('mine') };
    happens('prompt.triggered', {});
    await wait(5100);
    fireEvent.click(screen.getByRole('button', { name: 'Open Daily Prompt' }));
    await wait(500);
    expect(screen.getByText('1 / 1')).toBeInTheDocument();

    server.prompt = { ...prompt, responses: responses('kims', 'mine') };
    happens('prompt.answers', { authorId: 'kim' });
    await wait(5100);
    expect(screen.getByText('2 / 2')).toBeInTheDocument(); // still looking at the same answer
  });
});
