import { RefObject, useLayoutEffect, useState } from 'react';
import type { Size } from './picture';

/** How large a page that fills the screen is. The keyboard, which can take some of its height, does not count. */
export function useScreenSize(page: RefObject<HTMLElement | null>): Size | null {
  const [size, setSize] = useState<Size | null>(null);
  useLayoutEffect(() => {
    const measure = () => {
      const { offsetWidth: width = 0, offsetHeight: height = 0 } = page.current ?? {};
      if (!width || !height) return;
      setSize((was) => (was?.width === width && was.height >= height ? was : { width, height }));
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [page]);
  return size;
}
