export type SurfaceMode = 'oled' | 'carbon' | 'light';
export type PlatformStyle = 'ios' | 'android';

export interface BitsPalette {
  id: string;
  number: string;
  name: string;
  vibe: string;
  accentDark: string;
  accentDarkFg: string;
  accentLight: string;
  accentLightFg: string;
}

export const BITS_PALETTES: BitsPalette[] = [
  {
    id: 'matcha-oat',
    number: '01',
    name: 'Matcha Oat',
    vibe: 'Calm morning cafe · muted warm sage on toasted charcoal & oat milk',
    accentDark: '#9AB38E',
    accentDarkFg: '#171C15',
    accentLight: '#57704F',
    accentLightFg: '#FBF8F1',
  },
  {
    id: 'night-iris',
    number: '02',
    name: 'Night Iris',
    vibe: 'Electric lavender-iris · calm at night, bold on white',
    accentDark: '#A98BFF',
    accentDarkFg: '#0B0814',
    accentLight: '#6C47FF',
    accentLightFg: '#FFFFFF',
  },
  {
    id: 'acid-lime',
    number: '03',
    name: 'Acid Lime',
    vibe: 'Electric chartreuse · crisp hardware pop',
    accentDark: '#C8F542',
    accentDarkFg: '#0A0A0A',
    accentLight: '#3F6A00',
    accentLightFg: '#FFFFFF',
  },
  {
    id: 'mint-jade',
    number: '02',
    name: 'Mint Jade',
    vibe: 'Calm, alive emerald-mint · anti-doomscroll',
    accentDark: '#34E0A1',
    accentDarkFg: '#06140E',
    accentLight: '#0E9F6E',
    accentLightFg: '#FFFFFF',
  },
  {
    id: 'kodak-amber',
    number: '03',
    name: 'Kodak Amber',
    vibe: 'Dieter Rams / analog film yellow',
    accentDark: '#F5C431',
    accentDarkFg: '#0D0B05',
    accentLight: '#B87D00',
    accentLightFg: '#FFFFFF',
  },
  {
    id: 'signal-rose',
    number: '04',
    name: 'Signal Rose',
    vibe: 'Modern coral-crimson · expressive & crisp',
    accentDark: '#FF4F72',
    accentDarkFg: '#FFFFFF',
    accentLight: '#E11D48',
    accentLightFg: '#FFFFFF',
  },
  {
    id: 'glacier-ice',
    number: '06',
    name: 'Glacier Ice',
    vibe: 'Arctic turquoise-cyan · airy & futuristic',
    accentDark: '#48E0EC',
    accentDarkFg: '#051214',
    accentLight: '#0891B2',
    accentLightFg: '#FFFFFF',
  },
  {
    id: 'record-red',
    number: '07',
    name: 'Record Red',
    vibe: 'Teenage Engineering / Braun REC dot precision',
    accentDark: '#FF3E38',
    accentDarkFg: '#FFFFFF',
    accentLight: '#DC2626',
    accentLightFg: '#FFFFFF',
  },
  {
    id: 'champagne',
    number: '08',
    name: 'Champagne',
    vibe: 'Understated warm pale gold on matte black',
    accentDark: '#E4C892',
    accentDarkFg: '#100E0A',
    accentLight: '#9A7432',
    accentLightFg: '#FFFFFF',
  },
];

export const DEFAULT_PALETTE_ID = 'matcha-oat';

export function getPaletteById(id?: string | null): BitsPalette {
  return BITS_PALETTES.find((p) => p.id === id) ?? BITS_PALETTES[0];
}

export function detectPlatformStyle(): PlatformStyle {
  if (typeof navigator === 'undefined') return 'ios';
  const ua = navigator.userAgent || '';
  if (/Android/i.test(ua)) return 'android';
  return 'ios';
}

function hexToRgb(hex: string): string {
  const clean = hex.replace('#', '');
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean;
  const num = parseInt(full, 16);
  return `${(num >> 16) & 255}, ${(num >> 8) & 255}, ${num & 255}`;
}

export function applyBitsThemeToRoot(
  paletteId: string,
  surfaceMode: SurfaceMode,
  platformStyle: PlatformStyle
) {
  const p = getPaletteById(paletteId);
  const isDark = surfaceMode !== 'light';
  const accent = isDark ? p.accentDark : p.accentLight;
  const accentFg = isDark ? p.accentDarkFg : p.accentLightFg;
  const root = document.documentElement;

  root.dataset.surface = surfaceMode;
  root.dataset.platform = platformStyle;
  root.style.setProperty('--warm-accent', accent);
  root.style.setProperty('--warm-accent-fg', accentFg);
  root.style.setProperty('--warm-accent-dark', p.accentDark);
  root.style.setProperty('--warm-accent-dark-fg', p.accentDarkFg);
  root.style.setProperty('--warm-tint', `rgba(${hexToRgb(accent)}, ${isDark ? 0.16 : 0.13})`);

  // Sync mobile browser / iOS PWA status bar chrome with active surface
  const themeColor =
    surfaceMode === 'oled' ? '#1B1A17' : surfaceMode === 'carbon' ? '#201E1A' : '#F4F0E7';
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', themeColor);
}
