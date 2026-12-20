/** How to scroll by itself: at once when the phone asks for less motion. */
export const scrollMotion = (): ScrollBehavior =>
  window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
