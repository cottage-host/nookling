import type { ComponentChildren, CSSProperties, SVGAttributes } from "preact";
import { initials } from "./format";
import { owlSvg } from "../shared/owl";
import type { TeamMember } from "./types";

/* ───── icons (drawn for Nookling; 24px grid, 1.8 stroke) ───── */
type IconProps = { size?: number; filled?: boolean };
const svg = (size: number, children: ComponentChildren, extra?: SVGAttributes<SVGSVGElement>) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" {...extra}>
    {children}
  </svg>
);

export const Icon = {
  home: ({ size = 24, filled }: IconProps) =>
    svg(size, <path d="M4 10.2 12 4l8 6.2V19a1.5 1.5 0 0 1-1.5 1.5H15v-5.5h-6v5.5H5.5A1.5 1.5 0 0 1 4 19z" fill={filled ? "currentColor" : "none"} />),
  messages: ({ size = 24, filled }: IconProps) =>
    svg(
      size,
      <path
        d="M12 4c-4.7 0-8.5 3.2-8.5 7.3 0 2.1 1 4 2.7 5.3l-.6 3.1 3.4-1.7c.9.3 1.9.4 3 .4 4.7 0 8.5-3.2 8.5-7.1S16.7 4 12 4Z"
        fill={filled ? "currentColor" : "none"}
      />,
    ),
  help: ({ size = 24, filled }: IconProps) =>
    svg(
      size,
      <>
        <circle cx="12" cy="12" r="8.5" fill={filled ? "currentColor" : "none"} />
        <path d="M9.6 9.6a2.5 2.5 0 0 1 4.8.9c0 1.7-2.4 2.1-2.4 3.4" style={filled ? { stroke: "var(--surface)" } : undefined} />
        <circle cx="12" cy="16.6" r=".4" fill="currentColor" style={filled ? { fill: "var(--surface)", stroke: "var(--surface)" } : undefined} />
      </>,
    ),
  news: ({ size = 24, filled }: IconProps) =>
    svg(
      size,
      <>
        <path d="M4 10v4a1 1 0 0 0 1 1h2l8 4.5V5.5L7 10H5a1 1 0 0 0-1 1z" fill={filled ? "currentColor" : "none"} />
        <path d="M18.5 9.5a3.5 3.5 0 0 1 0 5" />
        <path d="M8 15.2 9 20" />
      </>,
    ),
  ticket: ({ size = 24, filled }: IconProps) =>
    svg(
      size,
      <>
        <path
          d="M4 7.5A1.5 1.5 0 0 1 5.5 6h13A1.5 1.5 0 0 1 20 7.5v2.2a2.3 2.3 0 0 0 0 4.6v2.2a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 16.5v-2.2a2.3 2.3 0 0 0 0-4.6z"
          fill={filled ? "currentColor" : "none"}
        />
        <path d="M14.5 6.5v11" stroke-dasharray="1.6 2.2" style={filled ? { stroke: "var(--surface)" } : undefined} />
      </>,
    ),
  send: ({ size = 20 }: IconProps) =>
    svg(size, <path d="M4.5 12 19.5 4.8l-4.3 14.7-3.4-6.1zM11.8 13.4 19.5 4.8" />),
  sendFilled: ({ size = 20 }: IconProps) =>
    svg(size, <path d="M4.2 4.6a.8.8 0 0 1 1.1-.9l15 7.5a.9.9 0 0 1 0 1.6l-15 7.5a.8.8 0 0 1-1.1-.9L6 12z" fill="currentColor" stroke="none" />),
  arrowUp: ({ size = 18 }: IconProps) => svg(size, <path d="M12 19V5M6 11l6-6 6 6" />, { "stroke-width": "2.2" }),
  back: ({ size = 22 }: IconProps) => svg(size, <path d="m15 5-7 7 7 7" />, { "stroke-width": "2" }),
  expand: ({ size = 18 }: IconProps) => svg(size, <path d="M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7" />, { "stroke-width": "2" }),
  collapse: ({ size = 18 }: IconProps) => svg(size, <path d="M20 10h-6V4M14 10l7-7M4 14h6v6M10 14l-7 7" />, { "stroke-width": "2" }),
  bold: ({ size = 18 }: IconProps) => svg(size, <path d="M7 5h6a3.5 3.5 0 0 1 0 7H7zM7 12h7a3.5 3.5 0 0 1 0 7H7z" />, { "stroke-width": "2.2" }),
  italic: ({ size = 18 }: IconProps) => svg(size, <path d="M14 5h-4M14 19h-4M14.5 5l-5 14" />, { "stroke-width": "2" }),
  listBullet: ({ size = 18 }: IconProps) =>
    svg(
      size,
      <>
        <path d="M10 6h10M10 12h10M10 18h10" />
        <circle cx="5" cy="6" r="1" fill="currentColor" />
        <circle cx="5" cy="12" r="1" fill="currentColor" />
        <circle cx="5" cy="18" r="1" fill="currentColor" />
      </>,
      { "stroke-width": "2" },
    ),
  listNumber: ({ size = 18 }: IconProps) =>
    svg(size, <path d="M10 6h10M10 12h10M10 18h10M4 5l1.5-1v5M4 13.5c.3-.6.9-1 1.6-1 .8 0 1.4.5 1.4 1.2 0 1-2.9 2.2-2.9 3.3H7" />, { "stroke-width": "1.8" }),
  link: ({ size = 18 }: IconProps) =>
    svg(size, <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />, { "stroke-width": "2" }),
  close: ({ size = 20 }: IconProps) => svg(size, <path d="M6 6l12 12M18 6 6 18" />, { "stroke-width": "2" }),
  chevronUp: ({ size = 16 }: IconProps) => svg(size, <path d="m6 15 6-6 6 6" />, { "stroke-width": "2.2" }),
  chevronRight: ({ size = 18 }: IconProps) => svg(size, <path d="m9 5 7 7-7 7" />, { "stroke-width": "2" }),
  search: ({ size = 18 }: IconProps) =>
    svg(
      size,
      <>
        <circle cx="11" cy="11" r="6.5" />
        <path d="m16 16 4 4" />
      </>,
      { "stroke-width": "2" },
    ),
  gif: ({ size = 20 }: IconProps) =>
    svg(
      size,
      <>
        <rect x="3" y="5.5" width="18" height="13" rx="3" />
        <path d="M10.2 10.2a1.9 1.9 0 0 0-1.6-.8c-1.2 0-2 1-2 2.6s.8 2.6 2 2.6c.9 0 1.6-.6 1.6-1.6v-.6H8.8M13 9.5v5M15.8 14.5v-5h2.4M15.8 12h2" stroke-width="1.5" />
      </>,
    ),
  smile: ({ size = 20 }: IconProps) =>
    svg(
      size,
      <>
        <circle cx="12" cy="12" r="8.5" />
        <path d="M8.5 14a4.2 4.2 0 0 0 7 0" />
        <circle cx="9.2" cy="9.8" r=".6" fill="currentColor" />
        <circle cx="14.8" cy="9.8" r=".6" fill="currentColor" />
      </>,
    ),
  clip: ({ size = 20 }: IconProps) =>
    svg(size, <path d="m19 11.5-7.2 7.2a4.6 4.6 0 0 1-6.5-6.5l7.6-7.6a3 3 0 0 1 4.3 4.3l-7.5 7.5a1.5 1.5 0 0 1-2.1-2.1l6.9-6.9" />),
  file: ({ size = 18 }: IconProps) =>
    svg(
      size,
      <>
        <path d="M14 3.5H7A1.5 1.5 0 0 0 5.5 5v14A1.5 1.5 0 0 0 7 20.5h10a1.5 1.5 0 0 0 1.5-1.5V8z" />
        <path d="M14 3.5V8h4.5" />
      </>,
    ),
  external: ({ size = 16 }: IconProps) =>
    svg(
      size,
      <>
        <path d="M14 4.5h5.5V10M19.5 4.5 11 13" />
        <path d="M18 14v4.5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 4 18.5v-11A1.5 1.5 0 0 1 5.5 6H10" />
      </>,
    ),
  check: ({ size = 16 }: IconProps) => svg(size, <path d="m5 12.5 4.5 4.5L19 7.5" />, { "stroke-width": "2.2" }),
  mail: ({ size = 18 }: IconProps) =>
    svg(
      size,
      <>
        <rect x="3.5" y="5.5" width="17" height="13" rx="2" />
        <path d="m4 7 8 6 8-6" />
      </>,
    ),
  retry: ({ size = 14 }: IconProps) => svg(size, <path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3M4.5 4.5v4h4" />, { "stroke-width": "2" }),
};

/* ───── avatars ───── */
export function Avatar({ name, url, size = 32, ring }: { name: string; url?: string | null; size?: number; ring?: string }) {
  const style: CSSProperties = { width: `${size}px`, height: `${size}px`, fontSize: `${Math.round(size * 0.4)}px` };
  if (ring) style.boxShadow = `0 0 0 2px ${ring}`;
  return (
    <span class="avatar" style={style} title={name}>
      {url ? <img src={url} alt="" /> : initials(name)}
    </span>
  );
}

/** The AI agent's picture, or a robot on the messenger colour when it has none. */
/** The Nookling owl in the messenger's colours: the AI agent's avatar when it has no picture. */
const AI_OWL = owlSvg({ body: "var(--c-fg, #fff)", eyes: "var(--c, #2563eb)" }, { animated: false });

export function AiAvatar({ name, url, size = 32 }: { name: string; url?: string | null; size?: number }) {
  if (url) return <Avatar name={name} url={url} size={size} />;
  const glyph = Math.round(size * 0.72);
  return (
    <span class="avatar ai-avatar" style={{ width: `${size}px`, height: `${size}px` }} title={name}>
      <span style={{ display: "block", width: `${glyph}px`, height: `${glyph}px` }} dangerouslySetInnerHTML={{ __html: AI_OWL }} />
    </span>
  );
}

export function AvatarStack({ team, size = 32, ring = "var(--surface)" }: { team: TeamMember[]; size?: number; ring?: string }) {
  if (!team.length) return null;
  return (
    <span class="avatar-stack" style={{ "--overlap": `${Math.round(size / 4)}px` } as CSSProperties}>
      {team.slice(0, 3).map((m, i) => (
        <span key={i} class="avatar-stack-item" style={{ zIndex: 3 - i }}>
          <Avatar name={m.name} url={m.avatarUrl} size={size} ring={ring} />
        </span>
      ))}
    </span>
  );
}

/* ───── view chrome ───── */
export function ViewHeader(props: {
  title?: ComponentChildren;
  onBack?: () => void;
  onClose?: () => void;
  children?: ComponentChildren;
  /** Extra buttons before the close button. */
  actions?: ComponentChildren;
  center?: boolean;
}) {
  return (
    <header class={`vh${props.center ? " vh-center" : ""}`}>
      <div class="vh-row">
        {props.onBack ? (
          <button type="button" class="icon-btn" onClick={props.onBack} aria-label="Back">
            <Icon.back />
          </button>
        ) : props.center ? (
          <span class="icon-btn-spacer" />
        ) : null}
        <div class="vh-title">{props.title}</div>
        {props.actions}
        {props.onClose ? (
          <button type="button" class="icon-btn" onClick={props.onClose} aria-label="Close messenger">
            <Icon.close />
          </button>
        ) : props.center ? (
          <span class="icon-btn-spacer" />
        ) : null}
      </div>
      {props.children}
    </header>
  );
}

export function Spinner() {
  return <span class="spinner" role="status" aria-label="Loading" />;
}

export function Empty({ icon, title, text, children }: { icon?: ComponentChildren; title: string; text?: string; children?: ComponentChildren }) {
  return (
    <div class="empty">
      {icon && <div class="empty-icon">{icon}</div>}
      <p class="empty-title">{title}</p>
      {text && <p class="empty-text">{text}</p>}
      {children}
    </div>
  );
}

/** Widen or narrow the messenger while reading an article or news entry. */
export function ExpandButton({ expanded, onToggle }: { expanded: boolean; onToggle: () => void }) {
  return (
    <button type="button" class="icon-btn" onClick={onToggle} aria-label={expanded ? "Collapse window" : "Expand window"} title={expanded ? "Collapse" : "Expand"}>
      {expanded ? <Icon.collapse /> : <Icon.expand />}
    </button>
  );
}
