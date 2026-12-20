// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bitsApi, BitsApiError, isPasswordChanged, onOthersSignedOut } from '../../src/api/client.ts';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  onOthersSignedOut(() => {});
});

const jsonResponse = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'x-bits-app': '1' },
  });

describe('isPasswordChanged (One moment / answer-outstanding check)', () => {
  it('matches 409 with code answer-outstanding regardless of error message text', () => {
    expect(isPasswordChanged(new BitsApiError('Totally different server wording', 409, 'answer-outstanding'))).toBe(true);
    expect(isPasswordChanged(new BitsApiError('One moment. Please try again.', 409, 'answer-outstanding'))).toBe(true);
  });

  it('does NOT match on error message text alone when code is missing or different', () => {
    expect(isPasswordChanged(new BitsApiError('One moment. Please try again.', 409))).toBe(false);
    expect(isPasswordChanged(new BitsApiError('One moment. Please try again.', 409, 'CODE_ENDED'))).toBe(false);
    expect(isPasswordChanged(new BitsApiError('One moment. Please try again.', 400, 'answer-outstanding'))).toBe(false);
    expect(isPasswordChanged(new Error('One moment. Please try again.'))).toBe(false);
  });
});

describe('signingOutOthers forwards signal and attemptId', () => {
  it('forwards signal, attemptId, and pushEndpoint in changePassword', async () => {
    const fetchSpy = vi.fn(async (_url: string, _init?: RequestInit) =>
      jsonResponse(200, { ok: true, signedOut: 1, invitesCancelled: 0, waitingCancelled: 0 })
    );
    vi.stubGlobal('fetch', fetchSpy);
    const after = vi.fn();
    onOthersSignedOut(after);

    const controller = new AbortController();
    await bitsApi.changePassword('old-pass', 'new-pass-1', 'attempt-id-1234567890', controller.signal);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe('/api/auth/password');
    expect(init?.method).toBe('POST');
    expect(init?.signal).toBe(controller.signal);
    expect(JSON.parse(String(init?.body))).toEqual({
      currentPassword: 'old-pass',
      newPassword: 'new-pass-1',
      attemptId: 'attempt-id-1234567890',
      pushEndpoint: null,
    });
    expect(after).toHaveBeenCalledTimes(1);
  });

  it('forwards signal, attemptId, and pushEndpoint in signOutOtherDevices', async () => {
    const fetchSpy = vi.fn(async (_url: string, _init?: RequestInit) =>
      jsonResponse(200, { ok: true, signedOut: 2, invitesCancelled: 1, waitingCancelled: 0 })
    );
    vi.stubGlobal('fetch', fetchSpy);
    const after = vi.fn();
    onOthersSignedOut(after);

    const controller = new AbortController();
    await bitsApi.signOutOtherDevices('attempt-others-12345', controller.signal);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe('/api/auth/sessions');
    expect(init?.method).toBe('DELETE');
    expect(init?.signal).toBe(controller.signal);
    expect(JSON.parse(String(init?.body))).toEqual({
      attemptId: 'attempt-others-12345',
      pushEndpoint: null,
    });
    expect(after).toHaveBeenCalledTimes(1);
  });

  it('rejects without calling fetch when signal is already aborted', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const controller = new AbortController();
    controller.abort();

    await expect(bitsApi.signOutOtherDevices('attempt-aborted-1234', controller.signal)).rejects.toMatchObject({
      status: 0,
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('recoveryCodeSaved', () => {
  it('calls POST /api/auth/recovery-code/saved with { recoveryCode }', async () => {
    const fetchSpy = vi.fn(async () => jsonResponse(200, { ok: true }));
    vi.stubGlobal('fetch', fetchSpy);

    const res = await bitsApi.recoveryCodeSaved('BITS-AAAA-BBBB-CCCC-DDDD');
    expect(res).toEqual({ ok: true });
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe('/api/auth/recovery-code/saved');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({ recoveryCode: 'BITS-AAAA-BBBB-CCCC-DDDD' });
  });

  it('surfaces 409 CODE_ENDED cleanly as BitsApiError', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse(409, { error: 'This code does not work any more. Make a new one.', code: 'CODE_ENDED' })
      )
    );

    await expect(bitsApi.recoveryCodeSaved('BITS-AAAA-BBBB-CCCC-DDDD')).rejects.toMatchObject({
      status: 409,
      code: 'CODE_ENDED',
      message: 'This code does not work any more. Make a new one.',
    });
  });
});
