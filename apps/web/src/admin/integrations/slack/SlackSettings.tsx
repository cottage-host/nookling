import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useSearchParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleAlert, Copy, Lock, RefreshCw } from "lucide-react";
import { api } from "@/lib/api";
import { ago } from "@/lib/format";
import { Button, Field, Input, Modal, PageLoader, Select, ErrorText, cx, toast } from "@/components/ui";
import { Callout, List, ListRow, SettingsPage, SettingsSection, StatusPill } from "@/components/kit";
import { SlackMark } from "../IntegrationsPage";

/* Mirrors redactedInstall() in apps/server/src/services/integrations/slack/store.ts. Secrets are write-only. */
type Kind = "conversation" | "ticket" | "post" | "comment" | "incident" | "changelog";
type Channel = { id: string; name: string };
type SlackState = {
  clientId: string;
  clientSecretSet: boolean;
  signingSecretSet: boolean;
  credentialsSet: boolean;
  connected: boolean;
  team: { id: string; name: string | null } | null;
  installedAt: string | null;
  installedBy: { id: string; name: string } | null;
  channels: Partial<Record<Kind, Channel>>;
  lastError: string | null;
  lastErrorAt: string | null;
  events: Record<Kind, string>;
  urls: { redirect: string; events: string; interactivity: string };
  httpsWarning: boolean;
  manifest: unknown;
};
type SlackChannel = Channel & { isPrivate: boolean; isMember: boolean };

const KEY = ["integrations", "slack"];

const EVENT_HINTS: Record<Kind, string> = {
  conversation: "Customer replies follow in the thread. Teammates can answer there, close or assign.",
  ticket: "Customer and back-office tickets, from the inbox, messenger or API.",
  post: "Posts submitted on your feedback boards.",
  comment: "Public and internal comments on feedback posts.",
  incident: "New incidents and maintenance, with each update in the thread.",
  changelog: "Entries as they go live, including scheduled ones.",
};

const OAUTH_ERRORS: Record<string, string> = {
  access_denied: "The app wasn't installed: the install was cancelled in Slack.",
  invalid_state: "The install link expired or was opened in another browser. Click Add to Slack again.",
  missing_credentials: "Save the client ID, client secret and signing secret first.",
  not_admin: "Only admins can connect Slack. Sign in as an admin and try again.",
  invalid_code: "Slack rejected the install code. Click Add to Slack again.",
  bad_client_secret: "Slack rejected the client secret. Copy it again from Basic Information in your Slack app.",
  invalid_client_id: "Slack doesn't recognise that client ID. Copy it again from Basic Information in your Slack app.",
  bad_redirect_uri: "The redirect URL in your Slack app doesn't match this server. Recreate the app from the manifest below.",
};

const copy = (text: string) => {
  void navigator.clipboard.writeText(text);
  toast.ok("Copied");
};

function CopyField({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <span className="mb-1.5 block text-[13px] font-medium text-ink-2">{label}</span>
      <div className="flex gap-2">
        <Input readOnly value={value} className="font-mono text-[13px]" onFocus={(e) => e.currentTarget.select()} aria-label={label} />
        <Button type="button" onClick={() => copy(value)} aria-label={`Copy ${label}`}>
          <Copy /> Copy
        </Button>
      </div>
    </div>
  );
}

function Notice({ tone = "danger", children }: { tone?: "danger" | "brass"; children: ReactNode }) {
  return (
    <Callout tone={tone === "danger" ? "danger" : "warning"} icon={<CircleAlert />}>
      {children}
    </Callout>
  );
}

const back = { to: "/admin/settings/integrations", label: "Integrations" };
const intro = "Get new conversations, tickets, feedback, incidents and changelog entries in Slack channels, and answer customers from a conversation's thread.";

/* ── Step 1: manifest ── */

function ManifestStep({ s }: { s: SlackState }) {
  const json = useMemo(() => JSON.stringify(s.manifest, null, 2), [s.manifest]);
  const [showUrls, setShowUrls] = useState(false);
  return (
    <SettingsSection
      title="Create the Slack app"
      description={
        <>
          Every Nookling server uses its own Slack app. In Slack, open{" "}
          <a href="https://api.slack.com/apps?new_app=1" target="_blank" rel="noreferrer" className="font-medium text-pine-dark underline underline-offset-2">
            Your apps
          </a>
          , choose <span className="text-ink-2">Create New App → From a manifest</span>, pick your workspace and paste this manifest.
        </>
      }
    >
      {s.httpsWarning && (
        <Notice tone="brass">
          Slack only sends events to https URLs. Set <code className="font-mono text-[12px]">APP_URL</code> to your public https address before you create the app.
        </Notice>
      )}
      <div className="relative">
        <pre className="max-h-80 overflow-auto rounded-lg border border-line bg-paper p-3 font-mono text-[12px] leading-relaxed text-ink-2" tabIndex={0} aria-label="Slack app manifest">
          {json}
        </pre>
        <Button type="button" size="sm" className="absolute top-2 right-2" onClick={() => copy(json)}>
          <Copy /> Copy manifest
        </Button>
      </div>
      <button type="button" className="text-[13px] font-medium text-pine-dark hover:underline" onClick={() => setShowUrls((v) => !v)} aria-expanded={showUrls}>
        {showUrls ? "Hide the URLs" : "Setting up the app by hand? Show the URLs"}
      </button>
      {showUrls && (
        <div className="space-y-3">
          <CopyField label="OAuth redirect URL" value={s.urls.redirect} />
          <CopyField label="Event subscriptions request URL" value={s.urls.events} />
          <CopyField label="Interactivity request URL" value={s.urls.interactivity} />
        </div>
      )}
    </SettingsSection>
  );
}

/* ── Step 2: credentials ── */

function SecretInput({ label, set, value, onChange }: { label: string; set: boolean; value: string; onChange: (v: string) => void }) {
  const [replacing, setReplacing] = useState(false);
  useEffect(() => setReplacing(false), [set]);
  return (
    <Field label={label} hint={set && !replacing ? "Stored on the server. It's never shown again." : undefined}>
      {set && !replacing ? (
        <div className="flex items-center gap-2">
          <span className="flex h-9 flex-1 items-center rounded-lg border border-line-2 bg-paper px-3 font-mono text-sm text-muted">••••••••  set</span>
          <Button type="button" onClick={() => setReplacing(true)}>Replace</Button>
        </div>
      ) : (
        <div className="flex gap-2">
          <Input type="password" value={value} onChange={(e) => onChange(e.target.value)} autoComplete="new-password" aria-label={label} />
          {set && <Button type="button" variant="ghost" onClick={() => { setReplacing(false); onChange(""); }}>Cancel</Button>}
        </div>
      )}
    </Field>
  );
}

function CredentialsStep({ s }: { s: SlackState }) {
  const qc = useQueryClient();
  const [clientId, setClientId] = useState(s.clientId);
  const [clientSecret, setClientSecret] = useState("");
  const [signingSecret, setSigningSecret] = useState("");
  const save = useMutation({
    mutationFn: () => api.put<SlackState>("/integrations/slack/credentials", { clientId, clientSecret, signingSecret }),
    onSuccess: (r) => {
      qc.setQueryData(KEY, r);
      setClientSecret("");
      setSigningSecret("");
      toast.ok("App credentials saved");
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const ready = clientId.trim() && (s.clientSecretSet || clientSecret.trim()) && (s.signingSecretSet || signingSecret.trim());
  return (
    <SettingsSection
      title="Add the app credentials"
      description={<>In your Slack app, open <span className="text-ink-2">Basic Information</span> and copy these from App Credentials.</>}
      footer={<Button type="submit" form="slack-credentials" variant="primary" loading={save.isPending} disabled={!ready}>Save credentials</Button>}
    >
      <form
        id="slack-credentials"
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <Field label="Client ID">
          <Input value={clientId} onChange={(e) => setClientId(e.target.value)} autoComplete="off" placeholder="1234567890.1234567890" className="font-mono" />
        </Field>
        <SecretInput label="Client secret" set={s.clientSecretSet} value={clientSecret} onChange={setClientSecret} />
        <SecretInput label="Signing secret" set={s.signingSecretSet} value={signingSecret} onChange={setSigningSecret} />
      </form>
    </SettingsSection>
  );
}

/* ── Step 3: install / connected workspace ── */

function InstallStep({ s }: { s: SlackState }) {
  return (
    <SettingsSection
      title={s.connected ? "Connected workspace" : "Install the app"}
      description={s.connected ? "Nookling posts to Slack as this app's bot." : "Slack asks you to approve the app's permissions, then sends you back here."}
    >
      {s.connected && s.team ? (
        <List inset={false} className="rounded-lg border border-line">
          <ListRow className="flex-wrap px-4">
            <SlackMark className="size-5" />
            <div className="min-w-0 flex-1">
              <p className="font-medium">{s.team.name ?? s.team.id}</p>
              <p className="text-[13px] text-muted">
                Connected{s.installedBy ? ` by ${s.installedBy.name}` : ""}
                {s.installedAt ? ` ${ago(s.installedAt)}` : ""}
              </p>
            </div>
            <a href="/api/integrations/slack/install" className="inline-flex h-7 items-center gap-1.5 rounded-full px-3 text-[13px] font-medium text-ink-2 hover:bg-ink/5 hover:text-ink [&_svg]:size-3.5">
              <RefreshCw /> Reinstall
            </a>
          </ListRow>
        </List>
      ) : s.credentialsSet ? (
        <a
          href="/api/integrations/slack/install"
          className="inline-flex h-9 items-center gap-2 rounded-full border border-line-2 bg-card px-4 text-sm font-semibold hover:bg-paper focus-visible:outline-2 focus-visible:outline-pine"
        >
          <SlackMark className="size-4" /> Add to Slack
        </a>
      ) : (
        <p className="text-sm text-muted">Save the app credentials above to install it.</p>
      )}
      {s.lastError && (
        <Notice>
          Slack returned an error{s.lastErrorAt ? ` ${ago(s.lastErrorAt)}` : ""}: <span className="font-mono text-[12px]">{s.lastError}</span>
        </Notice>
      )}
    </SettingsSection>
  );
}

function DisconnectSection() {
  const [confirm, setConfirm] = useState(false);
  return (
    <SettingsSection tone="danger" title="Disconnect Slack" description="Nookling stops posting to Slack, and replies in existing threads no longer reach customers.">
      <div>
        <Button variant="danger" onClick={() => setConfirm(true)}>Disconnect</Button>
      </div>
      <DisconnectModal open={confirm} onClose={() => setConfirm(false)} />
    </SettingsSection>
  );
}

function DisconnectModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [forget, setForget] = useState(false);
  const m = useMutation({
    mutationFn: () => api.delete<SlackState>(`/integrations/slack${forget ? "?forget=true" : ""}`),
    onSuccess: (r) => {
      qc.setQueryData(KEY, r);
      void qc.invalidateQueries({ queryKey: ["integrations"] });
      toast.ok("Slack disconnected");
      onClose();
    },
    onError: (e) => toast.error((e as Error).message),
  });
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Disconnect Slack?"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="danger" loading={m.isPending} onClick={() => m.mutate()}>Disconnect Slack</Button>
        </>
      }
    >
      <p className="text-sm leading-relaxed text-ink-2">
        Nookling stops posting to Slack, and replies in existing threads no longer reach customers. You can install the app again at any time.
      </p>
      <label className="mt-4 flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-0.5 accent-[var(--color-pine)]" checked={forget} onChange={(e) => setForget(e.target.checked)} />
        <span>Also remove the app credentials and channel choices</span>
      </label>
    </Modal>
  );
}

/* ── Channels per event ── */

function ChannelsSection({ s }: { s: SlackState }) {
  const qc = useQueryClient();
  const channelsQ = useQuery({ queryKey: [...KEY, "channels"], queryFn: () => api.get<{ channels: SlackChannel[] }>("/integrations/slack/channels") });
  const [draft, setDraft] = useState<Partial<Record<Kind, Channel | null>>>(s.channels);
  const [testChannel, setTestChannel] = useState("");
  const [warnings, setWarnings] = useState<string[]>([]);
  useEffect(() => setDraft(s.channels), [s.channels]);

  const list = channelsQ.data?.channels ?? [];
  const byId = new Map(list.map((c) => [c.id, c]));
  const kinds = Object.keys(s.events) as Kind[];
  const dirty = kinds.some((k) => (draft[k]?.id ?? "") !== (s.channels[k]?.id ?? ""));
  const routed = [...new Map(kinds.map((k) => s.channels[k]).filter((c): c is Channel => Boolean(c)).map((c) => [c.id, c])).values()];

  const save = useMutation({
    mutationFn: () =>
      api.put<SlackState & { warnings: string[] }>("/integrations/slack/channels", {
        channels: Object.fromEntries(kinds.map((k) => [k, draft[k] ? { id: draft[k]!.id, name: draft[k]!.name } : null])),
      }),
    onSuccess: (r) => {
      setWarnings(r.warnings);
      const { warnings: _w, ...rest } = r;
      qc.setQueryData(KEY, rest);
      toast.ok("Channels saved");
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const test = useMutation({
    mutationFn: (channelId: string) => api.post("/integrations/slack/test", { channelId }),
    onSuccess: () => toast.ok("Test message sent"),
    onError: (e) => toast.error((e as Error).message),
  });
  const testTarget = testChannel || routed[0]?.id || "";

  return (
    <>
      <SettingsSection
        title="Notifications"
        description={
          <>
            Pick a channel for each kind of update. The app joins public channels by itself; for a private channel, type{" "}
            <code className="font-mono text-[12px]">/invite @Nookling</code> in it first.
          </>
        }
        footer={
          <>
            <Button variant="ghost" size="sm" className="mr-auto" onClick={() => void channelsQ.refetch()} disabled={channelsQ.isFetching}>
              <RefreshCw className={cx(channelsQ.isFetching && "animate-spin")} /> Refresh channel list
            </Button>
            <Button variant="primary" onClick={() => save.mutate()} loading={save.isPending} disabled={!dirty}>Save channels</Button>
          </>
        }
      >
        {channelsQ.error ? <ErrorText error={channelsQ.error} /> : null}
        <List inset={false} className="rounded-lg border border-line">
          {kinds.map((k) => {
            const value = draft[k]?.id ?? "";
            const missing = value && list.length > 0 && !byId.has(value);
            return (
              <ListRow key={k} className="flex-wrap px-4 sm:flex-nowrap">
                <div className="min-w-0 flex-1">
                  <label htmlFor={`slack-${k}`} className="block text-sm font-medium">{s.events[k]}</label>
                  <p className="text-[13px] leading-snug text-muted">{EVENT_HINTS[k]}</p>
                </div>
                <Select
                  id={`slack-${k}`}
                  className="sm:w-52"
                  value={value}
                  disabled={channelsQ.isLoading}
                  onChange={(e) => {
                    const ch = byId.get(e.target.value);
                    setDraft((d) => ({ ...d, [k]: ch ? { id: ch.id, name: ch.name } : null }));
                  }}
                >
                  <option value="">{channelsQ.isLoading ? "Loading channels…" : "Don't post"}</option>
                  {missing && <option value={value}>#{draft[k]!.name} (not found)</option>}
                  {list.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.isPrivate ? "🔒 " : "#"}{c.name}
                    </option>
                  ))}
                </Select>
              </ListRow>
            );
          })}
        </List>
        {warnings.map((w) => (
          <Notice key={w} tone="brass">{w}</Notice>
        ))}
      </SettingsSection>

      <SettingsSection title="Send a test message" description="Check that the app can post to a channel.">
        <div className="flex gap-2">
          <Select aria-label="Channel for the test message" value={testTarget} onChange={(e) => setTestChannel(e.target.value)} className="flex-1">
            <option value="" disabled>Choose a channel</option>
            {(list.length ? list : routed.map((c) => ({ ...c, isPrivate: false }))).map((c) => (
              <option key={c.id} value={c.id}>{"isPrivate" in c && c.isPrivate ? "🔒 " : "#"}{c.name}</option>
            ))}
          </Select>
          <Button onClick={() => test.mutate(testTarget)} loading={test.isPending} disabled={!testTarget}>Send test message</Button>
        </div>
        <p className="flex items-center gap-1.5 text-[13px] text-muted">
          <Lock className="size-3.5 shrink-0" /> Replies in conversation threads are sent as the teammate whose Slack email matches their Nookling account.
        </p>
      </SettingsSection>
    </>
  );
}

/* ── Page ── */

export function SlackSettings() {
  const q = useQuery({ queryKey: KEY, queryFn: () => api.get<SlackState>("/integrations/slack") });
  const [params, setParams] = useSearchParams();
  const qc = useQueryClient();
  const error = params.get("error");

  useEffect(() => {
    if (params.get("connected")) {
      toast.ok("Slack connected");
      void qc.invalidateQueries({ queryKey: ["integrations"] });
      setParams((p) => {
        p.delete("connected");
        return p;
      }, { replace: true });
    }
  }, [params, setParams, qc]);

  if (q.isLoading || q.error || !q.data)
    return (
      <SettingsPage title="Slack" subtitle={intro} back={back}>
        {q.isLoading ? <PageLoader /> : <ErrorText error={q.error} />}
      </SettingsPage>
    );
  const s = q.data;

  return (
    <SettingsPage
      title="Slack"
      subtitle={intro}
      back={back}
      actions={s.connected ? <StatusPill tone="success">Connected</StatusPill> : <StatusPill>Not connected</StatusPill>}
    >
      {error && <Notice>{OAUTH_ERRORS[error] ?? `Slack couldn't be connected (${error}). Check the app credentials and try again.`}</Notice>}
      {s.connected ? (
        <>
          <InstallStep s={s} />
          <ChannelsSection s={s} />
          <ManifestStep s={s} />
          <CredentialsStep s={s} />
          <DisconnectSection />
        </>
      ) : (
        <>
          <ManifestStep s={s} />
          <CredentialsStep s={s} />
          <InstallStep s={s} />
        </>
      )}
    </SettingsPage>
  );
}
