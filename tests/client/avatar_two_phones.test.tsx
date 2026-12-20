// @vitest-environment jsdom
import React from 'react';
import { Blob as RealBlob } from 'node:buffer';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BitsServerInstance, createBitsServer } from '../../server/app.ts';
import { apiUserToFriend } from '../../src/api/client.ts';
import { EditAvatarSheet } from '../../src/components/EditAvatarSheet.tsx';
import { jpeg } from '../server/helpers.ts';

/** The sheet runs on phone A against the real server. Phone B is signed in to the same account. */
let dir: string;
let srv: BitsServerInstance;
let phoneA: string[];
let phoneB: string[];
/** What happens to phone A's next change: the request is lost on the way there, or the answer on the way back. */
let lose: 'request' | 'answer' | null;
/** Happens while phone A waits for that. */
let meanwhile: () => Promise<unknown>;
let photoNote: string;

const cookiesOf = (res: request.Response) => res.headers['set-cookie'] as unknown as string[];
const saveOnB = async (note: string) =>
  (await request(srv.app).put('/api/profile/avatar').set('Cookie', phoneB).type('image/jpeg').send(jpeg({ note })).expect(200)).body.user;
const picture = async () => {
  const { user } = (await request(srv.app).get('/api/auth/me').set('Cookie', phoneB).expect(200)).body;
  if (!user.avatarUrl) return null;
  const file = await request(srv.app).get(user.avatarUrl).set('Cookie', phoneB).expect(200);
  return /pixels-(\w+)/.exec(file.body.toString('latin1'))![1];
};

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bits-two-phones-'));
  srv = createBitsServer({ dataDir: dir, pushOffline: true });
  const login = { handle: 'maya', password: 'Password123!' };
  phoneA = cookiesOf(await request(srv.app).post('/api/auth/register').send({ ...login, displayName: 'Maya' }).expect(201));
  phoneB = cookiesOf(await request(srv.app).post('/api/auth/login').send(login).expect(200));
  lose = null;
  meanwhile = async () => {};

  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const method = (init.method ?? 'GET').toLowerCase() as 'get' | 'put' | 'delete';
    const lost = method === 'get' ? null : lose;
    if (lost) await meanwhile();
    if (lost === 'request') throw new TypeError('Failed to fetch');
    const req = request(srv.app)[method](url).set('Cookie', phoneA);
    new Headers(init.headers).forEach((value, name) => void req.set(name, value));
    const body = init.body as unknown as RealBlob | undefined;
    const res = await (body ? req.send(Buffer.from(await body.arrayBuffer())) : req);
    if (lost) throw new TypeError('Failed to fetch');
    return new Response(JSON.stringify(res.body), { status: res.status, headers: { 'x-bits-app': '1' } });
  });

  URL.createObjectURL = () => 'blob:http://localhost/photo';
  URL.revokeObjectURL = () => {};
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ fillRect() {}, drawImage() {} } as never);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done) =>
    done(new RealBlob([jpeg({ note: photoNote })], { type: 'image/jpeg' }) as unknown as Blob)
  );
});

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await srv.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const tap = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
async function openOnA() {
  const { user } = (await request(srv.app).get('/api/auth/me').set('Cookie', phoneA).expect(200)).body;
  const onSaved = vi.fn();
  render(<EditAvatarSheet person={apiUserToFriend(user, true)} onClose={vi.fn()} onSaved={onSaved} />);
  return onSaved;
}
function takePhotoOnA(note: string) {
  photoNote = note;
  fireEvent.change(document.querySelector('input[capture]')!, { target: { files: [new File(['x'], 'IMG_1.jpg')] } });
  const photo = screen.getByAltText('The photo you chose');
  Object.defineProperties(photo, { naturalWidth: { value: 3000 }, naturalHeight: { value: 4000 } });
  fireEvent.load(photo);
}

describe('two phones, one account, and the real server', () => {
  it("never takes the other phone's picture for its own", async () => {
    await saveOnB('old');
    const onSaved = await openOnA();
    takePhotoOnA('fromA');
    lose = 'request';
    meanwhile = () => saveOnB('fromB');
    tap('Save');
    expect(await screen.findByRole('alert')).toHaveTextContent("couldn't be saved");
    await act(() => new Promise((done) => setTimeout(done, 100)));
    expect(onSaved).not.toHaveBeenCalled();
    expect(screen.getByAltText('The photo you chose')).toBeInTheDocument();
    expect(await picture()).toBe('fromB');

    lose = null;
    tap('Save');
    await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
    expect(await picture()).toBe('fromA');
  });

  it('recognises its own picture when only the answer got lost', async () => {
    await saveOnB('old');
    const onSaved = await openOnA();
    takePhotoOnA('fromA');
    lose = 'answer';
    tap('Save');
    await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
    expect(await picture()).toBe('fromA');
  });

  it('says a picture is removed only when none is left', async () => {
    await saveOnB('old');
    const onSaved = await openOnA();
    const remove = () => {
      tap('Remove picture');
      tap('Remove');
    };
    lose = 'request';
    meanwhile = () => saveOnB('fromB');
    remove();
    expect(await screen.findByRole('alert')).toHaveTextContent("couldn't be removed");
    await act(() => new Promise((done) => setTimeout(done, 100)));
    expect(onSaved).not.toHaveBeenCalled();
    expect(await picture()).toBe('fromB');

    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    lose = 'answer';
    meanwhile = async () => {};
    remove();
    await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
    expect(onSaved.mock.calls[0][0]).not.toHaveProperty('avatarUrl');
    expect(await picture()).toBeNull();
  });
});
