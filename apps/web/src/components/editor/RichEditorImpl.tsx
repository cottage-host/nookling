import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { EditorContent, useEditor, type Editor, type JSONContent } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import StarterKit from "@tiptap/starter-kit";
import Image from "@tiptap/extension-image";
import { Placeholder } from "@tiptap/extensions";
import { Markdown } from "@tiptap/markdown";
import { Bold, Check, ChevronDown, Code, Italic, Link2, SquareCode } from "lucide-react";
import { cx } from "@/components/styles";
import { renderMarkdown } from "@/lib/markdown";

/**
 * WYSIWYG editor that reads and writes Markdown (everything is stored as Markdown).
 *
 * Modeled on Intercom's composer: no permanent formatting toolbar. Select text to get a
 * floating toolbar (block type, bold, italic, code, link, code block); ⌘B / ⌘I / ⌘E / ⌘K
 * and Markdown shortcuts ("- ", "1. ", "## ", "> ", "```", **bold**, `code`) work as you type.
 */
export type RichEditorHandle = {
  focus: (where?: "start" | "end") => void;
  clear: () => void;
  /** Insert Markdown at the caret. `block` puts it on its own paragraph. */
  insertMarkdown: (md: string, opts?: { block?: boolean }) => void;
  /** Insert plain text at the caret. */
  insertText: (text: string) => void;
  /** The text between the start of the caret's paragraph and the caret. */
  textBeforeCaret: () => string;
  /** Delete `count` characters before the caret, then insert Markdown (or plain text). */
  replaceBeforeCaret: (count: number, insert: string, opts?: { plain?: boolean }) => void;
  getMarkdown: () => string;
};

export type RichEditorProps = {
  value: string;
  onChange: (markdown: string) => void;
  placeholder?: string;
  /** Classes for the editable area (padding, min/max height, font size). */
  className?: string;
  autoFocus?: boolean;
  ariaLabel?: string;
  id?: string;
  /** Return true to stop the editor handling the key (e.g. ⌘Enter to send, picker navigation). */
  onKeyDown?: (e: KeyboardEvent) => boolean | void;
  /** Files pasted or dropped. Return true when handled (e.g. uploaded). */
  onFiles?: (files: File[]) => boolean;
  /** The caret moved or the text changed (for "#" / "@" pickers). */
  onCaret?: () => void;
  onBlur?: () => void;
  /** Minimum height of the editable area, in px. */
  minHeight?: number;
  /**
   * Called once, after loading, if the Markdown uses things the visual editor can't show
   * (tables, raw HTML…), so saving from it would change the content.
   */
  onLossy?: () => void;
};

// Module constants on purpose: BubbleMenu re-sends its options whenever these change
// identity, and with re-render-on-transaction that would loop.
const BUBBLE_OPTIONS = { placement: "top-start", offset: 8 } as const;
const showBubble = ({ editor, state }: { editor: Editor; state: Editor["state"] }) =>
  editor.isEditable && !state.selection.empty && !editor.isActive("image") && !editor.isActive("codeBlock");

/**
 * Markdown → nodes to insert. A paragraph holding only an image comes back from the parser as a bare
 * image node, which the document can't hold (images are inline here), so inline nodes at the top
 * level are put back into a paragraph.
 */
function parseForInsert(editor: Editor, md: string): JSONContent[] | string {
  const doc = editor.markdown?.parse(md);
  if (!doc?.content) return md;
  const out: JSONContent[] = [];
  let run: JSONContent[] | null = null;
  for (const node of doc.content) {
    const type = node.type ? editor.schema.nodes[node.type] : undefined;
    if (type?.isInline) {
      if (!run) out.push({ type: "paragraph", content: (run = []) });
      run.push(node);
    } else {
      run = null;
      out.push(node);
    }
  }
  return out;
}

const emptyMarkdown = (e: Editor) => (e.isEmpty ? "" : e.getMarkdown());

/** Same rendered result? (Different Markdown spellings of the same thing are fine.) */
function sameRender(a: string, b: string) {
  const norm = (md: string) => renderMarkdown(md).replace(/>\s+</g, "><").replace(/\s+/g, " ").trim();
  return norm(a) === norm(b);
}

export const RichEditor = forwardRef<RichEditorHandle, RichEditorProps>(function RichEditor(props, ref) {
  const cb = useRef(props);
  cb.current = props;
  // Values sent to onChange that the parent hasn't echoed back yet. When typing outpaces
  // React, `value` can arrive a version behind; it must not be mistaken for an outside edit.
  const emitted = useRef<string[]>([props.value]);
  const [linking, setLinking] = useState<string | null>(null);
  const [blockMenu, setBlockMenu] = useState(false);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        underline: false,
        heading: { levels: [1, 2, 3] },
        link: { openOnClick: false, autolink: true, linkOnPaste: true, defaultProtocol: "https" },
      }),
      Image.configure({ inline: true }),
      Placeholder.configure({ placeholder: () => cb.current.placeholder ?? "" }),
      Markdown.configure({ markedOptions: { gfm: true, breaks: true } }),
    ],
    shouldRerenderOnTransaction: true,
    content: props.value,
    contentType: "markdown",
    autofocus: props.autoFocus ? "end" : false,
    editorProps: {
      attributes: {
        class: cx("prose-ink rich-editor focus:outline-none", props.className),
        ...(props.ariaLabel ? { "aria-label": props.ariaLabel } : {}),
        ...(props.id ? { id: props.id } : {}),
        role: "textbox",
        "aria-multiline": "true",
        ...(props.minHeight ? { style: `min-height: ${props.minHeight}px` } : {}),
      },
      handleKeyDown: (_view, event) => {
        if (event.key.toLowerCase() === "k" && (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && editor && !editor.state.selection.empty) {
          event.preventDefault();
          setLinking((editor.getAttributes("link").href as string | undefined) ?? "");
          return true;
        }
        return cb.current.onKeyDown?.(event) === true;
      },
      handlePaste: (_view, event) => {
        const files = Array.from(event.clipboardData?.files ?? []);
        return files.length > 0 && cb.current.onFiles?.(files) === true;
      },
      handleDrop: (_view, event) => {
        const files = Array.from((event as DragEvent).dataTransfer?.files ?? []);
        if (!files.length || cb.current.onFiles?.(files) !== true) return false;
        event.preventDefault();
        return true;
      },
    },
    onCreate: ({ editor }) => {
      if (cb.current.onLossy && cb.current.value.trim() && !sameRender(cb.current.value, emptyMarkdown(editor))) cb.current.onLossy();
    },
    onUpdate: ({ editor }) => {
      const md = emptyMarkdown(editor);
      emitted.current.push(md);
      if (emitted.current.length > 100) emitted.current.splice(0, emitted.current.length - 100);
      cb.current.onChange(md);
      cb.current.onCaret?.();
    },
    onSelectionUpdate: ({ editor }) => {
      if (editor.state.selection.empty) {
        setBlockMenu(false);
        setLinking(null);
      }
      cb.current.onCaret?.();
    },
    onBlur: () => cb.current.onBlur?.(),
  });

  // Controlled value: follow outside changes (draft switch, clear after send, inserted snippets).
  useEffect(() => {
    if (!editor) return;
    const seen = emitted.current.lastIndexOf(props.value);
    if (seen >= 0) {
      // Our own value coming back: forget it and anything older.
      emitted.current.splice(0, seen);
      return;
    }
    emitted.current = [props.value];
    editor.commands.setContent(props.value, { contentType: "markdown", emitUpdate: false });
  }, [editor, props.value]);

  useImperativeHandle(
    ref,
    () => ({
      focus: (where = "end") => editor?.commands.focus(where),
      clear: () => {
        editor?.commands.clearContent(true);
        setLinking(null);
      },
      insertMarkdown: (md, opts) => {
        if (!editor) return;
        const chain = editor.chain().focus();
        if (opts?.block && !editor.isEmpty) {
          const { $from } = editor.state.selection;
          if ($from.parent.content.size > 0) chain.splitBlock();
        }
        chain.insertContent(parseForInsert(editor, md)).run();
      },
      insertText: (text) => editor?.chain().focus().insertContent(text).run(),
      textBeforeCaret: () => {
        if (!editor) return "";
        const { $from } = editor.state.selection;
        // One character per inline node, so lengths match document positions: a line break
        // reads as "\n" (whitespace, so "#" after it starts a picker), anything else as U+FFFC.
        return $from.parent.textBetween(0, $from.parentOffset, undefined, (node) => (node.type.name === "hardBreak" ? "\n" : "\ufffc"));
      },
      replaceBeforeCaret: (count, insert, opts) => {
        if (!editor) return;
        const to = editor.state.selection.from;
        const from = Math.max(to - count, editor.state.selection.$from.start());
        editor
          .chain()
          .focus()
          .deleteRange({ from, to })
          .insertContent(opts?.plain ? insert : parseForInsert(editor, insert))
          .run();
      },
      getMarkdown: () => (editor ? emptyMarkdown(editor) : ""),
    }),
    [editor],
  );

  function applyLink(href: string) {
    if (!editor) return;
    const url = href.trim();
    const chain = editor.chain().focus().extendMarkRange("link");
    if (!url) chain.unsetLink().run();
    else chain.setLink({ href: /^[a-z][\w+.-]*:/i.test(url) || url.startsWith("/") || url.startsWith("#") ? url : `https://${url}` }).run();
    setLinking(null);
  }

  if (!editor) return null;
  const blocks = [
    { label: "Text", active: editor.isActive("paragraph") && !editor.isActive("bulletList") && !editor.isActive("orderedList") && !editor.isActive("blockquote"), run: () => editor.chain().focus().clearNodes().run() },
    { label: "Heading 1", active: editor.isActive("heading", { level: 1 }), run: () => editor.chain().focus().toggleHeading({ level: 1 }).run() },
    { label: "Heading 2", active: editor.isActive("heading", { level: 2 }), run: () => editor.chain().focus().toggleHeading({ level: 2 }).run() },
    { label: "Heading 3", active: editor.isActive("heading", { level: 3 }), run: () => editor.chain().focus().toggleHeading({ level: 3 }).run() },
    { label: "Bulleted list", active: editor.isActive("bulletList"), run: () => editor.chain().focus().toggleBulletList().run() },
    { label: "Numbered list", active: editor.isActive("orderedList"), run: () => editor.chain().focus().toggleOrderedList().run() },
    { label: "Quote", active: editor.isActive("blockquote"), run: () => editor.chain().focus().toggleBlockquote().run() },
  ];
  const current = blocks.slice(1).find((b) => b.active)?.label ?? "Text";
  const press = (fn: () => void) => (e: React.MouseEvent) => {
    e.preventDefault();
    fn();
  };

  return (
    <>
      <BubbleMenu
        editor={editor}
        options={BUBBLE_OPTIONS}
        shouldShow={showBubble}
        className="z-50 flex items-center gap-0.5 rounded-xl border border-line bg-card p-1 text-ink shadow-pop"
      >
        {linking !== null ? (
          <form
            className="flex items-center gap-1"
            onSubmit={(e) => {
              e.preventDefault();
              applyLink(linking);
            }}
          >
            <input
              autoFocus
              value={linking}
              onChange={(e) => setLinking(e.target.value)}
              onKeyDown={(e: ReactKeyboardEvent) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  setLinking(null);
                  editor.commands.focus();
                }
              }}
              placeholder="Paste or type a link"
              aria-label="Link address"
              className="h-8 w-64 bg-transparent px-2 text-[13px] text-ink placeholder:text-faint focus:outline-none"
            />
            <BubbleButton label="Apply link" onMouseDown={press(() => applyLink(linking))}>
              <Check className="size-4" />
            </BubbleButton>
          </form>
        ) : (
          <>
            <div className="relative">
              <button
                type="button"
                aria-haspopup="listbox"
                aria-expanded={blockMenu}
                aria-label={`Block type: ${current}`}
                onMouseDown={press(() => setBlockMenu((o) => !o))}
                className="inline-flex h-8 items-center gap-1 rounded-lg px-2 text-[13px] font-medium hover:bg-ink/5"
              >
                {current}
                <ChevronDown className="size-3.5 text-muted" />
              </button>
              {blockMenu && (
                <div role="listbox" aria-label="Block type" className="absolute top-full left-0 z-10 mt-1.5 w-44 rounded-xl border border-line bg-card p-1 shadow-pop">
                  {blocks.map((b) => (
                    <button
                      key={b.label}
                      type="button"
                      role="option"
                      aria-selected={b.label === current}
                      onMouseDown={press(() => {
                        b.run();
                        setBlockMenu(false);
                      })}
                      className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[13px] hover:bg-ink/5"
                    >
                      {b.label}
                      {b.label === current && <Check className="size-3.5 text-pine" />}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <span className="mx-0.5 h-5 w-px bg-line" />
            <BubbleButton label="Bold (⌘B)" active={editor.isActive("bold")} onMouseDown={press(() => editor.chain().focus().toggleBold().run())}>
              <Bold className="size-4" />
            </BubbleButton>
            <BubbleButton label="Italic (⌘I)" active={editor.isActive("italic")} onMouseDown={press(() => editor.chain().focus().toggleItalic().run())}>
              <Italic className="size-4" />
            </BubbleButton>
            <BubbleButton label="Code (⌘E)" active={editor.isActive("code")} onMouseDown={press(() => editor.chain().focus().toggleCode().run())}>
              <Code className="size-4" />
            </BubbleButton>
            <BubbleButton
              label="Link (⌘K)"
              active={editor.isActive("link")}
              onMouseDown={press(() => setLinking((editor.getAttributes("link").href as string | undefined) ?? ""))}
            >
              <Link2 className="size-4" />
            </BubbleButton>
            <span className="mx-0.5 h-5 w-px bg-line" />
            <BubbleButton label="Code block" active={editor.isActive("codeBlock")} onMouseDown={press(() => editor.chain().focus().toggleCodeBlock().run())}>
              <SquareCode className="size-4" />
            </BubbleButton>
          </>
        )}
      </BubbleMenu>
      <EditorContent editor={editor} />
    </>
  );
});

function BubbleButton({ label, active, onMouseDown, children }: { label: string; active?: boolean; onMouseDown: (e: React.MouseEvent) => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={active}
      onMouseDown={onMouseDown}
      className={cx("inline-flex size-8 items-center justify-center rounded-lg", active ? "bg-ink/8 text-brand" : "hover:bg-ink/5")}
    >
      {children}
    </button>
  );
}

export default RichEditor;
