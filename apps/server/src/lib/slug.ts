import { customAlphabet } from "nanoid";

const suffix = customAlphabet("abcdefghijklmnopqrstuvwxyz0123456789", 5);

export function slugify(input: string, maxLen = 60) {
  const s = input
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, maxLen)
    .replace(/-+$/g, "");
  return s || "untitled";
}

/** Slug guaranteed unique by checking `exists`; appends a short suffix on collision. */
export async function uniqueSlug(input: string, exists: (slug: string) => Promise<boolean>) {
  const base = slugify(input);
  if (!(await exists(base))) return base;
  for (;;) {
    const s = `${base}-${suffix()}`;
    if (!(await exists(s))) return s;
  }
}
