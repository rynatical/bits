import React from 'react';
import { MotionConfig } from 'framer-motion';
import { SurfaceMode } from '../theme';

interface MobileShellProps {
  children: React.ReactNode;
  surfaceMode: SurfaceMode;
}

/**
 * Pure mobile-only shell — there is NO desktop version of Bits.
 * Uses `fixed inset-0` (NOT `100dvh`) so iOS Home Screen Standalone PWAs fill 100% edge-to-edge
 * behind BOTH the Dynamic Island / notch AND the bottom Home Indicator with zero black bar!
 */
export const MobileShell: React.FC<MobileShellProps> = ({ children, surfaceMode }) => {
  const outerBg =
    surfaceMode === 'oled'
      ? 'bg-[#000000]'
      : surfaceMode === 'carbon'
        ? 'bg-[#0d0d0d]'
        : 'bg-[#e8eaee]';
  return (
    <MotionConfig reducedMotion="user">
      <div className={`fixed inset-0 w-full h-full overflow-hidden flex items-center justify-center ${outerBg}`}>
        <div className="relative w-full max-w-app h-full overflow-hidden bg-[var(--bg-grouped)] text-[var(--label-primary)] shadow-[0_0_40px_rgba(0,0,0,0.08)]">
          {children}
        </div>
      </div>
    </MotionConfig>
  );
};
