import { useEffect, useRef } from "react";
import { owlCss, owlSvg } from "../../../widget/src/shared/owl";

const STYLE_ID = "nookling-owl-css";
const MARKUP = owlSvg({ body: "var(--owl-body, currentColor)", eyes: "var(--owl-eyes, #fff)", pupils: "var(--owl-body, currentColor)" });

/**
 * The Nookling owl, alive: it blinks and glances around, its pupils follow the pointer, it perks
 * up on hover and hops with a happy squint on click (three quick clicks: a full head turn).
 * Colours come from --owl-body and --owl-eyes on the element (or a parent).
 */
export function OwlMark({ className, size = 32 }: { className?: string; size?: number }) {
  const ref = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!document.getElementById(STYLE_ID)) {
      const st = document.createElement("style");
      st.id = STYLE_ID;
      st.textContent = owlCss(".owl-mark");
      document.head.appendChild(st);
    }
    const el = ref.current;
    const svg = el?.querySelector("svg");
    if (!el || !svg) return;
    const pupils = Array.from(svg.querySelectorAll<SVGElement>(".owl-pupil"));
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");

    // Pupils follow the pointer, up to ~2.4 units (of 64) toward it.
    let raf = 0;
    let target: { x: number; y: number } | null = null;
    const look = () => {
      raf = 0;
      if (!target) return;
      const r = svg.getBoundingClientRect();
      const dx = target.x - (r.left + r.width / 2);
      const dy = target.y - (r.top + r.height * 0.48);
      const d = Math.hypot(dx, dy) || 1;
      const reach = Math.min(1, d / 160) * 2.4;
      const t = `translate(${((dx / d) * reach).toFixed(2)}px, ${((dy / d) * reach).toFixed(2)}px)`;
      for (const p of pupils) p.style.transform = t;
    };
    const onMove = (e: PointerEvent) => {
      if (reduced.matches) return;
      target = { x: e.clientX, y: e.clientY };
      if (!raf) raf = requestAnimationFrame(look);
    };
    const onLeaveWindow = () => {
      target = null;
      for (const p of pupils) p.style.transform = "";
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    document.documentElement.addEventListener("pointerleave", onLeaveWindow);

    const perk = (on: boolean) => () => svg.classList.toggle("owl-perk", on);
    const enter = perk(true);
    const leave = perk(false);
    el.addEventListener("pointerenter", enter);
    el.addEventListener("pointerleave", leave);

    // Click: hop. Three clicks within a second: spin.
    let clicks: number[] = [];
    let timer = 0;
    const play = (cls: string, ms: number) => {
      svg.classList.remove("owl-delight", "owl-spin");
      void svg.getBoundingClientRect(); // restart the animation
      svg.classList.add(cls);
      clearTimeout(timer);
      timer = window.setTimeout(() => svg.classList.remove(cls), ms);
    };
    const onClick = () => {
      const now = Date.now();
      clicks = [...clicks.filter((t) => now - t < 1000), now];
      if (clicks.length >= 3) {
        clicks = [];
        play("owl-spin", 1000);
      } else play("owl-delight", 720);
    };
    el.addEventListener("click", onClick);

    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(timer);
      window.removeEventListener("pointermove", onMove);
      document.documentElement.removeEventListener("pointerleave", onLeaveWindow);
      el.removeEventListener("pointerenter", enter);
      el.removeEventListener("pointerleave", leave);
      el.removeEventListener("click", onClick);
    };
  }, []);

  return <span ref={ref} className={`owl-mark inline-block ${className ?? ""}`} style={{ width: size, height: size }} dangerouslySetInnerHTML={{ __html: MARKUP }} />;
}
