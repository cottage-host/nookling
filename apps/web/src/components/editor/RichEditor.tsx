import { forwardRef, lazy, Suspense } from "react";
import { cx } from "@/components/styles";
import type { RichEditorHandle, RichEditorProps } from "./RichEditorImpl";

export type { RichEditorHandle, RichEditorProps };

const load = () => import("./RichEditorImpl");
const Impl = lazy(load);

/** Start loading the editor before it's needed (e.g. when the admin app boots). */
export function preloadRichEditor() {
  void load();
}

/**
 * The visual Markdown editor (see RichEditorImpl). The editor code loads on first use so
 * public pages that never show one don't pay for it; until then a placeholder of the same
 * size stands in.
 */
export const RichEditor = forwardRef<RichEditorHandle, RichEditorProps>(function RichEditor(props, ref) {
  return (
    <Suspense
      fallback={
        <div className={cx("prose-ink rich-editor", props.className)} style={{ minHeight: props.minHeight }} aria-busy="true">
          {props.value ? <p className="whitespace-pre-wrap">{props.value}</p> : <p className="text-faint">{props.placeholder}</p>}
        </div>
      }
    >
      <Impl ref={ref} {...props} />
    </Suspense>
  );
});
