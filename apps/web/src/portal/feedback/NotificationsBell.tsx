import { Link } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, CheckCheck, GitMerge, MessageSquare, Megaphone, CircleDot } from "lucide-react";
import { api } from "@/lib/api";
import { ago, dateTime } from "@/lib/format";
import { Menu, Spinner, cx, toast } from "@/components/ui";

/* Mirrors apps/server/src/routes/notifications.ts */
export type PortalNotification = {
  id: string;
  kind: string;
  title: string;
  body: string;
  url: string | null;
  read: boolean;
  createdAt: string;
};

const key = ["notifications"] as const;

function useUnreadCount() {
  return useQuery({
    queryKey: [...key, "count"],
    queryFn: () => api.get<{ count: number }>("/notifications/unread-count"),
    // No contact websocket on the portal yet: poll, and refresh when the tab regains focus.
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  });
}

const kindIcon: Record<string, typeof Bell> = {
  post_status: CircleDot,
  post_comment: MessageSquare,
  post_merged: GitMerge,
  changelog: Megaphone,
};

/** Bell with unread count and a dropdown of recent notifications (signed-in contacts). */
export function NotificationsBell({ className }: { className?: string }) {
  const count = useUnreadCount();
  const n = count.data?.count ?? 0;
  return (
    <Menu
      align="right"
      panelClassName="w-[min(22rem,calc(100vw-2.5rem))] p-0!"
      trigger={(t) => (
        <button
          type="button"
          onClick={t}
          aria-label={n ? `Notifications, ${n} unread` : "Notifications"}
          className={cx("relative inline-flex size-8 items-center justify-center rounded-full transition-colors", className ?? "text-muted hover:bg-ink/5 hover:text-ink")}
        >
          <Bell className="size-4.5" aria-hidden />
          {n > 0 && (
            <span className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-on-brand px-1 text-[10px] leading-none font-semibold text-brand-band tabular-nums">
              {n > 99 ? "99+" : n}
            </span>
          )}
        </button>
      )}
    >
      {(close) => <NotificationList close={close} unread={n} />}
    </Menu>
  );
}

function NotificationList({ close, unread }: { close: () => void; unread: number }) {
  const qc = useQueryClient();
  // Mounted only while the dropdown is open, so this fetches on every open.
  const list = useQuery({
    queryKey: [...key, "list"],
    queryFn: () => api.get<{ notifications: PortalNotification[]; unreadCount: number }>("/notifications?limit=20"),
    staleTime: 0,
  });
  const refresh = () => qc.invalidateQueries({ queryKey: key });
  const markOne = useMutation({
    mutationFn: (id: string) => api.post(`/notifications/${id}/read`),
    onSuccess: refresh,
  });
  const markAll = useMutation({
    mutationFn: () => api.post("/notifications/read-all"),
    onSuccess: refresh,
    onError: (e) => toast.error((e as Error).message),
  });
  const items = list.data?.notifications ?? [];

  return (
    <div>
      <div className="flex items-center justify-between border-b border-line px-3.5 py-2.5">
        <h2 className="text-sm font-semibold">Notifications</h2>
        <button
          type="button"
          onClick={() => markAll.mutate()}
          disabled={!unread || markAll.isPending}
          className="inline-flex items-center gap-1 text-xs font-medium text-muted hover:text-ink disabled:opacity-40 disabled:hover:text-muted"
        >
          <CheckCheck className="size-3.5" aria-hidden /> Mark all as read
        </button>
      </div>
      {list.isLoading ? (
        <div className="py-8 text-center"><Spinner /></div>
      ) : items.length ? (
        <ul className="max-h-[min(26rem,70vh)] divide-y divide-line overflow-y-auto">
          {items.map((item) => {
            const Icon = kindIcon[item.kind] ?? Bell;
            const content = (
              <>
                <Icon className={cx("mt-0.5 size-4 shrink-0", item.read ? "text-faint" : "text-brand")} aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className={cx("block text-sm leading-snug", item.read ? "text-ink-2" : "font-medium text-ink")}>{item.title}</span>
                  {item.body && <span className="mt-0.5 line-clamp-2 block text-[13px] text-muted">{item.body}</span>}
                  <time className="mt-1 block text-xs text-faint" dateTime={item.createdAt} title={dateTime(item.createdAt)}>{ago(item.createdAt)}</time>
                </span>
                {!item.read && <span className="mt-1.5 size-2 shrink-0 rounded-full bg-brand" aria-label="Unread" />}
              </>
            );
            const onOpen = () => {
              if (!item.read) markOne.mutate(item.id);
              close();
            };
            const cls = "flex gap-3 px-3.5 py-3 text-left hover:bg-ink/4";
            return (
              <li key={item.id}>
                {item.url && item.url.startsWith("/") ? (
                  <Link to={item.url} onClick={onOpen} className={cls}>{content}</Link>
                ) : item.url ? (
                  <a href={item.url} onClick={onOpen} className={cls}>{content}</a>
                ) : (
                  <button type="button" onClick={onOpen} className={cx(cls, "w-full")}>{content}</button>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="px-4 py-8 text-center text-sm text-muted">
          Nothing new. You'll hear here when a post you follow changes status or the team replies.
        </p>
      )}
    </div>
  );
}
