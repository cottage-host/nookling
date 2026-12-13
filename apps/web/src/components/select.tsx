import {
  Children,
  Fragment,
  isValidElement,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type SelectHTMLAttributes,
} from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown } from "lucide-react";
import { cx, field, popSurface } from "./styles";
import { useAnchoredPanel } from "./popover";

type Option = { value: string; label: ReactNode; text: string; disabled: boolean };

function textOf(node: ReactNode): string {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (isValidElement(node)) return textOf((node.props as { children?: ReactNode }).children);
  return "";
}

/** Reads <option> children (through fragments, arrays and <optgroup>) the way a native select would. */
function readOptions(children: ReactNode, out: Option[] = []): Option[] {
  Children.forEach(children, (child) => {
    if (!isValidElement(child)) return;
    const props = child.props as { value?: unknown; children?: ReactNode; disabled?: boolean };
    if (child.type === Fragment || child.type === "optgroup") readOptions(props.children, out);
    else if (child.type === "option") {
      const text = textOf(props.children);
      out.push({ value: props.value === undefined ? text : String(props.value), label: props.children, text, disabled: !!props.disabled });
    }
  });
  return out;
}

export type SelectChangeEvent = { target: { value: string; name?: string } };

type SelectProps = Omit<SelectHTMLAttributes<HTMLSelectElement>, "onChange" | "value" | "defaultValue"> & {
  value?: string | number | null;
  defaultValue?: string | number;
  /** Called like a native select's onChange: read `e.target.value`. */
  onChange?: (e: SelectChangeEvent) => void;
  /** Shown when the value matches no option. */
  placeholder?: string;
};

/**
 * Custom dropdown with the native <select> API: pass <option> children, `value` and an
 * `onChange` that reads `e.target.value`. Keyboard: arrows, Home/End, Enter/Space, Escape,
 * type-ahead. The list renders in a portal so overflow-hidden parents and modals can't clip it.
 */
export function Select({
  value,
  defaultValue,
  onChange,
  children,
  className,
  disabled,
  id,
  name,
  required,
  autoFocus,
  title,
  placeholder = "Select…",
  "aria-label": ariaLabel,
  "aria-describedby": ariaDescribedBy,
}: SelectProps) {
  const options = readOptions(children);
  const controlled = value !== undefined;
  const [inner, setInner] = useState(() => (defaultValue !== undefined ? String(defaultValue) : (options.find((o) => !o.disabled)?.value ?? "")));
  const current = controlled ? String(value ?? "") : inner;
  const selectedIndex = options.findIndex((o) => o.value === current);
  const selected = selectedIndex >= 0 ? options[selectedIndex] : undefined;

  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const typed = useRef({ text: "", at: 0 });
  const listId = useId();
  const close = useCallback(() => setOpen(false), []);
  const style = useAnchoredPanel({ open, onClose: close, anchor: button, panel: list, preferredHeight: Math.min(320, options.length * 34 + 10) });

  useEffect(() => {
    if (open && active >= 0) list.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [open, active, style]);

  const firstEnabled = (from: number, dir: 1 | -1) => {
    for (let i = from; i >= 0 && i < options.length; i += dir) if (!options[i]!.disabled) return i;
    return -1;
  };

  const show = () => {
    if (disabled) return;
    setActive(selectedIndex >= 0 && !options[selectedIndex]!.disabled ? selectedIndex : firstEnabled(0, 1));
    setOpen(true);
  };

  const choose = (index: number) => {
    const o = options[index];
    if (!o || o.disabled) return;
    setOpen(false);
    button.current?.focus();
    if (o.value === current) return;
    if (!controlled) setInner(o.value);
    onChange?.({ target: { value: o.value, name } });
  };

  const typeAhead = (key: string) => {
    const now = Date.now();
    typed.current = { text: (now - typed.current.at > 700 ? "" : typed.current.text) + key.toLowerCase(), at: now };
    const q = typed.current.text;
    const start = Math.max(active, 0);
    const order = [...options.keys()].map((i) => (start + (q.length === 1 ? 1 : 0) + i) % options.length);
    const hit = order.find((i) => !options[i]!.disabled && options[i]!.text.trim().toLowerCase().startsWith(q));
    if (hit !== undefined) setActive(hit);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (!open) {
      if (["ArrowDown", "ArrowUp", "Enter", " "].includes(e.key)) {
        e.preventDefault();
        show();
      } else if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
        show();
        typeAhead(e.key);
      }
      return;
    }
    switch (e.key) {
      case "ArrowDown": {
        e.preventDefault();
        const next = firstEnabled(active + 1, 1);
        if (next >= 0) setActive(next);
        break;
      }
      case "ArrowUp": {
        e.preventDefault();
        const prev = firstEnabled(active - 1, -1);
        if (prev >= 0) setActive(prev);
        break;
      }
      case "Home":
        e.preventDefault();
        setActive(firstEnabled(0, 1));
        break;
      case "End":
        e.preventDefault();
        setActive(firstEnabled(options.length - 1, -1));
        break;
      case "Enter":
        e.preventDefault();
        choose(active);
        break;
      case " ":
        e.preventDefault();
        if (typed.current.text && Date.now() - typed.current.at < 700) typeAhead(" ");
        else choose(active);
        break;
      case "Escape":
        // Keep an enclosing modal or menu open: only the list closes.
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        break;
      case "Tab":
        setOpen(false);
        break;
      default:
        if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) typeAhead(e.key);
    }
  };

  return (
    <>
      <button
        ref={button}
        type="button"
        id={id}
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open && active >= 0 ? `${listId}-${active}` : undefined}
        aria-label={ariaLabel}
        aria-describedby={ariaDescribedBy}
        aria-required={required || undefined}
        disabled={disabled}
        autoFocus={autoFocus}
        title={title}
        onClick={() => (open ? setOpen(false) : show())}
        onKeyDown={onKeyDown}
        className={cx(
          field,
          "inline-flex h-9 cursor-pointer items-center justify-between gap-2 pr-2.5 text-left disabled:cursor-not-allowed disabled:opacity-60",
          open && "border-brand ring-2 ring-brand/15",
          className,
        )}
      >
        <span className={cx("min-w-0 truncate", !selected && "text-faint")}>{selected ? selected.label : placeholder}</span>
        <ChevronDown aria-hidden className={cx("size-4 shrink-0 text-muted transition-transform duration-150", open && "rotate-180")} />
      </button>
      {name && <input type="hidden" name={name} value={current} />}
      {open &&
        style &&
        createPortal(
          <div ref={list} id={listId} role="listbox" aria-label={ariaLabel} className={cx("z-[70] overflow-y-auto overscroll-contain", popSurface)} style={style}>
            {options.length === 0 && <p className="px-2.5 py-1.5 text-sm text-muted">No options</p>}
            {options.map((o, i) => {
              const isSelected = o.value === current;
              return (
                <div
                  key={`${o.value}-${i}`}
                  id={`${listId}-${i}`}
                  data-index={i}
                  role="option"
                  aria-selected={isSelected}
                  aria-disabled={o.disabled || undefined}
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseMove={() => !o.disabled && active !== i && setActive(i)}
                  onClick={() => choose(i)}
                  className={cx(
                    "flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm",
                    o.disabled ? "cursor-default text-faint" : "cursor-pointer",
                    i === active && !o.disabled && "bg-ink/5",
                    isSelected && "font-medium",
                  )}
                >
                  <span className="min-w-0 flex-1 truncate">{o.label || " "}</span>
                  <Check aria-hidden className={cx("size-4 shrink-0 text-pine", !isSelected && "invisible")} />
                </div>
              );
            })}
          </div>,
          document.body,
        )}
    </>
  );
}
