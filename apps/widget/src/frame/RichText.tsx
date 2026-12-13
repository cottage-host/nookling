import { useEffect, useImperativeHandle, useRef, useState } from "preact/hooks";
import type { Ref } from "preact";
import { Editor, Extension } from "@tiptap/core";
import Document from "@tiptap/extension-document";
import Paragraph from "@tiptap/extension-paragraph";
import Text from "@tiptap/extension-text";
import Bold from "@tiptap/extension-bold";
import Italic from "@tiptap/extension-italic";
import Code from "@tiptap/extension-code";
import Link from "@tiptap/extension-link";
import HardBreak from "@tiptap/extension-hard-break";
import { BulletList, ListItem, ListKeymap, OrderedList } from "@tiptap/extension-list";
import { Placeholder, UndoRedo } from "@tiptap/extensions";
import { Markdown } from "@tiptap/markdown";
import { BubbleMenu } from "@tiptap/extension-bubble-menu";
import { Icon } from "./ui";

/**
 * The messenger's message editor: WYSIWYG, stored as Markdown.
 * As in Intercom's Messenger, formatting buttons only show when text is selected
 * (bold, italic, lists, link); ⌘B / ⌘I and Markdown shortcuts ("- ", "1. ") work as you type.
 * Enter sends; Shift+Enter starts a new line (or a new list item).
 */
export type RichTextHandle = {
  focus: () => void;
  clear: () => void;
  insertText: (text: string) => void;
  getMarkdown: () => string;
};

export function RichText(props: {
  handle: Ref<RichTextHandle>;
  initial?: string;
  placeholder: string;
  ariaLabel: string;
  onChange: (markdown: string, empty: boolean) => void;
  onEnter: () => void;
  onPasteFiles: (files: File[]) => void;
  onBlur?: () => void;
  onEscape?: () => boolean;
}) {
  const host = useRef<HTMLDivElement>(null);
  const bubble = useRef<HTMLDivElement>(null);
  const editorRef = useRef<Editor | null>(null);
  const cb = useRef(props);
  cb.current = props;
  const [, rerender] = useState(0);
  const [linking, setLinking] = useState<string | null>(null);

  useEffect(() => {
    const Keys = Extension.create({
      name: "messengerKeys",
      priority: 1000,
      addKeyboardShortcuts() {
        return {
          Enter: () => {
            cb.current.onEnter();
            return true;
          },
          "Shift-Enter": ({ editor }) =>
            editor.isActive("listItem")
              ? editor.commands.splitListItem("listItem") || editor.commands.liftListItem("listItem")
              : editor.commands.splitBlock(),
          "Mod-k": ({ editor }) => {
            if (editor.state.selection.empty) return false;
            setLinking((editor.getAttributes("link").href as string | undefined) ?? "");
            return true;
          },
          Escape: () => cb.current.onEscape?.() ?? false,
        };
      },
    });
    const editor = new Editor({
      element: host.current!,
      extensions: [
        // Only what the messenger offers (Intercom's Messenger has the same set).
        Document,
        Paragraph,
        Text,
        Bold,
        Italic,
        Code,
        HardBreak,
        BulletList,
        OrderedList,
        ListItem,
        ListKeymap,
        UndoRedo,
        Link.configure({ openOnClick: false, autolink: true, linkOnPaste: true, defaultProtocol: "https" }),
        Placeholder.configure({ placeholder: () => cb.current.placeholder }),
        Markdown.configure({ markedOptions: { gfm: true, breaks: true } }),
        BubbleMenu.configure({
          element: bubble.current!,
          appendTo: () => host.current!.parentElement!,
          options: { placement: "top-start", offset: 8 },
          shouldShow: ({ editor, state }) => editor.isEditable && !state.selection.empty,
        }),
        Keys,
      ],
      content: props.initial ?? "",
      contentType: "markdown",
      editorProps: {
        attributes: { "aria-label": props.ariaLabel, "aria-multiline": "true", role: "textbox", class: "rt" },
        handlePaste: (_view, event) => {
          const files = Array.from(event.clipboardData?.files ?? []);
          if (!files.length) return false;
          cb.current.onPasteFiles(files);
          return true;
        },
      },
      onUpdate: ({ editor }) => cb.current.onChange(editor.isEmpty ? "" : editor.getMarkdown(), editor.isEmpty),
      onTransaction: () => rerender((n) => n + 1),
      onBlur: () => cb.current.onBlur?.(),
    });
    editorRef.current = editor;
    return () => editor.destroy();
  }, []);

  useImperativeHandle(props.handle, () => ({
    focus: () => editorRef.current?.commands.focus("end", { scrollIntoView: false }),
    clear: () => {
      editorRef.current?.commands.clearContent(true);
      setLinking(null);
    },
    insertText: (text) => editorRef.current?.chain().focus().insertContent(text).run(),
    getMarkdown: () => (editorRef.current && !editorRef.current.isEmpty ? editorRef.current.getMarkdown() : ""),
  }));

  const ed = editorRef.current;
  const on = (name: string) => (ed?.isActive(name) ? " on" : "");
  const run = (fn: (e: Editor) => void) => (ev: MouseEvent) => {
    ev.preventDefault();
    if (ed) fn(ed);
  };
  function applyLink(href: string) {
    if (!ed) return;
    const url = href.trim();
    const chain = ed.chain().focus().extendMarkRange("link");
    if (!url) chain.unsetLink().run();
    else chain.setLink({ href: /^[a-z][\w+.-]*:/i.test(url) || url.startsWith("/") ? url : `https://${url}` }).run();
    setLinking(null);
  }

  return (
    <div class="rt-wrap">
      <div ref={host} class="rt-host" />
      <div ref={bubble} class="rt-bubble" role="toolbar" aria-label="Formatting">
        {linking !== null ? (
          <form
            class="rt-link"
            onSubmit={(e) => {
              e.preventDefault();
              applyLink(linking);
            }}
          >
            <input
              autoFocus
              type="url"
              inputMode="url"
              placeholder="Paste a link"
              aria-label="Link address"
              value={linking}
              onInput={(e) => setLinking((e.target as HTMLInputElement).value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  setLinking(null);
                  ed?.commands.focus();
                }
              }}
            />
            <button type="submit" class="rt-btn" aria-label="Apply link">
              <Icon.check size={16} />
            </button>
          </form>
        ) : (
          <>
            <button type="button" class={`rt-btn${on("bold")}`} aria-label="Bold" title="Bold (⌘B)" onMouseDown={run((e) => e.chain().focus().toggleBold().run())}>
              <Icon.bold />
            </button>
            <button type="button" class={`rt-btn${on("italic")}`} aria-label="Italic" title="Italic (⌘I)" onMouseDown={run((e) => e.chain().focus().toggleItalic().run())}>
              <Icon.italic />
            </button>
            <button type="button" class={`rt-btn${on("bulletList")}`} aria-label="Bulleted list" title="Bulleted list" onMouseDown={run((e) => e.chain().focus().toggleBulletList().run())}>
              <Icon.listBullet />
            </button>
            <button type="button" class={`rt-btn${on("orderedList")}`} aria-label="Numbered list" title="Numbered list" onMouseDown={run((e) => e.chain().focus().toggleOrderedList().run())}>
              <Icon.listNumber />
            </button>
            <button
              type="button"
              class={`rt-btn${on("link")}`}
              aria-label="Link"
              title="Link (⌘K)"
              onMouseDown={run((e) => setLinking((e.getAttributes("link").href as string | undefined) ?? ""))}
            >
              <Icon.link />
            </button>
          </>
        )}
      </div>
    </div>
  );
}
