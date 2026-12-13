import { useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import {
  BookOpen,
  CheckCircle2,
  Clock,
  Flag,
  Hash,
  MessageSquareText,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  SquareMousePointer,
  StickyNote,
  Tag as TagIcon,
  Ticket,
  UserMinus,
  UserPlus,
} from "lucide-react";
import { api, qs } from "@/lib/api";
import { useMe } from "@/lib/session";
import { Avatar, toast } from "@/components/ui";
import { Palette, PaletteHints, useDebounced, type Command, type PalettePage } from "../command/Palette";
import { inboxKeys, snoozePresets, useInvalidateInbox, useSavedReplies, useTags, useTeam, useTeams } from "./hooks";
import { ConvertToTicketModal } from "./tickets";
import type { ConversationDetail } from "./types";

type Article = { slug: string; title: string; description?: string | null };

/**
 * The composer's ⌘K palette (Intercom's "Use ⌘K for shortcuts"): insert content
 * into the reply, or act on the conversation without leaving the keyboard.
 */
export function ComposerPalette({
  d,
  open,
  onClose,
  mode,
  internalOnly,
  hasQuickReplies,
  insert,
  setMode,
  toggleQuickReplies,
}: {
  d: ConversationDetail;
  open: boolean;
  onClose: () => void;
  mode: "reply" | "note";
  internalOnly: boolean;
  hasQuickReplies: boolean;
  insert: (text: string, opts?: { block?: boolean }) => void;
  setMode: (m: "reply" | "note") => void;
  toggleQuickReplies: () => void;
}) {
  const c = d.conversation;
  const me = useMe();
  const team = useTeam();
  const teams = useTeams();
  const tags = useTags();
  const saved = useSavedReplies();
  const qc = useQueryClient();
  const invalidate = useInvalidateInbox();
  const [convertOpen, setConvertOpen] = useState(false);
  // The draft changes on every keystroke; read the latest insert() when a command runs.
  const insertRef = useRef(insert);
  insertRef.current = insert;

  async function patch(body: Record<string, unknown>, done: string) {
    try {
      await api.patch(`/inbox/conversations/${c.id}`, body);
      toast.ok(done);
      invalidate(c.id);
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  const root = useMemo<PalettePage>(() => {
    const userId = me.data?.user?.id;
    const savedPage: PalettePage = {
      id: "saved",
      title: "Saved replies",
      placeholder: "Search saved replies…",
      useItems: () => ({
        items: (saved.data ?? []).map((r) => ({
          id: r.id,
          label: r.title,
          keywords: r.body,
          detail: r.body.replace(/\s+/g, " ").slice(0, 100),
          icon: <Hash className="size-4" />,
          run: () => insertRef.current(r.body, { block: true }),
        })),
        loading: saved.isLoading,
        empty: saved.data?.length ? "No saved replies match" : "No saved replies yet. Add them in Settings → Saved replies.",
      }),
    };
    const articlePage: PalettePage = {
      id: "articles",
      title: "Help articles",
      placeholder: "Search your help center…",
      filter: false,
      useItems: function useArticles(query) {
        const q = useDebounced(query.trim(), 180);
        const r = useQuery({
          queryKey: ["help", "search", q],
          queryFn: async () => {
            const res = await api.get<Article[] | { articles?: Article[]; results?: Article[] }>(`/help/search${qs({ q })}`);
            return Array.isArray(res) ? res : (res.articles ?? res.results ?? []);
          },
          enabled: q.length > 0,
          retry: false,
          staleTime: 30_000,
        });
        return {
          items: q
            ? (r.data ?? []).slice(0, 10).map((a) => ({
                id: a.slug,
                label: a.title,
                detail: a.description ?? undefined,
                icon: <BookOpen className="size-4" />,
                run: () => insertRef.current(`[${a.title}](${location.origin}/help/a/${a.slug})`),
              }))
            : [],
          loading: r.isFetching,
          empty: r.isError ? "Help center search isn't available right now." : q ? "No articles match" : "Type to search your help center",
        };
      },
    };
    const assignPage: PalettePage = {
      id: "assign",
      title: "Assign to",
      placeholder: "Find a teammate or team…",
      useItems: () => {
        const items: Command[] = [];
        if (userId && c.assigneeId !== userId) items.push({ id: "me", label: "Assign to me", group: "Teammates", icon: <UserPlus className="size-4" />, keywords: "myself", run: () => patch({ assigneeId: userId }, "Assigned to you") });
        for (const u of team.data ?? [])
          items.push({
            id: u.id,
            group: "Teammates",
            label: u.id === userId ? `${u.name} (you)` : u.name,
            icon: <Avatar name={u.name} src={u.avatarUrl} size={20} />,
            hint: u.id === c.assigneeId ? "Assigned" : u.away ? "Away" : undefined,
            active: u.id === c.assigneeId,
            run: () => patch({ assigneeId: u.id }, `Assigned to ${u.id === userId ? "you" : u.name}`),
          });
        if (c.assigneeId) items.push({ id: "unassign", group: "Teammates", label: "Unassign", icon: <UserMinus className="size-4" />, run: () => patch({ assigneeId: null }, "Unassigned") });
        for (const t of teams.data ?? [])
          items.push({
            id: `team-${t.id}`,
            group: "Teams",
            label: t.name,
            icon: <span aria-hidden>{t.icon}</span>,
            hint: t.id === c.teamAssigneeId ? "Assigned" : `${t.members.length} member${t.members.length === 1 ? "" : "s"}`,
            active: t.id === c.teamAssigneeId,
            run: () => patch({ teamAssigneeId: t.id }, `Assigned to ${t.name}`),
          });
        if (c.teamAssigneeId) items.push({ id: "team-none", group: "Teams", label: "Remove from team", icon: <UserMinus className="size-4" />, run: () => patch({ teamAssigneeId: null }, "Removed from team") });
        return { items, loading: team.isLoading };
      },
    };
    const snoozePage: PalettePage = {
      id: "snooze",
      title: "Snooze",
      placeholder: "Snooze until…",
      useItems: () => ({
        items: snoozePresets().map((s) => ({
          id: s.label,
          label: s.label,
          hint: format(s.until, "EEE d MMM, H:mm"),
          icon: <Clock className="size-4" />,
          run: () => patch({ status: "snoozed", snoozedUntil: s.until.toISOString() }, `Snoozed until ${format(s.until, "EEE d MMM, H:mm")}`),
        })),
      }),
    };
    const tagPage: PalettePage = {
      id: "tags",
      title: "Tags",
      placeholder: "Find a tag…",
      useItems: () => {
        const current = d.tags.map((t) => t.id);
        return {
          items: (tags.data ?? []).map((t) => {
            const on = current.includes(t.id);
            return {
              id: t.id,
              label: on ? `Remove “${t.name}”` : t.name,
              keywords: t.name,
              icon: <span className="size-2.5 rounded-full" style={{ background: t.color }} />,
              hint: on ? "Tagged" : undefined,
              run: async () => {
                try {
                  const r = await api.put<{ tags: ConversationDetail["tags"] }>(`/inbox/conversations/${c.id}/tags`, { tagIds: on ? current.filter((x) => x !== t.id) : [...current, t.id] });
                  qc.setQueryData<ConversationDetail>(inboxKeys.conversation(c.id), (old) => (old ? { ...old, tags: r.tags } : old));
                  invalidate();
                  toast.ok(on ? `Removed “${t.name}”` : `Tagged “${t.name}”`);
                } catch (e) {
                  toast.error((e as Error).message);
                }
              },
            };
          }),
          empty: tags.data?.length ? "No tags match" : "No tags yet. Create them in Settings → Tags.",
        };
      },
    };

    const compose = "Compose";
    const act = "Conversation";
    const items: Command[] = [
      { id: "saved", group: compose, label: "Insert saved reply…", icon: <Hash className="size-4" />, keywords: "macro template canned #", hint: "#", page: savedPage },
      { id: "article", group: compose, label: "Insert help article link…", icon: <BookOpen className="size-4" />, keywords: "help center docs link", page: articlePage },
    ];
    if (!internalOnly && mode === "reply")
      items.push({ id: "quick", group: compose, label: hasQuickReplies ? "Remove reply buttons" : "Use reply buttons", icon: <SquareMousePointer className="size-4" />, keywords: "quick replies buttons options", run: toggleQuickReplies });
    if (!internalOnly)
      items.push(
        mode === "reply"
          ? { id: "note", group: compose, label: "Switch to note", icon: <StickyNote className="size-4" />, keywords: "internal private", hint: "N", run: () => setMode("note") }
          : { id: "reply", group: compose, label: "Switch to reply", icon: <MessageSquareText className="size-4" />, keywords: "public answer", hint: "R", run: () => setMode("reply") },
      );
    items.push({ id: "assign", group: act, label: "Assign to…", icon: <UserPlus className="size-4" />, keywords: "teammate team owner", page: assignPage });
    if (c.status !== "closed") items.push({ id: "snooze", group: act, label: "Snooze…", icon: <Clock className="size-4" />, keywords: "later remind", page: snoozePage });
    items.push(
      c.status === "closed"
        ? { id: "reopen", group: act, label: "Reopen conversation", icon: <RotateCcw className="size-4" />, run: () => patch({ status: "open" }, "Reopened") }
        : { id: "close", group: act, label: "Close conversation", icon: <CheckCircle2 className="size-4" />, keywords: "resolve done finish", run: () => patch({ status: "closed" }, "Conversation closed") },
    );
    items.push({
      id: "priority",
      group: act,
      label: c.priority ? "Remove priority" : "Mark as priority",
      icon: <Flag className="size-4" />,
      keywords: "urgent important flag",
      run: () => patch({ priority: !c.priority }, c.priority ? "Priority removed" : "Marked as priority"),
    });
    if (!c.ticket) items.push({ id: "convert", group: act, label: "Convert to ticket…", icon: <Ticket className="size-4" />, keywords: "ticket", run: () => setConvertOpen(true) });
    items.push({ id: "tag", group: act, label: "Add tag…", icon: <TagIcon className="size-4" />, keywords: "label", page: tagPage });
    items.push(
      c.spam
        ? { id: "not-spam", group: act, label: "Not spam", icon: <ShieldCheck className="size-4" />, keywords: "spam junk restore", run: () => patch({ spam: false }, "Moved back to the inbox") }
        : { id: "spam", group: act, label: "Mark as spam", icon: <ShieldAlert className="size-4" />, keywords: "junk block", run: () => patch({ spam: true }, "Marked as spam") },
    );
    return { id: "composer", placeholder: "Type a command or search…", useItems: () => ({ items }) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [c, d.tags, mode, internalOnly, hasQuickReplies, me.data, team.data, teams.data, tags.data, saved.data, saved.isLoading, team.isLoading]);

  return (
    <>
      <Palette anchored open={open} onClose={onClose} root={root} label="Composer commands" footer={<PaletteHints />} />
      <ConvertToTicketModal open={convertOpen} onClose={() => setConvertOpen(false)} d={d} />
    </>
  );
}
