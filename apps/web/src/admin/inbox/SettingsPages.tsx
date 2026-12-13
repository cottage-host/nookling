import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { MessageSquareText, MoreHorizontal, Pencil, Plus, Tag, Trash2 } from "lucide-react";
import { api } from "@/lib/api";
import { List, Panel, PanelBody, PanelHeader, ResultsBar, Table, Td, Th, Tr } from "@/components/kit";
import { Button, ColorPicker, EmptyState, ErrorText, Field, IconButton, Input, MarkdownEditor, Menu, MenuItem, Modal, PageLoader, cx, toast } from "@/components/ui";
import { inboxKeys, useSavedReplies, useTags } from "./hooks";
import type { SavedReply, TagWithCount } from "./types";

const SWATCHES = ["#64748b", "#1f5e4a", "#2f6fb3", "#7a3e9d", "#b8860b", "#c2410c", "#b42318", "#0f766e"];

/* ───────────── Tags ───────────── */

export function TagsSettings() {
  const tags = useTags();
  const [editing, setEditing] = useState<TagWithCount | "new" | null>(null);
  const [deleting, setDeleting] = useState<TagWithCount | null>(null);
  const qc = useQueryClient();
  const del = useMutation({
    mutationFn: (id: string) => api.delete(`/inbox/tags/${id}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: inboxKeys.all });
      setDeleting(null);
      toast.ok("Tag deleted");
    },
    onError: (e) => toast.error((e as Error).message),
  });

  const newTag = () => setEditing("new");
  return (
    <Panel className="flex-1">
      <PanelHeader
        title="Tags"
        subtitle="Label conversations so your team can filter the inbox and spot trends. Tags show up as filters in the inbox sidebar."
        actions={<Button variant="primary" onClick={newTag}><Plus /> New tag</Button>}
      />
      <PanelBody>
        {!tags.data ? (
          <PageLoader />
        ) : tags.data.length === 0 ? (
          <EmptyState icon={<Tag className="size-8" />} title="No tags yet" body="Create tags like “Billing” or “Bug report” to sort conversations." action={<Button variant="primary" onClick={newTag}><Plus /> New tag</Button>} />
        ) : (
          <>
            <div className="pt-3"><ResultsBar count={tags.data.length} noun={["tag", "tags"]} /></div>
            <Table>
              <thead>
                <tr>
                  <Th>Tag</Th>
                  <Th className="w-48" align="right">Conversations</Th>
                  <Th className="w-12"><span className="sr-only">Actions</span></Th>
                </tr>
              </thead>
              <tbody>
                {tags.data.map((t) => (
                  <Tr key={t.id} onClick={() => setEditing(t)}>
                    <Td>
                      <span className="inline-flex items-center gap-2.5 font-medium">
                        <span className="size-3 shrink-0 rounded-full" style={{ background: t.color }} />
                        {t.name}
                      </span>
                    </Td>
                    <Td align="right" muted>{t.count.toLocaleString()}</Td>
                    <Td align="right">
                      <span onClick={(e) => e.stopPropagation()}>
                        <RowMenu name={t.name} onEdit={() => setEditing(t)} onDelete={() => setDeleting(t)} />
                      </span>
                    </Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          </>
        )}
      </PanelBody>
      {editing && <TagModal tag={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
      <Modal
        open={!!deleting}
        onClose={() => setDeleting(null)}
        title="Delete tag"
        width={420}
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeleting(null)}>Cancel</Button>
            <Button variant="danger" loading={del.isPending} onClick={() => deleting && del.mutate(deleting.id)}>Delete tag</Button>
          </>
        }
      >
        <p className="text-sm text-ink-2">
          “{deleting?.name}” will be removed from {deleting?.count ?? 0} conversation{deleting?.count === 1 ? "" : "s"}. The conversations themselves stay.
        </p>
      </Modal>
    </Panel>
  );
}

/** "⋯" menu with Edit and Delete for a settings row. */
function RowMenu({ name, onEdit, onDelete }: { name: string; onEdit: () => void; onDelete: () => void }) {
  return (
    <Menu
      align="right"
      trigger={(t) => (
        <IconButton label={`Options for ${name}`} onClick={t}>
          <MoreHorizontal />
        </IconButton>
      )}
    >
      {(close) => (
        <>
          <MenuItem onClick={() => { close(); onEdit(); }}><Pencil /> Edit</MenuItem>
          <MenuItem danger onClick={() => { close(); onDelete(); }}><Trash2 /> Delete</MenuItem>
        </>
      )}
    </Menu>
  );
}

function TagModal({ tag, onClose }: { tag: TagWithCount | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState(tag?.name ?? "");
  const [color, setColor] = useState(tag?.color ?? SWATCHES[0]);
  const save = useMutation({
    mutationFn: () => (tag ? api.patch(`/inbox/tags/${tag.id}`, { name, color }) : api.post("/inbox/tags", { name, color })),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: inboxKeys.all });
      toast.ok(tag ? "Tag saved" : "Tag created");
      onClose();
    },
  });
  return (
    <Modal
      open
      onClose={onClose}
      title={tag ? "Edit tag" : "New tag"}
      width={420}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!name.trim()} loading={save.isPending} onClick={() => save.mutate()}>{tag ? "Save tag" : "Create tag"}</Button>
        </>
      }
    >
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (name.trim()) save.mutate(); }}>
        <Field label="Name">
          <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Billing" maxLength={60} />
        </Field>
        <Field label="Color">
          <div className="flex flex-wrap items-center gap-2">
            {SWATCHES.map((c) => (
              <button
                key={c}
                type="button"
                aria-label={`Color ${c}`}
                aria-pressed={color === c}
                onClick={() => setColor(c)}
                className={cx("size-7 rounded-full ring-offset-2", color === c && "ring-2 ring-ink/40")}
                style={{ background: c }}
              />
            ))}
            <ColorPicker variant="swatch" label="Tag color" value={color} onChange={setColor} presets={[]} />
          </div>
        </Field>
        <div>
          <span className="text-[13px] text-muted">Preview </span>
          <span className="rounded px-1.5 py-0.5 text-xs font-medium" style={{ background: `${color}1f`, color }}>{name || "Tag"}</span>
        </div>
        <ErrorText error={save.error} />
      </form>
    </Modal>
  );
}

/* ───────────── Saved replies ───────────── */

export function SavedRepliesSettings() {
  const replies = useSavedReplies();
  const qc = useQueryClient();
  const [editing, setEditing] = useState<SavedReply | "new" | null>(null);
  const del = useMutation({
    mutationFn: (id: string) => api.delete(`/inbox/saved-replies/${id}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: inboxKeys.savedReplies });
      toast.ok("Saved reply deleted");
    },
    onError: (e) => toast.error((e as Error).message),
  });

  const newReply = () => setEditing("new");
  return (
    <Panel className="flex-1">
      <PanelHeader
        title="Saved replies"
        subtitle="Answers your team sends often. Insert one from the composer with the # button, or by typing # followed by its title."
        actions={<Button variant="primary" onClick={newReply}><Plus /> New saved reply</Button>}
      />
      <PanelBody>
        {!replies.data ? (
          <PageLoader />
        ) : replies.data.length === 0 ? (
          <EmptyState icon={<MessageSquareText className="size-8" />} title="No saved replies yet" body="Save the answers you write over and over, then insert them in a keystroke." action={<Button variant="primary" onClick={newReply}><Plus /> New saved reply</Button>} />
        ) : (
          <>
            <div className="pt-3"><ResultsBar count={replies.data.length} noun={["saved reply", "saved replies"]} /></div>
            <List className="pb-6">
              {replies.data.map((r) => (
                <li key={r.id} className="flex items-start gap-3 px-2 py-3 hover:bg-ink/[0.025]">
                  <button type="button" onClick={() => setEditing(r)} className="min-w-0 flex-1 text-left">
                    <p className="text-sm font-medium">{r.title}</p>
                    <p className="mt-0.5 line-clamp-2 text-[13px] text-muted">{r.body}</p>
                  </button>
                  <RowMenu
                    name={r.title}
                    onEdit={() => setEditing(r)}
                    onDelete={() => {
                      if (confirm(`Delete the saved reply “${r.title}”?`)) del.mutate(r.id);
                    }}
                  />
                </li>
              ))}
            </List>
          </>
        )}
      </PanelBody>
      {editing && <SavedReplyModal reply={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
    </Panel>
  );
}

function SavedReplyModal({ reply, onClose }: { reply: SavedReply | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [title, setTitle] = useState(reply?.title ?? "");
  const [body, setBody] = useState(reply?.body ?? "");
  const save = useMutation({
    mutationFn: () => (reply ? api.patch(`/inbox/saved-replies/${reply.id}`, { title, body }) : api.post("/inbox/saved-replies", { title, body })),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: inboxKeys.savedReplies });
      toast.ok(reply ? "Saved reply updated" : "Saved reply created");
      onClose();
    },
  });
  return (
    <Modal
      open
      onClose={onClose}
      title={reply ? "Edit saved reply" : "New saved reply"}
      width={640}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!title.trim() || !body.trim()} loading={save.isPending} onClick={() => save.mutate()}>
            {reply ? "Save changes" : "Create saved reply"}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Title" hint="Short and searchable, e.g. “Refund policy”.">
          <Input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} />
        </Field>
        <div>
          <span className="mb-1.5 block text-[13px] font-medium text-ink-2">Reply</span>
          <MarkdownEditor value={body} onChange={setBody} minHeight={180} placeholder="Write the reply in Markdown…" />
        </div>
        <ErrorText error={save.error} />
      </div>
    </Modal>
  );
}
