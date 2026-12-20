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
beforeEach(() => {
  window.localStorage.clear();
  installServer();
  asked = [];
  const app = globalThis.fetch;
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') asked.push({ path: url, body: init.body ? JSON.parse(String(init.body)) : {} });
    return app(url, init);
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
/** The code on the screen has to be the one that works. */
const seesTheCode = () => expect(screen.getByText(/^BITS(-[A-Z]{4}){4}$/)).toHaveTextContent(server.recoveryCode);
const loseAnswersOf = (path: string) =>
  (server.onTheWay = (call) => (call === `POST ${path}` ? { back: lost() } : undefined));
const noConnection = () => (server.onTheWay = () => ({ there: lost() }));
const connectionIsBack = () => (server.onTheWay = null);

describe('signing in', () => {
  beforeEach(async () => {
    server.signedIn = false;
    window.history.replaceState(null, '', '/signin');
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
    server.signedIn = false;
    const ada = person('ada', 'Ada');
    server.invitesFrom = { abc: ada };
    server.instead['/api/nfc/invites/abc'] = { status: 200, body: { code: 'abc', label: 'Invite link', inviter: ada } };
    window.history.replaceState(null, '', '/connect/abc');
    await start();
    await tap('Create account');
    fill('Handle', 'sam2');
    fill('Display Name', 'Sam');
    fill('Password', 'Password123!');
  });
  const create = () => tap(/^Create Account/);
  const openAgain = async () => {
    cleanup();
    server.signedIn = true;
    window.history.replaceState(null, '', '/');
    await start();
  };
  const saveCode = async () => {
    fireEvent.click(screen.getByRole('checkbox'));
    await tap('Continue to bits');
  };

  it('sends the same again by itself when the answer got lost', async () => {
    loseAnswersOf(REGISTER);
    await create();
    connectionIsBack();
    await wait(3000);
    seesTheCode();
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
    seesTheCode();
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
    seesTheCode();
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
    seesTheCode();
    expect(new Set(ids(REGISTER)).size).toBe(1);
  });

  it('remembers that the code was never seen, when somebody gives up and signs in later', async () => {
    fill('Handle', '@Sam2');
    loseAnswersOf(REGISTER);
    await create();
    await wait(5000);
    connectionIsBack();
    await openAgain();
    expect(screen.getByText(/You have no saved recovery code/)).toBeInTheDocument();
  });

  it('is another attempt once something was changed', async () => {
    fill('Handle', 'ada');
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
    window.history.replaceState({ page: 'before' }, '');
    window.history.pushState(null, '');
    await create();
    for (let i = 0; i < 2; i++) {
      await act(async () => {
        window.history.back();
        await vi.advanceTimersByTimeAsync(1000);
      });
      seesTheCode();
      expect(window.history.state).not.toHaveProperty('page'); // still in bits
    }
  });

  it('reminds you of the recovery code when the app was closed before it was saved', async () => {
    await create();
    expect(JSON.stringify(window.localStorage)).not.toContain(server.recoveryCode); // only that it is missing
    await openAgain();
    expect(error()).toHaveTextContent('You have no saved recovery code. Without one nobody can let you back in if you forget your password.');
    await tap('Make one');
    expect(screen.getByRole('dialog', { name: 'New recovery code' })).toBeInTheDocument();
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
    await openAgain();
    expect(inTheApp()).toBeInTheDocument();
    expect(screen.queryByText(/no saved recovery code/)).toBeNull();
  });
});

describe('a forgotten password', () => {
  const RECOVER = '/api/auth/recover';
  beforeEach(async () => {
    server.signedIn = false;
    window.history.replaceState(null, '', '/signin');
    await start();
    await tap('Forgot password');
    fill('Handle', 'sam');
    fill(/recovery code/i, server.recoveryCode);
    fill(/new password/i, 'the new one');
  });
  const reset = () => tap(/^Reset Password/);

  it('is sent again by itself with the same id, and the code of the last answer is shown', async () => {
    loseAnswersOf(RECOVER);
    await reset();
    connectionIsBack();
    await wait(3000);
    seesTheCode();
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
    seesTheCode();
    expect(new Set(ids(RECOVER)).size).toBe(1);
  });

  it('is another attempt with another code', async () => {
    fill(/recovery code/i, 'BITS-1');
    await reset();
    expect(error()).toHaveTextContent('Invalid handle or recovery code');
    fill(/recovery code/i, server.recoveryCode);
    await reset();
    expect(ids(RECOVER)).toHaveLength(2);
    expect(ids(RECOVER)[1]).not.toBe(ids(RECOVER)[0]);
  });

  it('accepts a pasted Copy Code for Notes string and resets the password', async () => {
    fill(/recovery code/i, `bits recovery code (@sam): ${server.recoveryCode.toLowerCase().replace(/-/g, '')}`);
    await reset();
    seesTheCode();
  });
});

describe('your account', () => {
  const PASSWORD = '/api/auth/password';
  const open = async (row: string | RegExp) => {
    await start();
    await tap('Profile');
    await tap('Preferences');
    await tap(/^Account/);
    await tap(row);
  };
  const newPassword = async () => {
    await open('Password');
    fill('Current password', 'Password123!');
    fill('New password', 'the new one');
  };

  it('a new password is sent again by itself with the same id, and ends with the new code', async () => {
    await newPassword();
    loseAnswersOf(PASSWORD);
    await tap('Change password');
    connectionIsBack();
    await wait(3000);
    seesTheCode();
    expect(ids(PASSWORD)).toHaveLength(2);
    expect(ids(PASSWORD)[0]).toMatch(/^[\w-]{16,64}$/);
    expect(ids(PASSWORD)[1]).toBe(ids(PASSWORD)[0]);
  });

  it('a new password that nobody knows about stays open for another try, and asks before it is left', async () => {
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
    seesTheCode();
    expect(new Set(ids(PASSWORD)).size).toBe(1);
  });

  it('lets everything else wait quietly until it was sent again', async () => {
    await newPassword();
    loseAnswersOf(PASSWORD);
    await tap('Change password');
    await wait(60_000);
    expect(screen.getAllByRole('alert')).toHaveLength(1); // only what the page itself says
    expect(document.body).not.toHaveTextContent(/You were signed out|Sign in|One moment/);
    connectionIsBack();
    await wait(5000);
    seesTheCode();
    fireEvent.click(screen.getByRole('checkbox'));
    await tap('Done');
    await wait(10_000);
    expect(screen.getByRole('dialog', { name: 'Account' })).toBeInTheDocument();
  });

  it('is not deleted while this phone does not know its password: first comes the sign-in', async () => {
    await newPassword();
    loseAnswersOf(PASSWORD);
    await tap('Change password');
    await wait(5000);
    await tap('Back');
    await tap('Leave');
    await tap('Delete account');
    fill('Password', 'the new one');
    await tap("Can't hold? Type instead");
    fill('Type sam to confirm', 'sam');
    await tap('Delete');
    await wait(15_000);
    expect(screen.getByText('Your password was changed. Sign in with the new one.')).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/was deleted|One moment/);
    expect(server.signedIn).toBe(true); // the account is still there
  });

  it('can be signed out of at once while this phone does not know its password', async () => {
    await newPassword();
    loseAnswersOf(PASSWORD);
    await tap('Change password');
    await wait(5000);
    await tap('Close');
    await tap('Leave');
    await tap('Profile');
    await tap('Preferences');
    await tap('Sign Out');
    await wait(500);
    expect(server.signedIn).toBe(false);
    expect(screen.getByPlaceholderText('yourname')).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/notification/i); // they end here, and nothing promises them back
  });

  it('another password is another attempt', async () => {
    await newPassword();
    fill('Current password', 'not this one');
    await tap('Change password');
    expect(error()).toHaveTextContent('That password is not right');
    expect(bodies(PASSWORD)).toHaveLength(1); // a clear answer is not asked for twice
    fill('Current password', 'Password123!');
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

  it('a new recovery code keeps the old one valid until saved, and handles CODE_ENDED by offering a new one', async () => {
    const oldCode = server.recoveryCode;
    await open('New recovery code');
    fill('Password', 'Password123!');
    await tap('Make a new code');
    const unsaved = server.unsavedCode!;
    expect(unsaved).toMatch(/^BITS(-[A-Z]{4}){4}$/);
    expect(server.recoveryCode).toBe(oldCode); // old code stays valid until saved!
    expect(screen.getByText(unsaved)).toBeInTheDocument();

    // Another device replaces the unsaved code before this one is confirmed -> 409 CODE_ENDED
    server.unsavedCode = 'BITS-XXXX-YYYY-ZZZZ-AAAA';
    fireEvent.click(screen.getByRole('checkbox'));
    await tap('Done');
    expect(error()).toHaveTextContent('This code does not work any more. Make a new one.');
    expect(server.recoveryCode).toBe(oldCode);

    // Offers to make a new code and completes cleanly
    await tap('Make a new code');
    fill('Password', 'Password123!');
    await tap('Make a new code');
    const fresh = server.unsavedCode!;
    expect(screen.getByText(fresh)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox'));
    await tap('Done');
    expect(server.recoveryCode).toBe(fresh);
    expect(server.unsavedCode).toBeNull();
    expect(screen.getByRole('dialog', { name: 'Account' })).toBeInTheDocument();
  });

  it('a new recovery code that never arrived leaves the old one valid without a false alarm', async () => {
    const oldCode = server.recoveryCode;
    await open('New recovery code');
    fill('Password', 'Password123!');
    loseAnswersOf('/api/auth/recovery-code');
    await tap('Make a new code');
    expect(error()).not.toHaveTextContent(/old code may not work/i);
    expect(server.recoveryCode).toBe(oldCode);
    connectionIsBack();
    await tap('Close');
    expect(screen.queryByRole('dialog', { name: 'New recovery code' })).toBeNull();
    cleanup();
    await start();
    expect(screen.queryByText(/old recovery code may not work/i)).toBeNull();
  });

  it('is known to be deleted also when the answer got lost', async () => {
    await open('Delete account');
    fill('Password', 'Password123!');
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
    server.unheardSince = Date.now();
    render(<App />);
    await wait(20_000);
    expect(screen.getByText(NOTE)).toBeInTheDocument();
    expect(window.localStorage.getItem(DRAFT)).not.toBeNull();
    fill('Handle', 'sam');
    fill('Password', 'the new one');
    await tap('Sign In');
    expect(inTheApp()).toBeInTheDocument();
    expect(screen.queryByText(NOTE)).toBeNull();
  });

  it('asks for the new one when nobody sends it again', async () => {
    await start();
    server.unheardSince = Date.now();
    await wait(30_000);
    expect(screen.getByText(NOTE)).toBeInTheDocument();
  });

  it('goes on as if nothing was when it is sent again in time, on another page of the app', async () => {
    await start();
    server.unheardSince = Date.now();
    await wait(7000);
    server.unheardSince = null;
    await wait(10_000);
    expect(inTheApp()).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/One moment|signed out/);
  });

  it('recognises answer-outstanding by status 409 and code even when the server message text changes', async () => {
    await start();
    server.instead['/api/live'] = { status: 409, body: { error: 'Hold on just a second.', code: 'answer-outstanding' } };
    await wait(30_000);
    expect(screen.getByText(NOTE)).toBeInTheDocument();
  });
});
