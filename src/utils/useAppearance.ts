import { useEffect, useState } from 'react';
import { SurfaceMode } from '../theme';

/** Auto follows the phone's own light or dark mode. */
export type Appearance = 'auto' | 'light' | 'dark';

// index.html reads the same key and the same media query, to have the right colour before the first paint
export const APPEARANCE_STORAGE_KEY = 'bits_appearance';
const PREFERS_LIGHT = '(prefers-color-scheme: light)';

function readAppearance(): Appearance {
  try {
    const saved = window.localStorage.getItem(APPEARANCE_STORAGE_KEY);
    return saved === 'light' || saved === 'dark' ? saved : 'auto';
  } catch {
    return 'auto';
  }
}

export function useAppearance() {
  const [appearance, setAppearance] = useState(readAppearance);
  const [phoneIsLight, setPhoneIsLight] = useState(() => window.matchMedia?.(PREFERS_LIGHT).matches ?? false);

  useEffect(() => {
    const query = window.matchMedia?.(PREFERS_LIGHT);
    if (!query) return;
    const sync = () => setPhoneIsLight(query.matches);
    sync();
    query.addEventListener('change', sync);
    return () => query.removeEventListener('change', sync);
  }, []);

  const light = appearance === 'auto' ? phoneIsLight : appearance === 'light';
  const surfaceMode: SurfaceMode = light ? 'light' : 'oled';

  const chooseAppearance = (next: Appearance) => {
    setAppearance(next);
    try {
      window.localStorage.setItem(APPEARANCE_STORAGE_KEY, next);
    } catch {
      // private mode: the choice lasts until the app is closed
    }
  };

  return { appearance, chooseAppearance, surfaceMode };
}
