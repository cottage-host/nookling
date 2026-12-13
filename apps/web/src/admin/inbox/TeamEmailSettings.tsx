import { useEffect, useState, type ReactNode } from "react";
import { useNavigate, useParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Trash2 } from "lucide-react";
import { api } from "@/lib/api";
import { ago } from "@/lib/format";
import { Callout, Segmented, SettingsPage, SettingsSection } from "@/components/kit";
import { Button, Field, Input, Modal, PageLoader, Select, Toggle, toast } from "@/components/ui";
import { useTeams } from "./hooks";

/** Mirrors mailboxDTO in apps/server/src/services/email/mailboxes.ts (passwords are write-only). */
type MailboxDTO = {
  id: string;
  address: string;
  fromName: string | null;
  imap: { enabled: boolean; host: string | null; port: number; secure: boolean; user: string | null; hasPassword: boolean; folder: string; checkedAt: string | null; error: string | null };
  smtp: { own: boolean; host: string | null; port: number; secure: boolean; user: string | null; hasPassword: boolean; error: string | null };
};

type Draft = {
  address: string;
  fromName: string;
  imap: { enabled: boolean; host: string; port: number; secure: boolean; user: string; password: string | null; folder: string };
  smtp: { own: boolean; host: string; port: number; secure: boolean; user: string; password: string | null };
};

const toDraft = (m: MailboxDTO | null): Draft => ({
  address: m?.address ?? "",
  fromName: m?.fromName ?? "",
  // `password: null` means "keep the saved one"; a string replaces it.
  imap: { enabled: m?.imap.enabled ?? true, host: m?.imap.host ?? "", port: m?.imap.port ?? 993, secure: m?.imap.secure ?? true, user: m?.imap.user ?? "", password: m?.imap.hasPassword ? null : "", folder: m?.imap.folder ?? "INBOX" },
  smtp: { own: m?.smtp.own ?? false, host: m?.smtp.host ?? "", port: m?.smtp.port ?? 587, secure: m?.smtp.secure ?? false, user: m?.smtp.user ?? "", password: m?.smtp.hasPassword ? null : "" },
});

const toInput = (d: Draft) => ({
  address: d.address,
  fromName: d.fromName || null,
  imap: { ...d.imap, host: d.imap.host || null, user: d.imap.user || null, ...(d.imap.password === null ? { password: undefined } : {}) },
  smtp: { ...d.smtp, host: d.smtp.host || null, user: d.smtp.user || null, ...(d.smtp.password === null ? { password: undefined } : {}) },
});

/** Settings → Teams → a team → Email: the team's own address, received over IMAP and sent over SMTP. */
export function TeamEmailSettings() {
  const { teamId } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const team = useTeams().data?.find((t) => t.id === teamId);
  const q = useQuery({
    queryKey: ["teams", teamId, "mailbox"],
    queryFn: () => api.get<{ mailbox: MailboxDTO | null }>(`/teams/${teamId}/mailbox`),
    // Until the first check comes back, so the status below updates by itself.
    refetchInterval: (query) => {
      const m = query.state.data?.mailbox;
      return m?.imap.enabled && !m.imap.checkedAt && !m.imap.error ? 4000 : false;
    },
  });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [removing, setRemoving] = useState(false);
  useEffect(() => {
    if (q.data && !draft) setDraft(toDraft(q.data.mailbox));
  }, [q.data, draft]);

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["teams"] });
    void qc.invalidateQueries({ queryKey: ["settings"] });
  };
  const save = useMutation({
    mutationFn: (d: Draft) => api.put<{ mailbox: MailboxDTO }>(`/teams/${teamId}/mailbox`, toInput(d)),
    onSuccess: (r) => {
      qc.setQueryData(["teams", teamId, "mailbox"], r);
      setDraft(toDraft(r.mailbox));
      refresh();
      toast.ok("Email settings saved");
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const remove = useMutation({
    mutationFn: () => api.delete(`/teams/${teamId}/mailbox`),
    onSuccess: () => {
      refresh();
      toast.ok("Email address removed");
      navigate("/admin/settings/teams");
    },
  });

  const title = team ? `${team.name} email` : "Team email";
  const back = { to: "/admin/settings/teams", label: "Back to teams" };
  if (!draft || !q.data)
    return (
      <SettingsPage title={title} back={back}>
        {q.isError ? <Callout tone="danger">{(q.error as Error).message}</Callout> : <PageLoader />}
      </SettingsPage>
    );
  const saved = q.data.mailbox;
  const setImap = (p: Partial<Draft["imap"]>) => setDraft({ ...draft, imap: { ...draft.imap, ...p } });
  const setSmtp = (p: Partial<Draft["smtp"]>) => setDraft({ ...draft, smtp: { ...draft.smtp, ...p } });

  return (
    <form
      className="flex min-w-0 flex-1"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(draft);
      }}
    >
      <SettingsPage
        title={title}
        subtitle="Email to this address becomes conversations in the team's inbox, and replies go out from it."
        back={back}
        width="narrow"
        actions={<Button type="submit" variant="primary" loading={save.isPending}>Save</Button>}
      >
        <SettingsSection title="Address" description="The address customers write to. Replies to conversations that came in here are sent from it.">
          <Field label="Email address">
            <Input
              type="email"
              required
              value={draft.address}
              placeholder="billing@yourcompany.com"
              onChange={(e) => {
                const address = e.target.value;
                // Most providers log in with the address itself.
                const follow = (u: string) => !u || u === draft.address;
                setDraft({ ...draft, address, imap: { ...draft.imap, user: follow(draft.imap.user) ? address : draft.imap.user }, smtp: { ...draft.smtp, user: follow(draft.smtp.user) ? address : draft.smtp.user } });
              }}
            />
          </Field>
          <Field label="Sender name" hint="Replies show as “Ann from …”. Defaults to the sender name in Settings → Email.">
            <Input value={draft.fromName} onChange={(e) => setDraft({ ...draft, fromName: e.target.value })} placeholder={team?.name} />
          </Field>
        </SettingsSection>

        <SettingsSection
          title="Receiving"
          description={
            <>
              Nookling checks this mailbox over IMAP and turns new email into conversations, then marks it as read. Gmail and Google Workspace need an{" "}
              <a href="https://support.google.com/accounts/answer/185833" target="_blank" rel="noreferrer" className="text-pine hover:underline">app password</a>.
            </>
          }
        >
          <div className="rounded-xl border border-line px-4">
            <Toggle label="Check this mailbox for new email" description="Turn off if your provider forwards mail to the inbound webhook instead." checked={draft.imap.enabled} onChange={(v) => setImap({ enabled: v })} />
          </div>
          {draft.imap.enabled && (
            <>
              <ServerFields
                kind="IMAP"
                host={draft.imap.host}
                port={draft.imap.port}
                secure={draft.imap.secure}
                ports={{ secure: 993, plain: 143 }}
                onChange={setImap}
                hostPlaceholder="imap.yourcompany.com"
              />
              <Field label="Username">
                <Input value={draft.imap.user} onChange={(e) => setImap({ user: e.target.value })} autoComplete="off" />
              </Field>
              <PasswordField value={draft.imap.password} onChange={(password) => setImap({ password })} />
              <Field label="Folder" hint="Where new mail arrives. Usually INBOX.">
                <Input value={draft.imap.folder} onChange={(e) => setImap({ folder: e.target.value })} />
              </Field>
              <TestButton teamId={teamId!} kind="imap" draft={draft} />
              {saved && saved.imap.enabled && <ImapStatus m={saved} />}
            </>
          )}
        </SettingsSection>

        <SettingsSection title="Sending" description="Your own mail server sends as this address directly. The system server sends as its own address, with replies directed here.">
          <Segmented
            label="Send with"
            value={draft.smtp.own ? "own" : "system"}
            onChange={(v) => setSmtp({ own: v === "own", ...(v === "own" && !draft.smtp.user ? { user: draft.address } : {}) })}
            options={[
              { value: "system", label: "System email server" },
              { value: "own", label: "This team's own server" },
            ]}
          />
          {draft.smtp.own ? (
            <>
              <ServerFields kind="SMTP" host={draft.smtp.host} port={draft.smtp.port} secure={draft.smtp.secure} ports={{ secure: 465, plain: 587 }} onChange={setSmtp} hostPlaceholder="smtp.yourcompany.com" />
              <Field label="Username" hint="Leave empty if the server doesn't ask you to sign in.">
                <Input value={draft.smtp.user} onChange={(e) => setSmtp({ user: e.target.value })} autoComplete="off" />
              </Field>
              <PasswordField value={draft.smtp.password} onChange={(password) => setSmtp({ password })} optional />
              <TestButton teamId={teamId!} kind="smtp" draft={draft} />
              {saved?.smtp.own && saved.smtp.error && (
                <Callout tone="danger" title="Sending failed">
                  {saved.smtp.error} Email waits in the queue and is retried.
                </Callout>
              )}
            </>
          ) : (
            <p className="text-[13px] leading-relaxed text-muted">
              Sent from the address in <code className="text-[12px]">SMTP_FROM</code>, with Reply-To set to {draft.address || "this address"}, so customers' replies still reach this inbox. To send as {draft.address || "this address"} itself, use the team's own server.
            </p>
          )}
        </SettingsSection>

        {saved && (
          <SettingsSection title="Remove email address" tone="danger" description="Stops checking this mailbox. Existing conversations stay in the team's inbox; replies to them go out from the system address.">
            <div>
              <Button type="button" variant="danger" onClick={() => setRemoving(true)}>
                <Trash2 /> Remove
              </Button>
            </div>
          </SettingsSection>
        )}
      </SettingsPage>

      <Modal
        open={removing}
        onClose={() => setRemoving(false)}
        title="Remove email address"
        width={420}
        footer={
          <>
            <Button type="button" variant="ghost" onClick={() => setRemoving(false)}>Cancel</Button>
            <Button type="button" variant="danger" loading={remove.isPending} onClick={() => remove.mutate()}>Remove</Button>
          </>
        }
      >
        <p className="text-sm text-ink-2">Nookling stops checking {saved?.address}. The mailbox itself and the email in it aren't touched.</p>
      </Modal>
    </form>
  );
}

function ServerFields({
  kind,
  host,
  port,
  secure,
  ports,
  onChange,
  hostPlaceholder,
}: {
  kind: string;
  host: string;
  port: number;
  secure: boolean;
  ports: { secure: number; plain: number };
  onChange: (p: { host?: string; port?: number; secure?: boolean }) => void;
  hostPlaceholder: string;
}) {
  return (
    <>
      <Field label={`${kind} server`}>
        <Input value={host} onChange={(e) => onChange({ host: e.target.value })} placeholder={hostPlaceholder} autoComplete="off" spellCheck={false} />
      </Field>
      <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_7rem]">
        <Field label="Security">
          <Select
            value={secure ? "tls" : "starttls"}
            onChange={(e) => {
              const next = e.target.value === "tls";
              // Move to the usual port for the choice, unless a custom one is set.
              const usual = port === ports.secure || port === ports.plain;
              onChange({ secure: next, ...(usual ? { port: next ? ports.secure : ports.plain } : {}) });
            }}
          >
            <option value="tls">SSL/TLS (port {ports.secure})</option>
            <option value="starttls">STARTTLS (port {ports.plain})</option>
          </Select>
        </Field>
        <Field label="Port">
          <Input type="number" min={1} max={65535} value={port} onChange={(e) => onChange({ port: Number(e.target.value) })} />
        </Field>
      </div>
    </>
  );
}

/** Saved passwords are never sent back: show that one is set, with a way to replace it. */
function PasswordField({ value, onChange, optional }: { value: string | null; onChange: (v: string | null) => void; optional?: boolean }) {
  const [wasSaved] = useState(value === null);
  return (
    <Field label="Password" hint={value === null ? "Saved securely. It's never shown again." : optional ? "Leave empty if the server doesn't need one." : undefined}>
      {value === null ? (
        <div className="flex items-center gap-2">
          <span className="flex h-9 flex-1 items-center rounded-lg border border-line-2 bg-paper px-3 font-mono text-sm text-muted">••••••••  saved</span>
          <Button type="button" onClick={() => onChange("")}>Replace</Button>
        </div>
      ) : (
        <div className="flex gap-2">
          <Input type="password" value={value} onChange={(e) => onChange(e.target.value)} autoComplete="new-password" required={!optional && !wasSaved} />
          {wasSaved && <Button type="button" variant="ghost" onClick={() => onChange(null)}>Cancel</Button>}
        </div>
      )}
    </Field>
  );
}

/** Tries the settings in the form (not yet saved) against the server. */
function TestButton({ teamId, kind, draft }: { teamId: string; kind: "imap" | "smtp"; draft: Draft }) {
  const test = useMutation({ mutationFn: () => api.post<{ ok: boolean; error: string | null }>(`/teams/${teamId}/mailbox/test`, { kind, settings: toInput(draft) }) });
  // A changed form makes the last result stale.
  const key = JSON.stringify(kind === "imap" ? draft.imap : draft.smtp);
  const [testedKey, setTestedKey] = useState<string | null>(null);
  const result = testedKey === key ? test.data : undefined;
  const error = testedKey === key && test.error ? (test.error as Error).message : null;
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button
        type="button"
        loading={test.isPending}
        onClick={() => {
          setTestedKey(key);
          test.mutate();
        }}
      >
        Test connection
      </Button>
      {result?.ok && (
        <span className="inline-flex items-center gap-1.5 text-[13px] text-pine">
          <CheckCircle2 className="size-4" /> {kind === "imap" ? "Signed in and found the folder." : "The server accepted the sign-in."}
        </span>
      )}
      {(result?.error || error) && <span className="text-[13px] text-danger">{result?.error ?? error}</span>}
    </div>
  );
}

function ImapStatus({ m }: { m: MailboxDTO }) {
  let content: ReactNode;
  if (m.imap.error) content = <Callout tone="danger" title="Can't check this mailbox">{m.imap.error} Nookling keeps retrying.</Callout>;
  else if (m.imap.checkedAt) content = <p className="text-[13px] text-muted">Checked {ago(m.imap.checkedAt)}.</p>;
  else content = <p className="text-[13px] text-muted">Connecting…</p>;
  return content;
}
