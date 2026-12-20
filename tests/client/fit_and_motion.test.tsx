// @vitest-environment jsdom
import fs from 'node:fs';
import React, { useContext } from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { MotionConfigContext } from 'framer-motion';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CaptureTop } from '../../src/components/CaptureLayer.tsx';
import { MobileShell } from '../../src/components/MobileShell.tsx';
import { Segments } from '../../src/components/Segments.tsx';
import { Overlay } from '../../src/components/Sheet.tsx';
import { scrollMotion } from '../../src/utils/motion.ts';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const css = fs.readFileSync('src/index.css', 'utf8');

describe('the width of the app', () => {
  it('is that of the widest phones, and what lies on top is exactly as wide', () => {
    const { container } = render(
      <MobileShell surfaceMode="light">
        <Overlay>a question</Overlay>
      </MobileShell>
    );
    const width = Number(css.match(/--container-app:\s*(\d+)px/)?.[1]);
    expect(width).toBeGreaterThanOrEqual(440);
    expect(container.querySelector('.max-w-app')).not.toBeNull();
    expect(screen.getByText('a question')).toHaveClass('max-w-app');
  });
});

describe('the row over the camera', () => {
  it('leaves the 44 px of "Flip camera" free, also on a phone 320 px wide', () => {
    const tabs = ['Talk', 'Photo', 'Video'].map((label) => ({ id: label, label }));
    render(
      <CaptureTop leaveLabel="Cancel" leave="Cancel" onLeave={() => {}}>
        <Segments options={tabs} value="Video" onChoose={() => {}} overPicture />
      </CaptureTop>
    );
    const row = screen.getByRole('button', { name: 'Cancel' }).parentElement!;
    expect(row).toHaveClass('grid-cols-[1fr_auto_minmax(44px,1fr)]');
    expect(screen.getByRole('button', { name: 'Video' })).toHaveClass('px-2', 'min-[360px]:px-3.5');
  });
});

describe('with "Reduce motion" turned on', () => {
  const reduce = (on: boolean) => vi.stubGlobal('matchMedia', (query: string) => ({ matches: on && query.includes('reduced-motion') }));

  it('the app asks every animation to follow the setting of the phone', () => {
    const seen: unknown[] = [];
    const Look = () => (seen.push(useContext(MotionConfigContext).reducedMotion), null);
    render(<MobileShell surfaceMode="light"><Look /></MobileShell>);
    expect(seen).toEqual(['user']);
  });

  it('the feed jumps to the next bit instead of sliding', () => {
    expect(scrollMotion()).toBe('smooth');
    reduce(false);
    expect(scrollMotion()).toBe('smooth');
    reduce(true);
    expect(scrollMotion()).toBe('auto');
  });

  it('nothing slides or pulses by way of the style sheet either', () => {
    const [, rules] = css.match(/@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/) ?? [];
    expect(rules).toContain('transition-duration: 0.01ms !important');
    expect(rules).toMatch(/\.animate-pulse \{\s*animation: none/);
  });
});
