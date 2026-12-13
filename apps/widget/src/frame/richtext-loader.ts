/**
 * The rich text editor (Tiptap/ProseMirror) is the heaviest part of the messenger,
 * so it loads as its own chunk: prefetched once the messenger has booted, and awaited
 * by the composer if someone starts typing before it arrives.
 */
type Mod = typeof import("./RichText");
let mod: Mod | null = null;
let pending: Promise<Mod> | null = null;

export const loadedRichText = () => mod;
export function loadRichText(): Promise<Mod> {
  pending ??= import("./RichText").then((m) => (mod = m));
  return pending;
}
