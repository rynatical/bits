import React from 'react';

interface BitsWordmarkProps {
  fontSize?: number;
  accentColor?: string;
}

/** The word "bits", whose "i" is a bar with its dot lifted off: one small bit separated from the whole. */
export const BitsWordmark: React.FC<BitsWordmarkProps> = ({ fontSize = 16, accentColor = '#57704F' }) => (
  <span
    style={{ fontSize }}
    className="inline-flex items-baseline font-display font-bold tracking-[-0.045em] leading-none select-none"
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
      <circle cx="12" cy="11.5" r="7.4" fill={accentColor} />
      <rect x="5.25" y="34" width="13.5" height="42" rx="6.75" fill="currentColor" />
    </svg>
    <span>ts</span>
  </span>
);
