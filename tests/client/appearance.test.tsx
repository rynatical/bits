// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAppearance } from '../../src/utils/useAppearance.ts';

let phoneIsLight: boolean;
let listeners: Set<() => void>;
const phoneSwitches = (light: boolean) =>
  act(() => {
    phoneIsLight = light;
    listeners.forEach((l) => l());
  });

beforeEach(() => {
  window.localStorage.clear();
  listeners = new Set();
  vi.stubGlobal('matchMedia', (query: string) => ({
    get matches() {
      return query === '(prefers-color-scheme: light)' && phoneIsLight;
    },
    addEventListener: (_: string, l: () => void) => listeners.add(l),
    removeEventListener: (_: string, l: () => void) => listeners.delete(l),
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('light and dark', () => {
  it('follows the phone, also while the app is open, for somebody who never chose', () => {
    phoneIsLight = true;
    const { result, unmount } = renderHook(useAppearance);
    expect(result.current).toMatchObject({ appearance: 'auto', surfaceMode: 'light' });
    phoneSwitches(false);
    expect(result.current.surfaceMode).toBe('oled');
    phoneSwitches(true);
    expect(result.current.surfaceMode).toBe('light');
    unmount();
    expect(listeners.size).toBe(0);
  });

  it('keeps a choice on this phone whatever the phone does, until Auto is chosen again', () => {
    phoneIsLight = true;
    const first = renderHook(useAppearance);
    act(() => first.result.current.chooseAppearance('dark'));
    expect(first.result.current.surfaceMode).toBe('oled');
    first.unmount();

    const { result } = renderHook(useAppearance);
    expect(result.current).toMatchObject({ appearance: 'dark', surfaceMode: 'oled' });
    phoneSwitches(true);
    expect(result.current.surfaceMode).toBe('oled');
    act(() => result.current.chooseAppearance('auto'));
    expect(result.current.surfaceMode).toBe('light');
  });

  it.each([
    [null, true, 'light'],
    [null, false, 'oled'],
    ['auto', true, 'light'],
    ['dark', true, 'oled'],
    ['light', false, 'light'],
    ['nonsense', true, 'light'],
  ])('paints the first screen like the app will: saved %s, light phone %s -> %s', (saved, light, surface) => {
    phoneIsLight = light;
    if (saved) window.localStorage.setItem('bits_appearance', saved);
    const html = fs.readFileSync(path.resolve('index.html'), 'utf8');
    document.documentElement.dataset.surface = html.match(/data-surface="(\w+)"/)![1];
    document.head.innerHTML = html.match(/<meta name="theme-color"[^>]*>/)![0];
    new Function(html.match(/<script>([\s\S]*?)<\/script>/)![1])();

    expect(document.documentElement.dataset.surface).toBe(surface);
    expect(document.querySelector('meta')!.content).toBe(surface === 'light' ? '#F4F0E7' : '#1B1A17');
    expect(renderHook(useAppearance).result.current.surfaceMode).toBe(surface);
  });
});
