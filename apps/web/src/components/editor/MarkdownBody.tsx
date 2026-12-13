import { useLayoutEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { cx } from "@/components/styles";
import { RichEditor, type RichEditorHandle } from "./RichEditor";

export type BodyMode = "visual" | "markdown";

/** Upload files and return Markdown for them: images inline, other files as links. */
export async function uploadAsMarkdown(files: File[]) {
  let md = "";
  for (const f of files) {
    const up = await api.upload(f);
    md += f.type.startsWith("image/") ? `![${up.filename}](${up.url})\n\n` : `[${up.filename}](${up.url})\n\n`;
  }
  return md.trim();
}

/**
 * A Markdown body with two views: the visual editor (default) and the Markdown source.
 * Pasting or dropping files uploads them and inserts them at the caret in either view.
 * If the content can't be shown faithfully in the visual editor, it opens in Markdown
 * (`onLossy` lets the caller say why).
 */
export function MarkdownBody(props: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  mode: BodyMode;
  onLossy?: () => void;
  onUploading?: (n: number) => void;
  onUploadError?: (message: string) => void;
  minHeight?: number;
  /** Classes for the editing surface (padding, font size, line height). */
  className?: string;
  ariaLabel?: string;
  editorRef?: React.Ref<RichEditorHandle>;
  textareaRef?: React.RefObject<HTMLTextAreaElement | null>;
  autoFocus?: boolean;
}) {
  const ownTextarea = useRef<HTMLTextAreaElement>(null);
  const ta = props.textareaRef ?? ownTextarea;
  const ed = useRef<RichEditorHandle | null>(null);
  const [, setPending] = useState(0);

  // Grow the Markdown textarea with its content.
  useLayoutEffect(() => {
    const el = ta.current;
    if (!el || props.mode !== "markdown") return;
    el.style.height = "auto";
    el.style.height = `${Math.max(el.scrollHeight, props.minHeight ?? 0)}px`;
  }, [ta, props.value, props.mode, props.minHeight]);

  function setEditor(h: RichEditorHandle | null) {
    ed.current = h;
    const r = props.editorRef;
    if (typeof r === "function") r(h);
    else if (r) (r as React.MutableRefObject<RichEditorHandle | null>).current = h;
  }

  async function upload(files: File[]) {
    const bump = (d: number) =>
      setPending((n) => {
        props.onUploading?.(n + d);
        return n + d;
      });
    bump(1);
    // Remember where the caret was in the source view; typing may continue while uploading.
    const caret = ta.current?.selectionStart ?? props.value.length;
    try {
      const md = await uploadAsMarkdown(files);
      if (props.mode === "visual" && ed.current) ed.current.insertMarkdown(md, { block: true });
      else {
        const v = props.value;
        const pos = Math.min(caret, v.length);
        const before = v.slice(0, pos);
        const pad = before && !before.endsWith("\n\n") ? (before.endsWith("\n") ? "\n" : "\n\n") : "";
        props.onChange(before + pad + md + "\n\n" + v.slice(pos));
      }
    } catch (e) {
      props.onUploadError?.((e as Error).message);
    } finally {
      bump(-1);
    }
  }

  if (props.mode === "visual") {
    return (
      <RichEditor
        ref={setEditor}
        value={props.value}
        onChange={props.onChange}
        placeholder={props.placeholder}
        ariaLabel={props.ariaLabel}
        autoFocus={props.autoFocus}
        minHeight={props.minHeight}
        className={props.className}
        onLossy={props.onLossy}
        onFiles={(files) => {
          void upload(files);
          return true;
        }}
      />
    );
  }
  return (
    <textarea
      ref={ta}
      value={props.value}
      onChange={(e) => props.onChange(e.target.value)}
      placeholder={props.placeholder}
      aria-label={props.ariaLabel}
      autoFocus={props.autoFocus}
      spellCheck
      onPaste={(e) => {
        const files = [...e.clipboardData.files];
        if (files.length) {
          e.preventDefault();
          void upload(files);
        }
      }}
      onDrop={(e) => {
        const files = [...e.dataTransfer.files];
        if (files.length) {
          e.preventDefault();
          void upload(files);
        }
      }}
      className={cx("block w-full resize-none overflow-hidden bg-transparent font-[inherit] text-ink placeholder:text-faint focus:outline-none", props.className)}
      style={{ minHeight: props.minHeight }}
    />
  );
}

/** "Visual | Markdown" switch for the editor's top bar. */
export function BodyModeSwitch({ mode, onMode, className }: { mode: BodyMode; onMode: (m: BodyMode) => void; className?: string }) {
  return (
    <div className={cx("flex items-center gap-1", className)} role="radiogroup" aria-label="Editor view">
      {(["visual", "markdown"] as const).map((m) => (
        <button
          key={m}
          type="button"
          role="radio"
          aria-checked={mode === m}
          onClick={() => onMode(m)}
          className={cx("h-7 rounded-full px-3 text-[13px] capitalize", mode === m ? "bg-ink/[0.065] font-medium text-ink" : "text-muted hover:text-ink")}
        >
          {m === "visual" ? "Visual" : "Markdown"}
        </button>
      ))}
    </div>
  );
}

const MODE_KEY = "ink:editor-view";

/**
 * The editor view, remembered across editors. `lossy` is set when a document opened in
 * Markdown because the visual editor couldn't show it faithfully; it clears when the
 * person picks a view themselves.
 */
export function useBodyMode() {
  const [mode, setModeState] = useState<BodyMode>(() => (localStorage.getItem(MODE_KEY) === "markdown" ? "markdown" : "visual"));
  const [lossy, setLossy] = useState(false);
  // Once the person picks a view in this editor, it stays put.
  const chosen = useRef(false);
  return {
    mode,
    lossy,
    setMode(m: BodyMode) {
      chosen.current = true;
      setModeState(m);
      setLossy(false);
      localStorage.setItem(MODE_KEY, m);
    },
    onLossy() {
      if (chosen.current) return;
      setModeState("markdown");
      setLossy(true);
    },
  };
}

export const LOSSY_NOTE = "Opened in Markdown: this text uses formatting the visual editor can't show.";
