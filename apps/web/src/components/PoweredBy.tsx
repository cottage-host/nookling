import { wordmarkSvg } from "../../../widget/src/shared/wordmark";

export const NOOKLING_URL = "https://nookling.cottage.host";

// The wordmark in the text colour, with the owl's eyes in the page colour.
const MARK = wordmarkSvg({ ink: "currentColor", cutout: "var(--color-paper)", height: 15 });

/** "Powered by" and the Nookling wordmark, linking to the Nookling site. */
export function PoweredBy({ className }: { className?: string }) {
  return (
    <a
      href={NOOKLING_URL}
      target="_blank"
      rel="noopener"
      aria-label="Powered by Nookling"
      className={`inline-flex items-center gap-1.5 text-xs text-faint transition-colors hover:text-ink-2 ${className ?? ""}`}
    >
      Powered by
      <span aria-hidden className="inline-flex" dangerouslySetInnerHTML={{ __html: MARK }} />
    </a>
  );
}
