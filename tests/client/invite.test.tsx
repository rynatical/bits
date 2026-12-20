// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MotionGlobalConfig } from 'framer-motion';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/App.tsx';
import { installServer, person, server, wait } from './appServer.ts';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 Version/18.5 Mobile/15E148 Safari/604.1';
const ANDROID = 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/140.0 Mobile Safari/537.36';
const JARGON = /testflight|apple id|waitlist|\bNFC\b|\btap(ped)?\b.*\bin\b|mutual|\bbeta\b|ephemeral/i;

const ada = { id: 'ada', handle: 'ada', displayName: 'Ada Example', initials: 'AE', avatarGradient: '#444' };
const invite = (over: object = {}) => ({ status: 200, body: { code: 'abc', label: 'Invite link', inviter: { ...ada, ...over } } });
const refused = (error: string) => ({ status: 404, body: { error } });
const EXPIRED = 'This invite has expired. Ask your friend for a new one.';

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
  server.instead['/api/nfc/invites/abc'] = invite();
  server.instead['/api/nfc/invites/abc/accept'] = { status: 200, body: { ok: true, connectedWith: ada } };
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

const openInvite = async ({ signedIn = false, on = IPHONE } = {}) => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(on);
  // What nobody needs an account for
  server.instead['/api/auth/me'] = signedIn ? { status: 200, body: { user: person('sam', 'Sam') } } : { status: 401, body: { error: 'Not signed in' } };
  window.history.replaceState(null, '', '/connect/abc');
  render(<App />);
  await wait(3000);
};
const tap = async (name: string | RegExp) => {
  fireEvent.click(screen.getByRole('button', { name }));
  await wait(400);
};
const fill = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
/** The button at the end of the form; the tabs above it have similar names. */
const submit = async (name: RegExp) => {
  fireEvent.click(screen.getAllByRole('button', { name }).at(-1)!);
  await wait(400);
};
const buttons = () => screen.getAllByRole('button').map((b) => b.textContent);
const words = () => document.body.textContent!;

describe('an invite, opened by somebody without an account', () => {
  it.each([
    ['an iPhone', IPHONE, ['Create account', 'I already have an account', 'Tell me when there is an iPhone app', 'Not now']],
    ['an Android phone', ANDROID, ['Create account', 'I already have an account', 'Not now']],
  ])('offers an account first, and asks for nothing else, on %s', async (_, on, expected) => {
    await openInvite({ on });
    expect(screen.getByRole('heading', { name: 'Ada Example invited you to bits' })).toBeInTheDocument();
    expect(buttons()).toEqual(expected);
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(words()).not.toMatch(JARGON);
  });

  it('leads to a new account, connected with the friend right away', async () => {
    await openInvite();
    await tap('Create account');
    expect(screen.getByText('You and Ada Example are friends as soon as your account is ready.')).toBeInTheDocument();
    expect(words()).not.toMatch(JARGON);
    server.instead['/api/auth/register'] = {
      status: 201,
      body: { user: person('eve', 'Eve'), recoveryCode: 'BITS-1111-2222-3333-4444', connectedWith: ada },
    };
    fill('Handle', 'eve');
    fill('Display Name', 'Eve');
    fill('Password', 'Password123!');
    await submit(/^Create Account/);
    expect(server.sent['/api/auth/register']).toMatchObject({ handle: 'eve', displayName: 'Eve', inviteCode: 'abc' });
    expect(screen.getByText('BITS-1111-2222-3333-4444')).toBeInTheDocument();
    expect(screen.getByText('You and Ada Example are friends now.')).toBeInTheDocument();
    expect(words()).not.toMatch(JARGON);
    fireEvent.click(screen.getByRole('checkbox'));
    await tap('Continue to bits');
    expect(window.location.pathname).toBe('/');
    expect(screen.getByRole('button', { name: 'Share a new Bit' })).toBeInTheDocument();
  });

  it('counts a name that is too long instead of cutting it', async () => {
    await openInvite();
    await tap('Create account');
    fill('Display Name', 'x'.repeat(42));
    expect(screen.getByText('2 characters too many')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Create Account/ })).toBeDisabled();
  });

  it('lets somebody who has an account sign in, and goes back to the invite', async () => {
    await openInvite();
    await tap('I already have an account');
    expect(screen.queryByLabelText('Display Name')).toBeNull();
    expect(screen.getByText('Sign in, and you and Ada Example are friends right away.')).toBeInTheDocument();
    await tap('Back');
    expect(screen.getByRole('heading', { name: 'Ada Example invited you to bits' })).toBeInTheDocument();

    await tap('I already have an account');
    server.instead['/api/auth/login'] = { status: 200, body: { user: person('sam', 'Sam'), connectedWith: ada } };
    fill('Handle', 'sam');
    fill('Password', 'Password123!');
    await submit(/^Sign In/);
    expect(server.sent['/api/auth/login']).toMatchObject({ inviteCode: 'abc' });
    expect(screen.getByText('You and Ada Example are friends now')).toBeInTheDocument();
    expect(window.location.pathname).toBe('/');
  });

  it('does not lose the invite when signing in did not connect you, or the password was forgotten', async () => {
    await openInvite();
    await tap('I already have an account');
    await tap('Forgot password');
    server.instead['/api/auth/recover'] = { status: 200, body: { user: person('sam', 'Sam'), recoveryCode: 'BITS-9' } };
    fill('Handle', 'sam');
    fill(/recovery code/i, 'BITS-1');
    fill(/new password/i, 'Password123!');
    await submit(/^Reset Password/);
    fireEvent.click(screen.getByRole('checkbox'));
    await tap('Continue to bits');
    await tap('Add Ada Example');
    expect(server.calls).toContain('POST /api/nfc/invites/abc/accept');
  });

  it('only takes an email for news about an iPhone app, with no strings attached', async () => {
    await openInvite();
    await tap('Tell me when there is an iPhone app');
    server.instead['/api/waitlist'] = {
      status: 201,
      body: { ok: true, waitlistId: 'w', claimToken: 'tok', appleIdEmail: 'eve@example.com', tappedInBy: ada },
    };
    fill('Your email', 'Eve@example.com');
    await tap('Tell me');
    expect(server.sent['/api/waitlist']).toMatchObject({ appleIdEmail: 'eve@example.com', inviteCode: 'abc', deviceType: 'ios' });
    expect(screen.getByText(/We'll write to eve@example\.com when there is an iPhone app/)).toBeInTheDocument();
    expect(words()).not.toMatch(JARGON);
    await tap('Create account'); // still the main thing
    expect(screen.getByLabelText('Display Name')).toBeInTheDocument();
  });

  it('remembers on this phone who has invited the person who waits for the iPhone app', async () => {
    const joined = (claimToken: string) => ({
      status: 201,
      body: { ok: true, waitlistId: 'w', claimToken, appleIdEmail: 'eve@example.com', tappedInBy: ada },
    });
    const askForNews = async () => {
      await openInvite();
      await tap('Tell me when there is an iPhone app');
      fill('Your email', 'eve@example.com');
      await tap('Tell me');
    };
    server.instead['/api/waitlist'] = joined('tok');
    await askForNews();
    expect(server.sent['/api/waitlist']).not.toHaveProperty('waitlistClaimToken');
    cleanup();
    await askForNews(); // a second friend's invite: the earlier token goes along, so both are remembered
    expect(server.sent['/api/waitlist']).toMatchObject({ waitlistClaimToken: 'tok' });

    await tap('Not now');
    await tap('Create Account');
    expect(screen.getByText('Ada Example invited you')).toBeInTheDocument();
    server.instead['/api/auth/register'] = {
      status: 201,
      body: { user: person('eve', 'Eve'), recoveryCode: 'BITS-1', connectedWith: ada },
    };
    fill('Handle', 'eve');
    fill('Display Name', 'Eve');
    fill('Password', 'Password123!');
    await submit(/^Create Account/);
    expect(server.sent['/api/auth/register']).toMatchObject({ waitlistClaimToken: 'tok' });
  });
});

describe('an invite, opened by somebody who is signed in', () => {
  it('adds the friend', async () => {
    await openInvite({ signedIn: true });
    expect(words()).not.toMatch(JARGON);
    expect(buttons()).toEqual(['Add Ada Example', 'Not now']);
    await tap('Add Ada Example');
    expect(screen.getByRole('heading', { name: 'You and Ada Example are friends now' })).toBeInTheDocument();
    await wait(2000);
    expect(window.location.pathname).toBe('/');
  });

  it('says so when it is your own', async () => {
    server.instead['/api/nfc/invites/abc'] = invite({ id: 'sam', displayName: 'Sam' });
    await openInvite({ signedIn: true });
    expect(screen.getByRole('heading', { name: 'This is your own invite' })).toBeInTheDocument();
    expect(buttons()).toEqual(['Go to bits']);
  });

  it('says so when you are friends already', async () => {
    server.circle = [person('ada', 'Ada Example')];
    await openInvite({ signedIn: true });
    expect(screen.getByRole('heading', { name: 'You and Ada Example are already friends' })).toBeInTheDocument();
    expect(buttons()).toEqual(['Go to bits']);
  });

  it('says why when it does not work after all', async () => {
    await openInvite({ signedIn: true });
    server.instead['/api/nfc/invites/abc/accept'] = refused(EXPIRED);
    await tap('Add Ada Example');
    expect(screen.getByText(EXPIRED)).toBeInTheDocument();
  });
});

describe('an invite that cannot be used', () => {
  it.each([false, true])('says why, with one way on (signed in: %s)', async (signedIn) => {
    server.instead['/api/nfc/invites/abc'] = refused(EXPIRED);
    await openInvite({ signedIn });
    expect(screen.getByRole('heading', { name: "This invite doesn't work" })).toBeInTheDocument();
    expect(screen.getByText(EXPIRED)).toBeInTheDocument();
    expect(buttons()).toEqual(['Go to bits']);
    await tap('Go to bits');
    expect(window.location.pathname).toBe('/');
  });

  it('is not given up for lack of a connection, neither on opening nor on adding', async () => {
    await openInvite({ signedIn: true });
    server.offline = true;
    await tap('Add Ada Example');
    expect(screen.getByText(/No connection/)).toBeInTheDocument();
    server.offline = false;
    await tap('Add Ada Example');
    expect(screen.getByRole('heading', { name: 'You and Ada Example are friends now' })).toBeInTheDocument();

    cleanup();
    server.instead['/api/nfc/invites/abc'] = { status: 500, body: { error: 'Something went wrong. Please try again.' } };
    await openInvite();
    expect(screen.getByRole('heading', { name: "Couldn't open the invite" })).toBeInTheDocument();
    server.instead['/api/nfc/invites/abc'] = invite();
    await tap('Try again');
    expect(screen.getByRole('heading', { name: 'Ada Example invited you to bits' })).toBeInTheDocument();
  });
});
