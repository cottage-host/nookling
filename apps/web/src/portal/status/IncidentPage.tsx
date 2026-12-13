import { useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { History, Mail } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { Button, EmptyState, ErrorText, Markdown, Modal, PageLoader } from "@/components/ui";
import { AsideBlock, Breadcrumbs, DocHeader, PortalCard, PortalColumns, PortalContainer, PortalHero, PortalList, PortalSection } from "@/components/kit";
import {
  IMPACT_COLOR,
  IMPACT_LABEL,
  INCIDENT_STATUS_LABEL,
  STATUS_COLOR,
  UpdateTimeline,
  maintenanceWindow,
  type Incident,
} from "./shared";
import { IncidentTitleLink, SubscribeForm } from "./StatusPage";

export function IncidentPage() {
  const { id } = useParams();
  const [subscribeOpen, setSubscribeOpen] = useState(false);
  const q = useQuery({
    queryKey: ["status", "incident", id],
    queryFn: () => api.get<{ incident: Incident }>(`/status/incidents/${id}`),
    refetchInterval: 60_000,
    retry: (n, e) => !(e instanceof ApiError && e.status === 404) && n < 2,
  });
  useEffect(() => {
    if (q.data) document.title = q.data.incident.title;
  }, [q.data]);

  if (q.isLoading) return <PageLoader />;
  if (q.error instanceof ApiError && q.error.status === 404)
    return (
      <>
        <PortalHero size="compact" />
        <PortalContainer>
          <Breadcrumbs items={[{ to: "/status", label: "Status" }, { label: "Incident" }]} />
          <EmptyState title="Incident not found" body="It may have been removed. Check the current status page for the latest." action={<Link to="/status" className="text-sm font-medium text-brand underline underline-offset-2">Current status</Link>} />
        </PortalContainer>
      </>
    );
  if (!q.data)
    return (
      <>
        <PortalHero size="compact" />
        <PortalContainer>
          <ErrorText error={q.error} />
        </PortalContainer>
      </>
    );
  const i = q.data.incident;
  const color = i.isMaintenance ? STATUS_COLOR.maintenance : IMPACT_COLOR[i.impact];
  const closed = i.status === "resolved" || i.status === "completed";

  const aside = (
    <>
      <AsideBlock title="Status">
        <p className="text-sm font-medium text-ink">{INCIDENT_STATUS_LABEL[i.status]}</p>
        {closed && i.resolvedAt && <p className="text-[13px] text-muted">{format(new Date(i.resolvedAt), "MMM d, yyyy 'at' h:mm a")}</p>}
      </AsideBlock>
      <AsideBlock title={i.isMaintenance ? "Window" : "Impact"}>
        {i.isMaintenance ? (
          <p className="text-sm text-ink-2">{maintenanceWindow(i)}</p>
        ) : (
          <p className="inline-flex items-center gap-2 text-sm text-ink-2">
            <span aria-hidden className="inline-block size-2.5 rounded-full" style={{ background: IMPACT_COLOR[i.impact] }} />
            {IMPACT_LABEL[i.impact]}
          </p>
        )}
      </AsideBlock>
      {i.components.length > 0 && (
        <AsideBlock title="Affected">
          <p className="text-sm text-ink-2">{i.components.map((c) => c.name).join(", ")}</p>
        </AsideBlock>
      )}
      {!i.isMaintenance && (
        <AsideBlock title="Started">
          <p className="text-sm text-ink-2">{format(new Date(i.createdAt), "MMM d, yyyy 'at' h:mm a")}</p>
        </AsideBlock>
      )}
      <AsideBlock title="Stay informed">
        <p className="mb-3 text-[13px] text-muted">Hear about incidents as they happen.</p>
        <Button variant="brand" onClick={() => setSubscribeOpen(true)}>
          <Mail aria-hidden /> Subscribe to updates
        </Button>
      </AsideBlock>
    </>
  );

  return (
    <>
      <PortalHero size="compact" />
      <PortalContainer>
        <Breadcrumbs items={[{ to: "/status", label: "Status" }, ...(closed ? [{ to: "/status/history", label: "History" }] : []), { label: i.title }]} />
        <PortalColumns aside={aside}>
          <article>
            <DocHeader
              title={
                <span className="flex items-baseline gap-3">
                  <span aria-hidden className="inline-block size-3 shrink-0 translate-y-[-4px] rounded-full" style={{ background: color }} />
                  {i.title}
                </span>
              }
              meta={
                <>
                  <span className="font-medium text-ink-2">{INCIDENT_STATUS_LABEL[i.status]}</span>
                  <span>{i.isMaintenance ? maintenanceWindow(i) : `Started ${format(new Date(i.createdAt), "MMM d, yyyy 'at' h:mm a")}`}</span>
                </>
              }
            />
            <PortalSection title="Updates">
              <PortalCard padded={false} className="px-5">
                <UpdateTimeline updates={i.updates} renderBody={(u) => <Markdown source={u.body} />} />
              </PortalCard>
            </PortalSection>
          </article>
        </PortalColumns>
      </PortalContainer>
      <Modal open={subscribeOpen} onClose={() => setSubscribeOpen(false)} title="Subscribe to updates">
        <SubscribeForm onDone={() => {}} />
      </Modal>
    </>
  );
}

export function HistoryPage() {
  const q = useInfiniteQuery({
    queryKey: ["status", "history"],
    queryFn: ({ pageParam }) => api.get<{ incidents: Incident[]; nextCursor: string | null }>(`/status/incidents${pageParam ? `?cursor=${encodeURIComponent(pageParam)}` : ""}`),
    initialPageParam: "" as string,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  useEffect(() => {
    document.title = "Incident history";
  }, []);
  if (q.isLoading) return <PageLoader />;
  if (!q.data)
    return (
      <>
        <PortalHero title="Incident history" />
        <PortalContainer>
          <ErrorText error={q.error} />
        </PortalContainer>
      </>
    );
  const all = q.data.pages.flatMap((p) => p.incidents);
  const months: { key: string; label: string; items: Incident[] }[] = [];
  for (const i of all) {
    const d = new Date(i.isMaintenance && i.scheduledFor ? i.scheduledFor : i.createdAt);
    const key = format(d, "yyyy-MM");
    let m = months.find((x) => x.key === key);
    if (!m) months.push((m = { key, label: format(d, "MMMM yyyy"), items: [] }));
    m.items.push(i);
  }

  return (
    <>
      <PortalHero title="Incident history" subtitle="Resolved incidents and completed maintenance, newest first." />
      <PortalContainer width="narrow">
        <Breadcrumbs items={[{ to: "/status", label: "Status" }, { label: "History" }]} />
        {all.length === 0 ? (
          <EmptyState icon={<History className="size-7" />} title="No past incidents" body="Resolved incidents and completed maintenance will be listed here." />
        ) : (
          months.map((m) => (
            <PortalSection key={m.key} title={m.label}>
              <PortalList>
                {m.items.map((i) => {
                  const latest = i.updates[0];
                  const start = new Date(i.isMaintenance && i.scheduledFor ? i.scheduledFor : i.createdAt);
                  return (
                    <li key={i.id} className="px-5 py-4">
                      <IncidentTitleLink i={i} />
                      {latest && <Markdown source={latest.body} className="mt-1 line-clamp-2 text-sm text-ink-2" />}
                      <p className="mt-1 text-xs text-muted">
                        {format(start, "MMM d, h:mm a")}
                        {i.resolvedAt ? ` – ${format(new Date(i.resolvedAt), new Date(i.resolvedAt).toDateString() === start.toDateString() ? "h:mm a" : "MMM d, h:mm a")}` : ""}
                        {i.components.length > 0 && ` · ${i.components.map((c) => c.name).join(", ")}`}
                      </p>
                    </li>
                  );
                })}
              </PortalList>
            </PortalSection>
          ))
        )}
        {q.hasNextPage && (
          <div className="mt-8 flex justify-center">
            <Button onClick={() => q.fetchNextPage()} loading={q.isFetchingNextPage}>Load older incidents</Button>
          </div>
        )}
      </PortalContainer>
    </>
  );
}
