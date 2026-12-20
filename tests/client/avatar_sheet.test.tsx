// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiUser } from '../../src/api/client.ts';
import { EditAvatarSheet } from '../../src/components/EditAvatarSheet.tsx';
import { Friend } from '../../src/types.ts';

const MAYA: Friend = {
  id: 'maya',
  handle: 'maya',
  name: 'Maya Lin',
  firstName: 'Maya',
  initials: 'ML',
  bio: '',
  avatarGradient: '#333',
  metViaNfcDate: 'Oct',
  metContext: '',
  mutualFriendIds: [],
};
const WITH_PICTURE: Friend = { ...MAYA, avatarUrl: '/media/one.jpg' };
const SAVED = { id: 'maya', avatarUrl: '/media/new.jpg' } as ApiUser;
const REMOVED = { id: 'maya' } as ApiUser;
const TECHNICAL = /jpe?g|png|px|\bKB\b|\bMB\b|upload|server|crop|avatar|HTTP|fetch|\b[45]\d\d\b/i;

const button = (name: string | RegExp) => screen.queryByRole('button', { name });
const tap = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));

interface Sent {
  method: string;
  url: string;
  body: unknown;
  signal?: AbortSignal | null;
  saveId: string | null;
}
/** What each change gets, in order; the last one stays. Requests go through the app's own client. */
type Answer = (request: Sent) => Promise<Response>;
let answers: Answer[];
/** What the server says when asked for the picture it has now. */
let now: () => Promise<Response>;
let requests: Sent[];
const sent = (method: string) => requests.filter((r) => r.method === method);

const bits = (status: number, body: unknown): Answer => async () =>
  new Response(JSON.stringify(body), { status, headers: { 'x-bits-app': '1' } });
/** An answer from something in front of the server, which bits never saw. */
const notBits = (status: number, body: string): Answer => async () => new Response(body, { status });
const noConnection: Answer = async () => {
  throw new TypeError('Failed to fetch');
};
const SAVES: Answer = (request) => bits(200, { user: SAVED, saveId: request.saveId })(request);
const hangs: Answer = ({ signal }) =>
  new Promise((_, reject) => {
    const stopped = () => reject(new DOMException('The user aborted a request.', 'AbortError'));
    if (signal?.aborted) stopped();
    signal?.addEventListener('abort', stopped);
  });

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'x-bits-app': '1' } });
/** The server got the last picture this phone sent, but the phone never heard of it. */
const HAS_OURS = async () => json({ user: SAVED, saveId: sent('PUT').at(-1)!.saveId });
/** Somebody saved a picture on another phone with the same account. */
const HAS_ANOTHER = async () => json({ user: { id: 'maya', avatarUrl: '/media/other.jpg' }, saveId: 'the-other-phone' });

/** jsdom has no image decoder, canvas or layout: these stand in for them. */
/** Which element keeps getting a finger's moves once it has left that element. */
let captured: Map<number, Element>;
const CIRCLE = { left: 40, top: 200, width: 300, height: 300 };
let drawImage: ReturnType<typeof vi.fn>;
/** The colour that lay under the photo when it was drawn. */
let underPhoto: string | null;
let canvases: HTMLCanvasElement[];
const JPEG = new Blob(['only pixels'], { type: 'image/jpeg' });

beforeEach(() => {
  answers = [SAVES];
  requests = [];
  vi.stubGlobal('fetch', (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    if (method === 'GET' && url === '/api/profile/avatar') return now();
    const saveId = new Headers(init.headers).get('X-Bits-Save-Id');
    const request = { method, url, body: init.body, signal: init.signal, saveId };
    requests.push(request);
    return (answers.length > 1 ? answers.shift()! : answers[0])(request);
  });
  let photos = 0;
  URL.createObjectURL = vi.fn(() => `blob:http://localhost/photo-${++photos}`);
  URL.revokeObjectURL = vi.fn();
  captured = new Map();
  Element.prototype.setPointerCapture = function (pointerId: number) {
    captured.set(pointerId, this);
  };
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
    ...CIRCLE,
    x: CIRCLE.left,
    y: CIRCLE.top,
    right: CIRCLE.left + CIRCLE.width,
    bottom: CIRCLE.top + CIRCLE.height,
  } as DOMRect);
  let filled: string | null = null;
  underPhoto = null;
  drawImage = vi.fn(() => void (underPhoto = filled));
  canvases = [];
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    canvases.push(this);
    return {
      fillStyle: '#000000',
      fillRect(x: number, y: number, width: number, height: number) {
        if (x === 0 && y === 0 && width === 512 && height === 512) filled = this.fillStyle;
      },
      drawImage,
    } as unknown as CanvasRenderingContext2D;
  } as never);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done, type) =>
    done(type === 'image/jpeg' ? JPEG : null)
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Runs the frame that animations still wait for first, or they would wait for it in every later test. */
const backToRealTime = () => {
  act(() => void vi.runOnlyPendingTimers());
  vi.useRealTimers();
};

function open(person = MAYA) {
  now = async () => json({ user: { id: person.id, avatarUrl: person.avatarUrl } });
  const props = { person, onClose: vi.fn(), onSaved: vi.fn() };
  const view = render(<EditAvatarSheet {...props} />);
  /** What App does when the server says that this person changed */
  const changed = (avatarUrl: string | undefined) => view.rerender(<EditAvatarSheet {...props} person={{ ...person, avatarUrl }} />);
  return { ...props, ...view, changed };
}

const thePhoto = () => screen.getByAltText('The photo you chose') as HTMLImageElement;

function choosePhoto(from: 'camera' | 'library' = 'library', width = 3000, height = 4000) {
  const input = document.querySelector(
    from === 'camera' ? 'input[type="file"][capture]' : 'input[type="file"]:not([capture])'
  ) as HTMLInputElement;
  fireEvent.change(input, { target: { files: [new File(['GPS'], 'IMG_1.HEIC', { type: 'image/heic' })] } });
  Object.defineProperties(thePhoto(), { naturalWidth: { value: width }, naturalHeight: { value: height } });
  fireEvent.load(thePhoto());
}

describe('placing the photo', () => {
  /** One finger of a hand on the photo, in screen points. */
  const finger = (pointerId: number) => {
    const send = (type: 'Down' | 'Move' | 'Up' | 'Cancel') => (clientX: number, clientY: number) =>
      fireEvent[`pointer${type}`](thePhoto().parentElement!, { pointerId, clientX, clientY });
    return { down: send('Down'), move: send('Move'), up: send('Up'), cancel: send('Cancel') };
  };

  const whole = (n: number) => Math.round(n) + 0; // never -0

  /** The square of the photo that the circle shows, in photo pixels, read from where the photo is drawn. */
  function shownSquare() {
    const { naturalWidth, naturalHeight, style } = thePhoto();
    const [, tx, ty, zoom] = style.transform.match(/translate\((.+)%, (.+)%\) scale\((.+)\)/)!.map(Number);
    const part = (value: string) => Number.parseFloat(value) / 100;
    const edge = (start: number, length: number, shift: number) =>
      start + length / 2 + (shift / 100) * length - (length * zoom) / 2;
    const size = naturalWidth / (part(style.width) * zoom);
    return {
      x: whole(-edge(part(style.left), part(style.width), tx) * size),
      y: whole(-edge(part(style.top), part(style.height), ty) * size),
      size: whole(size),
      tall: whole(naturalHeight / (part(style.height) * zoom)), // as wide as tall, or the photo is stretched
    };
  }

  /** Saves, and returns the square that went into the picture. It must be the one on screen. */
  async function savedSquare() {
    const shown = shownSquare();
    tap('Save');
    await waitFor(() => expect(sent('PUT')).toHaveLength(1));
    const [, x, y, width, height] = drawImage.mock.calls[0];
    const size = (canvases[0].width * thePhoto().naturalWidth) / width;
    const drawn = {
      x: whole((-x * size) / canvases[0].width),
      y: whole((-y * size) / canvases[0].width),
      size: whole(size),
      tall: whole((canvases[0].height * thePhoto().naturalHeight) / height),
    };
    expect(drawn).toEqual(shown);
    return drawn;
  }
  const square = (x: number, y: number, size: number) => ({ x, y, size, tall: size });

  beforeEach(() => {
    open();
    choosePhoto();
  });

  it('keeps every finger on the photo for itself: the page under it must not scroll or zoom', () => {
    expect(screen.getByRole('group', { name: /Move the photo/ })).toHaveClass('touch-none');
    expect(thePhoto().parentElement).toHaveClass('touch-none');
  });

  it('starts with the middle of the photo', async () => {
    expect(await savedSquare()).toEqual(square(0, 500, 3000));
  });

  it('follows one finger', async () => {
    const one = finger(1);
    one.down(190, 350);
    one.move(190, 335);
    one.move(190, 320);
    one.up(190, 320);
    expect(await savedSquare()).toEqual(square(0, 800, 3000)); // a tenth of the circle further down the photo
  });

  it('keeps following a finger that slides off the photo', async () => {
    finger(1).down(190, 350);
    const over = captured.get(1) ?? document.body;
    fireEvent.pointerMove(over, { pointerId: 1, clientX: 190, clientY: 150 }); // above the sheet
    fireEvent.pointerMove(over, { pointerId: 1, clientX: 190, clientY: 165 }); // and a little back down
    expect(await savedSquare()).toEqual(square(0, 850, 3000)); // from 1000, the lower edge of the photo
  });

  it('stays as it is while it is being saved, under any finger', async () => {
    answers = [hangs];
    const [one, two] = [finger(1), finger(2)];
    one.down(190, 350); // before the save
    const saved = await savedSquare();
    one.move(190, 300);
    one.up(190, 300);
    two.down(190, 350);
    two.move(190, 300);
    expect(screen.getByRole('slider', { name: 'Zoom' })).toBeDisabled();
    expect(shownSquare()).toEqual(saved);
  });

  it('zooms with two fingers around the one that stays still', async () => {
    const [one, two] = [finger(1), finger(2)];
    one.down(115, 275);
    two.down(165, 275);
    two.move(190, 275);
    two.move(215, 275); // twice as far apart
    // The spot under finger one was 750, 1250 and still is: a quarter into the square both ways
    expect(await savedSquare()).toEqual(square(375, 875, 1500));
  });

  it('zooms back out when the fingers come together', async () => {
    const [one, two] = [finger(1), finger(2)];
    one.down(115, 350);
    two.down(265, 350);
    two.move(340, 350);
    expect(shownSquare().size).toBe(2000);
    one.move(190, 350);
    expect(await savedSquare()).toEqual(square(0, 500, 3000));
  });

  it('zooms around the middle with the slider', async () => {
    fireEvent.change(screen.getByRole('slider', { name: 'Zoom' }), { target: { value: '2' } });
    expect(await savedSquare()).toEqual(square(750, 1250, 1500));
  });

  it.each(['up', 'cancel'] as const)('forgets a finger after its pointer %s', async (end) => {
    const [one, two] = [finger(1), finger(2)];
    one.down(190, 350);
    one.move(190, 320);
    one[end](190, 320);
    one.move(190, 470); // a mouse passing over, nothing is held down
    expect(shownSquare()).toEqual(square(0, 800, 3000));

    two.down(265, 350); // alone, so it moves the photo and does not zoom
    two.move(265, 380);
    expect(await savedSquare()).toEqual(square(0, 500, 3000));
  });

  it.each(['up', 'cancel'] as const)('goes on with the finger that is left when the other one ends with %s', async (end) => {
    const [one, two] = [finger(1), finger(2)];
    one.down(115, 275);
    two.down(165, 275);
    two.move(215, 275);
    two[end](215, 275);
    one.move(115, 245);
    expect(await savedSquare()).toEqual(square(375, 1025, 1500));
  });
});

describe('saving the picture', () => {
  it.each(['camera', 'library'] as const)('sends a 512 px square drawn from the photo, never the photo itself (%s)', async (from) => {
    const { onSaved, baseElement } = open();
    choosePhoto(from);
    expect(baseElement.textContent).not.toMatch(TECHNICAL);
    tap('Save');
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(SAVED));
    expect(sent('PUT').map((r) => [r.url, r.body])).toEqual([['/api/profile/avatar', JPEG]]);
    expect([canvases[0].width, canvases[0].height]).toEqual([512, 512]);
  });

  it('puts white under a see-through picture, on screen and in the file', async () => {
    const { onSaved } = open();
    choosePhoto();
    expect(thePhoto()).toHaveClass('bg-white');
    tap('Save');
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(underPhoto).toBe('#ffffff');
  });

  it.each(['camera', 'library'] as const)('takes the same photo a second time (%s)', async (from) => {
    open();
    const input = document.querySelector<HTMLInputElement>(`input${from === 'camera' ? '[capture]' : ':not([capture])'}`)!;
    const photo = new File(['x'], 'IMG_1.jpg', { type: 'image/jpeg' });
    const user = userEvent.setup(); // like a browser, says nothing when the choice is the same as before
    for (const _ of [1, 2]) {
      await user.upload(input, photo);
      expect(thePhoto()).toBeInTheDocument();
      tap('Cancel');
      tap('Discard');
      expect(screen.queryByAltText('The photo you chose')).toBeNull();
    }
  });

  it('sends the picture once when Save is tapped twice', async () => {
    answers = [() => new Promise(() => {})];
    open();
    choosePhoto();
    const save = screen.getByRole('button', { name: 'Save' });
    await act(async () => {
      save.click(); // both before React can show the button as busy
      save.click();
    });
    expect(sent('PUT')).toHaveLength(1);
  });

  it('goes back to the choices when the file cannot be opened as a photo', () => {
    open();
    const input = document.querySelector('input[type="file"]:not([capture])') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(['?'], 'notes.txt', { type: 'text/plain' })] } });
    fireEvent.error(thePhoto());
    expect(screen.getByRole('alert').textContent).toMatch(/couldn't be opened/i);
    expect(button('Take a photo')).toBeInTheDocument();
  });

  const LATER = "Your picture couldn't be saved. Try again in a minute.";
  it.each<[string, Answer, string]>([
    ['there is no connection', noConnection, "Your picture couldn't be saved. Check your connection and try again."],
    ['bits says why', bits(413, { error: 'This picture is too large.' }), 'This picture is too large.'],
    ['bits breaks', bits(500, { error: 'SQLITE_BUSY: database is locked' }), LATER],
    ['bits refuses the request itself', bits(403, { error: 'Missing X-Bits-Client header' }), LATER],
    ['a page comes from in front of bits (400)', notBits(400, '<html>400 Bad Request</html>'), LATER],
    ['a page comes from in front of bits (413)', notBits(413, '<html>413 Request Entity Too Large</html>'), LATER],
    ['a page comes from in front of bits (429)', notBits(429, '<html>429 Too Many Requests</html>'), LATER],
    ['a page comes from in front of bits (503)', notBits(503, '<html>503 Service Unavailable</html>'), LATER],
    ['a text comes from in front of bits', notBits(429, '{"error":"rate_limited: zone 4f2a"}'), LATER],
    ['the sign-in has ended', bits(401, { error: 'Authentication required' }), "You're signed out. Sign in again to change your picture."],
  ])('keeps the photo and says what to do when %s', async (_when, answer, words) => {
    answers = [answer, SAVES];
    const { onSaved, onClose } = open(WITH_PICTURE);
    choosePhoto();
    tap('Save');
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(words);
    expect(alert.textContent).not.toMatch(TECHNICAL);
    expect(thePhoto()).toBeInTheDocument();
    expect(onSaved).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();

    tap('Save');
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(SAVED));
  });

  it('does not blame the connection when the phone cannot draw the picture', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done) => done(null));
    open();
    choosePhoto();
    tap('Save');
    expect((await screen.findByRole('alert')).textContent).toBe("Your picture couldn't be saved. Try again.");
    expect(requests).toEqual([]);
  });
});

describe('nothing is lost without asking', () => {
  it.each(['camera', 'library'] as const)('asks before Cancel throws away a photo (%s), then goes back to the choices', async (from) => {
    const { onClose } = open(WITH_PICTURE);
    choosePhoto(from);
    fireEvent.change(screen.getByRole('slider', { name: 'Zoom' }), { target: { value: '2' } });

    tap('Cancel');
    expect(screen.getByRole('alertdialog')).toHaveTextContent(/isn't saved yet/);
    expect(thePhoto()).toBeInTheDocument();
    tap('Keep editing');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(thePhoto().style.transform).toContain('scale(2)'); // still placed as it was

    tap('Cancel');
    tap('Discard');
    expect(screen.queryByAltText('The photo you chose')).toBeNull();
    expect(button('Take a photo')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    expect(requests).toEqual([]);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:http://localhost/photo-1');
  });

  it('starts the next photo without the message about the last one', async () => {
    answers = [noConnection];
    open();
    choosePhoto();
    tap('Save');
    await screen.findByRole('alert');
    tap('Cancel');
    tap('Discard');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('closes at once from the choices, where nothing can be lost', async () => {
    const { onClose } = open(WITH_PICTURE);
    tap('Close');
    expect(onClose).toHaveBeenCalledOnce();
    await act(() => new Promise((done) => setTimeout(done, 550))); // sooner, it is the rest of a double tap
    fireEvent.click(screen.getByRole('dialog').parentElement!); // beside the sheet
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('does not take a tap beside the sheet for an answer while a photo is being placed', async () => {
    const { onClose } = open();
    choosePhoto();
    await act(() => new Promise((done) => setTimeout(done, 550)));
    fireEvent.click(screen.getByRole('dialog').parentElement!);
    expect(onClose).not.toHaveBeenCalled();
    expect(thePhoto()).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).toBeNull(); // it isn't a question either
  });
});

describe('removing the picture', () => {
  it('is offered only when there is one', () => {
    open();
    expect(button('Choose from your photos')).toBeInTheDocument();
    expect(button(/remove/i)).toBeNull();
    cleanup();
    open(WITH_PICTURE);
    expect(button('Remove picture')).toBeInTheDocument();
  });

  it('asks first, and leaves the picture alone when the answer is no', async () => {
    const { onSaved } = open(WITH_PICTURE);
    tap('Remove picture');
    expect(screen.getByRole('alertdialog')).toHaveTextContent(/your initials/);
    expect(requests).toEqual([]);
    tap('Keep it');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(requests).toEqual([]);
    expect(onSaved).not.toHaveBeenCalled();
  });

  it('removes it once after a yes, and says so when that fails', async () => {
    answers = [noConnection, bits(200, { user: REMOVED })];
    const { onSaved } = open(WITH_PICTURE);
    const yes = () => {
      tap('Remove picture');
      const remove = screen.getByRole('button', { name: 'Remove' });
      fireEvent.click(remove);
      fireEvent.click(remove);
    };
    yes();
    expect((await screen.findByRole('alert')).textContent).toBe(
      "Your picture couldn't be removed. Check your connection and try again."
    );
    expect(sent('DELETE')).toHaveLength(1);
    expect(onSaved).not.toHaveBeenCalled();

    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    yes();
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(REMOVED));
    expect(sent('DELETE')).toHaveLength(2);
  });
});

describe('a request that hangs', () => {
  it('stops saving on Cancel, and can save the same photo after all', async () => {
    answers = [hangs, SAVES];
    const { onSaved, onClose } = open(WITH_PICTURE);
    choosePhoto();
    tap('Save');
    await waitFor(() => expect(sent('PUT')).toHaveLength(1));
    expect(button(/Saving/)).toBeDisabled();

    tap('Cancel');
    expect(sent('PUT')[0].signal?.aborted).toBe(true);
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    await act(async () => {});
    expect(screen.queryByRole('alert')).toBeNull(); // it was their own choice
    expect([onSaved, onClose].map((fn) => fn.mock.calls.length)).toEqual([0, 0]);

    tap('Keep editing');
    tap('Save');
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(SAVED));
    expect(sent('PUT')).toHaveLength(2);
  });

  it('is ready for another photo after Cancel and Discard', async () => {
    answers = [hangs];
    open();
    choosePhoto();
    tap('Save');
    tap('Cancel');
    tap('Discard');
    await act(async () => {});
    expect(button('Take a photo')).toBeEnabled();
    expect(screen.queryByRole('alert')).toBeNull();
    choosePhoto('camera');
    expect(button('Save')).toBeEnabled();
  });

  it.each(['Keep editing', 'Discard'])('shows the new picture when the server had it before Cancel (%s)', async (reply) => {
    answers = [hangs];
    const { onSaved } = open(WITH_PICTURE);
    now = HAS_OURS;
    choosePhoto();
    tap('Save');
    await waitFor(() => expect(sent('PUT')).toHaveLength(1));
    tap('Cancel');
    tap(reply);
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(SAVED));
  });

  it('leaves a photo chosen meanwhile alone when that news comes late', async () => {
    let late = (_: Response) => {};
    answers = [hangs];
    const { onSaved } = open();
    const asked = vi.fn(() => new Promise<Response>((resolve) => (late = resolve)));
    now = asked;
    choosePhoto();
    tap('Save');
    await waitFor(() => expect(sent('PUT')).toHaveLength(1));
    tap('Cancel');
    tap('Discard');
    await waitFor(() => expect(asked).toHaveBeenCalledOnce());
    choosePhoto();
    await act(async () => late(await HAS_OURS()));
    expect(onSaved).not.toHaveBeenCalled();
    expect(thePhoto()).toBeInTheDocument();
  });

  it('says nothing more once the sheet is gone', async () => {
    let late = (_: Response) => {};
    answers = [() => new Promise((resolve) => (late = resolve))];
    const { onSaved, unmount } = open();
    choosePhoto();
    tap('Save');
    await waitFor(() => expect(sent('PUT')).toHaveLength(1));
    unmount(); // signed out meanwhile: this must not bring the person back
    await act(async () => late(await SAVES(sent('PUT')[0])));
    expect(onSaved).not.toHaveBeenCalled();
  });

  it('gives up by itself after a while, and looks whether the picture arrived all the same', async () => {
    vi.useFakeTimers();
    try {
      answers = [hangs];
      const { onSaved } = open(WITH_PICTURE);
      choosePhoto();
      tap('Save');
      await act(async () => void (await vi.advanceTimersByTimeAsync(30_000)));
      expect(screen.getByRole('alert').textContent).toMatch(/Check your connection/);
      expect(button('Save')).toBeEnabled();
      expect(onSaved).not.toHaveBeenCalled();

      now = HAS_OURS;
      tap('Save');
      await act(async () => void (await vi.advanceTimersByTimeAsync(30_000)));
      expect(onSaved).toHaveBeenCalledWith(SAVED);
    } finally {
      backToRealTime();
    }
  });

  it('can be left while the picture is being removed', async () => {
    answers = [hangs];
    const { onClose } = open(WITH_PICTURE);
    tap('Remove picture');
    tap('Remove');
    expect(button(/Removing/)).toBeDisabled();
    tap('Close');
    expect(onClose).toHaveBeenCalledOnce();
    expect(sent('DELETE')[0].signal?.aborted).toBe(true);
  });
});

describe('a change without an answer, not even to the question whether it arrived', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(backToRealTime);
  const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
  const noAnswer = () => Promise.reject(new TypeError('Failed to fetch'));
  const FAILED = /couldn't be saved\. Check your connection/;

  /** Saves a photo, hears nothing for half a minute, and then nothing to the question either. */
  const hung = async (person = WITH_PICTURE) => {
    answers = [hangs];
    const view = open(person);
    const ask = (next: () => Promise<Response>) => (now = vi.fn(next));
    ask(noAnswer);
    choosePhoto();
    tap('Save');
    await wait(30_100);
    expect(screen.getByRole('alert').textContent).toMatch(FAILED);
    expect(view.onSaved).not.toHaveBeenCalled();
    return { ...view, ask };
  };

  it('is recognised when the live update brings the picture', async () => {
    const { onSaved, changed, ask } = await hung();
    ask(HAS_OURS);
    changed(SAVED.avatarUrl);
    await wait(10);
    expect(onSaved.mock.calls).toEqual([[SAVED]]);
    await wait(300_000);
    expect(onSaved).toHaveBeenCalledOnce();
  });

  it('is recognised a little later without any news, or when the connection is back', async () => {
    const { onSaved, ask } = await hung();
    const asked = ask(HAS_OURS);
    await wait(20_000);
    expect(onSaved.mock.calls).toEqual([[SAVED]]);
    expect(asked).toHaveBeenCalledOnce();
    cleanup();

    const second = await hung();
    second.ask(HAS_OURS);
    fireEvent(window, new Event('online'));
    await wait(10);
    expect(second.onSaved.mock.calls).toEqual([[SAVED]]);
  });

  it('stays unsaved when the picture came from another phone, and stops asking at some point', async () => {
    const { onSaved, changed, ask } = await hung();
    const asked = ask(HAS_ANOTHER);
    changed('/media/other.jpg');
    await wait(600_000);
    expect(onSaved).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toMatch(FAILED);
    expect(thePhoto()).toBeInTheDocument();
    expect(asked.mock.calls.length).toBeLessThan(8);
  });

  it('is left alone once a second try is on its way, or another photo is there', async () => {
    const { onSaved, changed, ask } = await hung();
    const first = sent('PUT')[0].saveId;
    tap('Save');
    await wait(10);
    ask(async () => json({ user: SAVED, saveId: first }));
    changed(SAVED.avatarUrl);
    await wait(20_000);
    expect(onSaved).not.toHaveBeenCalled();
    expect(button(/Saving/)).toBeInTheDocument();
    cleanup();

    const second = await hung();
    tap('Cancel');
    tap('Discard');
    choosePhoto();
    second.ask(HAS_OURS);
    second.changed(SAVED.avatarUrl);
    await wait(60_000);
    expect(second.onSaved).not.toHaveBeenCalled();
    expect(thePhoto()).toBeInTheDocument();
  });

  it('is recognised for a removed picture too', async () => {
    answers = [hangs];
    const { onSaved, changed } = open(WITH_PICTURE);
    now = noAnswer;
    tap('Remove picture');
    tap('Remove');
    await wait(30_100);
    expect(screen.getByRole('alert').textContent).toMatch(/couldn't be removed/);
    now = async () => json({ user: REMOVED });
    changed(undefined);
    await wait(10);
    expect(onSaved.mock.calls).toEqual([[REMOVED]]);
  });
});

describe('two phones with the same account', () => {
  const FAILED = "Your picture couldn't be saved. Check your connection and try again.";

  it.each([
    ['its own id', HAS_ANOTHER],
    ['no id, from an older version of the app', async () => json({ user: { id: 'maya', avatarUrl: '/media/other.jpg' } })],
  ])('keeps the photo when the connection drops and the other phone saved one with %s', async (_id, theirs) => {
    answers = [noConnection, SAVES];
    const { onSaved, onClose } = open(WITH_PICTURE);
    const asked = (now = vi.fn(theirs));
    choosePhoto('camera');
    tap('Save');
    expect((await screen.findByRole('alert')).textContent).toBe(FAILED);
    await waitFor(() => expect(asked).toHaveBeenCalledOnce());
    await act(async () => {});
    expect(onSaved).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(thePhoto()).toBeInTheDocument();

    tap('Save');
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(SAVED));
    const [first, second] = sent('PUT').map((r) => r.saveId);
    expect(second).not.toBe(first); // or the first save would pass for the second one
  });

  it('keeps the photo when the save takes too long and the other phone saved one meanwhile', async () => {
    vi.useFakeTimers();
    try {
      answers = [hangs];
      const { onSaved } = open(WITH_PICTURE);
      now = HAS_ANOTHER;
      choosePhoto('camera');
      tap('Save');
      await act(async () => void (await vi.advanceTimersByTimeAsync(31_000)));
      expect(screen.getByRole('alert').textContent).toBe(FAILED);
      expect(onSaved).not.toHaveBeenCalled();
      expect(thePhoto()).toBeInTheDocument();
    } finally {
      backToRealTime();
    }
  });

  it('keeps the photo when the other phone replaced it before the answer came', async () => {
    answers = [() => HAS_ANOTHER()];
    const { onSaved } = open(WITH_PICTURE);
    choosePhoto();
    tap('Save');
    expect((await screen.findByRole('alert')).textContent).toBe("Your picture couldn't be saved. Try again.");
    expect(button('Save')).toBeEnabled();
    expect(onSaved).not.toHaveBeenCalled();
    expect(thePhoto()).toBeInTheDocument();
  });

  it.each<[string, Answer, string]>([
    ['the request fails', noConnection, "Your picture couldn't be removed. Check your connection and try again."],
    ['the answer comes', () => HAS_ANOTHER(), "Your picture couldn't be removed. Try again."],
  ])('does not call a picture removed when there is a new one by the time %s', async (_when, answer, words) => {
    answers = [answer];
    const { onSaved, onClose } = open(WITH_PICTURE);
    now = HAS_ANOTHER;
    tap('Remove picture');
    tap('Remove');
    expect((await screen.findByRole('alert')).textContent).toBe(words);
    await act(async () => {});
    expect([onSaved, onClose].map((fn) => fn.mock.calls.length)).toEqual([0, 0]);
    expect(button('Remove picture')).toBeEnabled();
  });

  it('calls it removed when only the answer got lost', async () => {
    answers = [noConnection];
    const { onSaved } = open(WITH_PICTURE);
    now = async () => json({ user: REMOVED });
    tap('Remove picture');
    tap('Remove');
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(REMOVED));
  });

  it('leaves it to the second try when news about the first one comes late', async () => {
    let late = (_: Response) => {};
    answers = [noConnection, hangs];
    const { onSaved } = open(WITH_PICTURE);
    now = () => new Promise((resolve) => (late = resolve));
    choosePhoto();
    tap('Save');
    await screen.findByRole('alert');
    fireEvent.change(screen.getByRole('slider', { name: 'Zoom' }), { target: { value: '2' } }); // not the same picture any more
    const arrived = HAS_OURS();
    tap('Save');
    await waitFor(() => expect(sent('PUT')).toHaveLength(2));
    await act(async () => late(await arrived));
    expect(onSaved).not.toHaveBeenCalled();
    expect(button(/Saving/)).toBeInTheDocument();
  });
});

describe('pulling the sheet down by its top', () => {
  /** Pulls slowly, so that only the distance counts. */
  const pull = async (distance: number) => {
    const at = (clientY: number) => ({ pointerId: 7, isPrimary: true, button: 0, clientX: 190, clientY });
    const pause = (ms: number) => act(() => new Promise<void>((done) => setTimeout(done, ms)));
    fireEvent.pointerDown(screen.getByRole('heading'), at(300));
    for (const part of [0.1, 0.5, 1]) {
      fireEvent.pointerMove(window, at(300 + distance * part));
      await pause(40);
    }
    await pause(150);
    fireEvent.pointerMove(window, at(300 + distance));
    await pause(40);
    fireEvent.pointerUp(window, at(300 + distance));
    await pause(40);
  };

  it('closes the choices, but not after a short pull', async () => {
    const { onClose } = open();
    await pull(40);
    expect(onClose).not.toHaveBeenCalled();
    await pull(160);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('asks first when a photo would be lost', async () => {
    const { onClose } = open();
    choosePhoto();
    await pull(160);
    expect(onClose).not.toHaveBeenCalled();
    tap('Keep editing');
    expect(thePhoto()).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());

    await pull(160);
    tap('Discard');
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('stops a save that is under way', async () => {
    answers = [hangs];
    open();
    choosePhoto();
    tap('Save');
    await pull(160);
    expect(sent('PUT')[0].signal?.aborted).toBe(true);
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
  });
});
