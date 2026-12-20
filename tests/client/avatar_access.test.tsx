// @vitest-environment jsdom
import React, { useState } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { AnimatePresence, MotionGlobalConfig } from 'framer-motion';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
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
  avatarUrl: '/media/one.jpg',
  metViaNfcDate: 'Oct',
  metContext: '',
  mutualFriendIds: [],
};

/** The phone's own "reduce motion" setting. */
let calm = false;
let settingChanged = () => {};
const setCalm = (on: boolean) => {
  calm = on;
  settingChanged();
};

/** A profile with the button that opens the sheet, like in the app. */
const Page = () => {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Your picture
      </button>
      <AnimatePresence>
        {open && <EditAvatarSheet person={MAYA} onClose={() => setOpen(false)} onSaved={vi.fn()} />}
      </AnimatePresence>
    </>
  );
};

const wait = async (ms: number) => {
  for (let left = ms; left > 0; left -= 50) await act(async () => void (await vi.advanceTimersByTimeAsync(Math.min(left, 50))));
};
const button = (name: string) => screen.getByRole('button', { name });
const tap = async (name: string) => {
  fireEvent.click(button(name));
  await wait(20);
};
const press = async (key: string) => {
  fireEvent.keyDown(document.activeElement ?? document.body, { key });
  await wait(20);
};
const sheet = () => screen.queryByRole('dialog', { name: 'Profile picture' });
const question = () => screen.queryByRole('alertdialog');
const photo = () => screen.queryByAltText('The photo you chose') as HTMLImageElement | null;
const beside = (what: HTMLElement) => fireEvent.click(what.getAttribute('role') === 'dialog' ? what.parentElement! : what);

const openSheet = async () => {
  button('Your picture').focus();
  await tap('Your picture');
};
const choosePhoto = async () => {
  const input = document.querySelector('input[type="file"]:not([capture])')!;
  fireEvent.change(input, { target: { files: [new File(['x'], 'IMG_1.jpg', { type: 'image/jpeg' })] } });
  Object.defineProperties(photo()!, { naturalWidth: { value: 3000 }, naturalHeight: { value: 4000 } });
  fireEvent.load(photo()!);
  await wait(20);
};

beforeAll(() => {
  vi.useFakeTimers();
  window.matchMedia = ((query: string) => ({
    get matches() {
      return query.includes('reduced-motion') && calm;
    },
    addEventListener: (_: string, listener: () => void) => (settingChanged = listener),
    removeEventListener: () => {},
  })) as never;
});
afterAll(() => vi.useRealTimers());

beforeEach(() => {
  MotionGlobalConfig.skipAnimations = true;
  URL.createObjectURL = () => 'blob:http://localhost/photo';
  URL.revokeObjectURL = () => {};
  render(<Page />);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  MotionGlobalConfig.skipAnimations = false;
  setCalm(false);
});

describe('a double tap', () => {
  it('on your picture opens the sheet, and the second tap does not close it again', async () => {
    await openSheet();
    await wait(230);
    beside(sheet()!); // where your picture was, the dark part of the sheet lies by now
    await wait(400);
    expect(sheet()).toBeInTheDocument();

    beside(sheet()!);
    await wait(100);
    expect(sheet()).toBeNull();
  });

  it('on Remove or Cancel asks, and the second tap does not take the question away', async () => {
    await openSheet();
    await tap('Remove picture');
    await wait(230);
    beside(question()!);
    await wait(400);
    expect(question()).toHaveTextContent('Remove your picture?');
    beside(question()!);
    await wait(100);
    expect(question()).toBeNull();

    await choosePhoto();
    await tap('Cancel');
    await wait(230);
    beside(question()!);
    await wait(100);
    expect(question()).toHaveTextContent(/isn't saved yet/);
  });
});

describe('with a keyboard', () => {
  it('moves the focus into the sheet, and back to your picture after it closed', async () => {
    await openSheet();
    expect(sheet()).toHaveFocus();
    await tap('Close');
    expect(sheet()).toBeNull();
    expect(button('Your picture')).toHaveFocus();
  });

  it('closes with Escape while nothing can be lost', async () => {
    await openSheet();
    await press('Escape');
    expect(sheet()).toBeNull();
    expect(button('Your picture')).toHaveFocus();
    await press('Escape'); // nothing is listening any more
    expect(sheet()).toBeNull();
  });

  it('asks on Escape before a photo is lost, and takes a second Escape for a no', async () => {
    await openSheet();
    await choosePhoto();
    const placed = document.activeElement;
    await press('Escape');
    expect(question()).toHaveTextContent(/isn't saved yet/);
    expect(button('Keep editing')).toHaveFocus();

    await press('Escape');
    expect(question()).toBeNull();
    expect(photo()).toBeInTheDocument();
    expect(placed).toHaveFocus();

    await press('Escape');
    await tap('Discard');
    expect(sheet()).toBeNull();
    expect(button('Your picture')).toHaveFocus();
  });

  it('takes Escape for a no to "Remove your picture?"', async () => {
    await openSheet();
    await tap('Remove picture');
    expect(button('Keep it')).toHaveFocus();
    await press('Escape');
    expect(question()).toBeNull();
    expect(sheet()).toBeInTheDocument();
  });

  it('keeps the focus in the sheet when Cancel goes back to the choices', async () => {
    await openSheet();
    await choosePhoto();
    await tap('Cancel');
    await tap('Discard');
    expect(button('Take a photo')).toBeInTheDocument();
    expect(sheet()).toHaveFocus();
  });

  it('moves the photo with the arrow keys, up to its edges, as soon as it is chosen', async () => {
    await openSheet();
    await choosePhoto();
    const at = () => photo()!.style.transform.match(/translate\((.+)%, (.+)%\)/)!.slice(1).map((n) => Math.sign(Number(n)));
    expect(at()).toEqual([0, 0]);
    await press('ArrowUp');
    expect(at()).toEqual([0, -1]);
    await press('ArrowDown');
    await press('ArrowDown');
    expect(at()).toEqual([0, 1]);

    const lowest = async () => {
      for (let i = 0; i < 30; i++) await press('ArrowDown');
      return photo()!.style.transform;
    };
    expect(await lowest()).toBe(await lowest()); // the circle never shows anything beside the photo
    await press('ArrowRight'); // a tall photo has no room that way until it is zoomed in
    expect(at()).toEqual([0, 1]);
    fireEvent.change(screen.getByRole('slider', { name: 'Zoom' }), { target: { value: '2' } });
    await press('ArrowRight');
    expect(at()[0]).toBe(1);
    await press('ArrowLeft');
    await press('ArrowLeft');
    expect(at()[0]).toBe(-1);

    const other = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    document.activeElement!.dispatchEvent(other);
    expect(other.defaultPrevented).toBe(false); // Tab still leaves the photo
  });

  it('does not move the photo with the arrow keys while it is being saved', async () => {
    vi.stubGlobal('fetch', () => new Promise(() => {}));
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ fillRect() {}, drawImage() {} } as never);
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done) => done(new Blob(['x'])));
    await openSheet();
    await choosePhoto();
    const stage = document.activeElement!;
    await tap('Save');
    const before = photo()!.style.transform;
    fireEvent.keyDown(stage, { key: 'ArrowUp' });
    await wait(20);
    expect(photo()!.style.transform).toBe(before);
  });
});

describe('with "reduce motion" turned on in the phone', () => {
  const isMoving = () => !/^(none)?$/.test(sheet()!.style.transform);

  it.each([
    [false, true],
    [true, false],
  ])('(%s) the sheet slides in: %s', async (on, slides) => {
    MotionGlobalConfig.skipAnimations = false;
    setCalm(on);
    cleanup();
    render(<Page />);
    await openSheet();
    await wait(50);
    expect(isMoving()).toBe(slides);
    await wait(2000);
    expect(isMoving()).toBe(false);
  });
});
