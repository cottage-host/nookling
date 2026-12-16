/*
 * The Nookling owl: a speech bubble with ear tufts, big eyes and a little beak. One drawing for
 * the messenger launcher, the staff app's rail, the favicon and the app icons.
 *
 * Parts carry classes so CSS can animate them (see owlCss):
 *   .owl-hop   whole owl (hops)       .owl-tuft-l / .owl-tuft-r   ear tufts (perk, flap)
 *   .owl-eye   each eye (blinks)      .owl-pupil                  pupils (glance, follow)
 *   .owl-happy closed "^ ^" eyes, shown while it's delighted (.owl-delight on the svg)
 *
 * Colours: `body` fills the owl, `eyes` the eye whites and beak (the background colour, for a
 * one-colour mark that lets the background show through), `pupils` the pupils.
 */

export interface OwlColors {
  body: string;
  eyes: string;
  pupils?: string;
  beak?: string;
}

export const OWL_VIEWBOX = "0 0 64 64";

export function owlArt({ body, eyes, pupils = body, beak = eyes }: OwlColors, { animated = true } = {}) {
  // Inline styles, not fill/stroke attributes, so colours can be CSS variables.
  const fill = (c: string) => `style="fill:${c}"`;
  const solid = (c: string, w = 4) => `style="fill:${c};stroke:${c};stroke-width:${w};stroke-linejoin:round"`;
  return `<g class="owl-hop">
  <path class="owl-tuft-l" d="M13 25 14 8 27 16Z" ${solid(body)}/>
  <path class="owl-tuft-r" d="M51 25 50 8 37 16Z" ${solid(body)}/>
  <path d="M18 45 14 57 31 48Z" ${solid(body)}/>
  <rect x="9" y="14" width="46" height="36" rx="16" ${fill(body)}/>
  <g class="owl-eye"><circle cx="23.5" cy="30.5" r="8" ${fill(eyes)}/><circle class="owl-pupil" cx="23.5" cy="30.5" r="3.6" ${fill(pupils)}/></g>
  <g class="owl-eye"><circle cx="40.5" cy="30.5" r="8" ${fill(eyes)}/><circle class="owl-pupil" cx="40.5" cy="30.5" r="3.6" ${fill(pupils)}/></g>
  ${animated ? `<g class="owl-happy" style="fill:none;stroke:${eyes};stroke-width:3.2;stroke-linecap:round"><path d="M17.5 32q6-7 12 0"/><path d="M34.5 32q6-7 12 0"/></g>` : ""}
  <path d="M29.4 39.5 32 44l2.6-4.5Z" ${solid(beak, 1.5)}/>
</g>`;
}

/** `animated: false` leaves out the parts only the animation CSS hides, for an owl shown without owlCss. */
export function owlSvg(colors: OwlColors, { size, className = "", title, animated = true }: { size?: number; className?: string; title?: string; animated?: boolean } = {}) {
  const dims = size ? ` width="${size}" height="${size}"` : "";
  const label = title ? ` role="img" aria-label="${title}"` : ` aria-hidden="true"`;
  return `<svg class="owl ${className}" viewBox="${OWL_VIEWBOX}"${dims}${label}>${owlArt(colors, { animated })}</svg>`;
}

/**
 * Animation CSS, scoped under `scope` (a selector for the svg's container).
 * - Idle: blinks every few seconds, and now and then glances aside.
 * - .owl-perk (hover): tufts perk up, eyes widen a touch.
 * - .owl-delight (click / new message): hops, flaps its tufts and squints happily.
 * - .owl-spin (a few quick clicks): turns all the way round, as owls do.
 * Everything is off for people who prefer reduced motion.
 */
export function owlCss(scope: string, { hover }: { hover?: string } = {}) {
  const s = scope;
  // Perk rules apply to .owl-perk, and to the hover selector when given (pure CSS hover).
  const perk = (part: string) => [`${s} .owl-perk ${part}`, ...(hover ? [`${hover} ${part}`] : [])].join(", ");
  return `
${s} .owl { overflow: visible; display: block; width: 100%; height: 100%; }
${s} .owl * { transform-box: fill-box; }
${s} .owl-eye { transform-origin: center; animation: owl-blink 5.2s infinite; }
${s} .owl-eye + .owl-eye { animation-delay: 30ms; }
${s} .owl-pupil { transition: transform 260ms cubic-bezier(.3,.7,.3,1); animation: owl-glance 11s infinite 2s; }
${s} .owl-happy { opacity: 0; }
${s} .owl-hop { transform-origin: 50% 100%; }
${s} .owl-spin .owl-hop { transform-origin: 50% 55%; }
${s} .owl-tuft-l { transform-origin: 100% 100%; transition: transform 220ms cubic-bezier(.3,1.6,.5,1); }
${s} .owl-tuft-r { transform-origin: 0% 100%; transition: transform 220ms cubic-bezier(.3,1.6,.5,1); }
${perk(".owl-tuft-l")} { transform: rotate(-14deg) translateY(-1px); }
${perk(".owl-tuft-r")} { transform: rotate(14deg) translateY(-1px); }
${perk(".owl-eye")} { animation: none; transform: scale(1.08); transition: transform 200ms ease; }
${s} .owl-delight .owl-hop { animation: owl-hop 680ms cubic-bezier(.3,.6,.3,1); }
${s} .owl-delight .owl-tuft-l { animation: owl-flap-l 680ms ease-in-out; }
${s} .owl-delight .owl-tuft-r { animation: owl-flap-r 680ms ease-in-out; }
${s} .owl-delight .owl-eye { animation: none; opacity: 0; }
${s} .owl-delight .owl-happy { opacity: 1; }
${s} .owl-spin .owl-hop { animation: owl-spin 950ms cubic-bezier(.5,0,.2,1); }
${s} .owl-spin .owl-eye { animation: none; }
@keyframes owl-spin { 0% { transform: rotate(0) scale(1); } 15% { transform: rotate(-12deg) scale(.95); } 80% { transform: rotate(372deg) scale(1.04); } 100% { transform: rotate(360deg) scale(1); } }
@keyframes owl-blink { 0%, 94%, 100% { transform: scaleY(1); } 96.5% { transform: scaleY(.08); } }
@keyframes owl-glance { 0%, 62%, 100% { translate: 0 0; } 66%, 78% { translate: 2.2px -0.6px; } 82%, 90% { translate: -2.2px 0; } }
@keyframes owl-hop { 0% { transform: translateY(0) scale(1, 1); } 18% { transform: translateY(0) scale(1.06, .9); } 45% { transform: translateY(-14%) scale(.96, 1.05); } 72% { transform: translateY(0) scale(1.05, .93); } 100% { transform: translateY(0) scale(1, 1); } }
@keyframes owl-flap-l { 0%, 100% { transform: rotate(0); } 30% { transform: rotate(-24deg); } 55% { transform: rotate(8deg); } 75% { transform: rotate(-12deg); } }
@keyframes owl-flap-r { 0%, 100% { transform: rotate(0); } 30% { transform: rotate(24deg); } 55% { transform: rotate(-8deg); } 75% { transform: rotate(12deg); } }
@media (prefers-reduced-motion: reduce) {
  ${s} .owl-eye, ${s} .owl-pupil, ${s} .owl-delight .owl-hop, ${s} .owl-spin .owl-hop, ${s} .owl-delight .owl-tuft-l, ${s} .owl-delight .owl-tuft-r { animation: none !important; }
  ${s} .owl-tuft-l, ${s} .owl-tuft-r, ${s} .owl-pupil { transition: none !important; }
}
`;
}
