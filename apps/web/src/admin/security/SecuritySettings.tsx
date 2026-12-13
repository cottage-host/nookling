import { useEffect, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Copy, ShieldCheck, XCircle } from "lucide-react";
import { Callout, Card, Panel, PanelBody, PanelHeader, SettingsPage, SettingsSection } from "@/components/kit";
import { api, ApiError } from "@/lib/api";
import { useMe } from "@/lib/session";
import { Button, EmptyState, Field, Input, PageLoader, Select, Toggle, toast } from "@/components/ui";

/* Mirrors `sso` in apps/server/src/lib/settings.ts (secrets are write-only). */
type Base = {
  enabled: boolean;
  issuer: string;
  clientId: string;
  clientSecret: string;
  clientSecretSet: boolean;
  scopes: string;
  buttonLabel: string;
  allowedDomains: string[];
  trustUnverifiedEmail: boolean;
};
type TeamSso = Base & { jitProvisioning: boolean; defaultRole: "admin" | "agent"; adminGroupClaim: string; adminGroupValue: string; requireSso: boolean };
type PortalSso = Base & { ssoOnly: boolean };
type SsoConfig = { team: TeamSso; portal: PortalSso; redirectUris: { team: string; portal: string }; passwordLoginOverride: boolean };
type TestResult =
  | { ok: true; issuer: string; authorizationEndpoint: string | null; tokenEndpoint: string | null; userinfoEndpoint: string | null; endSessionEndpoint: string | null; supportsPkce: boolean | null }
  | { ok: false; error: string };

function CopyField({ label, value, hint }: { label: string; value: string; hint?: ReactNode }) {
  return (
    <div>
      <span className="mb-1.5 block text-[13px] font-medium text-ink-2">{label}</span>
      <div className="flex gap-2">
        <Input readOnly value={value} className="font-mono text-[13px]" onFocus={(e) => e.currentTarget.select()} aria-label={label} />
        <Button type="button" onClick={() => { void navigator.clipboard.writeText(value); toast.ok("Copied"); }}>
          <Copy /> Copy
        </Button>
      </div>
      {hint && <span className="mt-1 block text-xs text-muted">{hint}</span>}
    </div>
  );
}

function TestOutcome({ result }: { result: TestResult }) {
  if (!result.ok)
    return (
      <Callout tone="danger" icon={<XCircle />}>
        Discovery failed: {result.error}
      </Callout>
    );
  const rows: [string, string | null][] = [
    ["Issuer", result.issuer],
    ["Authorization", result.authorizationEndpoint],
    ["Token", result.tokenEndpoint],
    ["User info", result.userinfoEndpoint],
    ["Sign-out", result.endSessionEndpoint],
  ];
  return (
    <Callout tone="success" icon={<CheckCircle2 />} title="Connected to the identity provider">
      <dl className="mt-1.5 grid grid-cols-[100px_1fr] gap-x-3 gap-y-1 text-[13px]">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-muted">{k}</dt>
            <dd className="truncate font-mono text-[12px]" title={v ?? undefined}>{v ?? "Not advertised"}</dd>
          </div>
        ))}
      </dl>
      {result.supportsPkce === false && <p className="mt-2 text-[13px] text-danger">This provider doesn't advertise PKCE (S256). Sign-in may fail.</p>}
    </Callout>
  );
}

/** Provider fields shared by both configurations. */
function ProviderFields<T extends Base>({ draft, set, redirectUri, idPrefix }: { draft: T; set: (p: Partial<T>) => void; redirectUri: string; idPrefix: string }) {
  const [replacing, setReplacing] = useState(false);
  const [domains, setDomains] = useState(draft.allowedDomains.join(", "));
  const test = useMutation({ mutationFn: () => api.post<TestResult>("/auth/sso/test", { issuer: draft.issuer }) });
  useEffect(() => setReplacing(false), [draft.clientSecretSet]);
  return (
    <>
      <CopyField label="Redirect URI" value={redirectUri} hint="Register this exact URL as an allowed redirect (callback) URI in your identity provider." />
      <Field label="Issuer URL" hint="The provider's base URL. We read its /.well-known/openid-configuration.">
        <div className="flex gap-2">
          <Input value={draft.issuer} onChange={(e) => { set({ issuer: e.target.value } as Partial<T>); test.reset(); }} placeholder="https://auth.example.com/application/o/nookling" />
          <Button type="button" onClick={() => test.mutate()} loading={test.isPending} disabled={!draft.issuer.trim()}>Test connection</Button>
        </div>
      </Field>
      {test.error && <Callout tone="danger">{(test.error as Error).message}</Callout>}
      {test.data && <TestOutcome result={test.data} />}
      <Field label="Client ID"><Input id={`${idPrefix}-client-id`} value={draft.clientId} onChange={(e) => set({ clientId: e.target.value } as Partial<T>)} autoComplete="off" /></Field>
      <Field label="Client secret" hint={draft.clientSecretSet && !replacing ? "Stored securely. It's never shown again." : "Leave empty for public clients."}>
        {draft.clientSecretSet && !replacing ? (
          <div className="flex items-center gap-2">
            <span className="flex h-9 flex-1 items-center rounded-lg border border-line-2 bg-paper px-3 font-mono text-sm text-muted">••••••••  set</span>
            <Button type="button" onClick={() => setReplacing(true)}>Replace</Button>
          </div>
        ) : (
          <div className="flex gap-2">
            <Input type="password" value={draft.clientSecret} onChange={(e) => set({ clientSecret: e.target.value } as Partial<T>)} autoComplete="new-password" placeholder={draft.clientSecretSet ? "New client secret" : ""} />
            {draft.clientSecretSet && <Button type="button" variant="ghost" onClick={() => { setReplacing(false); set({ clientSecret: "" } as Partial<T>); }}>Cancel</Button>}
          </div>
        )}
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Scopes" hint="Space-separated. openid is always included."><Input value={draft.scopes} onChange={(e) => set({ scopes: e.target.value } as Partial<T>)} /></Field>
        <Field label="Button label"><Input value={draft.buttonLabel} onChange={(e) => set({ buttonLabel: e.target.value } as Partial<T>)} /></Field>
      </div>
      <Field label="Allowed email domains" hint="Comma-separated, e.g. acme.com, acme.io. Leave empty to allow any domain your provider signs in.">
        <Input
          value={domains}
          onChange={(e) => {
            setDomains(e.target.value);
            set({ allowedDomains: e.target.value.split(/[\s,]+/).map((d) => d.trim()).filter(Boolean) } as Partial<T>);
          }}
          placeholder="acme.com"
        />
      </Field>
    </>
  );
}

function useSsoSection<K extends "team" | "portal">(kind: K, data: SsoConfig | undefined) {
  const qc = useQueryClient();
  const [draft, setDraft] = useState<SsoConfig[K] | null>(null);
  useEffect(() => {
    if (data && !draft) setDraft(data[kind]);
  }, [data, draft, kind]);
  const save = useMutation({
    mutationFn: (value: SsoConfig[K]) => {
      const { clientSecretSet: _ignored, ...body } = value;
      return api.put<{ value: SsoConfig[K] }>(`/auth/sso/config/${kind}`, body);
    },
    onSuccess: (r) => {
      setDraft(r.value);
      void qc.invalidateQueries({ queryKey: ["sso"] });
      toast.ok("Single sign-on saved");
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const set = (patch: Partial<SsoConfig[K]>) => setDraft((d) => (d ? { ...d, ...patch } : d));
  return { draft, set, save };
}

export function SecuritySettings() {
  const { data: me } = useMe();
  const q = useQuery({ queryKey: ["sso", "config"], queryFn: () => api.get<SsoConfig>("/auth/sso/config"), retry: false });
  const team = useSsoSection("team", q.data);
  const portal = useSsoSection("portal", q.data);

  if (q.error instanceof ApiError && q.error.status === 403)
    return (
      <Panel className="flex-1">
        <PanelHeader title="Security" />
        <PanelBody>
          <EmptyState icon={<ShieldCheck className="size-8" />} title="Only admins can change security settings" body="Ask an admin or the workspace owner to set up single sign-on." />
        </PanelBody>
      </Panel>
    );
  if (!q.data || !team.draft || !portal.draft)
    return (
      <Panel className="flex-1">
        <PanelHeader title="Security" />
        <PageLoader />
      </Panel>
    );
  const t = team.draft;
  const p = portal.draft;
  const isOwner = me?.user?.role === "owner";

  return (
    <SettingsPage title="Security" subtitle="Single sign-on for your team and your customers, over OpenID Connect.">
      <SettingsSection
        title="Team single sign-on"
        description="Let teammates sign in to the admin with your identity provider over OpenID Connect: Authentik, Keycloak, Pocket ID, Authelia, Zitadel, Google Workspace, Microsoft Entra and others."
        footer={<Button variant="primary" onClick={() => team.save.mutate(t)} loading={team.save.isPending}>Save team SSO</Button>}
      >
        <Card padded={false}><div className="px-4">
          <Toggle label="Enable team SSO" description={`Shows a "${t.buttonLabel || "Sign in with SSO"}" button on the admin sign-in page.`} checked={t.enabled} onChange={(v) => team.set({ enabled: v })} />
        </div></Card>
        <ProviderFields draft={t} set={team.set} redirectUri={q.data.redirectUris.team} idPrefix="team" />
        <Card padded={false}><div className="divide-y divide-line px-4">
          <Toggle
            label="Trust unverified emails from this provider"
            description="Only turn this on if your provider doesn't send email_verified (Microsoft Entra, for example) and you control every email address in it."
            checked={t.trustUnverifiedEmail}
            onChange={(v) => team.set({ trustUnverifiedEmail: v })}
          />
          <Toggle
            label="Create accounts on first sign-in"
            description="Anyone your provider signs in (within the allowed domains) becomes a teammate. When off, only existing teammates can use SSO; they're matched by email."
            checked={t.jitProvisioning}
            onChange={(v) => team.set({ jitProvisioning: v })}
          />
          {t.jitProvisioning && (
            <div className="py-3">
              <Field label="Role for new teammates">
                <Select value={t.defaultRole} onChange={(e) => team.set({ defaultRole: e.target.value as "admin" | "agent" })} className="max-w-48">
                  <option value="agent">Agent</option>
                  <option value="admin">Admin</option>
                </Select>
              </Field>
            </div>
          )}
        </div></Card>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Groups claim" hint="Optional, e.g. groups or roles."><Input value={t.adminGroupClaim} onChange={(e) => team.set({ adminGroupClaim: e.target.value })} placeholder="groups" /></Field>
          <Field label="Admin group" hint="Checked at every sign-in: members become admins, everyone else becomes an agent. The owner is never changed."><Input value={t.adminGroupValue} onChange={(e) => team.set({ adminGroupValue: e.target.value })} placeholder="nookling-admins" /></Field>
        </div>
        <Card padded={false}><div className="px-4">
          <Toggle
            label="Require SSO"
            description="Turns off password sign-in for every teammate except the owner, who keeps password access in case the provider breaks."
            checked={t.requireSso}
            onChange={(v) => team.set({ requireSso: v })}
          />
        </div></Card>
        {t.requireSso && (
          <Callout tone="warning">
            {isOwner ? "Keep your owner password somewhere safe. " : ""}
            To recover from a broken provider, start the server with <code className="rounded bg-ink/5 px-1 font-mono text-[12px]">ALLOW_PASSWORD_LOGIN=true</code>.
            {q.data.passwordLoginOverride && <strong className="mt-1 block text-ink">ALLOW_PASSWORD_LOGIN is set right now, so password sign-in is still on for everyone.</strong>}
          </Callout>
        )}
      </SettingsSection>

      <SettingsSection
        title="Portal single sign-on"
        description="Let customers sign in to your public portal with your own identity provider, such as the one behind your product. Their portal account is matched or created by verified email."
        footer={<Button variant="primary" onClick={() => portal.save.mutate(p)} loading={portal.save.isPending}>Save portal SSO</Button>}
      >
        <Card padded={false}><div className="px-4">
          <Toggle label="Enable portal SSO" description={`Shows a "${p.buttonLabel || "Sign in with SSO"}" button on the portal sign-in page.`} checked={p.enabled} onChange={(v) => portal.set({ enabled: v })} />
        </div></Card>
        <ProviderFields draft={p} set={portal.set} redirectUri={q.data.redirectUris.portal} idPrefix="portal" />
        <Card padded={false}><div className="divide-y divide-line px-4">
          <Toggle
            label="Trust unverified emails from this provider"
            description="Only if your provider doesn't send email_verified and verifies addresses some other way."
            checked={p.trustUnverifiedEmail}
            onChange={(v) => portal.set({ trustUnverifiedEmail: v })}
          />
          <Toggle
            label="SSO only"
            description="Hide email links and passwords on the portal sign-in page, so customers can only sign in through your provider."
            checked={p.ssoOnly}
            onChange={(v) => portal.set({ ssoOnly: v })}
          />
        </div></Card>
      </SettingsSection>
    </SettingsPage>
  );
}
