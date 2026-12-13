/** Synthesized notification chime (no audio files): a soft two-tone bell. */

let ctx: AudioContext | null = null;
const SOUND_KEY = "nookling.inbox.sound";

export const soundEnabled = () => localStorage.getItem(SOUND_KEY) !== "off";
export const setSoundEnabled = (on: boolean) => localStorage.setItem(SOUND_KEY, on ? "on" : "off");

function audio() {
  if (typeof window === "undefined" || !("AudioContext" in window)) return null;
  ctx ??= new AudioContext();
  return ctx;
}

// Browsers only allow audio after a user gesture; unlock the context on the first one.
if (typeof window !== "undefined") {
  const unlock = () => {
    const a = audio();
    if (a?.state === "suspended") void a.resume();
    window.removeEventListener("pointerdown", unlock);
    window.removeEventListener("keydown", unlock);
  };
  window.addEventListener("pointerdown", unlock);
  window.addEventListener("keydown", unlock);
}

function tone(a: AudioContext, freq: number, start: number, length: number, gain: number) {
  const osc = a.createOscillator();
  const overtone = a.createOscillator();
  const env = a.createGain();
  osc.type = "sine";
  overtone.type = "sine";
  osc.frequency.value = freq;
  overtone.frequency.value = freq * 2;
  const over = a.createGain();
  over.gain.value = 0.12;
  osc.connect(env);
  overtone.connect(over).connect(env);
  env.connect(a.destination);
  env.gain.setValueAtTime(0.0001, start);
  env.gain.exponentialRampToValueAtTime(gain, start + 0.015);
  env.gain.exponentialRampToValueAtTime(0.0001, start + length);
  osc.start(start);
  overtone.start(start);
  osc.stop(start + length + 0.05);
  overtone.stop(start + length + 0.05);
}

let lastPlayed = 0;
export function playChime(force = false) {
  if (!force && !soundEnabled()) return;
  if (Date.now() - lastPlayed < 1200) return; // don't stack chimes for bursts
  lastPlayed = Date.now();
  const a = audio();
  if (!a || a.state !== "running") return;
  const t = a.currentTime + 0.02;
  tone(a, 784, t, 0.35, 0.09); // G5
  tone(a, 1175, t + 0.13, 0.55, 0.07); // D6
}
