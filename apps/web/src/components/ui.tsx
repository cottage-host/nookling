import {
  forwardRef,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type TextareaHTMLAttributes,
} from "react";
import { createPortal } from "react-dom";
import { ChevronRight, Loader2, X } from "lucide-react";
import { renderMarkdown } from "@/lib/markdown";

import { cx, field, focusWithinRing, popSurface } from "./styles";
import { useAnchoredPanel } from "./popover";
import { BodyModeSwitch, LOSSY_NOTE, MarkdownBody, useBodyMode } from "./editor/MarkdownBody";
import { RichEditor } from "./editor/RichEditor";
export { bareField, cx, field, focusRing, focusWithinRing, popSurface } from "./styles";
export { Select } from "./select";
export { ColorPicker } from "./color-picker";

/* ── Buttons ── */

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "outline" | "ghost" | "danger" | "brand";
  size?: "sm" | "md";
  loading?: boolean;
};

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = "secondary", size = "md", loading, className, children, disabled, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      disabled={disabled || loading}
      className={cx(
        "inline-flex items-center justify-center gap-1.5 rounded-full font-medium whitespace-nowrap transition-colors disabled:opacity-50 disabled:cursor-not-allowed [&_svg]:shrink-0",
        size === "sm" ? "h-7 px-3 text-[13px] [&_svg]:size-3.5" : "h-9 px-4 text-sm [&_svg]:size-4",
        variant === "primary" && "bg-pine text-on-pine hover:bg-pine-dark",
        variant === "brand" && "bg-brand text-on-brand hover:brightness-95",
        variant === "secondary" && "bg-ink/[0.055] text-ink hover:bg-ink/[0.09]",
        variant === "outline" && "border border-line-2 bg-card text-ink hover:bg-paper",
        variant === "ghost" && "text-ink-2 hover:bg-ink/5 hover:text-ink",
        variant === "danger" && "bg-danger text-white hover:brightness-95",
        className,
      )}
      {...rest}
    >
      {loading && <Loader2 className="size-3.5 animate-spin" />}
      {children}
    </button>
  );
});

/** Round icon-only button. `filled` gives it a resting background (panel header actions). */
export function IconButton({ label, className, children, filled, size = "md", ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; filled?: boolean; size?: "sm" | "md" }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={cx(
        "inline-flex shrink-0 items-center justify-center rounded-full transition-colors disabled:opacity-40 [&_svg]:size-4",
        size === "sm" ? "size-7" : "size-8",
        filled ? "bg-ink/[0.055] text-ink-2 hover:bg-ink/[0.09] hover:text-ink" : "text-muted hover:bg-ink/5 hover:text-ink",
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  );
}

/* ── Form controls ── */

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function Input({ className, ...rest }, ref) {
  return <input ref={ref} className={cx(field, "h-9", className)} {...rest} />;
});

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(function Textarea({ className, ...rest }, ref) {
  return <textarea ref={ref} className={cx(field, "py-2 leading-relaxed", className)} {...rest} />;
});

export function Field({ label, hint, error, children, className }: { label: ReactNode; hint?: ReactNode; error?: string | null; children: ReactNode; className?: string }) {
  return (
    <label className={cx("block", className)}>
      <span className="mb-1.5 block text-[13px] font-medium text-ink-2">{label}</span>
      {children}
      {hint && !error && <span className="mt-1 block text-xs text-muted">{hint}</span>}
      {error && <span className="mt-1 block text-xs text-danger">{error}</span>}
    </label>
  );
}

export function Toggle({ checked, onChange, label, description }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode; description?: ReactNode }) {
  return (
    <label className="flex cursor-pointer items-start justify-between gap-4 py-2">
      <span>
        <span className="block text-sm font-medium text-ink">{label}</span>
        {description && <span className="block text-[13px] text-muted">{description}</span>}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className={cx("relative mt-0.5 h-5 w-9 shrink-0 rounded-full transition-colors", checked ? "bg-pine" : "bg-line-2")}
      >
        <span className={cx("absolute top-0.5 left-0 size-4 rounded-full bg-white shadow transition-transform", checked ? "translate-x-4.5" : "translate-x-0.5")} />
      </button>
    </label>
  );
}

/* ── Display ── */

export function Badge({ color, children, className }: { color?: string; children: ReactNode; className?: string }) {
  return (
    <span
      className={cx("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap", !color && "bg-ink/[0.06] text-ink-2", className)}
      style={color ? { background: `${color}1f`, color } : undefined}
    >
      {children}
    </span>
  );
}

const avatarColors = ["#1f5e4a", "#8a5a14", "#4a5a8a", "#7a3e5c", "#3e6f7a", "#5c6b2e"];
export function Avatar({ name, src, size = 28, className }: { name?: string | null; src?: string | null; size?: number; className?: string }) {
  const initials = (name ?? "?").split(/\s+/).map((p) => p[0]).slice(0, 2).join("").toUpperCase();
  const color = avatarColors[[...(name ?? "")].reduce((a, ch) => a + ch.charCodeAt(0), 0) % avatarColors.length];
  return src ? (
    <img src={src} alt="" className={cx("shrink-0 rounded-full object-cover", className)} style={{ width: size, height: size }} />
  ) : (
    <span
      aria-hidden
      className={cx("inline-flex shrink-0 items-center justify-center rounded-full font-semibold text-white", className)}
      style={{ width: size, height: size, background: color, fontSize: size * 0.38 }}
    >
      {initials}
    </span>
  );
}

export function Markdown({ source, className }: { source: string; className?: string }) {
  return <div className={cx("prose-ink", className)} dangerouslySetInnerHTML={{ __html: renderMarkdown(source) }} />;
}

export function Spinner({ className }: { className?: string }) {
  return <Loader2 className={cx("size-5 animate-spin text-faint", className)} />;
}

export function PageLoader() {
  return (
    <div className="flex h-full min-h-40 items-center justify-center">
      <Spinner />
    </div>
  );
}

export function EmptyState({ icon, title, body, action }: { icon?: ReactNode; title: string; body?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
      {icon && <div className="mb-3 text-faint">{icon}</div>}
      <p className="font-semibold text-ink">{title}</p>
      {body && <p className="mt-1 max-w-sm text-sm text-muted">{body}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function ErrorText({ error }: { error: unknown }) {
  if (!error) return null;
  return <p className="rounded-lg bg-danger-wash px-3 py-2 text-sm text-danger">{(error as Error).message ?? String(error)}</p>;
}

/* ── Overlays ── */

export function Modal({ open, onClose, title, children, footer, width = 520 }: { open: boolean; onClose: () => void; title: ReactNode; children: ReactNode; footer?: ReactNode; width?: number }) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  if (!open) return null;
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-ink/30 p-3 pt-[6vh] sm:p-4 sm:pt-[10vh]" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal className="w-full rounded-2xl bg-card shadow-[var(--shadow-pop)]" style={{ maxWidth: width }}>
        <div className="flex items-center justify-between px-5 pt-4 pb-2">
          <h2 className="text-base font-semibold tracking-[-0.01em]">{title}</h2>
          <IconButton label="Close" onClick={onClose}>
            <X className="size-4" />
          </IconButton>
        </div>
        <div className="px-5 py-3">{children}</div>
        {footer && <div className="flex flex-wrap justify-end gap-2 px-5 pt-2 pb-4">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

/**
 * Dropdown menu anchored to its trigger. The panel renders in a portal so overflow-hidden
 * panels and modals can't clip it. `panelClassName` adds classes (width, padding…) to the panel.
 */
export function Menu({ trigger, children, align = "left", side = "below", panelClassName }: { trigger: (open: () => void) => ReactNode; children: (close: () => void) => ReactNode; align?: "left" | "right"; side?: "below" | "right"; panelClassName?: string }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  const style = useAnchoredPanel({ open, onClose: close, anchor, panel, align: align === "right" ? "end" : "start", side, fitHeight: false });
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);
  return (
    <div ref={anchor} className="relative inline-block">
      {trigger(() => setOpen((o) => !o))}
      {open &&
        style &&
        createPortal(
          <div ref={panel} className={cx("z-[70] min-w-48", popSurface, panelClassName)} style={{ ...style, minWidth: undefined }}>
            {children(close)}
          </div>,
          document.body,
        )}
    </div>
  );
}

export function MenuItem({ onClick, children, active, danger }: { onClick: () => void; children: ReactNode; active?: boolean; danger?: boolean }) {
  return (
    <button
      onClick={onClick}
      className={cx("flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm hover:bg-ink/5 [&_svg]:size-4 [&_svg]:shrink-0", active && "font-medium", danger ? "text-danger" : "text-ink")}
    >
      {children}
    </button>
  );
}

/**
 * Menu item that opens a nested menu to its right on hover, click or ArrowRight
 * (ArrowLeft / Escape closes it). Put MenuItems inside as children.
 */
export function MenuSubmenu({ label, icon, children }: { label: ReactNode; icon?: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const show = () => {
    clearTimeout(timer.current);
    setOpen(true);
  };
  const hide = () => {
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setOpen(false), 150);
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <div className="relative" onMouseEnter={show} onMouseLeave={hide}>
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === "ArrowRight") {
            e.preventDefault();
            setOpen(true);
          }
        }}
        className={cx("flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm text-ink hover:bg-ink/5 [&_svg]:size-4 [&_svg]:shrink-0", open && "bg-ink/5")}
      >
        {icon}
        <span className="flex-1">{label}</span>
        <ChevronRight className="text-muted" />
      </button>
      {open && (
        <div
          role="menu"
          onKeyDown={(e) => {
            if (e.key === "ArrowLeft" || e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              setOpen(false);
            }
          }}
          className={cx("absolute top-0 left-full z-50 ml-1.5 max-h-80 min-w-56 overflow-y-auto", popSurface)}
        >
          {children}
        </div>
      )}
    </div>
  );
}

/** Full-bleed divider between groups of menu items, with breathing room so hover fills never touch it. */
export function MenuSeparator() {
  return <div role="separator" className="-mx-1 my-1 h-px bg-line" />;
}

/** Small heading above a group of menu items. Pass `separated` to put a divider above it. */
export function MenuLabel({ children, separated }: { children: ReactNode; separated?: boolean }) {
  return (
    <>
      {separated && <MenuSeparator />}
      <p className="px-2.5 pt-1.5 pb-1 text-xs font-medium text-muted">{children}</p>
    </>
  );
}

/** Explanatory footer at the bottom of a menu. */
export function MenuNote({ children }: { children: ReactNode }) {
  return (
    <>
      <MenuSeparator />
      <p className="px-2.5 pt-1 pb-1.5 text-xs leading-relaxed text-muted">{children}</p>
    </>
  );
}

/* ── Toasts ── */

type Toast = { id: number; text: string; tone: "ok" | "error" };
let pushToast: (t: Omit<Toast, "id">) => void = () => {};
export const toast = {
  ok: (text: string) => pushToast({ text, tone: "ok" }),
  error: (text: string) => pushToast({ text, tone: "error" }),
};

export function Toaster() {
  const [items, setItems] = useState<Toast[]>([]);
  useEffect(() => {
    pushToast = (t) => {
      const id = Date.now() + Math.random();
      setItems((xs) => [...xs, { ...t, id }]);
      setTimeout(() => setItems((xs) => xs.filter((x) => x.id !== id)), 3500);
    };
  }, []);
  return createPortal(
    <div className="pointer-events-none fixed bottom-4 left-1/2 z-[60] flex -translate-x-1/2 flex-col items-center gap-2" aria-live="polite">
      {items.map((t) => (
        <div key={t.id} className={cx("rounded-full px-4 py-2 text-sm font-medium shadow-lg", t.tone === "ok" ? "bg-ink text-paper" : "bg-danger text-white")}>
          {t.text}
        </div>
      ))}
    </div>,
    document.body,
  );
}

/* ── Markdown editor ── */

/**
 * Rich text editor for Markdown content: a visual editor with a selection toolbar and
 * Markdown shortcuts, a Markdown view, and paste/drop uploads. Used for posts, changelog
 * entries, saved replies and incident updates.
 */
export function MarkdownEditor({ value, onChange, placeholder, minHeight = 240, className }: { value: string; onChange: (v: string) => void; placeholder?: string; minHeight?: number; className?: string }) {
  const view = useBodyMode();
  const [uploading, setUploading] = useState(0);
  return (
    <div className={cx("rounded-lg border border-line-2 bg-card", focusWithinRing, className)}>
      <div className="flex items-center gap-1 border-b border-line px-2 py-1">
        <BodyModeSwitch mode={view.mode} onMode={view.setMode} />
        <span className="ml-auto truncate pr-1 text-xs text-faint">
          {uploading ? "Uploading…" : view.lossy ? LOSSY_NOTE : view.mode === "visual" ? "Select text to format · paste or drop images" : "Markdown · paste or drop images"}
        </span>
      </div>
      <MarkdownBody
        value={value}
        onChange={onChange}
        placeholder={placeholder}
        mode={view.mode}
        onLossy={view.onLossy}
        onUploading={setUploading}
        onUploadError={(m) => toast.error(m)}
        minHeight={minHeight}
        className="px-3 py-2.5 text-sm leading-relaxed"
      />
    </div>
  );
}

/**
 * A bordered rich text box for short Markdown fields (comments, details, updates). No
 * toolbar: select text for the formatting menu, or use Markdown shortcuts and ⌘B / ⌘I.
 * `onSubmit` runs on ⌘↵.
 */
export function RichTextarea({
  value,
  onChange,
  placeholder,
  minHeight = 88,
  maxHeight = 320,
  id,
  ariaLabel,
  autoFocus,
  onSubmit,
  className,
  bare,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  minHeight?: number;
  maxHeight?: number;
  id?: string;
  ariaLabel?: string;
  autoFocus?: boolean;
  onSubmit?: () => void;
  className?: string;
  /** No border or background: for boxes that already draw their own. */
  bare?: boolean;
}) {
  return (
    <div className={cx("overflow-y-auto", !bare && cx("rounded-lg border border-line-2 bg-card", focusWithinRing), className)} style={{ maxHeight }}>
      <RichEditor
        value={value}
        onChange={onChange}
        placeholder={placeholder}
        id={id}
        ariaLabel={ariaLabel}
        autoFocus={autoFocus}
        minHeight={minHeight}
        className="px-3 py-2 text-sm leading-relaxed text-ink"
        onKeyDown={(e) => {
          if (onSubmit && e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            onSubmit();
            return true;
          }
          return false;
        }}
      />
    </div>
  );
}

/**
 * Legacy page header. New code uses `PanelHeader` from `@/components/kit`; this keeps
 * older screens on the same header pattern until they are migrated.
 */
export function PageHeader({ title, description, actions }: { title: ReactNode; description?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex min-h-16 shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-line px-6 py-3">
      <div className="min-w-0">
        <h1 className="truncate text-xl font-semibold tracking-[-0.02em]">{title}</h1>
        {description && <p className="mt-0.5 text-[13px] text-muted">{description}</p>}
      </div>
      {actions && <div className="flex items-center gap-2">{actions}</div>}
    </div>
  );
}
