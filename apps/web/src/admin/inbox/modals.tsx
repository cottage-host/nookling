import { useEffect, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { RichTextarea, Button, ErrorText, Field, Input, Modal, Select, toast } from "@/components/ui";
import type { ConversationDetail } from "./types";

type Board = { id: string; name: string };

/** Turn a conversation into a feedback post on a board (feedback module endpoint). */
export function CreatePostModal({ open, onClose, d }: { open: boolean; onClose: () => void; d: ConversationDetail }) {
  const boards = useQuery({
    queryKey: ["feedback", "boards", "admin-picker"],
    queryFn: async () => {
      const r = await api.get<Board[] | { boards: Board[] }>("/feedback/boards");
      return Array.isArray(r) ? r : (r.boards ?? []);
    },
    enabled: open,
    retry: false,
  });
  const [boardId, setBoardId] = useState("");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");

  useEffect(() => {
    if (!open) return;
    const fromContact = d.messages.filter((m) => m.author.type === "contact" && !m.isNote && m.body.trim());
    const first = fromContact[0]?.body ?? "";
    setTitle((d.conversation.subject || first.split("\n")[0] || "").slice(0, 120));
    setBody(
      fromContact
        .slice(0, 3)
        .map((m) => m.body.trim())
        .join("\n\n") + `\n\n— From conversation #${d.conversation.number}${d.contact ? ` with ${d.contact.displayName}` : ""}`,
    );
  }, [open, d]);
  useEffect(() => {
    if (!boardId && boards.data?.[0]) setBoardId(boards.data[0].id);
  }, [boards.data, boardId]);

  const create = useMutation({
    mutationFn: () =>
      api.post<{ post?: { id: string; slug?: string } }>("/feedback/posts", {
        boardId,
        title: title.trim(),
        body,
        authorContactId: d.contact?.id,
        sourceConversationId: d.conversation.id,
      }),
    onSuccess: async () => {
      // Leave a breadcrumb for teammates.
      await api
        .post(`/inbox/conversations/${d.conversation.id}/messages`, { body: `Created feedback post “${title.trim()}”`, isNote: true })
        .catch(() => {});
      toast.ok("Feedback post created");
      onClose();
    },
  });

  const unavailable = boards.isError;
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Create feedback post"
      width={560}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!boardId || !title.trim() || unavailable} loading={create.isPending} onClick={() => create.mutate()}>
            Create post
          </Button>
        </>
      }
    >
      {unavailable ? (
        <p className="text-sm text-muted">Feedback boards aren't available right now. Check that the feedback module is enabled, then try again.</p>
      ) : (
        <div className="space-y-4">
          <p className="text-[13px] text-muted">
            The post is created on behalf of {d.contact?.displayName ?? "the customer"} and linked back to this conversation.
          </p>
          <Field label="Board">
            <Select value={boardId} onChange={(e) => setBoardId(e.target.value)} disabled={boards.isLoading}>
              {boards.isLoading && <option>Loading boards…</option>}
              {boards.data?.map((b) => (
                <option key={b.id} value={b.id}>{b.name}</option>
              ))}
            </Select>
          </Field>
          <Field label="Title">
            <Input value={title} onChange={(e) => setTitle(e.target.value)} />
          </Field>
          <Field label="Details">
            <RichTextarea value={body} onChange={setBody} minHeight={150} ariaLabel="Details" />
          </Field>
          <ErrorText error={create.error} />
        </div>
      )}
    </Modal>
  );
}
