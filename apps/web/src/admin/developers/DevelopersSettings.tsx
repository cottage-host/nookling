import { Fragment, useState } from "react";
import { Link, useNavigate } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Check, Copy, Eye, EyeOff, KeyRound, Plus, RefreshCw, Send, Trash2, Webhook } from "lucide-react";
import { api, qs } from "@/lib/api";
import { useMe } from "@/lib/session";
import { ago, dateTime } from "@/lib/format";
import { Callout, Card, CellTitle, List, ListRow, Panel, PanelBody, PanelHeader, ResultsBar, Segmented, StatusPill, Table, Tabs, Td, Th, Tr, type Tone } from "@/components/kit";
import { Badge, Button, EmptyState, ErrorText, Field, IconButton, Input, Modal, PageLoader, Toggle, cx, toast } from "@/components/ui";

/* Mirrors apps/server/src/routes/developers.ts */
type ApiKey = {
  id: string;
  name: string;
  prefix: string;
  scope: "read" | "read_write";
  createdBy: { id: string; name: string } | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
};
type Endpoint = {
  id: string;
  url: string;
  description: string | null;
  events: string[];
  active: boolean;
  consecutiveFailures: number;
  disabledAt: string | null;
  disabledReason: string | null;
  insecure: boolean;
  stats: { failed: number; succeeded: number; pending: number } | null;
  createdAt: string;
};
type Delivery = {
  id: string;
  endpointId: string;
  eventId: string;
  event: string;
  status: "pending" | "succeeded" | "failed";
  statusCode: number | null;
  error: string | null;
  attempts: number;
  nextAttemptAt: string | null;
  lastAttemptAt: string | null;
  durationMs: number | null;
  createdAt: string;
  payload?: Record<string, unknown>;
  responseBody?: string | null;
};
type EventInfo = { events: { type: string; description: string }[]; maxAttempts: number; disableAfter: number };

const keys = {
  apiKeys: ["developers", "api-keys"] as const,
  webhooks: ["developers", "webhooks"] as const,
  events: ["developers", "events"] as const,
  deliveries: (id: string, status: string) => ["developers", "deliveries", id, status] as const,
};

async function copy(text: string, what = "Copied") {
  await navigator.clipboard.writeText(text);
  toast.ok(what);
}

/** Settings → API & webhooks. */
export function DevelopersSettings() {
  const me = useMe();
  const navigate = useNavigate();
  const [tab, setTab] = useState<"keys" | "webhooks">(() => (location.hash === "#webhooks" ? "webhooks" : "keys"));
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<Endpoint | "new" | null>(null);
  if (!me.data)
    return (
      <Panel className="flex-1">
        <PanelHeader title="API & webhooks" />
        <PageLoader />
      </Panel>
    );
  if (me.data.user?.role === "agent")
    return (
      <Panel className="flex-1">
        <PanelHeader title="API & webhooks" />
        <PanelBody>
          <EmptyState icon={<KeyRound className="size-8" />} title="Only admins can manage API keys and webhooks" body="Ask a workspace admin to create a key or a webhook for you." />
        </PanelBody>
      </Panel>
    );
  return (
    <Panel className="flex-1">
      <PanelHeader
        title="API & webhooks"
        subtitle="Connect your own systems to Nookling."
        actions={
          <>
            <Button variant="ghost" onClick={() => navigate("/admin/settings/api-docs")}>API reference</Button>
            {tab === "keys" ? (
              <Button variant="primary" onClick={() => setCreating(true)}>
                <Plus /> Create key
              </Button>
            ) : (
              <Button variant="primary" onClick={() => setEditing("new")}>
                <Plus /> Add endpoint
              </Button>
            )}
          </>
        }
        tabs={
          <Tabs
            value={tab}
            onChange={(v) => setTab(v as "keys" | "webhooks")}
            items={[
              { value: "keys", label: "API keys" },
              { value: "webhooks", label: "Webhooks" },
            ]}
          />
        }
      />
      <PanelBody>
        {tab === "keys" ? <ApiKeys creating={creating} setCreating={setCreating} /> : <Webhooks editing={editing} setEditing={setEditing} />}
      </PanelBody>
    </Panel>
  );
}

/** One-paragraph explanation above a tab's list. */
function Intro({ children }: { children: React.ReactNode }) {
  return <p className="max-w-3xl px-6 pt-5 pb-3 text-[13px] leading-relaxed text-muted">{children}</p>;
}

/* ───────────── API keys ───────────── */

function ApiKeys({ creating, setCreating }: { creating: boolean; setCreating: (v: boolean) => void }) {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: keys.apiKeys, queryFn: () => api.get<{ keys: ApiKey[] }>("/developers/api-keys") });
  const [revoking, setRevoking] = useState<ApiKey | null>(null);
  const revoke = useMutation({
    mutationFn: (id: string) => api.delete(`/developers/api-keys/${id}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.apiKeys });
      setRevoking(null);
      toast.ok("Key revoked");
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const active = list.data?.keys.filter((k) => !k.revokedAt) ?? [];
  const revoked = list.data?.keys.filter((k) => k.revokedAt) ?? [];

  return (
    <>
      <Intro>
        Use the REST API to sync contacts, open conversations and tickets, post feedback or update your status page from your own systems.{" "}
        <Link to="/admin/settings/api-docs" className="font-medium text-pine hover:underline">Read the API reference</Link>.
      </Intro>
      {!list.data ? (
        <PageLoader />
      ) : active.length === 0 && revoked.length === 0 ? (
        <EmptyState
          icon={<KeyRound className="size-8" />}
          title="No API keys yet"
          body="Create a key to call the API from your backend. Keys are shown once, so store it somewhere safe."
          action={<Button variant="primary" onClick={() => setCreating(true)}><Plus /> Create your first key</Button>}
        />
      ) : (
        <>
          <ResultsBar count={active.length} noun={["active key", "active keys"]} end={revoked.length ? <span className="text-[13px] text-muted">{revoked.length} revoked</span> : undefined} />
          <Table>
            <thead>
              <tr>
                <Th>Name</Th>
                <Th className="hidden md:table-cell">Key</Th>
                <Th>Access</Th>
                <Th className="hidden lg:table-cell">Created</Th>
                <Th>Last used</Th>
                <Th className="w-12"><span className="sr-only">Actions</span></Th>
              </tr>
            </thead>
            <tbody>
              {[...active, ...revoked].map((k) => (
                <Tr key={k.id} className={cx(k.revokedAt && "text-muted")}>
                  <Td>
                    <CellTitle title={k.name} subtitle={k.revokedAt ? `Revoked ${ago(k.revokedAt)}` : undefined} />
                  </Td>
                  <Td className="hidden font-mono text-[13px] md:table-cell">{k.prefix}…</Td>
                  <Td>
                    {k.revokedAt ? <StatusPill>Revoked</StatusPill> : <Badge color={k.scope === "read_write" ? "#8a5a14" : undefined}>{k.scope === "read_write" ? "Read & write" : "Read only"}</Badge>}
                  </Td>
                  <Td className="hidden text-[13px] lg:table-cell">
                    <span title={dateTime(k.createdAt)}>
                      {ago(k.createdAt)}
                      {k.createdBy && <span className="text-muted"> by {k.createdBy.name}</span>}
                    </span>
                  </Td>
                  <Td className="text-[13px]">
                    <span title={k.lastUsedAt ? dateTime(k.lastUsedAt) : undefined}>{k.lastUsedAt ? ago(k.lastUsedAt) : <span className="text-faint">Never</span>}</span>
                  </Td>
                  <Td align="right">
                    {!k.revokedAt && (
                      <IconButton label={`Revoke ${k.name}`} onClick={() => setRevoking(k)} className="hover:text-danger">
                        <Trash2 />
                      </IconButton>
                    )}
                  </Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        </>
      )}
      <CreateKeyModal open={creating} onClose={() => setCreating(false)} />
      <Modal
        open={Boolean(revoking)}
        onClose={() => setRevoking(null)}
        title="Revoke this key?"
        footer={
          <>
            <Button variant="ghost" onClick={() => setRevoking(null)}>Cancel</Button>
            <Button variant="danger" loading={revoke.isPending} onClick={() => revoking && revoke.mutate(revoking.id)}>Revoke key</Button>
          </>
        }
      >
        <p className="text-sm text-ink-2">
          Requests using <span className="font-medium">{revoking?.name}</span> ({revoking?.prefix}…) will be refused straight away. This can't be undone.
        </p>
      </Modal>
    </>
  );
}

function CreateKeyModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [scope, setScope] = useState<"read" | "read_write">("read");
  const [secret, setSecret] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: () => api.post<{ key: ApiKey; secret: string }>("/developers/api-keys", { name, scope }),
    onSuccess: (r) => {
      setSecret(r.secret);
      void qc.invalidateQueries({ queryKey: keys.apiKeys });
    },
  });
  const close = () => {
    setName("");
    setScope("read");
    setSecret(null);
    create.reset();
    onClose();
  };
  return (
    <Modal
      open={open}
      onClose={close}
      title={secret ? "Copy your new key" : "Create an API key"}
      footer={
        secret ? (
          <Button variant="primary" onClick={close}>Done</Button>
        ) : (
          <>
            <Button variant="ghost" onClick={close}>Cancel</Button>
            <Button variant="primary" loading={create.isPending} disabled={!name.trim()} onClick={() => create.mutate()}>Create key</Button>
          </>
        )
      }
    >
      {secret ? (
        <div className="space-y-3">
          <p className="text-sm text-ink-2">This is the only time the full key is shown. Store it in your secrets manager; if you lose it, revoke it and create a new one.</p>
          <div className="flex items-center gap-2 rounded-lg border border-line-2 bg-paper p-2">
            <code className="min-w-0 flex-1 break-all font-mono text-[13px]">{secret}</code>
            <Button size="sm" onClick={() => void copy(secret, "Key copied")}>
              <Copy /> Copy
            </Button>
          </div>
          <pre className="overflow-x-auto rounded-lg bg-console px-3 py-2 font-mono text-[12px] text-white/90">{`curl ${location.origin}/api/v1/contacts \\\n  -H "Authorization: Bearer ${secret}"`}</pre>
        </div>
      ) : (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) create.mutate();
          }}
        >
          <Field label="Name" hint="Where the key is used, e.g. “Billing sync” or “Zapier”.">
            <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
          </Field>
          <fieldset>
            <legend className="mb-1.5 text-[13px] font-medium text-ink-2">Access</legend>
            <div className="space-y-2">
              {(
                [
                  ["read", "Read only", "List and fetch data. Can't change anything."],
                  ["read_write", "Read & write", "Also create and update contacts, conversations, posts, articles and incidents."],
                ] as const
              ).map(([value, label, hint]) => (
                <label key={value} className={cx("flex cursor-pointer gap-3 rounded-xl border px-3 py-2.5", scope === value ? "border-pine bg-pine-wash" : "border-line-2 hover:bg-paper")}>
                  <input type="radio" name="scope" value={value} checked={scope === value} onChange={() => setScope(value)} className="mt-1 accent-pine" />
                  <span>
                    <span className="block text-sm font-medium">{label}</span>
                    <span className="block text-[13px] text-muted">{hint}</span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          <ErrorText error={create.error} />
        </form>
      )}
    </Modal>
  );
}

/* ───────────── Webhooks ───────────── */

function useEvents() {
  return useQuery({ queryKey: keys.events, queryFn: () => api.get<EventInfo>("/developers/webhooks/events"), staleTime: Infinity });
}

function endpointState(e: Endpoint): { tone: Tone; label: string } {
  if (!e.active) return e.disabledAt ? { tone: "danger", label: "Disabled after failures" } : { tone: "neutral", label: "Paused" };
  if (e.consecutiveFailures > 0) return { tone: "warning", label: `${e.consecutiveFailures} failing` };
  return { tone: "success", label: "Active" };
}

function Webhooks({ editing, setEditing }: { editing: Endpoint | "new" | null; setEditing: (v: Endpoint | "new" | null) => void }) {
  const list = useQuery({ queryKey: keys.webhooks, queryFn: () => api.get<{ endpoints: Endpoint[] }>("/developers/webhooks") });
  const events = useEvents();
  const [openId, setOpenId] = useState<string | null>(null);
  const open = list.data?.endpoints.find((e) => e.id === openId) ?? null;

  return (
    <>
      <Intro>
        Nookling POSTs a signed JSON event to your endpoint when something happens: a new conversation, a ticket state change, a vote, a published changelog entry. Failed deliveries are retried up to {events.data?.maxAttempts ?? 8} times over about a day.{" "}
        <Link to="/admin/settings/api-docs#webhooks" className="font-medium text-pine hover:underline">How to verify signatures</Link>.
      </Intro>
      {!list.data ? (
        <PageLoader />
      ) : list.data.endpoints.length === 0 ? (
        <EmptyState
          icon={<Webhook className="size-8" />}
          title="No webhook endpoints"
          body="Add an endpoint to get events in your own app, Slack bot or data warehouse."
          action={<Button variant="primary" onClick={() => setEditing("new")}><Plus /> Add an endpoint</Button>}
        />
      ) : (
        <>
          <ResultsBar count={list.data.endpoints.length} noun={["endpoint", "endpoints"]} />
          <List className="mb-6 border-y border-line">
            {list.data.endpoints.map((e) => {
              const st = endpointState(e);
              return (
                <Fragment key={e.id}>
                  <ListRow onClick={() => setOpenId(openId === e.id ? null : e.id)} selected={openId === e.id}>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-mono text-[13px] font-medium">{e.url}</span>
                      <span className="block truncate text-[13px] text-muted">
                        {e.description ? `${e.description} · ` : ""}
                        {e.events.includes("*") ? "All events" : `${e.events.length} event${e.events.length === 1 ? "" : "s"}`}
                        {e.stats && ` · ${e.stats.succeeded} delivered, ${e.stats.failed} failed in the last 7 days`}
                      </span>
                    </span>
                    <StatusPill tone={st.tone}>{st.label}</StatusPill>
                  </ListRow>
                  {openId === e.id && open && (
                    <li>
                      <EndpointDetail endpoint={open} onEdit={() => setEditing(open)} />
                    </li>
                  )}
                </Fragment>
              );
            })}
          </List>
        </>
      )}
      <EndpointModal endpoint={editing} onClose={() => setEditing(null)} onCreated={(id) => setOpenId(id)} />
    </>
  );
}

function EndpointModal({ endpoint, onClose, onCreated }: { endpoint: Endpoint | "new" | null; onClose: () => void; onCreated: (id: string) => void }) {
  const qc = useQueryClient();
  const events = useEvents();
  const isNew = endpoint === "new";
  const current = endpoint && endpoint !== "new" ? endpoint : null;
  const [url, setUrl] = useState("");
  const [description, setDescription] = useState("");
  const [all, setAll] = useState(true);
  const [selected, setSelected] = useState<string[]>([]);
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const key = current?.id ?? (isNew ? "new" : null);
  if (key && key !== loadedFor) {
    setLoadedFor(key);
    setUrl(current?.url ?? "");
    setDescription(current?.description ?? "");
    setAll(current ? current.events.includes("*") : true);
    setSelected(current && !current.events.includes("*") ? current.events : []);
  }
  const close = () => {
    setLoadedFor(null);
    save.reset();
    onClose();
  };
  const save = useMutation({
    mutationFn: () => {
      const body = { url: url.trim(), description: description.trim() || null, events: all ? ["*"] : selected };
      return current ? api.patch<{ endpoint: Endpoint }>(`/developers/webhooks/${current.id}`, body) : api.post<{ endpoint: Endpoint }>("/developers/webhooks", body);
    },
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: keys.webhooks });
      toast.ok(current ? "Endpoint saved" : "Endpoint added");
      if (!current) onCreated(r.endpoint.id);
      close();
    },
  });
  const insecure = url.trim().startsWith("http://");
  const groups = new Map<string, { type: string; description: string }[]>();
  for (const ev of events.data?.events ?? []) {
    const g = ev.type.split(".")[0]!;
    groups.set(g, [...(groups.get(g) ?? []), ev]);
  }
  const groupLabel: Record<string, string> = { contact: "Contacts", conversation: "Conversations", ticket: "Tickets", feedback: "Feedback", changelog: "Changelog", status: "Status page" };
  const toggle = (type: string) => setSelected((s) => (s.includes(type) ? s.filter((x) => x !== type) : [...s, type]));

  return (
    <Modal
      open={Boolean(endpoint)}
      onClose={close}
      width={620}
      title={current ? "Edit endpoint" : "Add a webhook endpoint"}
      footer={
        <>
          <Button variant="ghost" onClick={close}>Cancel</Button>
          <Button variant="primary" loading={save.isPending} disabled={!url.trim() || (!all && !selected.length)} onClick={() => save.mutate()}>
            {current ? "Save endpoint" : "Add endpoint"}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Endpoint URL">
          <Input autoFocus={isNew} value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://example.com/webhooks/nookling" type="url" />
        </Field>
        {insecure && (
          <Callout tone="warning" icon={<AlertTriangle />}>
            Plain http sends event data unencrypted. Fine for local testing; use https in production.
          </Callout>
        )}
        <Field label="Description" hint="Optional. What this endpoint is for.">
          <Input value={description} onChange={(e) => setDescription(e.target.value)} maxLength={300} />
        </Field>
        <fieldset>
          <legend className="mb-1 text-[13px] font-medium text-ink-2">Events</legend>
          <Toggle checked={all} onChange={setAll} label="Send all events" description="Including event types added in future versions." />
          {!all && (
            <div className="mt-2 max-h-72 space-y-3 overflow-y-auto rounded-xl border border-line-2 p-3">
              {[...groups.entries()].map(([g, list]) => (
                <div key={g}>
                  <p className="mb-1 text-[13px] font-semibold text-ink-2">{groupLabel[g] ?? g}</p>
                  {list.map((ev) => (
                    <label key={ev.type} className="flex cursor-pointer items-start gap-2.5 py-1">
                      <input type="checkbox" checked={selected.includes(ev.type)} onChange={() => toggle(ev.type)} className="mt-1 accent-pine" />
                      <span>
                        <span className="block font-mono text-[13px]">{ev.type}</span>
                        <span className="block text-[12px] text-muted">{ev.description}</span>
                      </span>
                    </label>
                  ))}
                </div>
              ))}
            </div>
          )}
        </fieldset>
        <ErrorText error={save.error} />
      </div>
    </Modal>
  );
}

function EndpointDetail({ endpoint, onEdit }: { endpoint: Endpoint; onEdit: () => void }) {
  const qc = useQueryClient();
  const [secret, setSecret] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmRotate, setConfirmRotate] = useState(false);
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: keys.webhooks });
    void qc.invalidateQueries({ queryKey: ["developers", "deliveries", endpoint.id] });
  };
  const reveal = useMutation({
    mutationFn: () => api.get<{ secret: string }>(`/developers/webhooks/${endpoint.id}/secret`),
    onSuccess: (r) => setSecret(r.secret),
  });
  const rotate = useMutation({
    mutationFn: () => api.post<{ secret: string }>(`/developers/webhooks/${endpoint.id}/rotate-secret`),
    onSuccess: (r) => {
      setSecret(r.secret);
      setConfirmRotate(false);
      toast.ok("New signing secret created");
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const setActive = useMutation({
    mutationFn: (active: boolean) => api.patch(`/developers/webhooks/${endpoint.id}`, { active }),
    onSuccess: refresh,
    onError: (e) => toast.error((e as Error).message),
  });
  const test = useMutation({
    mutationFn: () => api.post<{ delivery: Delivery }>(`/developers/webhooks/${endpoint.id}/test`),
    onSuccess: (r) => {
      refresh();
      if (r.delivery.status === "succeeded") toast.ok(`Test event delivered (${r.delivery.statusCode})`);
      else toast.error(`Test event failed: ${r.delivery.error ?? "no response"}`);
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const del = useMutation({
    mutationFn: () => api.delete(`/developers/webhooks/${endpoint.id}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.webhooks });
      toast.ok("Endpoint deleted");
    },
    onError: (e) => toast.error((e as Error).message),
  });

  return (
    <div className="my-2 rounded-xl border border-line bg-paper/50 p-4">
      {endpoint.disabledReason && !endpoint.active && (
        <div className="mb-4">
          <Callout tone="danger" icon={<AlertTriangle />}>
            {endpoint.disabledReason} Fix the endpoint, then switch it back on.
          </Callout>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={() => test.mutate()} loading={test.isPending}>
          <Send /> Send test event
        </Button>
        <Button size="sm" onClick={onEdit}>Edit</Button>
        <Button size="sm" onClick={() => setActive.mutate(!endpoint.active)} loading={setActive.isPending}>
          {endpoint.active ? "Pause" : "Switch on"}
        </Button>
        <span className="flex-1" />
        <Button size="sm" variant="ghost" className="text-danger" onClick={() => setConfirmDelete(true)}>
          <Trash2 /> Delete
        </Button>
      </div>

      <div className="mt-4">
        <p className="mb-1.5 text-[13px] font-medium text-ink-2">Signing secret</p>
        <div className="flex flex-wrap items-center gap-2">
          <code className="min-w-0 flex-1 truncate rounded-lg border border-line-2 bg-card px-2.5 py-1.5 font-mono text-[13px]">{secret ?? "whsec_" + "•".repeat(24)}</code>
          {secret ? (
            <>
              <IconButton label="Copy secret" onClick={() => void copy(secret, "Secret copied")}>
                <Copy />
              </IconButton>
              <IconButton label="Hide secret" onClick={() => setSecret(null)}>
                <EyeOff />
              </IconButton>
            </>
          ) : (
            <IconButton label="Reveal secret" onClick={() => reveal.mutate()}>
              <Eye />
            </IconButton>
          )}
          <Button size="sm" variant="ghost" onClick={() => setConfirmRotate(true)}>
            <RefreshCw /> Rotate
          </Button>
        </div>
      </div>

      <DeliveryLog endpointId={endpoint.id} />

      <Modal
        open={confirmRotate}
        onClose={() => setConfirmRotate(false)}
        title="Rotate the signing secret?"
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirmRotate(false)}>Cancel</Button>
            <Button variant="primary" loading={rotate.isPending} onClick={() => rotate.mutate()}>Rotate secret</Button>
          </>
        }
      >
        <p className="text-sm text-ink-2">Events are signed with the new secret straight away. Update your endpoint's secret at the same time, or signature checks will fail.</p>
      </Modal>
      <Modal
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        title="Delete this endpoint?"
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirmDelete(false)}>Cancel</Button>
            <Button variant="danger" loading={del.isPending} onClick={() => del.mutate()}>Delete endpoint</Button>
          </>
        }
      >
        <p className="text-sm text-ink-2">No more events will be sent to <span className="font-mono text-[13px]">{endpoint.url}</span>, and its delivery log is deleted.</p>
      </Modal>
    </div>
  );
}

const statusTone: Record<Delivery["status"], Tone> = { succeeded: "success", failed: "danger", pending: "warning" };

function DeliveryLog({ endpointId }: { endpointId: string }) {
  const [status, setStatus] = useState("");
  const [cursors, setCursors] = useState<string[]>([]);
  const before = cursors[cursors.length - 1];
  const list = useQuery({
    queryKey: [...keys.deliveries(endpointId, status), before ?? ""],
    queryFn: () => api.get<{ deliveries: Delivery[]; nextCursor: string | null }>(`/developers/webhooks/${endpointId}/deliveries${qs({ status, before })}`),
    refetchInterval: 10_000,
  });
  const [openId, setOpenId] = useState<string | null>(null);

  return (
    <div className="mt-5">
      <div className="mb-2 flex items-center justify-between gap-2">
        <p className="text-[13px] font-medium text-ink-2">Recent deliveries</p>
        <Segmented
          label="Filter deliveries"
          value={status as "" | "succeeded" | "pending" | "failed"}
          onChange={(v) => {
            setStatus(v);
            setCursors([]);
          }}
          options={[
            { value: "", label: "All" },
            { value: "succeeded", label: "Delivered" },
            { value: "pending", label: "Retrying" },
            { value: "failed", label: "Failed" },
          ]}
        />
      </div>
      {!list.data ? (
        <PageLoader />
      ) : list.data.deliveries.length === 0 ? (
        <p className="rounded-xl border border-dashed border-line-2 bg-card px-3 py-6 text-center text-[13px] text-muted">No deliveries yet. Send a test event to try the endpoint.</p>
      ) : (
        <Card padded={false} className="overflow-hidden">
        <ul className="divide-y divide-line">
          {list.data.deliveries.map((d) => (
            <li key={d.id}>
              <button type="button" className="flex w-full items-center gap-3 px-3 py-2 text-left text-[13px] hover:bg-paper/60" onClick={() => setOpenId(openId === d.id ? null : d.id)} aria-expanded={openId === d.id}>
                <span className="w-16 shrink-0">
                  <StatusPill tone={statusTone[d.status]}>{d.statusCode ?? (d.status === "succeeded" ? "OK" : "—")}</StatusPill>
                </span>
                <span className="min-w-0 flex-1 truncate font-mono">{d.event}</span>
                <span className="hidden text-muted sm:inline">
                  {d.status === "pending" && d.nextAttemptAt ? `Retry ${ago(d.nextAttemptAt)} · ` : ""}
                  {d.attempts > 1 ? `${d.attempts} attempts · ` : ""}
                  {d.durationMs != null ? `${d.durationMs} ms` : ""}
                </span>
                <span className="w-24 shrink-0 text-right text-muted" title={dateTime(d.createdAt)}>{ago(d.createdAt)}</span>
              </button>
              {openId === d.id && <DeliveryDetail id={d.id} />}
            </li>
          ))}
        </ul>
        </Card>
      )}
      {(cursors.length > 0 || list.data?.nextCursor) && (
        <div className="mt-2 flex justify-end gap-2">
          <Button size="sm" variant="ghost" disabled={!cursors.length} onClick={() => setCursors((c) => c.slice(0, -1))}>Newer</Button>
          <Button size="sm" variant="ghost" disabled={!list.data?.nextCursor} onClick={() => list.data?.nextCursor && setCursors((c) => [...c, list.data!.nextCursor!])}>Older</Button>
        </div>
      )}
    </div>
  );
}

function DeliveryDetail({ id }: { id: string }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["developers", "delivery", id], queryFn: () => api.get<{ delivery: Delivery }>(`/developers/deliveries/${id}`) });
  const resend = useMutation({
    mutationFn: () => api.post<{ delivery: Delivery }>(`/developers/deliveries/${id}/resend`),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ["developers"] });
      if (r.delivery.status === "succeeded") toast.ok(`Resent (${r.delivery.statusCode})`);
      else toast.error(`Resend failed: ${r.delivery.error ?? "no response"}`);
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const d = q.data?.delivery;
  if (!d) return <div className="px-3 py-3"><PageLoader /></div>;
  return (
    <div className="space-y-3 border-t border-line bg-paper/40 px-3 py-3 text-[13px]">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-muted">
        <span>Delivery <span className="font-mono text-ink-2">{d.id}</span></span>
        <span>Event <span className="font-mono text-ink-2">{d.eventId}</span></span>
        {d.lastAttemptAt && <span>Last attempt {dateTime(d.lastAttemptAt)}</span>}
        <span className="flex-1" />
        <Button size="sm" onClick={() => resend.mutate()} loading={resend.isPending}>
          <RefreshCw /> Resend
        </Button>
      </div>
      {d.error && d.status !== "succeeded" && <p className="text-danger">{d.error}</p>}
      <div className="grid gap-3 lg:grid-cols-2">
        <div>
          <p className="mb-1 font-medium">Request body</p>
          <pre className="max-h-72 overflow-auto rounded-lg border border-line bg-card p-2 font-mono text-[12px]">{JSON.stringify(d.payload, null, 2)}</pre>
        </div>
        <div>
          <p className="mb-1 font-medium">Response{d.statusCode ? ` (${d.statusCode})` : ""}</p>
          <pre className="max-h-72 overflow-auto rounded-lg border border-line bg-card p-2 font-mono text-[12px] whitespace-pre-wrap">{d.responseBody || (d.status === "succeeded" ? <span className="text-faint">Empty body</span> : <span className="text-faint">No response</span>)}</pre>
        </div>
      </div>
      {d.status === "succeeded" && (
        <p className="flex items-center gap-1 text-pine">
          <Check className="size-3.5" /> Delivered{d.durationMs != null ? ` in ${d.durationMs} ms` : ""}
        </p>
      )}
    </div>
  );
}
