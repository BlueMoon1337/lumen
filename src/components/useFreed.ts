import { useEffect, useImperativeHandle, useRef, type Ref, type RefObject } from 'react';

/**
 * For an element that holds a lot (a video its player, a canvas its dots): `free` lets go of that
 * once it's off the page. Left to the browser, it stayed until that next cleaned up. Gives the ref
 * for the element, and passes it on to `outer`.
 */
export function useFreed<T extends Element>(outer: Ref<T> | undefined, free: (element: T) => void): RefObject<T | null> {
  const own = useRef<T>(null);
  useImperativeHandle(outer, () => own.current!, []);
  useEffect(() => {
    const element = own.current!;
    // In development, React runs this once while it's still on the page.
    return () => void (element.isConnected || free(element));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return own;
}
