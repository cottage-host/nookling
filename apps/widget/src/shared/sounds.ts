import type { SoundName } from "./protocol";

/**
 * Messenger sounds, synthesized at runtime with the Web Audio API — no audio
 * files. Design goals: short, soft, never startling, recognisable at low volume.
 *
 *  incoming      A warm, rising two-note chime (E5 → A5, a perfect fourth).
 *                Each note is a sine fundamental with a quiet triangle layer
 *                for body, a ~5 ms attack and an exponential decay, run
 *                through a gentle low-pass so nothing sounds shrill.
 *                The second note starts 70 ms after the first; ~190 ms total.
 *
 *  notification  The same chime, slightly brighter: an extra soft octave
 *                partial on each note, a higher low-pass cutoff and a touch
 *                more level. Used when the messenger is closed.
 *
 *  sent          A tiny "pop": one sine blip that glides quickly downwards
 *                (≈ 880 → 330 Hz) with a 2 ms attack and ~55 ms decay.
 *
 * The AudioContext is created lazily and resumed on the first user gesture
 * (browser autoplay rules). Sounds are rate-limited to one every 1.5 s so a
 * burst of messages never turns into a cascade.
 */

type Ctx = AudioContext;
let ctx: Ctx | null = null;
let lastPlayed = 0;
const MIN_GAP_MS = 1500;

function getCtx(): Ctx | null {
  if (ctx) return ctx;
  const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AC) return null;
  try {
    ctx = new AC();
  } catch {
    ctx = null;
  }
  return ctx;
}

/** Call from (or after) a user gesture; resumes a suspended context. */
export function unlockAudio() {
  const c = getCtx();
  if (c && c.state === "suspended") c.resume().catch(() => {});
}

/** Install one-shot gesture listeners that unlock audio on `target`'s first interaction. */
export function unlockOnFirstGesture(target: Document | Window = document) {
  const events = ["pointerdown", "keydown", "touchstart"] as const;
  const handler = () => {
    unlockAudio();
    if (ctx && ctx.state === "running") for (const e of events) target.removeEventListener(e, handler, true);
  };
  for (const e of events) target.addEventListener(e, handler, { capture: true, passive: true });
}

/** One enveloped tone: sine fundamental + optional triangle body + optional octave sparkle. */
function tone(c: Ctx, out: AudioNode, at: number, freq: number, opts: { peak: number; decay: number; body: number; sparkle: number }) {
  const env = c.createGain();
  env.gain.setValueAtTime(0.0001, at);
  env.gain.exponentialRampToValueAtTime(opts.peak, at + 0.005); // fast attack
  env.gain.exponentialRampToValueAtTime(0.0001, at + opts.decay); // natural, bell-like decay
  env.connect(out);

  const layers: [OscillatorType, number, number][] = [
    ["sine", freq, 1],
    ["triangle", freq, opts.body],
    ["sine", freq * 2, opts.sparkle],
  ];
  for (const [type, f, level] of layers) {
    if (level <= 0) continue;
    const osc = c.createOscillator();
    const g = c.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(f, at);
    g.gain.value = level;
    osc.connect(g).connect(env);
    osc.start(at);
    osc.stop(at + opts.decay + 0.02);
  }
}

function chime(c: Ctx, bright: boolean) {
  const t = c.currentTime + 0.01;
  const lp = c.createBiquadFilter();
  lp.type = "lowpass";
  lp.frequency.value = bright ? 6500 : 3800;
  lp.Q.value = 0.4;
  const master = c.createGain();
  master.gain.value = bright ? 0.2 : 0.16;
  lp.connect(master).connect(c.destination);
  const o = { peak: 0.7, decay: 0.12, body: 0.18, sparkle: bright ? 0.12 : 0 };
  tone(c, lp, t, 659.25, o); // E5
  tone(c, lp, t + 0.07, 880, { ...o, decay: 0.12 }); // A5, rising a fourth
}

function pop(c: Ctx) {
  const t = c.currentTime + 0.005;
  const osc = c.createOscillator();
  const g = c.createGain();
  osc.type = "sine";
  osc.frequency.setValueAtTime(880, t);
  osc.frequency.exponentialRampToValueAtTime(330, t + 0.05); // quick downward glide
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(0.09, t + 0.002);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.055);
  osc.connect(g).connect(c.destination);
  osc.start(t);
  osc.stop(t + 0.07);
}

/** Play a sound if audio is unlocked and we haven't played one in the last 1.5 s. */
export function playSound(name: SoundName) {
  const now = Date.now();
  if (now - lastPlayed < MIN_GAP_MS) return;
  const c = getCtx();
  if (!c) return;
  if (c.state === "suspended") c.resume().catch(() => {});
  if (c.state !== "running" && c.state !== "suspended") return;
  lastPlayed = now;
  try {
    if (name === "sent") pop(c);
    else chime(c, name === "notification");
  } catch {
    /* audio is best-effort */
  }
}
