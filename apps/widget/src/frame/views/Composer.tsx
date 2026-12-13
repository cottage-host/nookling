import { useEffect, useRef, useState } from "preact/hooks";
import { api } from "../api";
import { fileSize } from "../format";
import type { Attachment } from "../types";
import { Icon } from "../ui";
import { useStore } from "../store";
import { GifPicker, gifMarkdown } from "./GifPicker";
import type { RichTextHandle } from "../RichText";
import { loadRichText, loadedRichText } from "../richtext-loader";

const EMOJI = [
  "😀", "😂", "😊", "😍", "🥰", "😎", "🤔", "😅", "😢", "😮", "😡", "🙏",
  "👍", "👎", "👏", "🙌", "👋", "💪", "🤝", "✌️", "👀", "🎉", "🔥", "✨",
  "❤️", "💯", "✅", "❌", "⚠️", "💡", "🚀", "⭐", "☕", "🐛", "📎", "📷",
];

type Upload = { key: string; file: File; status: "uploading" | "done" | "error"; result?: Attachment; preview?: string };

export function Composer(props: {
  onSend: (body: string, attachments: Attachment[]) => void;
  onTyping?: (typing: boolean) => void;
  prefill?: string;
  autoFocus?: boolean;
  placeholder?: string;
}) {
  const [text, setText] = useState(props.prefill ?? "");
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [gifOpen, setGifOpen] = useState(false);
  const s = useStore();
  const gifKey = s.boot.settings.gifs ? s.boot.settings.klipyAppKey : "";
  const [error, setError] = useState<string | null>(null);
  const rt = useRef<RichTextHandle>(null);
  const [editor, setEditor] = useState(loadedRichText);
  const fileInput = useRef<HTMLInputElement>(null);
  const typingAt = useRef(0);

  useEffect(() => {
    if (!editor) void loadRichText().then(setEditor);
  }, []);
  useEffect(() => {
    if (props.autoFocus && editor) setTimeout(() => rt.current?.focus(), 80);
  }, [editor]);
  useEffect(() => () => uploads.forEach((u) => u.preview && URL.revokeObjectURL(u.preview)), []);

  const busy = uploads.some((u) => u.status === "uploading");
  const ready = uploads.filter((u) => u.status === "done").map((u) => u.result!);
  const canSend = !busy && (text.trim().length > 0 || ready.length > 0);

  function addFiles(files: FileList | File[]) {
    setError(null);
    for (const file of Array.from(files).slice(0, 10)) {
      if (file.size > 20 * 1024 * 1024) {
        setError(`${file.name} is larger than 20 MB.`);
        continue;
      }
      const key = Math.random().toString(36).slice(2);
      const preview = file.type.startsWith("image/") ? URL.createObjectURL(file) : undefined;
      setUploads((u) => [...u, { key, file, status: "uploading", preview }]);
      api
        .upload(file)
        .then((r) =>
          setUploads((u) =>
            u.map((x) => (x.key === key ? { ...x, status: "done", result: { ...r, url: `/api/uploads/${r.id}` } } : x)),
          ),
        )
        .catch((e: Error) => {
          setError(`Couldn't upload ${file.name}: ${e.message}`);
          setUploads((u) => u.map((x) => (x.key === key ? { ...x, status: "error" } : x)));
        });
    }
  }

  function send() {
    if (!canSend) return;
    props.onSend((rt.current?.getMarkdown() ?? text).trim(), ready);
    rt.current?.clear();
    setText("");
    setUploads([]);
    setEmojiOpen(false);
    props.onTyping?.(false);
    typingAt.current = 0;
    rt.current?.focus();
  }

  function onInput(v: string) {
    setText(v);
    const now = Date.now();
    if (v && now - typingAt.current > 2500) {
      typingAt.current = now;
      props.onTyping?.(true);
    }
  }

  function insertEmoji(e: string) {
    rt.current?.insertText(e);
  }

  return (
    <div
      class="composer-wrap"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        if (e.dataTransfer?.files.length) addFiles(e.dataTransfer.files);
      }}
    >
      {error && (
        <p class="composer-error" role="alert">
          {error}
        </p>
      )}
      {gifOpen && gifKey && (
        <GifPicker
          appKey={gifKey}
          customerId={s.contact.id}
          onClose={() => {
            setGifOpen(false);
            rt.current?.focus();
          }}
          onPick={(g) => {
            setGifOpen(false);
            props.onSend(gifMarkdown(g.url), []);
          }}
        />
      )}
      {emojiOpen && (
        <div class="emoji-pop" role="dialog" aria-label="Emoji">
          {EMOJI.map((e) => (
            <button key={e} type="button" class="emoji-btn" onClick={() => insertEmoji(e)} aria-label={e}>
              {e}
            </button>
          ))}
        </div>
      )}
      <div class="composer">
        {uploads.length > 0 && (
          <div class="composer-files">
            {uploads.map((u) => (
              <span key={u.key} class={`file-chip ${u.status}`}>
                {u.preview ? <img src={u.preview} alt="" /> : <Icon.file size={16} />}
                <span class="file-chip-name">{u.file.name}</span>
                <span class="file-chip-size">{u.status === "uploading" ? "Uploading…" : u.status === "error" ? "Failed" : fileSize(u.file.size)}</span>
                <button
                  type="button"
                  class="file-chip-x"
                  aria-label={`Remove ${u.file.name}`}
                  onClick={() => setUploads((list) => list.filter((x) => x.key !== u.key))}
                >
                  <Icon.close size={12} />
                </button>
              </span>
            ))}
          </div>
        )}
        {editor ? (
        <editor.RichText
          handle={rt}
          initial={props.prefill}
          placeholder={props.placeholder ?? "Message…"}
          ariaLabel="Message"
          onChange={(md) => onInput(md)}
          onEnter={send}
          onPasteFiles={addFiles}
          onBlur={() => props.onTyping?.(false)}
          onEscape={() => {
            if (!emojiOpen) return false;
            setEmojiOpen(false);
            return true;
          }}
        />
        ) : (
          <div class="rt rt-loading" aria-hidden="true">
            {props.placeholder ?? "Message…"}
          </div>
        )}
        <div class="composer-actions">
          <button type="button" class="icon-btn sm" aria-label="Attach a file" onClick={() => fileInput.current?.click()}>
            <Icon.clip />
          </button>
          <button type="button" class={`icon-btn sm${emojiOpen ? " on" : ""}`} aria-label="Insert emoji" aria-expanded={emojiOpen} onClick={() => {
            setGifOpen(false);
            setEmojiOpen((o) => !o);
          }}>
            <Icon.smile />
          </button>
          {gifKey && (
            <button
              type="button"
              class={`icon-btn sm${gifOpen ? " on" : ""}`}
              aria-label="Send a GIF"
              aria-expanded={gifOpen}
              onClick={() => {
                setEmojiOpen(false);
                setGifOpen((o) => !o);
              }}
            >
              <Icon.gif />
            </button>
          )}
          <span class="grow" />
          <button type="button" class={`send-btn${canSend ? " ready" : ""}`} aria-label="Send message" disabled={!canSend} onClick={send}>
            <Icon.arrowUp />
          </button>
        </div>
        <input
          ref={fileInput}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            const el = e.target as HTMLInputElement;
            if (el.files?.length) addFiles(el.files);
            el.value = "";
          }}
        />
      </div>
    </div>
  );
}
