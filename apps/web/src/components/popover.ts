import { useCallback, useEffect, useLayoutEffect, useState, type CSSProperties, type RefObject } from "react";

/**
 * Positions a floating panel (rendered in a portal with `position: fixed`) against its anchor,
 * flipping above when there's no room below, and closes it on outside pointer-down. Used by
 * Select and ColorPicker so their panels escape overflow-hidden containers and modals.
 */
export function useAnchoredPanel({
  open,
  onClose,
  anchor,
  panel,
  preferredHeight = 320,
  align = "start",
  side = "below",
  fitHeight = true,
}: {
  open: boolean;
  onClose: () => void;
  anchor: RefObject<HTMLElement | null>;
  panel: RefObject<HTMLElement | null>;
  preferredHeight?: number;
  align?: "start" | "end";
  /** below: under the anchor (flipping above if needed). right: beside it, bottom edges aligned. */
  side?: "below" | "right";
  /** Cap the panel's height to the room available (set false when it holds submenus that must overflow). */
  fitHeight?: boolean;
}): CSSProperties | null {
  const [style, setStyle] = useState<CSSProperties | null>(null);

  const place = useCallback(() => {
    const r = anchor.current?.getBoundingClientRect();
    if (!r) return;
    const gap = 4;
    const margin = 8;
    if (side === "right") {
      setStyle({ position: "fixed", left: r.right + gap * 2, bottom: Math.max(margin, window.innerHeight - r.bottom) });
      return;
    }
    const below = window.innerHeight - r.bottom - margin;
    const above = r.top - margin;
    const up = below < Math.min(preferredHeight, 220) && above > below;
    const room = Math.max(120, Math.min(preferredHeight, up ? above : below));
    const horizontal: CSSProperties =
      align === "end"
        ? { right: Math.max(margin, window.innerWidth - r.right), maxWidth: r.right - margin }
        : { left: Math.max(margin, r.left), maxWidth: window.innerWidth - Math.max(margin, r.left) - margin };
    setStyle({
      position: "fixed",
      minWidth: r.width,
      ...(fitHeight ? { maxHeight: room } : {}),
      ...horizontal,
      ...(up ? { bottom: window.innerHeight - r.top + gap } : { top: r.bottom + gap }),
    });
  }, [anchor, preferredHeight, align, side, fitHeight]);

  useLayoutEffect(() => {
    if (open) place();
    else setStyle(null);
  }, [open, place]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!anchor.current?.contains(t) && !panel.current?.contains(t)) onClose();
    };
    const onScroll = (e: Event) => {
      if (panel.current?.contains(e.target as Node)) return;
      place();
    };
    document.addEventListener("pointerdown", onDown);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", place);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", place);
    };
  }, [open, onClose, place, anchor, panel]);

  return style;
}
