// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MotionGlobalConfig } from 'framer-motion';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/App.tsx';
import { codeTroubleOf } from '../../src/utils/unsavedCode.ts';
import { cookiesOf, PASSWORD, Person, World } from './world.ts';

/** The app itself in front of the real server, with a line that can lose an answer on its way back. */
let w: World;
let phone: Person;
let loses: string | null = null;
let asked: string[];
const NEXT = 'A new one 1';
const A_WHILE = { timeout: 10_000 };

beforeEach(async () => {
  MotionGlobalConfig.skipAnimations = true;
  w = await World.create();
  phone = { id: '', handle: '', cookies: [] };
  asked = [];
  loses = null;
  window.localStorage.clear();
  window.history.replaceState(null, '', '/');
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollTo = vi.fn() as never;
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const method = (init?.method ?? 'GET').toLowerCase() as 'get';
    const call = `${method.toUpperCase()} ${url}`;
    const req = w.call(phone.cookies.length ? { ...phone } : null, method, url).set('X-Bits-Client', '1');
    const res = await (init?.body ? req.set('Content-Type', 'application/json').send(String(init.body)) : req);
    asked.push(`${call} ${res.status}`);
    if (call === loses) throw new TypeError('Failed to fetch'); // the cookie is lost with it
    const cookies = cookiesOf(res);
    if (cookies?.[0].match(/^bits_session=[^;]/)) phone.cookies = cookies;
    return new Response(res.text, { status: res.status, headers: { 'x-bits-app': '1' } });
  });
});
afterEach(async () => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  MotionGlobalConfig.skipAnimations = false;
  await w.close();
});

const button = (name: string | RegExp) => screen.findByRole('button', { name }, A_WHILE);
const tap = async (name: string | RegExp) => {
  const it = await button(name);
  await act(async () => void fireEvent.click(it));
};
const fill = async (label: string | RegExp, value: string) =>
  fireEvent.change(await screen.findByLabelText(label, undefined, A_WHILE), { target: { value } });
const codeOnScreen = async () => (await screen.findByText(/^BITS(-[A-Z2-9]{4}){4}$/, undefined, A_WHILE)).textContent!;
const opensWith = async (path: string, body: object) => (await w.call(null, 'post', path).send(body)).status;
const doneWithCode = async (last: string) => {
  fireEvent.click(screen.getByRole('checkbox'));
  await tap(last);
};

describe('the app and the real server, when the answer gets lost', () => {
  it('a password change is sent again, its code works, and everything goes on', async () => {
    phone = { ...w.ben };
    render(<App />);
    await tap('Profile');
    await tap('Preferences');
    await tap(/^Account/);
    await tap('Password');
    await fill('Current password', PASSWORD);
    await fill('New password', NEXT);
    loses = 'POST /api/auth/password';
    await tap('Change password');
    expect(await screen.findByRole('alert', undefined, A_WHILE)).toHaveTextContent('may already be the new one');
    expect(asked.filter((a) => a.endsWith('password 200')).length).toBeGreaterThan(1);
    // What else asks meanwhile has to wait, and says nothing
    await vi.waitFor(() => expect(asked.some((a) => a.includes('/api/live') && a.endsWith('409'))).toBe(true), A_WHILE);
    loses = null;
    act(() => void window.dispatchEvent(new Event('online')));
    const code = await codeOnScreen();
    expect(codeTroubleOf('ben')).toBe('missing');
    await doneWithCode('Done');
    expect(await screen.findByRole('dialog', { name: 'Account' }, A_WHILE)).toBeInTheDocument();
    expect(codeTroubleOf('ben')).toBeNull();
    asked.length = 0;
    await vi.waitFor(() => expect(asked.some((a) => a.includes('/api/live') && a.endsWith('200'))).toBe(true), A_WHILE);
    expect(await opensWith('/api/auth/login', { handle: 'ben', password: PASSWORD })).toBe(401);
    expect(await opensWith('/api/auth/login', { handle: 'ben', password: NEXT })).toBe(200);
    expect(await opensWith('/api/auth/recover', { handle: 'ben', recoveryCode: code, newPassword: 'Another 1' })).toBe(200);
  }, 60_000);

  it('an account is made once, and the code on the screen is the one that works', async () => {
    const invite = await w.invite(w.ana);
    window.history.replaceState(null, '', `/connect/${invite}`);
    render(<App />);
    await tap('Create account');
    await fill('Handle', 'eve');
    await fill('Display Name', 'Eve New');
    await fill('Password', PASSWORD);
    loses = 'POST /api/auth/register';
    await tap(/^Create Account/);
    expect(await screen.findByRole('alert', undefined, A_WHILE)).toHaveTextContent('may already be there');
    loses = null;
    const code = await codeOnScreen();
    expect(screen.getByText('You and Ana Host are friends now.')).toBeInTheDocument();
    expect(w.count('users', "handle = 'eve'")).toBe(1);
    await doneWithCode('Continue to bits');
    expect(await button('Share a new Bit')).toBeInTheDocument();
    expect(await opensWith('/api/auth/recover', { handle: 'eve', recoveryCode: code, newPassword: 'Another 1' })).toBe(200);
  }, 60_000);

  it('a forgotten password is reset once, and the code on the screen is the one that works', async () => {
    const { recoveryCode } = (await w.call(w.ben, 'post', '/api/auth/recovery-code').send({ password: PASSWORD })).body;
    window.history.replaceState(null, '', '/signin');
    render(<App />);
    await tap('Forgot password');
    await fill('Handle', 'ben');
    await fill(/Recovery Code/, recoveryCode);
    await fill('New Password', NEXT);
    loses = 'POST /api/auth/recover';
    await tap(/^Reset Password/);
    expect(await screen.findByRole('alert', undefined, A_WHILE)).toHaveTextContent('may already be the new one');
    loses = null;
    const code = await codeOnScreen();
    await doneWithCode('Continue to bits');
    expect(await button('Share a new Bit')).toBeInTheDocument();
    expect(await opensWith('/api/auth/login', { handle: 'ben', password: NEXT })).toBe(200);
    expect(await opensWith('/api/auth/recover', { handle: 'ben', recoveryCode: code, newPassword: 'Another 1' })).toBe(200);
  }, 60_000);

  it('asks for the new password when the app was closed before it heard of the change', async () => {
    const attemptId = 'a'.repeat(24);
    await w.call({ ...w.ben }, 'post', '/api/auth/password').send({ currentPassword: PASSWORD, newPassword: NEXT, attemptId }).expect(200);
    phone = { ...w.ben };
    render(<App />);
    expect(await screen.findByText('Your password was changed. Sign in with the new one.', undefined, { timeout: 20_000 })).toBeInTheDocument();
    await fill('Handle', 'ben');
    await fill('Password', NEXT);
    await act(async () => void fireEvent.submit(document.querySelector('form')!));
    expect(await button('Share a new Bit')).toBeInTheDocument();
  }, 60_000);
});
