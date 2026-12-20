// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MotionGlobalConfig } from 'framer-motion';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/App.tsx';
import { happens, installServer, server, talk, wait } from './appServer.ts';

const TECHNICAL = /fetch|HTTP|\b[45]\d\d\b|JSON|server|undefined/i;
const unreachable = () => screen.queryByText(/can't connect|has a problem/i);

beforeAll(() => {
  vi.useFakeTimers();
  MotionGlobalConfig.skipAnimations = true;
});
afterAll(() => {
  vi.useRealTimers();
  MotionGlobalConfig.skipAnimations = false;
});
beforeEach(() => {
  window.localStorage.clear();
  installServer();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('starting without a connection', () => {
  it.each(['offline', 'restarting'] as const)('does not look signed out while %s, and comes back by itself', async (trouble) => {
    server[trouble] = true;
    const { container } = render(<App />);
    await wait(3000);
    expect(unreachable()).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /sign in/i })).toBeNull();
    expect(container.textContent).not.toMatch(TECHNICAL);

    server[trouble] = false;
    await wait(10_000);
    expect(unreachable()).toBeNull();
    expect(screen.getByText('Newest thought')).toBeInTheDocument();
  });

  it('tries again at once when asked', async () => {
    server.offline = true;
    render(<App />);
    await wait(100);
    server.offline = false;
    fireEvent.click(screen.getByRole('button', { name: /try again/i }));
    await wait(100);
    expect(screen.getByText('Newest thought')).toBeInTheDocument();
  });

  it('still asks someone who is signed out to sign in', async () => {
    server.signedIn = false;
    render(<App />);
    await wait(100);
    expect(unreachable()).toBeNull();
    expect(screen.getAllByRole('button', { name: /sign in/i }).length).toBeGreaterThan(0);
  });
});

describe('trouble while the app is open', () => {
  beforeEach(async () => {
    render(<App />);
    await wait(3000);
  });
  const writeComment = async () => {
    fireEvent.click(screen.getAllByRole('button', { name: /comment/i })[0]);
    await wait(500);
    fireEvent.change(screen.getByPlaceholderText(/Add a comment/i), { target: { value: 'Hello there' } });
    return () => fireEvent.click(screen.getByRole('button', { name: 'Post comment' }));
  };

  it('says there is no connection, in plain words, and keeps what was typed', async () => {
    const send = await writeComment();
    server.offline = true;
    send();
    await wait(1500);
    expect(screen.getByText(/no connection/i).textContent).not.toMatch(TECHNICAL);
    expect(screen.getByPlaceholderText(/Add a comment/i)).toHaveValue('Hello there');
  });

  it('says something plain when the server breaks', async () => {
    const send = await writeComment();
    server.instead['/api/posts/p3/comments'] = { status: 500, body: { error: 'SQLITE_BUSY: database is locked' } };
    send();
    await wait(1500);
    expect(screen.queryByText(/SQLITE/)).toBeNull();
    expect(screen.getByText(/something went wrong/i)).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/Add a comment/i)).toHaveValue('Hello there');
  });

  it('does not claim to be signed out when the server never heard about it', async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Profile' }));
    await wait(500);
    fireEvent.click(screen.getByRole('button', { name: 'Preferences' }));
    await wait(500);
    server.offline = true;
    fireEvent.click(screen.getByRole('button', { name: 'Sign Out' }));
    await wait(100);
    expect(screen.getByText(/no connection/i)).toBeInTheDocument();
    expect(screen.queryByPlaceholderText(/password/i)).toBeNull();

    server.offline = false;
    fireEvent.click(screen.getByRole('button', { name: 'Sign Out' }));
    await wait(100);
    expect(screen.getByPlaceholderText(/password/i)).toBeInTheDocument();
  });

  it('stops the notifications of the account that signs out on this phone', async () => {
    const pushManager = { getSubscription: async () => ({ endpoint: 'https://push.example/this-phone' }) };
    const registration = { pushManager };
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: { register: async () => registration, getRegistration: async () => registration },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Profile' }));
    await wait(500);
    fireEvent.click(screen.getByRole('button', { name: 'Preferences' }));
    await wait(500);
    fireEvent.click(screen.getByRole('button', { name: 'Sign Out' }));
    // Hashing the address of the subscription takes real time, which the test's own clock knows nothing about
    await act(() => vi.waitFor(() => expect(server.calls).toContain('POST /api/auth/logout')));
    Reflect.deleteProperty(navigator, 'serviceWorker');

    const order = server.calls.filter((c) => /unsubscribe|logout/.test(c));
    expect(order).toEqual(['POST /api/push/unsubscribe', 'POST /api/auth/logout']);
    expect(server.sent['/api/push/unsubscribe']).toEqual({ endpoint: 'https://push.example/this-phone' });
  });

  it('goes to the sign-in screen when the account was signed out elsewhere', async () => {
    server.signedIn = false;
    await wait(6000);
    expect(screen.queryByText('Newest thought')).toBeNull();
    expect(screen.getAllByRole('button', { name: /sign in/i }).length).toBeGreaterThan(0);
  });
});

describe('how long ago', () => {
  it('moves on while the app stays open', async () => {
    const now = Date.now();
    server.posts = [talk('p9', 'Fresh thought', { createdAt: now, timestamp: 'Just now' })];
    render(<App />);
    await wait(3000);
    expect(screen.getByText(/^Just now$/)).toBeInTheDocument();
    await wait(3 * 60_000);
    expect(screen.queryByText(/^Just now$/)).toBeNull();
    expect(screen.getByText('3m ago')).toBeInTheDocument();
  });

  it('is right on Daily Prompt answers too', async () => {
    const answered = {
      id: 'r1', authorId: 'kim', mediaType: 'photo', mediaUrl: '/media/r1.jpg', visualReplies: [],
      timestamp: 'Just now', createdAt: Date.now(),
    };
    render(<App />);
    await wait(3000);
    server.prompt = { id: 'q1', question: 'What now?', windowMinutes: 10, secondsRemaining: 0, locked: false, answeredBy: ['kim'], responses: [answered] };
    happens('prompt.triggered', {});
    await wait(6000);
    fireEvent.click(screen.getAllByRole('button', { name: /prompt|answers/i })[0]);
    await wait(4 * 60_000 + 2000);
    expect(screen.getByText('4m ago')).toBeInTheDocument();
  });
});
