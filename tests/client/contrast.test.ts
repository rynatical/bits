import fs from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = fs.readFileSync(new URL('../../src/index.css', import.meta.url), 'utf8');

/** The colours of one appearance: what `:root` sets, with that appearance's own values on top. */
function colours(surface: string): Record<string, string> {
  const own = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(
    ([, selector]) => selector.trim().endsWith(':root') || selector.includes(`[data-surface="${surface}"]`)
  );
  return Object.fromEntries(
    own.flatMap(([, , body]) => [...body.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6});/gi)].map((m) => [m[1], m[2]]))
  );
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

it('examples in empty fields have a colour that is checked below, not the browser\'s own', () => {
  const [, rule] = css.match(/::placeholder\s*\{([^}]*)\}/) ?? [];
  expect(rule).toContain('color: var(--label-tertiary);');
  expect(rule).toContain('opacity: 1;'); // Firefox fades them otherwise
});

it.each(['foot', 'head'])('white words at the %s of a picture can be read even when the picture is white', (where) => {
  const [, fade] = css.match(new RegExp(`\\.${where}-fade\\s*\\{([^}]*)\\}`)) ?? [];
  const stops = [...(fade ?? '').matchAll(/rgb\(0 0 0 \/ ([\d.]+)\)(?: calc\(100% - ([\d.]+)rem\))?/g)];
  const behindWords = stops.slice(0, stops.findIndex(([, , beyond]) => beyond === '6') + 1); // it reaches 6rem further
  expect(behindWords.length).toBeGreaterThanOrEqual(2);
  for (const [, dark] of behindWords) {
    const level = Math.round(255 * (1 - Number(dark))).toString(16).padStart(2, '0');
    expect(contrast('#ffffff', `#${level.repeat(3)}`)).toBeGreaterThanOrEqual(5);
  }
});

it('the words on a picture in a profile can be read even when the picture is white, or missing in the light appearance', () => {
  const tile = fs.readFileSync(new URL('../../src/components/ProfileTiles.tsx', import.meta.url), 'utf8').split('export const TalkTile')[0];
  const [, dark, upTo] = tile.match(/bg-gradient-to-t from-black\/\d+ via-black\/(\d+) via-(\d+)%/) ?? [];
  expect(Number(upTo)).toBeGreaterThanOrEqual(40); // the words are 58 px high in a tile of at least 174
  const level = Math.round(255 * (1 - Number(dark) / 100)).toString(16).padStart(2, '0');
  expect(contrast('#ffffff', `#${level.repeat(3)}`)).toBeGreaterThanOrEqual(4.5);
  expect(tile).not.toMatch(/text-white\/\d/);
});

describe.each(['light', 'oled', 'carbon'])('text in the %s appearance', (surface) => {
  const c = colours(surface);

  it.each(['bg-grouped', 'bg-card', 'bg-secondary'])('can be read on %s', (background) => {
    for (const label of ['label-primary', 'label-secondary', 'label-tertiary', 'danger', 'sage-accent']) {
      expect(contrast(c[label], c[background]), `${label} on ${background}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('keeps a visible step from primary to secondary to tertiary', () => {
    const [primary, secondary, tertiary] = ['primary', 'secondary', 'tertiary'].map((l) =>
      contrast(c[`label-${l}`], c['bg-card'])
    );
    expect(primary / secondary).toBeGreaterThanOrEqual(1.3);
    expect(secondary / tertiary).toBeGreaterThanOrEqual(1.3);
  });
});
