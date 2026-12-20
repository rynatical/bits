import { useRef } from 'react';

const DOUBLE_TAP_MS = 500;

/**
 * For the dark part around a sheet or question. The second half of a double tap lands there right after
 * the first half opened it, and must not close it again.
 */
export function useTapOutside(close?: () => void): () => void {
  const openedAt = useRef(performance.now());
  return () => {
    if (performance.now() - openedAt.current > DOUBLE_TAP_MS) close?.();
  };
}
