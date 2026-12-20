// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MotionGlobalConfig } from 'framer-motion';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/App.tsx';
import { installServer, lost, person, server, wait } from './appServer.ts';

/** Signing in, signing up and changing the password, when the line breaks at the worst moment. */
beforeAll(() => {
  vi.useFakeTimers();
  MotionGlobalConfig.skipAnimations = true;
});
afterAll(() => {
  vi.useRealTimers();
  MotionGlobalConfig.skipAnimations = false;
});
let asked: { path: string; body: Record<string, string> }[];
/** The password was changed and this phone has not heard of it: only sending that again ends this. */
let between = false;
const ONE_MOMENT = { error: 'One moment. Please try again.' };
const STILL_OPEN = /^\/(healthz|api\/auth\/(me|password|login|register|recover|logout))/;
beforeEach(() => {
  window.localStorage.clear();
  installServer();
  asked = [];
  between = false;
  const app = globalThis.fetch;
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') asked.push({ path: url, body: init.body ? JSON.parse(String(init.body)) : {} });
    if (between && !STILL_OPEN.test(url)) {
      return new Response(JSON.stringify(ONE_MOMENT), { status: 409, headers: { 'x-bits-app': '1' } });
    }
    const answer = await app(url, init);
    if (url === '/api/auth/password' && answer.ok) between = false;
    return answer;
  });
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const start = async () => {
  render(<App />);
  await wait(3000);
};
const tap = async (name: string | RegExp) => {
  fireEvent.click(screen.getAllByRole('button', { name }).at(-1)!);
  await wait(400);
};
const fill = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const bodies = (path: string) => asked.filter((a) => a.path === path).map((a) => a.body);
const ids = (path: string) => bodies(path).map((b) => b.attemptId);
const inTheApp = () => screen.queryByRole('button', { name: 'Share a new Bit' });
const error = () => screen.getByRole('alert');
const CODE = 'BITS-AAAA-BBBB-CCCC-DDDD';
const loseAnswersOf = (path: string) =>
  (server.onTheWay = (call) => (call === `POST ${path}` ? { back: lost() } : undefined));
const noConnection = () => (server.onTheWay = () => ({ there: lost() }));
const connectionIsBack = () => (server.onTheWay = null);

describe('signing in', () => {
  beforeEach(async () => {
    server.instead['/api/auth/me'] = { status: 401, body: { error: 'Not signed in' } };
    await start();
    fill('Handle', 'sam');
    fill('Password', 'Password123!');
  });

  it('says so when the password was right and nothing could be loaded after it, and goes on from there', async () => {
    server.onTheWay = (call) => (call.startsWith('GET') ? { there: lost() } : undefined);
    await tap('Sign In');
    expect(error()).toHaveTextContent("You're signed in, but your circle could not be loaded. No connection.");
    expect(inTheApp()).toBeNull();
    connectionIsBack();
    await tap('Try again');
    expect(inTheApp()).toBeInTheDocument();
    expect(bodies('/api/auth/login')).toHaveLength(1); // one sign-in, so one device in the list
  });
});

describe('creating an account', () => {
  const REGISTER = '/api/auth/register';
  beforeEach(async () => {
    server.instead['/api/auth/me'] = { status: 401, body: { error: 'Not signed in' } };
    server.instead['/healthz'] = { status: 200, body: { version: '1', firstAccount: true, writesCaptions: false } };
    server.instead[REGISTER] = { status: 201, body: { user: person('sam', 'Sam'), recoveryCode: CODE, connectedWith: null } };
    await start();
    await tap('Create');
    fill('Handle', 'sam');
    fill('Display Name', 'Sam');
    fill('Password', 'Password123!');
  });
  const create = () => tap(/^Create Account/);
  const saveCode = async () => {
    fireEvent.click(screen.getByRole('checkbox'));
    await tap('Continue to bits');
  };

  it('sends the same again by itself when the answer got lost', async () => {
    loseAnswersOf(REGISTER);
    await create();
    connectionIsBack();
    await wait(3000);
    expect(screen.getByText(CODE)).toBeInTheDocument();
    expect(ids(REGISTER)).toHaveLength(2);
    expect(ids(REGISTER)[0]).toMatch(/^[\w-]{16,64}$/);
    expect(ids(REGISTER)[1]).toBe(ids(REGISTER)[0]);
  });

  it('says that it does not know, and leaves everything as it was for another try', async () => {
    loseAnswersOf(REGISTER);
    await create();
    await wait(5000);
    expect(error()).toHaveTextContent("No connection. Check your internet and try again. Your account may already be there. bits keeps trying and tells you here.");
    expect(screen.getByLabelText('Handle')).toHaveAttribute('readonly');
    connectionIsBack();
    await tap('Try again');
    expect(screen.getByText(CODE)).toBeInTheDocument();
    expect(new Set(ids(REGISTER)).size).toBe(1);
  });

  it('finds out by itself once the connection is back, and stops asking then', async () => {
    loseAnswersOf(REGISTER);
    await create();
    await wait(5000);
    const before = screen.getByRole('alert').textContent;
    connectionIsBack();
    fireEvent(window, new Event('online'));
    expect(screen.getByRole('alert')).toHaveTextContent(before!); // nothing flickers while it tries
    await wait(300);
    expect(screen.getByText(CODE)).toBeInTheDocument();
    const sent = ids(REGISTER).length;
    await wait(30_000);
    expect(ids(REGISTER)).toHaveLength(sent);
    expect(new Set(ids(REGISTER)).size).toBe(1);
  });

  it('gives up waiting for an answer that never comes', async () => {
    server.onTheWay = (call) => (call === `POST ${REGISTER}` ? { back: new Promise(() => {}) } : undefined);
    await create();
    connectionIsBack();
    await wait(25_000);
    expect(screen.getByText(CODE)).toBeInTheDocument();
    expect(new Set(ids(REGISTER)).size).toBe(1);
  });

  it('remembers that the code was never seen, when somebody gives up and signs in later', async () => {
    fill('Handle', '@Sam');
    loseAnswersOf(REGISTER);
    await create();
    await wait(5000);
    connectionIsBack();
    cleanup();
    delete server.instead['/api/auth/me'];
    await start();
    expect(screen.getByText(/You have no saved recovery code/)).toBeInTheDocument();
  });

  it('is another attempt once something was changed', async () => {
    server.instead[REGISTER] = { status: 409, body: { error: 'That handle is already taken' } };
    await create();
    expect(error()).toHaveTextContent('That handle is already taken');
    fill('Handle', 'sam2');
    await create();
    expect(bodies(REGISTER)).toHaveLength(2);
    expect(ids(REGISTER)[1]).not.toBe(ids(REGISTER)[0]);
  });

  it('says so when the code is saved and the circle can not be loaded', async () => {
    await create();
    noConnection();
    await saveCode();
    expect(error()).toHaveTextContent("You're signed in, but your circle could not be loaded.");
    connectionIsBack();
    await tap('Continue to bits');
    expect(inTheApp()).toBeInTheDocument();
  });

  it('does not let go of the recovery code by going back', async () => {
    await create();
    await act(async () => {
      window.history.back();
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(screen.getByText(CODE)).toBeInTheDocument();
  });

  it('reminds you of the recovery code when the app was closed before it was saved', async () => {
    await create();
    expect(JSON.stringify(window.localStorage)).not.toContain(CODE); // only that it is missing
    cleanup();
    delete server.instead['/api/auth/me'];
    await start();
    expect(error()).toHaveTextContent('You have no saved recovery code. Without one nobody can let you back in if you forget your password.');
    await tap('Make one');
    expect(screen.getByRole('dialog', { name: 'New recovery code' })).toBeInTheDocument();
    server.instead['/api/auth/recovery-code'] = { status: 200, body: { recoveryCode: CODE } };
    fill('Password', 'Password123!');
    await tap('Make a new code');
    fireEvent.click(screen.getByRole('checkbox'));
    await tap('Done');
    cleanup();
    await start();
    expect(screen.queryByText(/no saved recovery code/)).toBeNull();
  });

  it('says nothing about the code once it was saved', async () => {
    await create();
    await saveCode();
    cleanup();
    delete server.instead['/api/auth/me'];
    await start();
    expect(inTheApp()).toBeInTheDocument();
    expect(screen.queryByText(/no saved recovery code/)).toBeNull();
  });
});

describe('a forgotten password', () => {
  const RECOVER = '/api/auth/recover';
  beforeEach(async () => {
    server.instead['/api/auth/me'] = { status: 401, body: { error: 'Not signed in' } };
    server.instead[RECOVER] = { status: 200, body: { user: person('sam', 'Sam'), recoveryCode: CODE } };
    await start();
    await tap('Forgot password');
    fill('Handle', 'sam');
    fill(/recovery code/i, 'BITS-1');
    fill(/new password/i, 'Password123!');
  });
  const reset = () => tap(/^Reset Password/);

  it('is sent again by itself with the same id, and the code of the last answer is shown', async () => {
    loseAnswersOf(RECOVER);
    await reset();
    server.instead[RECOVER] = { status: 200, body: { user: person('sam', 'Sam'), recoveryCode: 'BITS-LAST' } };
    connectionIsBack();
    await wait(3000);
    expect(screen.getByText('BITS-LAST')).toBeInTheDocument();
    expect(ids(RECOVER)).toHaveLength(2);
    expect(ids(RECOVER)[0]).toMatch(/^[\w-]{16,64}$/);
    expect(ids(RECOVER)[1]).toBe(ids(RECOVER)[0]);
  });

  it('says what is not known, and finds out by itself once the connection is back', async () => {
    loseAnswersOf(RECOVER);
    await reset();
    await wait(5000);
    expect(error()).toHaveTextContent('Your password may already be the new one. bits keeps trying and tells you here.');
    expect(screen.getByLabelText(/new password/i)).toHaveAttribute('readonly');
    connectionIsBack();
    await wait(5000);
    expect(screen.getByText(CODE)).toBeInTheDocument();
    expect(new Set(ids(RECOVER)).size).toBe(1);
  });

  it('is another attempt with another code', async () => {
    server.instead[RECOVER] = { status: 401, body: { error: 'Invalid handle or recovery code' } };
    await reset();
    expect(error()).toHaveTextContent('Invalid handle or recovery code');
    fill(/recovery code/i, 'BITS-2');
    await reset();
    expect(ids(RECOVER)).toHaveLength(2);
    expect(ids(RECOVER)[1]).not.toBe(ids(RECOVER)[0]);
  });
});

describe('your account', () => {
  const PASSWORD = '/api/auth/password';
  const changed = (recoveryCode?: string) => ({
    status: 200, body: { ok: true, signedOut: 0, invitesCancelled: 0, waitingCancelled: 0, recoveryCode },
  });
  const open = async (row: string | RegExp) => {
    await start();
    await tap('Profile');
    await tap('Preferences');
    await tap(/^Account/);
    await tap(row);
  };
  const newPassword = async () => {
    await open('Password');
    fill('Current password', 'the old one');
    fill('New password', 'the new one');
  };

  it('a new password is sent again by itself with the same id, and ends with the new code', async () => {
    server.instead[PASSWORD] = changed(CODE);
    await newPassword();
    loseAnswersOf(PASSWORD);
    await tap('Change password');
    connectionIsBack();
    await wait(3000);
    expect(screen.getByText(CODE)).toBeInTheDocument();
    expect(ids(PASSWORD)).toHaveLength(2);
    expect(ids(PASSWORD)[0]).toMatch(/^[\w-]{16,64}$/);
    expect(ids(PASSWORD)[1]).toBe(ids(PASSWORD)[0]);
  });

  it('a new password that nobody knows about stays open for another try, and asks before it is left', async () => {
    server.instead[PASSWORD] = changed(CODE);
    await newPassword();
    loseAnswersOf(PASSWORD);
    await tap('Change password');
    await wait(5000);
    expect(error()).toHaveTextContent('Your password may already be the new one. bits keeps trying and tells you here.');
    expect(screen.getByLabelText('New password')).toHaveAttribute('readonly'); // anything else would be another attempt
    await tap('Close');
    expect(screen.getByRole('alertdialog')).toHaveTextContent('Your password may already be the new one');
    await tap('Stay here');
    connectionIsBack();
    await tap('Try again');
    expect(screen.getByText(CODE)).toBeInTheDocument();
    expect(new Set(ids(PASSWORD)).size).toBe(1);
  });

  it('lets everything else wait quietly until it was sent again', async () => {
    server.instead[PASSWORD] = changed(CODE);
    await newPassword();
    between = true;
    loseAnswersOf(PASSWORD);
    await tap('Change password');
    await wait(60_000);
    expect(screen.getAllByRole('alert')).toHaveLength(1); // only what the page itself says
    expect(document.body).not.toHaveTextContent(/You were signed out|Sign in|One moment/);
    between = false;
    connectionIsBack();
    await wait(5000);
    expect(screen.getByText(CODE)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox'));
    await tap('Done');
    await wait(10_000);
    expect(screen.getByRole('dialog', { name: 'Account' })).toBeInTheDocument();
  });

  it('another password is another attempt', async () => {
    server.instead[PASSWORD] = { status: 403, body: { error: 'That password is not right', code: 'WRONG_PASSWORD' } };
    await newPassword();
    await tap('Change password');
    expect(error()).toHaveTextContent('That password is not right');
    expect(bodies(PASSWORD)).toHaveLength(1); // a clear answer is not asked for twice
    fill('Current password', 'the right one');
    await tap('Change password');
    expect(ids(PASSWORD)[1]).not.toBe(ids(PASSWORD)[0]);
  });

  it.each([
    ['a name', /^Name/, () => fill('Name', 'Samantha')],
    ['a password', 'Password', () => fill('New password', 'the new one')],
  ])('asks before %s that was typed goes, whichever way it is left', async (_what, row, typeIt) => {
    await open(row);
    typeIt();
    for (const way of ['Close', 'Back']) {
      await tap(way);
      expect(screen.getByRole('alertdialog')).toHaveTextContent("isn't saved");
      await tap('Keep editing');
    }
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await tap('Back');
    await tap('Discard');
    expect(screen.getByRole('dialog', { name: 'Account' })).toBeInTheDocument();
  });

  it('does not call a name unsaved when the answer got lost', async () => {
    await open(/^Name/);
    fill('Name', 'Samantha');
    server.onTheWay = () => ({ back: lost() });
    await tap('Save');
    await tap('Close');
    expect(screen.getByRole('alertdialog')).toHaveTextContent('Your new name may not be saved.');
  });

  it('asks nothing where nothing was typed', async () => {
    await open(/^Name/);
    await tap('Back');
    expect(screen.getByRole('dialog', { name: 'Account' })).toBeInTheDocument();
  });

  it('a new recovery code that never arrived: says that the old one may be dead, and remembers it', async () => {
    server.instead['/api/auth/recovery-code'] = { status: 200, body: { recoveryCode: CODE } };
    await open('New recovery code');
    fill('Password', 'the old one');
    loseAnswersOf('/api/auth/recovery-code');
    await tap('Make a new code');
    expect(error()).toHaveTextContent('Your old code may not work any more. Make a new one before you go.');
    connectionIsBack();
    await tap('Close');
    await tap('Leave');
    expect(screen.queryByRole('dialog', { name: 'New recovery code' })).toBeNull();
    cleanup();
    await start();
    expect(screen.getByText('Your old recovery code may not work any more. Make a new one.')).toBeInTheDocument();
  });

  it('is known to be deleted also when the answer got lost', async () => {
    await open('Delete account');
    fill('Password', 'the old one');
    loseAnswersOf('/api/account/delete');
    await tap("Can't hold? Type instead");
    fill('Type sam to confirm', 'sam');
    await tap('Delete');
    await wait(500);
    expect(screen.getByText('Your account was deleted')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('yourname')).toBeInTheDocument();
  });
});

describe('a password that was changed without this phone hearing of it', () => {
  const NOTE = 'Your password was changed. Sign in with the new one.';
  const DRAFT = 'bits.unsent:sam:comment:p1';

  it('asks for the new one after the app was closed, and keeps what was not posted yet', async () => {
    window.localStorage.setItem(DRAFT, '{"text":"Half a thought"}');
    between = true;
    render(<App />);
    await wait(20_000);
    expect(screen.getByText(NOTE)).toBeInTheDocument();
    expect(window.localStorage.getItem(DRAFT)).not.toBeNull();
    between = false;
    fill('Handle', 'sam');
    fill('Password', 'the new one');
    await tap('Sign In');
    expect(inTheApp()).toBeInTheDocument();
    expect(screen.queryByText(NOTE)).toBeNull();
  });

  it('asks for the new one when nobody sends it again', async () => {
    await start();
    between = true;
    await wait(30_000);
    expect(screen.getByText(NOTE)).toBeInTheDocument();
  });

  it('goes on as if nothing was when it is sent again in time, on another page of the app', async () => {
    await start();
    between = true;
    await wait(7000);
    between = false;
    await wait(10_000);
    expect(inTheApp()).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/One moment|signed out/);
  });
});
