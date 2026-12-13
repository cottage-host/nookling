import { useEffect, useState, type ReactNode } from "react";
import { useBreakpoint } from "@/lib/media";
import { Link, Navigate, Outlet, type RouteObject } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowDownUp, BookText, Blocks, CircleUser, Copy, Globe, Mail, MessageCircle, MessageSquareText, MoreHorizontal, ShieldCheck, SlidersHorizontal, Tag, Ticket, Trash2, UserPlus, Users, UsersRound, Webhook,
} from "lucide-react";
import {
  CellTitle, List, ListRow, ModuleLayout, Panel, PanelBody, PanelHeader, ResultsBar, SettingsPage, SettingsSection, StatusPill, SubNav, SubNavGroup, SubNavItem, Table, Td, Th, Tr, onBrandColor,
} from "@/components/kit";
import { api } from "@/lib/api";
import { useMe } from "@/lib/session";
import { ago } from "@/lib/format";
import { Avatar, Button, ErrorText, Field, IconButton, Input, ColorPicker, Menu, MenuItem, Modal, PageLoader, Select, Textarea, Toggle, toast } from "@/components/ui";
import { SavedRepliesSettings, TagsSettings } from "../inbox/SettingsPages";
import { TicketTypesSettings } from "../inbox/TicketSettings";
import { TeamsSettings } from "../inbox/TeamsSettings";
import { TeamEmailSettings } from "../inbox/TeamEmailSettings";
import { ImportExportPage } from "../imports/ImportExportPage";
import { ImportJobPage } from "../imports/ImportJobPage";
import { SecuritySettings } from "../security/SecuritySettings";
import { DevelopersSettings } from "../developers/DevelopersSettings";
import { ApiReference } from "../developers/ApiReference";
import { IntegrationsPage } from "../integrations/IntegrationsPage";
import { SlackSettings } from "../integrations/slack/SlackSettings";
import { GithubSettings } from "../integrations/github/GithubSettings";
import { LinearSettings } from "../integrations/linear/LinearSettings";
import { DomainsSettings } from "../domains/DomainsSettings";
import { BackdropCanvas, BackgroundFields, backdropText, readBackdrop, type BackdropSettings } from "./MessengerBackground";

/* Types mirror apps/server/src/lib/settings.ts */
type Settings = {
  workspace: { name: string; logoUrl: string | null; brandColor: string; features: Record<"help" | "feedback" | "changelog" | "status", boolean>; modules: Record<"help" | "feedback" | "roadmap" | "changelog" | "status", boolean>; timezone: string };
  widget: {
    color: string | null; greetingTitle: string; greetingSubtitle: string; replyTime: "minutes" | "hour" | "day" | "custom"; replyTimeCustom: string;
    position: "left" | "right"; theme: "light" | "dark" | "system"; gifs: boolean; klipyAppKey: string; showHelp: boolean; showNews: boolean; showTickets: boolean; showStatus: boolean; showFeedback: boolean; askEmail: boolean; sounds: boolean; hideLauncher: boolean; portal: "everyone" | "signed-in" | "off"; allowedOrigins: string[]; showTeam: boolean; emailUnreadAfterMinutes: number;
    background: BackdropSettings;
  };
  identity: { enforce: boolean; secret: string };
  email: { fromName: string | null; signature: string; autoReply: boolean; autoReplyBody: string };
  feedback: { requireApproval: boolean; allowAnonymousVoting: boolean; defaultSort: "trending" | "top" | "new" };
  status: { title: string; autoIncidents: boolean; collapseGroups: boolean; showUptime: boolean };
};
type SettingsResponse = { settings: Settings; env: { appUrl: string; smtpConfigured: boolean; mailboxes: { total: number; receiving: number }; inboundWebhook: boolean } };

export function useSettings() {
  return useQuery({ queryKey: ["settings", "all"], queryFn: () => api.get<SettingsResponse>("/settings") });
}

/** Local draft of one settings section with a save button. */
function useSection<K extends keyof Settings>(key: K) {
  const q = useSettings();
  const qc = useQueryClient();
  const [draft, setDraft] = useState<Settings[K] | null>(null);
  useEffect(() => {
    if (q.data && !draft) setDraft(q.data.settings[key]);
  }, [q.data, draft, key]);
  const save = useMutation({
    mutationFn: (value: Partial<Settings[K]>) => api.patch<{ value: Settings[K] }>(`/settings/${key}`, value),
    onSuccess: (r) => {
      setDraft(r.value);
      void qc.invalidateQueries({ queryKey: ["settings"] });
      toast.ok("Settings saved");
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const set = (patch: Partial<Settings[K]>) => setDraft((d) => (d ? { ...d, ...patch } : d));
  return { q, draft, set, save };
}

/** Outline-button look for file inputs wrapped in a <label>. */
const uploadLabel = "inline-flex h-9 shrink-0 cursor-pointer items-center rounded-full border border-line-2 bg-card px-4 text-sm font-medium whitespace-nowrap text-ink hover:bg-paper focus-within:ring-2 focus-within:ring-brand/15";

/** Divided group of toggles inside a settings section. */
function ToggleGroup({ children }: { children: ReactNode }) {
  return <div className="divide-y divide-line rounded-xl border border-line px-4">{children}</div>;
}

function SaveButton({ onSave, loading, label = "Save" }: { onSave: () => void; loading: boolean; label?: string }) {
  return (
    <Button variant="primary" onClick={onSave} loading={loading}>
      {label}
    </Button>
  );
}

function SettingsNav() {
  return (
    <SubNav title="Settings">
      <SubNavGroup label="Workspace">
        <SubNavItem to="general" icon={<SlidersHorizontal />} label="General" />
        <SubNavItem to="messenger" icon={<MessageCircle />} label="Messenger" />
        <SubNavItem to="email" icon={<Mail />} label="Email" />
        <SubNavItem to="team" icon={<Users />} label="Teammates" />
        <SubNavItem to="teams" icon={<UsersRound />} label="Teams" />
        <SubNavItem to="domains" icon={<Globe />} label="Custom domains" />
        <SubNavItem to="security" icon={<ShieldCheck />} label="Security" />
      </SubNavGroup>
      <SubNavGroup label="Inbox">
        <SubNavItem to="tags" icon={<Tag />} label="Tags" />
        <SubNavItem to="saved-replies" icon={<MessageSquareText />} label="Saved replies" />
        <SubNavItem to="ticket-types" icon={<Ticket />} label="Ticket types" />
      </SubNavGroup>
      <SubNavGroup label="Data">
        <SubNavItem to="import-export" icon={<ArrowDownUp />} label="Import & export" />
      </SubNavGroup>
      <SubNavGroup label="Integrations">
        <SubNavItem to="integrations" icon={<Blocks />} label="Integrations" />
        <SubNavItem to="developers" icon={<Webhook />} label="API & webhooks" />
        <SubNavItem to="api-docs" icon={<BookText />} label="API reference" />
      </SubNavGroup>
      <SubNavGroup label="Personal">
        <SubNavItem to="profile" icon={<CircleUser />} label="Your profile" />
      </SubNavGroup>
    </SubNav>
  );
}

function SettingsLayout() {
  return (
    <ModuleLayout id="settings" nav={<SettingsNav />} indexPath="/admin/settings">
      <Outlet />
    </ModuleLayout>
  );
}

/** Phones land on the list of settings pages; wider screens, with the list beside the page, on General. */
function SettingsIndex() {
  const wide = useBreakpoint("md");
  if (wide) return <Navigate to="general" replace />;
  return (
    <div className="flex min-w-0 flex-1 [&>*]:flex-1">
      <SettingsNav />
    </div>
  );
}

/* ── General ── */

function GeneralSettings() {
  const { draft, set, save } = useSection("workspace");
  if (!draft)
    return (
      <SettingsPage title="General">
        <PageLoader />
      </SettingsPage>
    );
  const mod = (k: keyof Settings["workspace"]["modules"]) => (v: boolean) => set({ modules: { ...draft.modules, [k]: v } });
  const feature = (k: keyof Settings["workspace"]["features"]) => (v: boolean) => set({ features: { ...draft.features, [k]: v } });
  const f = draft.features;
  return (
    <SettingsPage title="General" actions={<SaveButton onSave={() => save.mutate(draft)} loading={save.isPending} />}>
      <SettingsSection title="Workspace" description="Shown on your portal, in the messenger and in emails.">
        <Field label="Name"><Input value={draft.name} onChange={(e) => set({ name: e.target.value })} /></Field>
        <Field label="Logo URL" hint="Optional. A square or wide logo; leave empty to show the name.">
          <div className="flex gap-2">
            <Input value={draft.logoUrl ?? ""} onChange={(e) => set({ logoUrl: e.target.value || null })} placeholder="https://…" />
            <label className={uploadLabel}>
              Upload
              <input type="file" accept="image/*" className="sr-only" onChange={async (e) => {
                const f = e.target.files?.[0];
                if (f) set({ logoUrl: (await api.upload(f)).url });
              }} />
            </label>
          </div>
        </Field>
        <Field label="Brand color" hint="Used for buttons and accents on the portal, in the messenger and in this staff app.">
          <div className="flex items-center gap-2">
            <ColorPicker label="Brand color" value={draft.brandColor} onChange={(v) => set({ brandColor: v })} />
          </div>
        </Field>
      </SettingsSection>
      <SettingsSection
        title="Modules"
        description="Turn off what you don't use. A module that's off disappears from this staff app, the portal and the messenger. Nothing is deleted: turn it back on and everything is where you left it. The inbox is always on."
      >
        <ToggleGroup>
          <Toggle label="Help center" description="Articles in the portal and the messenger." checked={f.help} onChange={feature("help")} />
          <Toggle label="Feedback" description="Idea boards, voting and the roadmap." checked={f.feedback} onChange={feature("feedback")} />
          <Toggle label="Changelog" description="Release notes, and News in the messenger." checked={f.changelog} onChange={feature("changelog")} />
          <Toggle label="Status" description="Status page, uptime monitors and incidents." checked={f.status} onChange={feature("status")} />
        </ToggleGroup>
      </SettingsSection>
      {(f.help || f.feedback || f.changelog || f.status) && (
        <SettingsSection title="Public portal" description="Choose which pages appear on your public portal. Turning a page off hides it from visitors; your team can still manage it.">
          <ToggleGroup>
            {f.feedback && <Toggle label="Feedback" description="Boards where customers post and vote on ideas." checked={draft.modules.feedback} onChange={mod("feedback")} />}
            {f.feedback && <Toggle label="Roadmap" description="Planned, in-progress and shipped requests." checked={draft.modules.roadmap} onChange={mod("roadmap")} />}
            {f.changelog && <Toggle label="Changelog" description="Release notes and product updates." checked={draft.modules.changelog} onChange={mod("changelog")} />}
            {f.help && <Toggle label="Help center" description="Self-serve articles and guides." checked={draft.modules.help} onChange={mod("help")} />}
            {f.status && <Toggle label="Status" description="Uptime and incident history." checked={draft.modules.status} onChange={mod("status")} />}
          </ToggleGroup>
        </SettingsSection>
      )}
    </SettingsPage>
  );
}

/* ── Messenger ── */

function MessengerSettings() {
  const { q, draft, set, save } = useSection("widget");
  // Modules that are off (Settings → General) don't appear in the messenger, whatever is set here.
  const f = q.data?.settings.workspace.features;
  const shown = draft && f
    ? { ...draft, showHelp: draft.showHelp && f.help, showNews: draft.showNews && f.changelog, showFeedback: draft.showFeedback && f.feedback, showStatus: draft.showStatus && f.status }
    : draft;
  const identity = useSection("identity");
  const qc = useQueryClient();
  const [origins, setOrigins] = useState<string | null>(null);
  if (!draft || !identity.draft || !q.data)
    return (
      <SettingsPage title="Messenger">
        <PageLoader />
      </SettingsPage>
    );
  const appUrl = q.data.env.appUrl;
  const snippet = `<script>
  window.nooklingSettings = {
    // Optional: identify signed-in users
    // user_id: "123", email: "jane@example.com", name: "Jane",
    // user_hash: "<HMAC-SHA256 of user_id (or email) with your identity secret>",
  };
</script>
<script async src="${appUrl}/widget.js"></script>`;
  return (
    <SettingsPage
      title="Messenger"
      subtitle="The chat widget on your website and app."
      aside={<MessengerPreview widget={shown ?? draft} workspace={q.data.settings.workspace} />}
      actions={<SaveButton onSave={() => save.mutate({ ...draft, allowedOrigins: origins !== null ? origins.split(/\s+/).filter(Boolean) : draft.allowedOrigins })} loading={save.isPending} />}
    >
      <SettingsSection title="Install" description="Paste this before </body> on every page where the messenger should appear." layout="stack">
        <div className="relative">
          <pre className="overflow-x-auto rounded-xl bg-console p-4 text-[12.5px] leading-relaxed text-white/90">{snippet}</pre>
          <Button size="sm" className="absolute top-2 right-2" onClick={() => { void navigator.clipboard.writeText(snippet); toast.ok("Copied"); }}>
            <Copy /> Copy
          </Button>
        </div>
        <p className="text-[13px] text-muted">
          Control it from your code with <code className="rounded bg-ink/5 px-1">Nookling("show")</code>, <code className="rounded bg-ink/5 px-1">Nookling("hide")</code>, <code className="rounded bg-ink/5 px-1">Nookling("showNewMessage", "Hi")</code>, <code className="rounded bg-ink/5 px-1">Nookling("update", {"{…}"})</code> and <code className="rounded bg-ink/5 px-1">Nookling("shutdown")</code> on sign-out.
        </p>
      </SettingsSection>
      <SettingsSection title="Appearance" description="How the messenger looks and what it tells visitors.">
        <Field label="Color" hint="Defaults to your brand color.">
          <div className="flex items-center gap-2">
            <ColorPicker label="Messenger color" value={draft.color ?? q.data.settings.workspace.brandColor} onChange={(v) => set({ color: v })} />
            {draft.color && <Button size="sm" variant="ghost" onClick={() => set({ color: null })}>Use brand color</Button>}
          </div>
        </Field>
        <BackgroundFields
          value={readBackdrop(draft.background)}
          color={draft.color ?? q.data.settings.workspace.brandColor}
          dark={draft.theme === "dark"}
          onChange={(background) => set({ background })}
        />
        <Field label="Greeting"><Input value={draft.greetingTitle} onChange={(e) => set({ greetingTitle: e.target.value })} /></Field>
        <Field label="Intro"><Input value={draft.greetingSubtitle} onChange={(e) => set({ greetingSubtitle: e.target.value })} /></Field>
        <Field label="Theme" hint="Match the system follows each visitor's light or dark setting.">
          <Select value={draft.theme} onChange={(e) => set({ theme: e.target.value as Settings["widget"]["theme"] })}>
            <option value="light">Light</option>
            <option value="dark">Dark</option>
            <option value="system">Match the system</option>
          </Select>
        </Field>
        <Field label="Position">
          <Select value={draft.position} onChange={(e) => set({ position: e.target.value as "left" | "right" })}>
            <option value="right">Bottom right</option>
            <option value="left">Bottom left</option>
          </Select>
        </Field>
        <Field label="Reply time shown to visitors">
          <Select value={draft.replyTime} onChange={(e) => set({ replyTime: e.target.value as Settings["widget"]["replyTime"] })}>
            <option value="minutes">Usually replies in a few minutes</option>
            <option value="hour">Usually replies in under an hour</option>
            <option value="day">Usually replies in a day</option>
            <option value="custom">Custom text</option>
          </Select>
        </Field>
        {draft.replyTime === "custom" && <Field label="Custom reply time"><Input value={draft.replyTimeCustom} onChange={(e) => set({ replyTimeCustom: e.target.value })} placeholder="We reply on weekdays, 9–5 CET" /></Field>}
      </SettingsSection>
      <SettingsSection title="Behavior" description="What the messenger shows and where it may load.">
        <Field label="On your portal" hint="The messenger on your help center, feedback boards and status page. Your own website follows the install code below.">
          <Select value={draft.portal} onChange={(e) => set({ portal: e.target.value as Settings["widget"]["portal"] })}>
            <option value="everyone">Show to everyone</option>
            <option value="signed-in">Show only to signed-in customers</option>
            <option value="off">Don't show</option>
          </Select>
        </Field>
        <ToggleGroup>
          <Toggle label="Show your team" description="Agent avatars in the messenger header." checked={draft.showTeam} onChange={(v) => set({ showTeam: v })} />
          {f?.help !== false && <Toggle label="Help center in the messenger" checked={draft.showHelp} onChange={(v) => set({ showHelp: v })} />}
          {f?.changelog !== false && <Toggle label="News in the messenger" description="Latest changelog entries." checked={draft.showNews} onChange={(v) => set({ showNews: v })} />}
          <Toggle label="Tickets in the messenger" description="A Tickets tab where visitors follow their tickets, and a card to create one. Needs a customer ticket type." checked={draft.showTickets} onChange={(v) => set({ showTickets: v })} />
          {f?.feedback !== false && <Toggle label="Feature requests in the messenger" description="Trending posts from your feedback boards, with voting." checked={draft.showFeedback} onChange={(v) => set({ showFeedback: v })} />}
          {f?.status !== false && <Toggle label="Status in the messenger" description="Your status page on the home screen, and a heads-up during an incident before someone starts a conversation." checked={draft.showStatus} onChange={(v) => set({ showStatus: v })} />}
          <Toggle label="Ask visitors for their email" description="So they can get replies by email after they leave." checked={draft.askEmail} onChange={(v) => set({ askEmail: v })} />
          <Toggle label="GIFs" description="Let visitors search and send GIFs, powered by KLIPY." checked={draft.gifs} onChange={(v) => set({ gifs: v })} />
          <Toggle label="Notification sounds" checked={draft.sounds} onChange={(v) => set({ sounds: v })} />
          <Toggle label="Hide the launcher" description="Open the messenger only from your own button with Nookling('show')." checked={draft.hideLauncher} onChange={(v) => set({ hideLauncher: v })} />
        </ToggleGroup>
        {draft.gifs && (
          <Field label="KLIPY app key" hint={<>Create a free key at <a href="https://partner.klipy.com/" target="_blank" rel="noreferrer" className="text-brand underline">partner.klipy.com</a>. Visitors' browsers search KLIPY with it directly, as KLIPY requires, so it isn't secret.</>}>
            <Input value={draft.klipyAppKey} onChange={(e) => set({ klipyAppKey: e.target.value.trim() })} placeholder="Your app key" className="font-mono text-[13px]" />
          </Field>
        )}
        <Field label="Email unread replies after" hint="If a customer hasn't seen a reply in the messenger, email it to them. 0 turns this off.">
          <div className="flex items-center gap-2">
            <div className="w-24"><Input type="number" min={0} max={1440} value={draft.emailUnreadAfterMinutes} onChange={(e) => set({ emailUnreadAfterMinutes: Number(e.target.value) })} /></div>
            <span className="text-sm text-muted">minutes</span>
          </div>
        </Field>
        <Field label="Allowed websites" hint="One origin per line, e.g. https://app.example.com. Leave empty to allow any site.">
          <Textarea rows={3} value={origins ?? draft.allowedOrigins.join("\n")} onChange={(e) => setOrigins(e.target.value)} onBlur={() => origins !== null && set({ allowedOrigins: origins.split(/\s+/).filter(Boolean) })} />
        </Field>
      </SettingsSection>
      <SettingsSection title="Identity verification" description="Stops people from impersonating your users. Your server signs each user's id with this secret, and the messenger rejects unsigned identities. Changes here apply right away.">
        <Field label="Identity secret" hint="Compute user_hash = HMAC-SHA256(secret, user_id) — or of the email when you don't pass user_id — as hex, on your server. Never expose this secret in browser code.">
          <div className="flex gap-2">
            <Input readOnly value={identity.draft.secret} className="font-mono text-[13px]" onFocus={(e) => e.target.select()} />
            <Button variant="outline" onClick={async () => {
              if (!confirm("Rotate the secret? Existing user_hash values stop working until you update your server.")) return;
              await api.post("/settings/identity/rotate");
              await qc.invalidateQueries({ queryKey: ["settings"] });
              identity.set({ secret: (await api.get<SettingsResponse>("/settings")).settings.identity.secret });
            }}>Rotate</Button>
          </div>
        </Field>
        <ToggleGroup>
          <Toggle label="Require verification" description="Reject identified users without a valid user_hash." checked={identity.draft.enforce} onChange={(v) => identity.save.mutate({ enforce: v })} />
        </ToggleGroup>
      </SettingsSection>
    </SettingsPage>
  );
}

const replyTimeText: Record<Settings["widget"]["replyTime"], string> = {
  minutes: "We typically reply in a few minutes",
  hour: "We typically reply in under an hour",
  day: "We typically reply in a day",
  custom: "",
};

/** A static mock of the messenger home screen that follows the unsaved draft. */
function MessengerPreview({ widget, workspace }: { widget: Settings["widget"]; workspace: Settings["workspace"] }) {
  const me = useMe();
  const color = widget.color ?? workspace.brandColor;
  // "Match the system" previews in light; the messenger itself follows each visitor.
  const dark = widget.theme === "dark";
  const bg = readBackdrop(widget.background);
  const fg = backdropText(bg, color, dark) === "light" ? "#ffffff" : "#1a1a1a";
  const card = dark
    ? "rounded-xl bg-[#1e2125] px-4 py-3 ring-1 ring-[#2b2e34]"
    : "rounded-xl bg-white px-4 py-3 shadow-[0_1px_3px_rgba(0,0,0,.08),0_0_0_1px_rgba(0,0,0,.04)]";
  const sub = dark ? "text-[#a0a2a7]" : "text-[#737373]";
  const body = dark ? "text-[#d2d4d8]" : "text-[#444]";
  return (
    <div>
      <div className="mb-2 flex items-center justify-between text-[12px] font-medium text-muted">
        <span>Preview</span>
        <span>Unsaved changes show here</span>
      </div>
      <div className="rounded-2xl border border-line bg-frame-2 p-5">
        <div className={`mx-auto flex h-[560px] w-full max-w-[340px] flex-col overflow-hidden rounded-2xl shadow-pop ${dark ? "bg-[#121417] text-[#f3f3f4]" : "bg-[#f6f6f7] text-[#1a1a1a]"}`}>
          <div className="relative shrink-0 px-5 pt-5 pb-16" style={{ color: fg }}>
            <BackdropCanvas className={`absolute inset-x-0 top-0 ${bg.fade ? "-bottom-28" : "bottom-6"}`} settings={bg} color={color} dark={dark} />
            <div className="relative flex min-h-8 items-center justify-between gap-2">
              {workspace.logoUrl ? <img src={workspace.logoUrl} alt="" className="max-h-7 max-w-[130px] object-contain" /> : <span className="text-[15px] font-bold">{workspace.name}</span>}
              {widget.showTeam && me.data?.user && <Avatar name={me.data.user.name} src={me.data.user.avatarUrl} size={28} className="ring-2" />}
            </div>
            <div className="relative mt-10 flex flex-col text-[24px] leading-tight font-bold tracking-[-0.02em]">
              <span className="opacity-65">{widget.greetingTitle || " "}</span>
              <span>{widget.greetingSubtitle || " "}</span>
            </div>
          </div>
          <div className="relative -mt-10 flex min-h-0 flex-1 flex-col gap-2.5 overflow-hidden px-3">
            <div className={card}>
              <div className="text-[13.5px] font-semibold">Send us a message</div>
              <div className={`text-[12.5px] ${sub}`}>{widget.replyTime === "custom" ? widget.replyTimeCustom || "We'll reply as soon as we can" : replyTimeText[widget.replyTime]}</div>
            </div>
            {widget.showHelp && (
              <div className={card}>
                <div className={`flex items-center justify-between rounded-lg px-3 py-2 text-[12.5px] font-medium ${dark ? "bg-[#26292e] text-[#d2d4d8]" : "bg-[#f2f2f3] text-[#555]"}`}>Search for help</div>
                {["Getting started", "Account and billing"].map((t) => (
                  <div key={t} className={`px-1 pt-2.5 text-[12.5px] ${body}`}>{t}</div>
                ))}
              </div>
            )}
            {widget.showFeedback && (
              <div className={card}>
                <div className="text-[12.5px] font-semibold">Feature requests</div>
                {["Dark mode", "CSV export"].map((t, i) => (
                  <div key={t} className={`mt-2 flex items-center gap-2 text-[12.5px] ${body}`}>
                    <span className={`grid h-6 w-7 place-items-center rounded-md border text-[10.5px] font-bold ${dark ? "border-[#3d4148]" : "border-[#ececee]"}`}>{12 - i * 5}</span>
                    {t}
                  </div>
                ))}
              </div>
            )}
            {widget.showNews && (
              <div className={card}>
                <div className={`text-[11px] font-semibold tracking-wide uppercase ${sub}`}>Latest news</div>
                <div className="mt-1 text-[13px] font-semibold">Your newest changelog entry</div>
              </div>
            )}
            {widget.showStatus && (
              <div className={card}>
                <div className="flex items-center gap-2 text-[12.5px] font-semibold">
                  <span className="size-2 rounded-full bg-[#2f9e5b]" />
                  All systems operational
                </div>
              </div>
            )}
          </div>
        </div>
        <div className={`mt-4 flex ${widget.position === "left" ? "justify-start" : "justify-end"}`}>
          {!widget.hideLauncher ? (
            <span className="grid size-12 place-items-center rounded-full shadow-pop" style={{ background: color, color: fg }} aria-label="Launcher">
              <svg viewBox="0 0 24 24" className="size-6" fill="currentColor" aria-hidden="true"><path d="M4 4h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-5 4v-4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z" /></svg>
            </span>
          ) : (
            <span className="text-[12px] text-muted">Launcher hidden — opens from your own button</span>
          )}
        </div>
      </div>
    </div>
  );
}

/* ── Email ── */

function EmailSettings() {
  const { q, draft, set, save } = useSection("email");
  if (!draft || !q.data)
    return (
      <SettingsPage title="Email">
        <PageLoader />
      </SettingsPage>
    );
  const env = q.data.env;
  return (
    <SettingsPage title="Email" actions={<SaveButton onSave={() => save.mutate(draft)} loading={save.isPending} />}>
      <SettingsSection title="Connection" description="The system email server (SMTP_* in your Docker Compose file) sends staff notifications and sign-in links, and email for teams without their own server. Each team can have its own address.">
        <List inset={false} className="rounded-xl border border-line px-2">
          <Row label="Outgoing (SMTP)" ok={env.smtpConfigured} detail={env.smtpConfigured ? "Replies, notifications and sign-in links are sent." : "Set SMTP_HOST, SMTP_USER, SMTP_PASS and SMTP_FROM. Email is queued until then."} />
          <Row
            label="Team mailboxes"
            ok={env.mailboxes.total > 0}
            detail={
              env.mailboxes.total
                ? `${env.mailboxes.total} team${env.mailboxes.total === 1 ? " has its" : "s have their"} own address. Set them up in Settings → Teams.`
                : "Give a team its own address in Settings → Teams to turn email to it into conversations."
            }
            action={<Link to="/admin/settings/teams" className="text-[13px] font-medium text-pine hover:underline">Teams</Link>}
          />
          <Row label="Inbound webhook" ok={env.inboundWebhook} detail={env.inboundWebhook ? `POST raw MIME to ${env.appUrl}/api/email/inbound?secret=…; it's routed to the team whose address it was sent to.` : "Optional alternative to IMAP. Set INBOUND_EMAIL_SECRET."} />
        </List>
      </SettingsSection>
      <SettingsSection title="Outgoing email" description="How your replies look in customers' inboxes.">
        <Field label="Sender name" hint="Defaults to your workspace name."><Input value={draft.fromName ?? ""} onChange={(e) => set({ fromName: e.target.value || null })} /></Field>
        <Field label="Signature" hint="Markdown, added below every email reply."><Textarea rows={3} value={draft.signature} onChange={(e) => set({ signature: e.target.value })} /></Field>
        <ToggleGroup>
          <Toggle label="Auto-reply to new emails" checked={draft.autoReply} onChange={(v) => set({ autoReply: v })} />
        </ToggleGroup>
        {draft.autoReply && <Field label="Auto-reply message"><Textarea rows={3} value={draft.autoReplyBody} onChange={(e) => set({ autoReplyBody: e.target.value })} /></Field>}
      </SettingsSection>
    </SettingsPage>
  );
}

function Row({ label, ok, detail, action }: { label: string; ok: boolean; detail: string; action?: ReactNode }) {
  return (
    <ListRow className="items-start">
      <div className="min-w-0 flex-1">
        <p className="font-medium">{label}</p>
        <p className="mt-0.5 text-[13px] break-words text-muted">{detail}</p>
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1">
        <StatusPill tone={ok ? "success" : "neutral"}>{ok ? "Connected" : "Not set up"}</StatusPill>
        {action}
      </div>
    </ListRow>
  );
}

/* ── Team ── */

type Team = {
  users: { id: string; name: string; email: string; role: string; avatarUrl: string | null; away: boolean }[];
  invites: { id: string; email: string; role: string; expiresAt: string }[];
};

function TeamSettings() {
  const me = useMe();
  const qc = useQueryClient();
  const team = useQuery({ queryKey: ["team"], queryFn: () => api.get<Team>("/auth/team") });
  const [open, setOpen] = useState(false);
  const [invite, setInvite] = useState({ email: "", role: "agent" });
  const [link, setLink] = useState<string | null>(null);
  const inv = useMutation({
    mutationFn: () => api.post<{ link: string }>("/auth/team/invite", invite),
    onSuccess: (r) => { setLink(r.link); void qc.invalidateQueries({ queryKey: ["team"] }); },
  });
  const isAdmin = me.data?.user?.role !== "agent";
  const refresh = () => qc.invalidateQueries({ queryKey: ["team"] });
  return (
    <Panel className="flex-1">
      <PanelHeader
        title="Teammates"
        subtitle="Everyone who can answer conversations and manage content. Admins can also change settings and invite people."
        actions={
          isAdmin && (
            <Button variant="primary" onClick={() => { setOpen(true); setLink(null); setInvite({ email: "", role: "agent" }); }}>
              <UserPlus /> Invite teammate
            </Button>
          )
        }
      />
      <PanelBody>
        {!team.data ? (
          <PageLoader />
        ) : (
          <>
            <div className="pt-3">
              <ResultsBar count={team.data.users.length} noun={["teammate", "teammates"]} end={team.data.invites.length ? <span className="text-[13px] text-muted">{team.data.invites.length} pending invite{team.data.invites.length === 1 ? "" : "s"}</span> : undefined} />
            </div>
            <Table>
              <thead>
                <tr>
                  <Th>Name</Th>
                  <Th className="w-32 sm:w-40">Role</Th>
                  <Th className="hidden w-32 md:table-cell">Status</Th>
                  <Th className="w-12"><span className="sr-only">Actions</span></Th>
                </tr>
              </thead>
              <tbody>
                {team.data.users.map((u) => {
                  const editable = !(u.role === "owner" || !isAdmin || u.id === me.data?.user?.id);
                  return (
                    <Tr key={u.id}>
                      <Td className="max-w-0"><CellTitle leading={<Avatar name={u.name} src={u.avatarUrl} size={32} />} title={u.name} subtitle={u.email} /></Td>
                      <Td>
                        {editable ? (
                          <div className="w-28"><Select aria-label={`Role for ${u.name}`} value={u.role} onChange={async (e) => { await api.patch(`/auth/team/${u.id}`, { role: e.target.value }); void refresh(); }}>
                            <option value="admin">Admin</option>
                            <option value="agent">Agent</option>
                          </Select></div>
                        ) : (
                          <span className="text-muted capitalize">{u.role}</span>
                        )}
                      </Td>
                      <Td className="hidden md:table-cell">{u.away ? <StatusPill tone="warning">Away</StatusPill> : <StatusPill tone="success">Active</StatusPill>}</Td>
                      <Td align="right">
                        {editable && (
                          <Menu
                            align="right"
                            trigger={(t) => (
                              <IconButton label={`Options for ${u.name}`} onClick={t}>
                                <MoreHorizontal />
                              </IconButton>
                            )}
                          >
                            {(close) => (
                              <MenuItem danger onClick={async () => { close(); if (confirm(`Remove ${u.name}?`)) { await api.delete(`/auth/team/${u.id}`); void refresh(); } }}>
                                <Trash2 /> Remove from workspace
                              </MenuItem>
                            )}
                          </Menu>
                        )}
                      </Td>
                    </Tr>
                  );
                })}
                {team.data.invites.map((i) => (
                  <Tr key={i.id}>
                    <Td className="max-w-0"><CellTitle leading={<Avatar name={i.email} size={32} className="opacity-50" />} title={i.email} subtitle={`Expires ${ago(i.expiresAt)}`} /></Td>
                    <Td><span className="text-muted capitalize">{i.role}</span></Td>
                    <Td className="hidden md:table-cell"><StatusPill tone="info">Invited</StatusPill></Td>
                    <Td align="right">
                      {isAdmin && <Button size="sm" variant="ghost" onClick={async () => { await api.delete(`/auth/team/invite/${i.id}`); void refresh(); }}>Revoke</Button>}
                    </Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          </>
        )}
      </PanelBody>
      <Modal open={open} onClose={() => setOpen(false)} title="Invite a teammate">
        {link ? (
          <div className="space-y-3 text-sm">
            <p>Invite sent to <strong>{invite.email}</strong>. You can also share this link directly:</p>
            <Input readOnly value={link} onFocus={(e) => e.target.select()} className="font-mono text-xs" />
          </div>
        ) : (
          <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); inv.mutate(); }}>
            <Field label="Email"><Input type="email" required autoFocus value={invite.email} onChange={(e) => setInvite({ ...invite, email: e.target.value })} /></Field>
            <Field label="Role">
              <Select value={invite.role} onChange={(e) => setInvite({ ...invite, role: e.target.value })}>
                <option value="agent">Agent — answers conversations, edits content</option>
                <option value="admin">Admin — also manages settings and team</option>
              </Select>
            </Field>
            <ErrorText error={inv.error} />
            <div className="flex justify-end"><Button variant="primary" loading={inv.isPending}>Send invite</Button></div>
          </form>
        )}
      </Modal>
    </Panel>
  );
}

/* ── Profile ── */

function ProfileSettings() {
  const me = useMe();
  const qc = useQueryClient();
  const user = me.data?.user;
  const [name, setName] = useState(user?.name ?? "");
  const [pw, setPw] = useState({ currentPassword: "", newPassword: "" });
  const save = useMutation({
    mutationFn: (body: object) => api.patch("/auth/me", body),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["me"] }); toast.ok("Profile saved"); setPw({ currentPassword: "", newPassword: "" }); },
    onError: (e) => toast.error((e as Error).message),
  });
  if (!user)
    return (
      <SettingsPage title="Your profile">
        <PageLoader />
      </SettingsPage>
    );
  return (
    <SettingsPage title="Your profile" subtitle={user.email}>
      <SettingsSection title="Profile" description="Customers see your name and photo when you reply." footer={<SaveButton label="Save profile" onSave={() => save.mutate({ name })} loading={save.isPending} />}>
        <div className="flex items-center gap-4">
          <Avatar name={user.name} src={user.avatarUrl} size={56} />
          <label className={uploadLabel}>
            Change photo
            <input type="file" accept="image/*" className="sr-only" onChange={async (e) => {
              const f = e.target.files?.[0];
              if (f) save.mutate({ avatarUrl: (await api.upload(f)).url });
            }} />
          </label>
        </div>
        <Field label="Name"><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>
      </SettingsSection>
      <SettingsSection title="Password" description="Change the password you sign in with." footer={<SaveButton label="Change password" onSave={() => save.mutate(pw)} loading={save.isPending} />}>
        <Field label="Current password"><Input type="password" value={pw.currentPassword} onChange={(e) => setPw({ ...pw, currentPassword: e.target.value })} autoComplete="current-password" /></Field>
        <Field label="New password" hint="At least 8 characters."><Input type="password" value={pw.newPassword} onChange={(e) => setPw({ ...pw, newPassword: e.target.value })} autoComplete="new-password" /></Field>
      </SettingsSection>
    </SettingsPage>
  );
}

export const settingsRoutes: RouteObject[] = [
  {
    path: "settings",
    element: <SettingsLayout />,
    children: [
      { index: true, element: <SettingsIndex /> },
      { path: "general", element: <GeneralSettings /> },
      { path: "messenger", element: <MessengerSettings /> },
      { path: "email", element: <EmailSettings /> },
      { path: "team", element: <TeamSettings /> },
      { path: "teams", element: <TeamsSettings /> },
      { path: "teams/:teamId/email", element: <TeamEmailSettings /> },
      { path: "tags", element: <TagsSettings /> },
      { path: "saved-replies", element: <SavedRepliesSettings /> },
      { path: "ticket-types", element: <TicketTypesSettings /> },
      { path: "import-export", element: <ImportExportPage /> },
      { path: "import-export/:jobId", element: <ImportJobPage /> },
      { path: "security", element: <SecuritySettings /> },
      { path: "domains", element: <DomainsSettings /> },
      { path: "integrations", element: <IntegrationsPage /> },
      { path: "integrations/slack", element: <SlackSettings /> },
      { path: "integrations/github", element: <GithubSettings /> },
      { path: "integrations/linear", element: <LinearSettings /> },
      { path: "developers", element: <DevelopersSettings /> },
      { path: "api-docs", element: <ApiReference /> },
      { path: "profile", element: <ProfileSettings /> },
    ],
  },
];
