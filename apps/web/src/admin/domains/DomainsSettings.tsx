import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, ExternalLink, Globe, MoreHorizontal, Trash2 } from "lucide-react";
import { List, Panel, PanelBody, PanelHeader, SettingsPage, SettingsSection, StatusPill, type Tone } from "@/components/kit";
import { api, ApiError } from "@/lib/api";
import { ago } from "@/lib/format";
import { Button, EmptyState, Field, IconButton, Input, Menu, MenuItem, PageLoader, Select, cx, toast } from "@/components/ui";

/* Mirrors apps/server/src/routes/domains.ts */
type Area = "help" | "portal" | "changelog" | "roadmap" | "status";
type Status = "pending" | "verified" | "misconfigured";
type Check = {
  at: string;
  expected: { cname: string; addresses: string[] };
  found: { cname: string[]; addresses: string[] };
  dnsPointsHere: boolean;
  http: { ok: boolean; url: string | null; error: string | null };
  message: string;
};
type Domain = { id: string; hostname: string; area: Area; status: Status; lastCheck: Check | null; lastCheckedAt: string | null; verifiedAt: string | null; url: string };
type DomainsResponse = { domains: Domain[]; target: { hostname: string; appUrl: string }; trustProxy: boolean };

const areaLabel: Record<Area, string> = { help: "Help center", portal: "Feedback portal", changelog: "Changelog", roadmap: "Roadmap", status: "Status page" };
const areaHint: Record<Area, string> = {
  help: "Articles and collections, at the root of the domain.",
  portal: "Boards and posts, plus the roadmap and changelog unless they have their own domain.",
  changelog: "The changelog, at the root of the domain.",
  roadmap: "The roadmap, at the root of the domain.",
  status: "The status page, at the root of the domain.",
};
const placeholder: Record<Area, string> = { help: "help.acme.com", portal: "feedback.acme.com", changelog: "changes.acme.com", roadmap: "roadmap.acme.com", status: "status.acme.com" };

const isIp = (h: string) => /^\d{1,3}(\.\d{1,3}){3}$/.test(h) || h.includes(":");

export function DomainsSettings() {
  const q = useQuery({ queryKey: ["domains"], queryFn: () => api.get<DomainsResponse>("/domains"), retry: false });
  if (q.error instanceof ApiError && q.error.status === 403)
    return (
      <Panel className="flex-1">
        <PanelHeader title="Custom domains" />
        <PanelBody>
          <EmptyState icon={<Globe className="size-8" />} title="Only admins can manage custom domains" body="Ask an admin to add or change a domain." />
        </PanelBody>
      </Panel>
    );
  if (!q.data)
    return (
      <Panel className="flex-1">
        <PanelHeader title="Custom domains" />
        <PageLoader />
      </Panel>
    );
  const { domains, target } = q.data;

  return (
    <SettingsPage
      title="Custom domains"
      subtitle={<>Serve your public pages on your own hostnames. Your team keeps using {target.appUrl.replace(/^https?:\/\//, "")} for the admin.</>}
    >
      <AddDomain target={target.hostname} />

      <SettingsSection title="Your domains" description="Each domain needs a DNS record pointing to Nookling. Check it once the record is in place." layout="stack">
        {domains.length === 0 ? (
          <p className="text-sm text-muted">No custom domains yet. Add one above, then create the DNS record we show you.</p>
        ) : (
          <List inset={false} className="-mx-2">
            {domains.map((d) => <DomainRow key={d.id} domain={d} target={target.hostname} />)}
          </List>
        )}
      </SettingsSection>

      <SettingsSection
        title="HTTPS certificates"
        description="The bundled Caddy proxy issues certificates for verified domains automatically."
      >
        <p className="text-[13px] leading-relaxed text-ink-2">
          Start it with{" "}
          <code className="rounded bg-ink/5 px-1 font-mono text-[12px] text-ink-2">docker compose --profile caddy up -d</code>.
          Using nginx or Traefik instead? Point it at Nookling for each domain, pass the original <code className="font-mono text-[12px]">Host</code> header,
          and set <code className="font-mono text-[12px]">TRUST_PROXY=true</code>{q.data.trustProxy ? " (already on)" : ""}. The README has examples.
        </p>
      </SettingsSection>
    </SettingsPage>
  );
}

function AddDomain({ target }: { target: string }) {
  const qc = useQueryClient();
  const [hostname, setHostname] = useState("");
  const [area, setArea] = useState<Area>("help");
  const [error, setError] = useState<string | null>(null);
  const add = useMutation({
    mutationFn: () => api.post<{ domain: Domain }>("/domains", { hostname, area }),
    onSuccess: (r) => {
      setHostname("");
      setError(null);
      void qc.invalidateQueries({ queryKey: ["domains"] });
      toast.ok(`Added ${r.domain.hostname}. Create the DNS record, then check it.`);
    },
    onError: (e) => setError((e as Error).message),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (hostname.trim()) add.mutate();
  };
  return (
    <form onSubmit={submit}>
      <SettingsSection title="Add a domain" description="Visitors who open this hostname stay on it while they browse.">
      <div className="grid gap-4 sm:grid-cols-[1fr_180px_auto] sm:items-start">
        <Field label="Hostname" error={error} hint={`Use a subdomain you own. It will point to ${target}.`}>
          <Input value={hostname} onChange={(e) => setHostname(e.target.value)} placeholder={placeholder[area]} autoComplete="off" spellCheck={false} className="font-mono text-[13px]" />
        </Field>
        <Field label="Serves" hint={areaHint[area]}>
          <Select value={area} onChange={(e) => setArea(e.target.value as Area)}>
            {(Object.keys(areaLabel) as Area[]).map((a) => <option key={a} value={a}>{areaLabel[a]}</option>)}
          </Select>
        </Field>
        <Button type="submit" variant="primary" loading={add.isPending} disabled={!hostname.trim()} className="sm:mt-[26px]">Add domain</Button>
      </div>
      </SettingsSection>
    </form>
  );
}

function StatusBadge({ status }: { status: Status }) {
  const map: Record<Status, { label: string; tone: Tone }> = {
    verified: { label: "Verified", tone: "success" },
    pending: { label: "Waiting for DNS", tone: "warning" },
    misconfigured: { label: "Misconfigured", tone: "danger" },
  };
  return <StatusPill tone={map[status].tone}>{map[status].label}</StatusPill>;
}

function DomainRow({ domain: d, target }: { domain: Domain; target: string }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(d.status !== "verified");
  const check = useMutation({
    mutationFn: () => api.post<{ domain: Domain }>(`/domains/${d.id}/check`),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ["domains"] });
      if (r.domain.status === "verified") toast.ok(`${d.hostname} is verified`);
      setOpen(r.domain.status !== "verified" || open);
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const remove = useMutation({
    mutationFn: () => api.delete(`/domains/${d.id}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["domains"] });
      toast.ok(`Removed ${d.hostname}`);
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const c = d.lastCheck;

  return (
    <li className="px-2 py-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Globe className="size-4 shrink-0 text-faint" aria-hidden />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate font-mono text-[13.5px] font-medium">{d.hostname}</span>
            <StatusBadge status={d.status} />
          </div>
          <p className="mt-0.5 text-xs text-muted">
            {areaLabel[d.area]}
            {d.lastCheckedAt ? ` · checked ${ago(d.lastCheckedAt)}` : " · not checked yet"}
          </p>
        </div>
        <div className="flex items-center gap-1.5">
          <Button size="sm" variant="ghost" onClick={() => setOpen((o) => !o)} aria-expanded={open}>{open ? "Hide setup" : "DNS setup"}</Button>
          <Button size="sm" onClick={() => check.mutate()} loading={check.isPending}>Check DNS</Button>
          <Menu
            align="right"
            trigger={(t) => (
              <IconButton label={`Options for ${d.hostname}`} onClick={t} disabled={remove.isPending}>
                <MoreHorizontal />
              </IconButton>
            )}
          >
            {(close) => (
              <>
                {d.status === "verified" && (
                  <MenuItem onClick={() => { close(); window.open(d.url, "_blank", "noreferrer"); }}>
                    <ExternalLink /> Open {d.hostname}
                  </MenuItem>
                )}
                <MenuItem
                  danger
                  onClick={() => {
                    close();
                    if (confirm(`Remove ${d.hostname}? Visitors using it will stop reaching your ${areaLabel[d.area].toLowerCase()}.`)) remove.mutate();
                  }}
                >
                  <Trash2 /> Remove domain
                </MenuItem>
              </>
            )}
          </Menu>
        </div>
      </div>

      {c && (
        <p className={cx("mt-3 text-[13px]", d.status === "verified" ? "text-pine-dark" : d.status === "misconfigured" ? "text-danger" : "text-ink-2")}>{c.message}</p>
      )}

      {open && (
        <div className="mt-4 space-y-4 border-t border-line pt-4">
          <DnsInstructions hostname={d.hostname} target={target} />
          {c && <CheckDetails check={c} />}
        </div>
      )}
    </li>
  );
}

function DnsInstructions({ hostname, target }: { hostname: string; target: string }) {
  const name = hostname.split(".")[0];
  const useA = isIp(target);
  const copy = (v: string) => {
    void navigator.clipboard.writeText(v);
    toast.ok("Copied");
  };
  const rows: [string, string][] = [["Type", useA ? "A" : "CNAME"], ["Name", name], ["Value", target]];
  return (
    <div>
      <p className="text-[13px] text-ink-2">
        At your DNS provider, create this record for <span className="font-mono">{hostname}</span>:
      </p>
      <dl className="mt-2 grid max-w-lg grid-cols-[80px_1fr_auto] items-center gap-x-3 gap-y-1.5 rounded-lg border border-line bg-paper px-3 py-2.5 text-[13px]">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-muted">{k}</dt>
            <dd className="truncate font-mono text-[12.5px]">{v}</dd>
            <IconButton size="sm" label={`Copy ${k.toLowerCase()}`} onClick={() => copy(v)}>
              <Copy />
            </IconButton>
          </div>
        ))}
      </dl>
      <p className="mt-2 max-w-2xl text-xs leading-relaxed text-muted">
        {useA
          ? "Use an A record because the install is addressed by IP."
          : `If your provider doesn't allow a CNAME here (for example at the root of a domain), create an A record with the IP address of ${target} instead.`}{" "}
        Behind Cloudflare, set the record to "DNS only" until the domain is verified.
      </p>
    </div>
  );
}

function CheckDetails({ check: c }: { check: Check }) {
  const found = [...c.found.cname.map((x) => `CNAME ${x}`), ...c.found.addresses];
  return (
    <dl className="grid max-w-2xl grid-cols-[120px_1fr] gap-x-3 gap-y-1 text-[13px]">
      <dt className="text-muted">Found in DNS</dt>
      <dd className="font-mono text-[12.5px] break-all">{found.length ? found.join(", ") : "Nothing yet"}</dd>
      <dt className="text-muted">Expected</dt>
      <dd className="font-mono text-[12.5px] break-all">
        CNAME {c.expected.cname}
        {c.expected.addresses.length ? ` or ${c.expected.addresses.join(", ")}` : ""}
      </dd>
      <dt className="text-muted">Reaches Nookling</dt>
      <dd className="break-all">{c.http.ok ? <span className="text-pine-dark">Yes, via {c.http.url}</span> : <span className="text-muted">No. {c.http.error}</span>}</dd>
      <dt className="text-muted">Checked</dt>
      <dd>{ago(c.at)}</dd>
    </dl>
  );
}
