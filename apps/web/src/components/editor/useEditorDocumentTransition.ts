import { useLayoutEffect, useRef, type RefObject } from "react";

export const useEditorDocumentTransition = (
  containerRef: RefObject<HTMLElement | null>,
  memoKey: string | null,
  hydrated: boolean,
) => {
  const previousMemoKeyRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!hydrated || !memoKey) return;
    const previous = previousMemoKeyRef.current;
    previousMemoKeyRef.current = memoKey;
    const container = containerRef.current;
    if (!previous || previous === memoKey || !container?.animate
      || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    // Animate the existing surface so note switches keep the editor and focus.
    const animation = container.animate([{ opacity: 0.65 }, { opacity: 1 }], {
      duration: 140,
      easing: "ease-out",
    });
    return () => animation.cancel();
  }, [containerRef, hydrated, memoKey]);
};
