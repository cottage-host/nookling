import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Activity } from "lucide-react";
import { api } from "@/lib/api";
import { ago, dateTime } from "@/lib/format";
import { Badge, Button, cx } from "@/components/ui";
import { Card, DetailSection, List } from "@/components/kit";

export type ContactEvent = { id: string; name: string; metadata: Record<string, unknown>; url: string | null; source: "messenger" | "api"; createdAt: string };
type EventsResponse = { summary: { name: string; count: number; firstAt: string; lastAt: string }[] | null; events: ContactEvent[]; hasMore: boolean };

export const useContactEvents = (contactId: string) => useQuery({ queryKey: ["contacts", "events", contactId], queryFn: () => api.get<EventsResponse>(`/contacts/${contactId}/events`) });

/** `key: value` chips for an event's data. */
export function EventData({ metadata, className }: { metadata: Record<string, unknown>; className?: string }) {
  const entries = Object.entries(metadata ?? {});
  if (!entries.length) return null;
  return (
    <div className={cx("flex flex-wrap gap-1", className)}>
      {entries.map(([k, v]) => (
        <span key={k} className="max-w-full truncate rounded-md bg-ink/[0.05] px-1.5 py-0.5 font-mono text-[11px] text-ink-2">
          {k}: {v == null ? "null" : String(v)}
        </span>
      ))}
    </div>
  );
}

/** The contact page's events: totals per event, and the latest ones with their data. */
export function ContactEvents({ contactId, name }: { contactId: string; name: string }) {
  const q = useContactEvents(contactId);
  const [showAll, setShowAll] = useState(false);
  const summary = q.data?.summary ?? [];
  const events = q.data?.events ?? [];
  const total = summary.reduce((n, s) => n + s.count, 0);
  return (
    <Card
      title={
        <>
          Events <span className="font-normal text-muted">{total}</span>
        </>
      }
      padded={false}
    >
      {q.isLoading ? (
        <p className="px-5 pt-1 pb-5 text-[13px] text-muted">Loading…</p>
      ) : !summary.length ? (
        <div className="px-5 pt-1 pb-5 text-[13px] text-muted">
          <p>{name} hasn't triggered any events yet.</p>
          <p className="mt-1">
            Send them from your website or app with <code className="rounded bg-ink/[0.05] px-1 font-mono text-[12px]">Nookling("trackEvent", "export_failed")</code> or the REST API, and use them in
            workflows.
          </p>
        </div>
      ) : (
        <>
          <List inset={false} className="mt-3 border-t border-line">
            {summary.map((s) => (
              <li key={s.name} className="flex items-center gap-3 px-5 py-2.5 text-sm">
                <Activity className="size-4 shrink-0 text-faint" />
                <span className="min-w-0 flex-1 truncate font-medium">{s.name}</span>
                <span className="shrink-0 text-xs text-muted tabular-nums">{s.count === 1 ? "once" : `${s.count} times`}</span>
                <span className="shrink-0 text-right text-xs whitespace-nowrap text-muted sm:w-28" title={`First ${dateTime(s.firstAt)} · last ${dateTime(s.lastAt)}`}>
                  {ago(s.lastAt)}
                </span>
              </li>
            ))}
          </List>
          <div className="border-t border-line px-5 py-3">
            <Button size="sm" variant="ghost" onClick={() => setShowAll((v) => !v)}>
              {showAll ? "Hide recent events" : "Show recent events"}
            </Button>
            {showAll && (
              <ol className="mt-2 space-y-2.5">
                {events.map((e) => (
                  <li key={e.id} className="min-w-0 text-[13px]">
                    <div className="flex items-center gap-2">
                      <span className="min-w-0 truncate font-medium">{e.name}</span>
                      <Badge>{e.source === "api" ? "API" : "Messenger"}</Badge>
                      <span className="ml-auto shrink-0 text-xs text-muted" title={dateTime(e.createdAt)}>
                        {ago(e.createdAt)}
                      </span>
                    </div>
                    {e.url && <p className="truncate text-xs text-muted">{e.url.replace(/^https?:\/\//, "")}</p>}
                    <EventData metadata={e.metadata} className="mt-1" />
                  </li>
                ))}
                {q.data?.hasMore && <li className="text-xs text-muted">Showing the latest {events.length}.</li>}
              </ol>
            )}
          </div>
        </>
      )}
    </Card>
  );
}

/** The inbox sidebar's latest few events. Hidden for people who never triggered one. */
export function RecentEvents({ contactId }: { contactId: string }) {
  const q = useContactEvents(contactId);
  const events = (q.data?.events ?? []).slice(0, 5);
  if (!events.length) return null;
  return (
    <DetailSection id="inbox:events" title="Recent events" icon={<Activity />}>
      <ul className="space-y-2 pt-1">
        {events.map((e) => (
          <li key={e.id} className="min-w-0 text-[13px]">
            <div className="flex items-baseline gap-2">
              <span className="min-w-0 truncate text-ink">{e.name}</span>
              <span className="ml-auto shrink-0 text-xs text-muted" title={dateTime(e.createdAt)}>
                {ago(e.createdAt)}
              </span>
            </div>
            <EventData metadata={e.metadata} className="mt-0.5" />
          </li>
        ))}
      </ul>
    </DetailSection>
  );
}
