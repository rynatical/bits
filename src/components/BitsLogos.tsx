import React, { useId } from 'react';

export interface LogoConcept {
  id: string;
  number: string;
  name: string;
  tagline: string;
  metaphor: string;
  batch: 'selected' | 'v2' | 'v1';
}

export const LOGO_CONCEPTS: LogoConcept[] = [
  // === CHOSEN PRIMARY MARK ===
  {
    id: 'inline-i',
    number: '★',
    name: 'Inline i (bits)',
    tagline: 'The "i" inside bits splits its orange dot from the bar — one small section separated from the whole',
    metaphor: 'The wordmark IS the logo: the separated terracotta dot above the bar forms the inline "i" in bits.',
    batch: 'selected',
  },
  {
    id: 'bar-dot',
    number: '☆',
    name: 'Bar & Bit (|.)',
    tagline: 'Separated vertical bar and lifted orange dot forming a minimal "b"',
    metaphor: 'Two pure shapes — the bar and a single separated bit — reading effortlessly as "b" and "|. bits".',
    batch: 'v2',
  },

  // === PREVIOUS V2 ITERATIONS (12–21) ===
  {
    id: 'carved-cradle',
    number: '12',
    name: 'Carved Cradle',
    tagline: 'Solid circle with a carved hollow holding a floating bit',
    metaphor: 'Evolves Inner Eclipse — a warm orange pill nestled inside a sculpted pocket.',
    batch: 'v2',
  },
  {
    id: 'crescent-hold',
    number: '13',
    name: 'Crescent Hold',
    tagline: 'Tapered protective sweep cradling a quiet spark',
    metaphor: 'Evolves Nested Spark — organic, intimate embrace around a single off-center bit.',
    batch: 'v2',
  },
  {
    id: 'split-pebble',
    number: '14',
    name: 'Split Pebble',
    tagline: 'One clean diagonal cut separating a bit from the whole',
    metaphor: 'The whole day in solid ink, with one crisp sliced-off corner bit in warm orange.',
    batch: 'v2',
  },
  {
    id: 'clockwise-bit',
    number: '15',
    name: 'Awake Dial',
    tagline: 'One single warm bit highlighted out of the whole day',
    metaphor: 'Non-generic "One Bit Today" — echoes a 12-hour dial & 10-minute random prompt.',
    batch: 'v2',
  },
  {
    id: 'hinged-arc',
    number: '16',
    name: 'Hinged Arc',
    tagline: 'Tactile ring with one lifted detent segment swung inward',
    metaphor: 'Evolves Detent Ring — pure Dieter Rams precision, like a door to your inner circle.',
    batch: 'v2',
  },
  {
    id: 'keyhole-bit',
    number: '17',
    name: 'Sanctuary Notch',
    tagline: 'Closed circle with a carved inner channel & warm core',
    metaphor: 'Part NFC key, part private inner circle — one quiet bit kept safely inside.',
    batch: 'v2',
  },
  {
    id: 'missing-wedge',
    number: '18',
    name: 'Solid Slice',
    tagline: 'Bold solid circle with one inset orange wedge',
    metaphor: 'Bolder, sculptural take on a part of a whole — zero thin wireframe clutter.',
    batch: 'v2',
  },
  {
    id: 'capsule-trio',
    number: '19',
    name: 'Day Strip',
    tagline: 'Three sculpted pills forming a whole — one short bit lit',
    metaphor: 'Editorial, non-generic "One Bit Today" — tactile vertical rhythm, zero SaaS grid.',
    batch: 'v2',
  },
  {
    id: 'horizon-bit',
    number: '20',
    name: 'Horizon Bit',
    tagline: 'Calm lower horizon with one warm bit rising inside',
    metaphor: 'Quiet, grounded, sunlit — "a supplement to daily life" distilled into two forms.',
    batch: 'v2',
  },
  {
    id: 'stencil-b',
    number: '21',
    name: 'Sculpted b',
    tagline: 'Bold negative-space "b" with a tucked D-shaped bit',
    metaphor: 'Zero Beats-by-Dre circles — solid architectural stem & warm lower counter bit.',
    batch: 'v2',
  },

  // === PREVIOUS FAVORITES & EARLIER V1 CONCEPTS (01–10) ===
  {
    id: 'inner-slice',
    number: '01',
    name: 'Inner Slice',
    tagline: 'A single piece detached inside the circle',
    metaphor: 'One quiet slice ("a bit") floating gently inward within the whole ring.',
    batch: 'v1',
  },
  {
    id: 'nested-spark',
    number: '02',
    name: 'Nested Spark',
    tagline: 'A bit of yourself inside the inner circle',
    metaphor: 'Warm focal dot tucked inside an intimate, protective circular frame.',
    batch: 'v1',
  },
  {
    id: 'aperture-notch',
    number: '03',
    name: 'Detent Ring',
    tagline: 'One lifted segment of the whole',
    metaphor: 'Echoes both a mechanical dial notch and one highlighted slice of your day.',
    batch: 'v1',
  },
  {
    id: 'mutual-lens',
    number: '04',
    name: 'Mutual Lens',
    tagline: 'Only what overlaps stays shared',
    metaphor: 'Two circles meeting face-to-face (NFC) — the shared bit lives in the center.',
    batch: 'v1',
  },
  {
    id: 'pixel-in-ring',
    number: '05',
    name: 'Frame in Circle',
    tagline: 'A digital bit held inside your circle',
    metaphor: 'Single rounded squircle ("bit" / photo) centered cleanly inside a thin circle.',
    batch: 'v1',
  },
  {
    id: 'embrace-pebble',
    number: '06',
    name: 'Open Embrace',
    tagline: 'Warm C-ring holding a quiet bit',
    metaphor: 'Unclosed, human circle gently cradling a single warm pebble.',
    batch: 'v1',
  },
  {
    id: 'inner-eclipse',
    number: '07',
    name: 'Inner Eclipse',
    tagline: 'A bit tucked inside the edge of the whole',
    metaphor: 'Solid form with a circular recess nesting a warm orb right inside its silhouette.',
    batch: 'v1',
  },
  {
    id: 'one-of-four',
    number: '08',
    name: 'One Bit Today',
    tagline: 'Four parts of a whole, one lit up',
    metaphor: 'Minimal 2×2 grid nested inside a circle — only one piece highlighted.',
    batch: 'v1',
  },
  {
    id: 'nfc-core',
    number: '09',
    name: 'Inner Orbit',
    tagline: 'Concentric rings + single core bit',
    metaphor: 'Unites your inner circle, NFC proximity ripples, and one centered bit.',
    batch: 'v1',
  },
  {
    id: 'letter-b-bit',
    number: '10',
    name: 'Mono b',
    tagline: 'Geometric lowercase b with an inner bit',
    metaphor: 'Clean circular "b" whose interior counter holds one floating warm bit.',
    batch: 'v1',
  },
];

interface BitsLogoMarkProps {
  logoId: string;
  size?: number;
  accentColor?: string;
  className?: string;
  tight?: boolean;
}

export const BitsLogoMark: React.FC<BitsLogoMarkProps> = ({
  logoId,
  size = 32,
  accentColor = '#D45D3A',
  className = '',
  tight = false,
}) => {
  const uid = useId().replace(/:/g, '');
  const common = {
    width: size,
    height: size,
    viewBox: '0 0 64 64',
    fill: 'none',
    xmlns: 'http://www.w3.org/2000/svg',
    className,
  };

  switch (logoId) {
    // === CHOSEN PRIMARY MARK: Inline "i" (bar + separated orange dot on top) ===
    case 'inline-i':
      return (
        <svg {...common} aria-hidden="true">
          {/* Separated small orange dot — detached section above the bar */}
          <circle cx="32" cy="15" r="6.5" fill={accentColor} />
          {/* Vertical rounded ink bar */}
          <rect x="26.75" y="28" width="10.5" height="27.5" rx="5.25" fill="currentColor" />
        </svg>
      );

    // === SAVED FAVORITE: |. (Bar & Bit) ===
    case 'bar-dot': {
      if (tight) {
        // Tightly cropped optical lockup for inline "|. bits" wordmark alignment
        const tightWidth = Math.round(size * (35 / 46) * 10) / 10;
        return (
          <svg
            width={tightWidth}
            height={size}
            viewBox="17 9 35 46"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
            className={className}
            aria-hidden="true"
          >
            <rect x="18" y="10" width="10.5" height="44" rx="5.25" fill="currentColor" />
            <circle cx="43" cy="40.5" r="8" fill={accentColor} />
          </svg>
        );
      }
      return (
        <svg {...common} aria-hidden="true">
          <rect x="18" y="10" width="10.5" height="44" rx="5.25" fill="currentColor" />
          <circle cx="43" cy="40.5" r="8" fill={accentColor} />
        </svg>
      );
    }

    // === V2 DERIVATIVE MARKS (12–21) ===

    // 12: Carved Cradle — bold solid circle with a smooth curved scoop carved out, nesting a warm pill bit
    case 'carved-cradle':
      return (
        <svg {...common}>
          <defs>
            <mask id={`cradle-${uid}`}>
              <rect width="64" height="64" fill="white" />
              <rect
                x="28"
                y="26"
                width="26"
                height="22"
                rx="11"
                transform="rotate(-18 41 37)"
                fill="black"
              />
            </mask>
          </defs>
          <circle cx="30.5" cy="31.5" r="23" fill="currentColor" mask={`url(#cradle-${uid})`} />
          <rect
            x="33.5"
            y="31"
            width="17"
            height="12.5"
            rx="6.25"
            transform="rotate(-18 42 37.25)"
            fill={accentColor}
          />
        </svg>
      );

    // 13: Crescent Hold — sculpted tapered crescent holding an off-center warm spark
    case 'crescent-hold':
      return (
        <svg {...common}>
          <defs>
            <mask id={`cres-${uid}`}>
              <rect width="64" height="64" fill="white" />
              <circle cx="38.5" cy="25.5" r="19.5" fill="black" />
            </mask>
          </defs>
          <circle cx="31.5" cy="32.5" r="23.5" fill="currentColor" mask={`url(#cres-${uid})`} />
          <circle cx="39" cy="25.5" r="8.2" fill={accentColor} />
        </svg>
      );

    // 14: Split Pebble — solid circle cleanly sliced diagonally into whole + tucked orange corner bit
    case 'split-pebble':
      return (
        <svg {...common}>
          <defs>
            <clipPath id={`split-whole-${uid}`}>
              <path d="M0 0 H64 V15 L15 64 H0 Z" />
            </clipPath>
            <clipPath id={`split-bit-${uid}`}>
              <path d="M64 23 V64 H23 Z" />
            </clipPath>
          </defs>
          <circle cx="30.5" cy="30.5" r="23" fill="currentColor" clipPath={`url(#split-whole-${uid})`} />
          <circle cx="33.5" cy="33.5" r="22.5" fill={accentColor} clipPath={`url(#split-bit-${uid})`} />
        </svg>
      );

    // 15: Awake Dial — 12 subtle radial hour ticks around a circle, with 1 single warm orange bit pulled inward
    case 'clockwise-bit': {
      const ticks = Array.from({ length: 12 }, (_, i) => i);
      return (
        <svg {...common}>
          {ticks.map((i) => {
            const angle = i * 30;
            const isTheBit = i === 2; // 2 o'clock random daytime spark!
            if (isTheBit) {
              return (
                <g key={i} transform={`rotate(${angle} 32 32)`}>
                  <rect x="28.7" y="10.5" width="6.6" height="14.5" rx="3.3" fill={accentColor} />
                </g>
              );
            }
            return (
              <g key={i} transform={`rotate(${angle} 32 32)`}>
                <rect
                  x="30.3"
                  y="8.5"
                  width="3.4"
                  height="8.2"
                  rx="1.7"
                  fill="currentColor"
                  opacity={i === 1 || i === 3 ? 0.55 : 0.9}
                />
              </g>
            );
          })}
          <circle cx="32" cy="32" r="3.4" fill="currentColor" opacity="0.22" />
        </svg>
      );
    }

    // 16: Hinged Arc — thick precision ring where one quarter segment hinges gently inward
    case 'hinged-arc':
      return (
        <svg {...common}>
          <path
            d="M53.5 34.5 A21.8 21.8 0 1 1 29.5 10.5"
            stroke="currentColor"
            strokeWidth="6.2"
            strokeLinecap="round"
          />
          <path
            d="M36.5 16.5 A15.5 15.5 0 0 1 47.5 27.5"
            stroke={accentColor}
            strokeWidth="6.4"
            strokeLinecap="round"
          />
          <circle cx="32" cy="32" r="3.8" fill="currentColor" opacity="0.22" />
        </svg>
      );

    // 17: Sanctuary Notch — bold closed circle with a clean inner notch & nestled warm orange bit
    case 'keyhole-bit':
      return (
        <svg {...common}>
          <defs>
            <mask id={`sanct-${uid}`}>
              <rect width="64" height="64" fill="white" />
              <circle cx="32" cy="32" r="12.5" fill="black" />
              <rect x="27.5" y="34" width="9" height="24" rx="4.5" fill="black" />
            </mask>
          </defs>
          <circle cx="32" cy="32" r="23.5" fill="currentColor" mask={`url(#sanct-${uid})`} />
          <circle cx="32" cy="32" r="7.2" fill={accentColor} />
        </svg>
      );

    // 18: Solid Slice — bold solid circle with one crisp 60° wedge pulled slightly apart in warm orange
    case 'missing-wedge':
      return (
        <svg {...common}>
          <path
            d="M30.5 33.5 L30.5 10.5 A23 23 0 1 0 53.5 33.5 Z"
            fill="currentColor"
          />
          <path
            d="M35 29 L35 11 A18 18 0 0 1 53 29 Z"
            fill={accentColor}
          />
        </svg>
      );

    // 19: Day Strip — 3 sculpted vertical capsules forming a calm circular silhouette; 1 short bit lit orange
    case 'capsule-trio':
      return (
        <svg {...common}>
          <rect x="13" y="19" width="10.5" height="26" rx="5.25" fill="currentColor" />
          <rect x="26.75" y="11" width="10.5" height="42" rx="5.25" fill="currentColor" />
          <rect x="40.5" y="19" width="10.5" height="12.5" rx="5.25" fill="currentColor" opacity="0.24" />
          <rect x="40.5" y="34.5" width="10.5" height="10.5" rx="5.25" fill={accentColor} />
        </svg>
      );

    // 20: Horizon Bit — serene lower bowl of a circle + warm rising sun-bit tucked inside the upper space
    case 'horizon-bit':
      return (
        <svg {...common}>
          <path
            d="M9.5 34.5 A22.5 22.5 0 0 0 54.5 34.5 C54.5 33 53.5 32 52 32 H12 C10.5 32 9.5 33 9.5 34.5 Z"
            fill="currentColor"
          />
          <path
            d="M11 26 A22.5 22.5 0 0 1 53 26"
            stroke="currentColor"
            strokeWidth="3.6"
            strokeLinecap="round"
            opacity="0.22"
          />
          <circle cx="32" cy="21" r="7.6" fill={accentColor} />
        </svg>
      );

    // 21: Sculpted b — architectural solid stem + solid D-bowl holding a warm flat orange bit (ZERO Beats look!)
    case 'stencil-b':
      return (
        <svg {...common}>
          {/* Tall crisp pill stem */}
          <rect x="14.5" y="9.5" width="10.5" height="45" rx="5.25" fill="currentColor" />
          {/* Curved right D-shell */}
          <path
            d="M29.5 23.5 H36.5 A15.5 15.5 0 0 1 36.5 54.5 H29.5 V23.5 Z"
            fill="currentColor"
          />
          {/* Negative-space carved orange bit sitting cleanly inside the D-counter */}
          <path
            d="M30 32.5 H35.5 A6.5 6.5 0 0 1 35.5 45.5 H30 V32.5 Z"
            fill={accentColor}
          />
        </svg>
      );

    // === PREVIOUS V1 CONCEPTS (01–10) ===

    case 'inner-slice':
      return (
        <svg {...common}>
          <circle cx="32" cy="32" r="23" stroke="currentColor" strokeWidth="4.2" />
          <path d="M34 30 L34 14.5 A15.5 15.5 0 0 1 49.5 30 Z" fill={accentColor} />
          <circle cx="32" cy="32" r="3.2" fill="currentColor" />
        </svg>
      );

    case 'nested-spark':
      return (
        <svg {...common}>
          <circle cx="32" cy="32" r="23.5" stroke="currentColor" strokeWidth="4" />
          <path
            d="M19.5 37 A13.5 13.5 0 0 0 43.5 39.5"
            stroke="currentColor"
            strokeWidth="3.2"
            strokeLinecap="round"
            opacity="0.32"
          />
          <circle cx="36" cy="27" r="7.2" fill={accentColor} />
        </svg>
      );

    case 'aperture-notch':
      return (
        <svg {...common}>
          <path
            d="M55 32 A23 23 0 1 1 32 9"
            stroke="currentColor"
            strokeWidth="5.2"
            strokeLinecap="round"
          />
          <path
            d="M36 15.2 A17 17 0 0 1 48.8 28"
            stroke={accentColor}
            strokeWidth="5.6"
            strokeLinecap="round"
          />
        </svg>
      );

    case 'mutual-lens':
      return (
        <svg {...common}>
          <defs>
            <clipPath id={`lens-${uid}`}>
              <circle cx="24.5" cy="32" r="17.5" />
            </clipPath>
          </defs>
          <circle cx="24.5" cy="32" r="17.5" stroke="currentColor" strokeWidth="3.8" />
          <circle cx="39.5" cy="32" r="17.5" stroke="currentColor" strokeWidth="3.8" />
          <circle
            cx="39.5"
            cy="32"
            r="17.5"
            fill={accentColor}
            clipPath={`url(#lens-${uid})`}
          />
        </svg>
      );

    case 'pixel-in-ring':
      return (
        <svg {...common}>
          <circle cx="32" cy="32" r="23.5" stroke="currentColor" strokeWidth="4" />
          <rect x="22" y="22" width="20" height="20" rx="6" fill={accentColor} />
        </svg>
      );

    case 'embrace-pebble':
      return (
        <svg {...common}>
          <path
            d="M46.5 17.5 A21.5 21.5 0 1 0 46.5 46.5"
            stroke="currentColor"
            strokeWidth="5"
            strokeLinecap="round"
          />
          <circle cx="40.5" cy="32" r="7.8" fill={accentColor} />
        </svg>
      );

    case 'inner-eclipse':
      return (
        <svg {...common}>
          <defs>
            <mask id={`eclipse-${uid}`}>
              <rect width="64" height="64" fill="white" />
              <circle cx="39.5" cy="27.5" r="11.5" fill="black" />
            </mask>
          </defs>
          <circle cx="31" cy="33" r="22.5" fill="currentColor" mask={`url(#eclipse-${uid})`} />
          <circle cx="39.5" cy="27.5" r="7.5" fill={accentColor} />
        </svg>
      );

    case 'one-of-four':
      return (
        <svg {...common}>
          <circle cx="32" cy="32" r="24.5" stroke="currentColor" strokeWidth="3.2" opacity="0.28" />
          <rect x="17.5" y="17.5" width="12.5" height="12.5" rx="4" fill="currentColor" opacity="0.22" />
          <rect x="34" y="17.5" width="12.5" height="12.5" rx="4" fill={accentColor} />
          <rect x="17.5" y="34" width="12.5" height="12.5" rx="4" fill="currentColor" opacity="0.88" />
          <rect x="34" y="34" width="12.5" height="12.5" rx="4" fill="currentColor" opacity="0.22" />
        </svg>
      );

    case 'nfc-core':
      return (
        <svg {...common}>
          <circle cx="32" cy="32" r="24" stroke="currentColor" strokeWidth="3" opacity="0.24" />
          <circle cx="32" cy="32" r="16.5" stroke="currentColor" strokeWidth="3.6" opacity="0.72" />
          <circle cx="32" cy="32" r="7.8" fill={accentColor} />
        </svg>
      );

    case 'letter-b-bit':
    default:
      return (
        <svg {...common}>
          <path d="M21 12.5 V37.5" stroke="currentColor" strokeWidth="5.4" strokeLinecap="round" />
          <circle cx="34.5" cy="37.5" r="13.5" stroke="currentColor" strokeWidth="5.4" />
          <circle cx="34.5" cy="37.5" r="5.2" fill={accentColor} />
        </svg>
      );
  }
};

interface BitsWordmarkProps {
  logoId: string;
  fontSize?: number;
  accentColor?: string;
  className?: string;
}

/**
 * Renders the full Bits wordmark lockup.
 * - For "inline-i": embeds the separated-dot bar directly as the inline "i" inside "bits".
 * - For "bar-dot" & other marks: places the icon lockup cleanly beside "bits".
 */
export const BitsWordmark: React.FC<BitsWordmarkProps> = ({
  logoId,
  fontSize = 16,
  accentColor = '#D45D3A',
  className = '',
}) => {
  if (logoId === 'inline-i') {
    return (
      <span
        style={{ fontSize }}
        className={`inline-flex items-baseline font-display font-bold tracking-[-0.045em] leading-none select-none ${className}`}
        aria-label="bits"
      >
        <span>b</span>
        <svg
          viewBox="0 0 24 76"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
          aria-hidden="true"
          style={{
            height: '0.76em',
            width: '0.24em',
            marginLeft: '0.02em',
            marginRight: '0.02em',
            display: 'inline-block',
            flexShrink: 0,
          }}
        >
          {/* Separated terracotta dot — detached small section floating above the stem */}
          <circle cx="12" cy="11.5" r="7.4" fill={accentColor} />
          {/* Rounded vertical ink bar sitting flush on the typographic baseline */}
          <rect x="5.25" y="34" width="13.5" height="42" rx="6.75" fill="currentColor" />
        </svg>
        <span>ts</span>
      </span>
    );
  }

  return (
    <span
      className={`inline-flex items-baseline select-none ${className}`}
      style={{ gap: Math.max(5, Math.round(fontSize * 0.34)) }}
      aria-label="bits"
    >
      <BitsLogoMark
        logoId={logoId}
        size={logoId === 'bar-dot' ? Math.round(fontSize * 0.87 * 10) / 10 : Math.round(fontSize * 1.12)}
        tight={logoId === 'bar-dot'}
        accentColor={accentColor}
        className={logoId === 'bar-dot' ? 'translate-y-[0.5px]' : 'self-center'}
      />
      <span
        style={{ fontSize }}
        className="font-display leading-none font-bold tracking-[-0.045em]"
      >
        bits
      </span>
    </span>
  );
};
