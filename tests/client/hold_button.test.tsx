// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HoldButton } from '../../src/components/HoldButton.tsx';

describe('HoldButton', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      left: 0, top: 0, right: 300, bottom: 48, width: 300, height: 48, x: 0, y: 0, toJSON: () => ({}),
    });
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  const open = (onConfirm = vi.fn(async () => {}), props = {}) => {
    const view = render(
      <HoldButton label="Hold to remove Ben" hint="Keep holding to remove" word="ben" shortLabel="Remove" onConfirm={onConfirm} {...props} />
    );
    return { ...view, onConfirm };
  };
  const button = () => screen.getByRole('button', { name: 'Hold to remove Ben' });
  const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
  const at = (more = {}) => ({ pointerId: 1, isPrimary: true, button: 0, clientX: 150, clientY: 20, ...more });
  const down = (more = {}) => fireEvent.pointerDown(button(), at(more));
  const up = (more = {}) => fireEvent.pointerUp(button(), at(more));
  const tap = () => {
    down();
    up();
    fireEvent.click(button());
  };
  const fill = () => {
    const style = screen.getByTestId('hold-fill').getAttribute('style') ?? '';
    const hidden = style.match(/clip-path: inset\(\S+ (\d+)%/)?.[1];
    return hidden === '0' ? 'full' : hidden === '100' ? 'empty' : `unreadable: ${style}`;
  };

  it('does it once after about two seconds, however long the finger stays', async () => {
    const { onConfirm } = open();
    down();
    expect(fill()).toBe('full');
    await wait(1700);
    expect(onConfirm).not.toHaveBeenCalled();
    await wait(400);
    expect(onConfirm).toHaveBeenCalledTimes(1);
    await wait(5000);
    up();
    fireEvent.click(button());
    await wait(5000);
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('sends only one request while the first is still on its way', async () => {
    const onConfirm = vi.fn(() => new Promise<void>(() => {}));
    open(onConfirm);
    down();
    await wait(2100);
    up();
    expect(button()).toBeDisabled();
    down();
    await wait(2100);
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('starts over when the finger lets go early: short holds do not add up', async () => {
    const { onConfirm } = open();
    for (let i = 0; i < 4; i++) {
      down();
      await wait(1500);
      up();
      expect(fill()).toBe('empty');
      await wait(100);
    }
    expect(onConfirm).not.toHaveBeenCalled();
    down();
    await wait(2100);
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('does nothing on a tap or a double tap but say what to do', async () => {
    const { onConfirm } = open();
    expect(screen.queryByText('Keep holding to remove')).toBeNull();
    tap();
    expect(screen.getByRole('status')).toHaveTextContent('Keep holding to remove');
    tap();
    await wait(5000);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('cancels when the finger slides off, also when it comes back', async () => {
    const { onConfirm } = open();
    down();
    await wait(1000);
    fireEvent.pointerMove(button(), at({ clientX: 160 })); // a little movement is normal
    expect(fill()).toBe('full');
    fireEvent.pointerMove(button(), at({ clientY: 120 }));
    expect(fill()).toBe('empty');
    fireEvent.pointerMove(button(), at());
    await wait(5000);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('cancels when a second finger touches the screen anywhere', async () => {
    const { onConfirm } = open();
    down();
    await wait(1000);
    fireEvent.pointerDown(document.body, { pointerId: 2, isPrimary: false, button: 0 });
    await wait(5000);
    expect(onConfirm).not.toHaveBeenCalled();
    down({ pointerId: 3, isPrimary: false }); // and a second finger cannot start it
    await wait(5000);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('cancels when the phone takes over: a call, another app, or the sheet closing', async () => {
    const { onConfirm, unmount } = open();
    down();
    await wait(1000);
    fireEvent.pointerCancel(button(), at());
    await wait(5000);
    down();
    await wait(1000);
    fireEvent(document, new Event('visibilitychange'));
    await wait(5000);
    down();
    await wait(1000);
    unmount();
    await wait(5000);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('says why it failed, and needs a whole new hold to try again', async () => {
    const onConfirm = vi.fn().mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValue(undefined);
    open(onConfirm);
    down();
    await wait(2100);
    up();
    expect(screen.getByRole('alert')).toHaveTextContent('No connection. Check your internet and try again.');
    expect(button()).toBeEnabled();
    tap();
    expect(onConfirm).toHaveBeenCalledTimes(1);
    down();
    await wait(2100);
    expect(onConfirm).toHaveBeenCalledTimes(2);
  });

  it('offers typing a word to people who cannot hold', async () => {
    const { onConfirm } = open();
    fireEvent.click(screen.getByRole('button', { name: "Can't hold? Type instead" }));
    const field = screen.getByLabelText('Type ben to confirm');
    const go = screen.getByRole('button', { name: 'Remove' });
    expect(go).toBeDisabled();
    fireEvent.change(field, { target: { value: 'be' } });
    fireEvent.submit(field);
    expect(go).toBeDisabled();
    fireEvent.change(field, { target: { value: ' @Ben ' } });
    fireEvent.click(go);
    fireEvent.click(go);
    await wait(10);
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('cannot be started while it is switched off', async () => {
    const { onConfirm } = open(undefined, { disabled: true });
    down();
    await wait(5000);
    expect(onConfirm).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: "Can't hold? Type instead" })).toBeDisabled();
  });
});
