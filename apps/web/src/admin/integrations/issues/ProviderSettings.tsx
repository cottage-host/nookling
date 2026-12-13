import { useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Copy, RefreshCw, XCircle } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { ago, dateTime } from "@/lib/format";
import { Button, Field, Input, PageLoader, Select, Toggle, toast } from "@/components/ui";
import { Callout, List, ListRow, SettingsPage, SettingsSection, StatusPill } from "@/components/kit";
import { useStatuses } from "@/portal/feedback/lib";
import { STATE_LABEL, issueKeys, type IssueState, type ProviderId, type ProviderSettingsData, type Target } from "./api";

/** Provider-specific copy and help for the shared settings page. */
export type ProviderCopy = {
  id: ProviderId;
  name: string;
  intro: ReactNode;
  tokenLabel: string;
  tokenPlaceholder: string;
  tokenHelp: ReactNode;
  targetLabel: string;
  targetHint: string;
  webhookHelp: ReactNode;
  /** Which normalized states this tracker produces, with how they arise. */
  states: { state: IssueState; when: string }[];
};

function CopyField({ label, value, hint, secret }: { label: string; value: string; hint?: ReactNode; secret?: boolean }) {
  const [shown, setShown] = useState(!secret);
  return (
    <div>
      <span className="mb-1.5 block text-[13px] font-medium text-ink-2">{label}</span>
      <div className="flex gap-2">
        <Input readOnly type={shown ? "text" : "password"} value={value} className="font-mono text-[13px]" onFocus={(e) => e.currentTarget.select()} aria-label={label} />
        {secret && <Button type="button" variant="ghost" onClick={() => setShown((s) => !s)}>{shown ? "Hide" : "Show"}</Button>}
        <Button type="button" onClick={() => { void navigator.clipboard.writeText(value); toast.ok("Copied"); }}>
          <Copy /> Copy
        </Button>
      </div>
      {hint && <span className="mt-1 block text-xs text-muted">{hint}</span>}
    </div>
  );
}

function Outcome({ ok, children }: { ok: boolean; children: ReactNode }) {
  return ok ? <Callout tone="success" icon={<CheckCircle2 />}>{children}</Callout> : <Callout tone="danger" icon={<XCircle />}>{children}</Callout>;
}

const back = { to: "/admin/settings/integrations", label: "Integrations" };
type TestMutation = ReturnType<typeof useTest>;
const useTest = (id: ProviderId) =>
  useMutation({ mutationFn: (t?: string) => api.post<{ ok: true; account: string } | { ok: false; error: string }>(`/integrations/${id}/test`, t ? { token: t } : {}) });

/** Settings → Integrations → GitHub / Linear. */
export function ProviderSettings({ copy }: { copy: ProviderCopy }) {
  const p = copy.id;
  const qc = useQueryClient();
  const q = useQuery({ queryKey: issueKeys.settings(p), queryFn: () => api.get<ProviderSettingsData>(`/integrations/${p}`), retry: false });
  const save = useMutation({
    mutationFn: (patch: Record<string, unknown>) => api.put<ProviderSettingsData>(`/integrations/${p}`, patch),
    onSuccess: (d) => {
      qc.setQueryData(issueKeys.settings(p), d);
      void qc.invalidateQueries({ queryKey: issueKeys.all });
    },
    onError: (e) => toast.error((e as Error).message),
  });

  const test = useTest(p);

  if (q.error instanceof ApiError && q.error.status === 403)
    return (
      <SettingsPage title={copy.name} back={back}>
        <Callout tone="info">Only admins can manage integrations.</Callout>
      </SettingsPage>
    );
  if (!q.data)
    return (
      <SettingsPage title={copy.name} back={back}>
        <PageLoader />
      </SettingsPage>
    );
  const d = q.data;

  return (
    <SettingsPage
      title={copy.name}
      subtitle={copy.intro}
      back={back}
      actions={d.connected ? <StatusPill tone="success">Connected</StatusPill> : <StatusPill>Not connected</StatusPill>}
    >
      <ConnectionSection copy={copy} d={d} save={save} test={test} />
      {d.connected && <TargetSection copy={copy} d={d} onSave={(defaultTarget) => save.mutate({ defaultTarget }, { onSuccess: () => toast.ok(`New issues go to ${defaultTarget?.name ?? "…"}`) })} />}
      <WebhookSection copy={copy} d={d} save={save} />
      <StatusSection copy={copy} d={d} save={save} />
      {d.connected && <PollSection copy={copy} d={d} save={save} />}
      {d.connected && <DisconnectSection copy={copy} test={test} />}
    </SettingsPage>
  );
}

type SaveMutation = ReturnType<typeof useMutation<ProviderSettingsData, Error, Record<string, unknown>>>;

function DisconnectSection({ copy, test }: { copy: ProviderCopy; test: TestMutation }) {
  const qc = useQueryClient();
  const disconnect = useMutation({
    mutationFn: () => api.delete<ProviderSettingsData>(`/integrations/${copy.id}`),
    onSuccess: (r) => {
      qc.setQueryData(issueKeys.settings(copy.id), r);
      void qc.invalidateQueries({ queryKey: issueKeys.all });
      test.reset();
      toast.ok(`${copy.name} disconnected`);
    },
    onError: (e) => toast.error((e as Error).message),
  });
  return (
    <SettingsSection tone="danger" title={`Disconnect ${copy.name}`} description="Linked issues stay on posts and conversations but stop syncing until you connect again.">
      <div>
        <Button
          variant="danger"
          loading={disconnect.isPending}
          onClick={() => confirm(`Disconnect ${copy.name}? Linked issues stay on posts and conversations but stop syncing until you connect again.`) && disconnect.mutate()}
        >
          Disconnect
        </Button>
      </div>
    </SettingsSection>
  );
}

function ConnectionSection({ copy, d, save, test }: { copy: ProviderCopy; d: ProviderSettingsData; save: SaveMutation; test: TestMutation }) {
  const [replacing, setReplacing] = useState(false);
  const [token, setToken] = useState("");
  const connect = () =>
    save.mutate(
      { token: token.trim() },
      {
        onSuccess: (r) => {
          setToken("");
          setReplacing(false);
          test.reset();
          toast.ok(`Connected as ${r.account}`);
        },
      },
    );

  return (
    <SettingsSection title="Connection" description={copy.tokenHelp}>
      {d.connected && !replacing ? (
        <>
          <List inset={false} className="rounded-lg border border-line">
            <ListRow className="px-4">
              <div className="min-w-0 flex-1">
                <p className="font-medium text-ink">Connected as {d.account}</p>
                <p className="mt-0.5 text-[13px] text-muted">
                  {copy.tokenLabel} ending in <span className="font-mono">{d.tokenHint?.replace("…", "")}</span>
                  {d.connectedAt && <> · added <span title={dateTime(d.connectedAt)}>{ago(d.connectedAt)}</span></>}
                </p>
              </div>
              <StatusPill tone="success">Connected</StatusPill>
            </ListRow>
          </List>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => test.mutate(undefined)} loading={test.isPending}>Test connection</Button>
            <Button variant="ghost" onClick={() => { setReplacing(true); test.reset(); }}>Replace {copy.tokenLabel.toLowerCase()}</Button>
          </div>
        </>
      ) : (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (token.trim()) connect();
          }}
        >
          <Field label={copy.tokenLabel} hint="Stored on your server and never shown again.">
            <Input type="password" autoComplete="off" value={token} onChange={(e) => { setToken(e.target.value); test.reset(); }} placeholder={copy.tokenPlaceholder} className="font-mono text-[13px]" />
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="primary" loading={save.isPending} disabled={!token.trim()}>Connect {copy.name}</Button>
            <Button type="button" onClick={() => test.mutate(token.trim())} loading={test.isPending} disabled={!token.trim()}>Test {copy.tokenLabel.toLowerCase()}</Button>
            {replacing && <Button type="button" variant="ghost" onClick={() => { setReplacing(false); setToken(""); test.reset(); }}>Cancel</Button>}
          </div>
        </form>
      )}
      {test.data && (test.data.ok ? <Outcome ok>Works. Signed in to {copy.name} as {test.data.account}.</Outcome> : <Outcome ok={false}>{test.data.error}</Outcome>)}
      {test.error && <Outcome ok={false}>{(test.error as Error).message}</Outcome>}
    </SettingsSection>
  );
}

function TargetSection({ copy, d, onSave }: { copy: ProviderCopy; d: ProviderSettingsData; onSave: (t: Target | null) => void }) {
  const targets = useQuery({ queryKey: ["issue-links", "admin-targets", copy.id, d.tokenHint], queryFn: () => api.get<{ targets: Target[] }>(`/integrations/${copy.id}/targets`), retry: false });
  return (
    <SettingsSection title={`Default ${copy.targetLabel.toLowerCase()}`} description={copy.targetHint}>
      <Field label={copy.targetLabel} error={targets.error ? (targets.error as Error).message : null}>
        <Select
          value={d.defaultTarget?.id ?? ""}
          disabled={targets.isLoading}
          onChange={(e) => {
            const t = targets.data?.targets.find((x) => x.id === e.target.value) ?? null;
            onSave(t);
          }}
        >
          <option value="">{targets.isLoading ? "Loading…" : `Choose a ${copy.targetLabel.toLowerCase()}`}</option>
          {d.defaultTarget && !targets.data?.targets.some((t) => t.id === d.defaultTarget!.id) && <option value={d.defaultTarget.id}>{d.defaultTarget.name}</option>}
          {targets.data?.targets.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </Select>
      </Field>
      {targets.data && targets.data.targets.length === 0 && <p className="text-[13px] text-muted">The {copy.tokenLabel.toLowerCase()} can't see any {copy.id === "github" ? "repositories with issues turned on" : "teams"}. Check its access, then reload this page.</p>}
    </SettingsSection>
  );
}

function WebhookSection({ copy, d, save }: { copy: ProviderCopy; d: ProviderSettingsData; save: SaveMutation }) {
  const qc = useQueryClient();
  const [secret, setSecret] = useState("");
  const [replacing, setReplacing] = useState(false);
  const rotate = useMutation({
    mutationFn: () => api.post<ProviderSettingsData>(`/integrations/${copy.id}/webhook-secret`),
    onSuccess: (r) => {
      qc.setQueryData(issueKeys.settings(copy.id), r);
      toast.ok("New secret generated. Update it in GitHub.");
    },
    onError: (e) => toast.error((e as Error).message),
  });
  return (
    <SettingsSection title="Webhook" description={copy.webhookHelp}>
      <CopyField label="Payload URL" value={d.webhookUrl} hint={d.webhookUrl.startsWith("http://localhost") ? "This is a local address. The tracker can't reach it, so changes arrive through the 10-minute check instead." : undefined} />
      {copy.id === "github" ? (
        <>
          <CopyField label="Secret" value={d.webhookSecret} secret hint="Paste this into the webhook's Secret field. Deliveries without a matching signature are rejected." />
          <Button variant="ghost" size="sm" loading={rotate.isPending} onClick={() => confirm("Generate a new secret? Deliveries fail until you paste it into GitHub.") && rotate.mutate()}>
            <RefreshCw /> Generate a new secret
          </Button>
        </>
      ) : d.webhookSecretSet && !replacing ? (
        <Field label="Signing secret" hint="Stored on your server. Deliveries without a matching Linear-Signature are rejected.">
          <div className="flex items-center gap-2">
            <span className="flex h-9 flex-1 items-center rounded-lg border border-line-2 bg-paper px-3 font-mono text-sm text-muted">••••••••  set</span>
            <Button type="button" onClick={() => setReplacing(true)}>Replace</Button>
          </div>
        </Field>
      ) : (
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate({ webhookSecret: secret.trim() }, { onSuccess: () => { setSecret(""); setReplacing(false); toast.ok("Signing secret saved"); } });
          }}
        >
          <Field label="Signing secret" hint="Linear shows it after you create the webhook.">
            <div className="flex gap-2">
              <Input type="password" autoComplete="off" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder="lin_wh_…" className="font-mono text-[13px]" />
              <Button type="submit" disabled={!secret.trim()} loading={save.isPending}>Save secret</Button>
              {replacing && <Button type="button" variant="ghost" onClick={() => setReplacing(false)}>Cancel</Button>}
            </div>
          </Field>
        </form>
      )}
    </SettingsSection>
  );
}

function StatusSection({ copy, d, save }: { copy: ProviderCopy; d: ProviderSettingsData; save: SaveMutation }) {
  const statuses = useStatuses();
  return (
    <SettingsSection
      title="Status sync"
      description="When a linked issue changes, move the feedback post. Voters and followers get the usual status email and notification. A post moves to the done status only once every issue linked to it is closed."
    >
      <List inset={false} className="rounded-lg border border-line">
        {copy.states.map(({ state, when }) => (
          <ListRow key={state} className="flex-wrap px-4 sm:flex-nowrap">
            <div className="min-w-0 flex-1">
              <p className="font-medium text-ink">{STATE_LABEL[state]}</p>
              <p className="text-[13px] text-muted">{when}</p>
            </div>
            <Select
              aria-label={`Post status when the issue is ${STATE_LABEL[state].toLowerCase()}`}
              className="sm:w-52"
              value={d.statusMap[state] ?? ""}
              onChange={(e) => save.mutate({ statusMap: { [state]: e.target.value || null } }, { onSuccess: () => toast.ok("Status sync saved") })}
            >
              <option value="">Leave the post as is</option>
              {statuses.data?.map((s) => <option key={s.id} value={s.id}>Mark post {s.name}</option>)}
            </Select>
          </ListRow>
        ))}
      </List>
      <div className="rounded-lg border border-line px-4">
        <Toggle
          label="Add a note to linked conversations when the issue closes"
          description="An internal note, so whoever owns the conversation can tell the customer."
          checked={d.noteOnClose}
          onChange={(v) => save.mutate({ noteOnClose: v })}
        />
      </div>
    </SettingsSection>
  );
}

function PollSection({ copy, d, save }: { copy: ProviderCopy; d: ProviderSettingsData; save: SaveMutation }) {
  const qc = useQueryClient();
  const sync = useMutation({
    mutationFn: () => api.post<{ checked: number; changed: number }>(`/integrations/${copy.id}/sync`),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: issueKeys.all });
      toast.ok(r.checked ? `Checked ${r.checked} ${r.checked === 1 ? "issue" : "issues"}, ${r.changed} changed` : "No linked issues to check yet");
    },
    onError: (e) => toast.error((e as Error).message),
  });
  return (
    <SettingsSection title="Background check" description="For servers the tracker can't reach. Webhooks are faster; this catches anything they miss.">
      <div className="rounded-lg border border-line px-4">
        <Toggle label="Check linked issues every 10 minutes" checked={d.poll} onChange={(v) => save.mutate({ poll: v })} />
      </div>
      <div className="flex items-center gap-3">
        <Button onClick={() => sync.mutate()} loading={sync.isPending}><RefreshCw /> Check now</Button>
        <span className="text-[13px] text-muted">{d.lastSyncAt ? <>Last checked <span title={dateTime(d.lastSyncAt)}>{ago(d.lastSyncAt)}</span></> : "Not checked yet"}</span>
      </div>
    </SettingsSection>
  );
}
