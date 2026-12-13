import { useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { BellRing, ChevronRight, Download, ExternalLink, LogOut, Moon, Monitor, Settings, Share, SquarePlus, Sun, SunMoon } from "lucide-react";
import { api } from "@/lib/api";
import { useMe, usePublicSettings } from "@/lib/session";
import { useThemePref, type ThemePref } from "@/lib/theme";
import { usePush, useInstall } from "@/lib/pwa";
import { Avatar, cx, toast } from "@/components/ui";
import { Panel, PanelBody, PanelHeader, Segmented } from "@/components/kit";
import { signOut } from "../AdminLayout";

/**
 * Your own settings, as the phone app's third tab: profile, notifications on this device,
 * away mode and theme. Workspace configuration stays under /admin/settings.
 */
export function AccountPage() {
  const me = useMe();
  const user = me.data?.user;
  const workspace = usePublicSettings().data?.workspace;
  const qc = useQueryClient();
  const navigate = useNavigate();
  const theme = useThemePref("admin");
  if (!user) return null;

  async function toggleAway() {
    await api.patch("/auth/me", { away: !user!.away });
    await qc.invalidateQueries({ queryKey: ["me"] });
  }

  return (
    <Panel className="h-full">
      <PanelHeader title="Settings" />
      <PanelBody className="bg-frame md:bg-card">
        <div className="mx-auto flex max-w-xl flex-col gap-5 px-4 py-4 pb-8">
          <Link to="/admin/settings/profile" className="flex items-center gap-3 rounded-2xl bg-card p-4 shadow-[var(--shadow-panel)] active:bg-ink/5">
            <Avatar name={user.name} src={user.avatarUrl} size={48} />
            <div className="min-w-0 flex-1">
              <p className="truncate text-[16px] font-semibold">{user.name}</p>
              <p className="truncate text-[13px] text-muted">{workspace?.name ?? user.email}</p>
            </div>
            <ChevronRight className="size-5 shrink-0 text-faint" />
          </Link>

          <Group>
            <PushRow />
            <InstallRow />
            <Row icon={<Moon />} label="Away mode" description={user.away ? "You won't be assigned new conversations." : "You're available for new conversations."}>
              <Switch checked={user.away} onChange={() => void toggleAway()} label="Away mode" />
            </Row>
            <Row icon={<SunMoon />} label="Theme">
              <Segmented<ThemePref>
                label="Theme"
                value={theme.pref}
                onChange={theme.setPref}
                options={[
                  { value: "system", label: <Monitor />, title: "Match system" },
                  { value: "light", label: <Sun />, title: "Light" },
                  { value: "dark", label: <Moon />, title: "Dark" },
                ]}
              />
            </Row>
          </Group>

          <Group>
            <Row icon={<Settings />} label="Workspace settings" to="/admin/settings" />
            <Row icon={<ExternalLink />} label="View public portal" href="/" />
          </Group>

          <Group>
            <Row
              icon={<LogOut />}
              label="Sign out"
              danger
              onClick={async () => {
                await signOut(qc);
                navigate("/admin/login");
              }}
            />
          </Group>

          <p className="text-center text-[12px] text-faint">
            Nookling is open source under the{" "}
            <a href="https://www.gnu.org/licenses/agpl-3.0.html" target="_blank" rel="noreferrer" className="underline">
              AGPL
            </a>
            .
          </p>
        </div>
      </PanelBody>
    </Panel>
  );
}

function PushRow() {
  const push = usePush();
  const description = {
    unsupported: "This browser can't receive notifications.",
    "needs-install": "Add Nookling to your Home Screen first, then turn this on.",
    denied: "Blocked. Allow notifications for this site in your browser or phone settings.",
    off: "Get new messages and mentions on this device.",
    on: "New messages and mentions come to this device when the app isn't open.",
    busy: "…",
  }[push.state];
  const available = push.state === "on" || push.state === "off" || push.state === "busy";
  return (
    <Row icon={<BellRing />} label="Push notifications" description={description}>
      {available && (
        <Switch
          checked={push.state === "on"}
          disabled={push.state === "busy"}
          label="Push notifications"
          onChange={(on) => void (on ? push.enable() : push.disable()).catch(() => toast.error("Couldn't change notifications on this device"))}
        />
      )}
    </Row>
  );
}

function InstallRow() {
  const { mode, install } = useInstall();
  const [howto, setHowto] = useState(false);
  if (!mode) return null;
  if (mode === "prompt") return <Row icon={<Download />} label="Install the app" description="Open Nookling from your home screen, full screen." onClick={() => void install()} />;
  return (
    <>
      <Row icon={<Download />} label="Install the app" description="Open Nookling from your Home Screen and get notifications." onClick={() => setHowto((h) => !h)} />
      {howto && (
        <ol className="flex flex-col gap-2 px-4 pt-1 pb-4 pl-[52px] text-[14px] text-ink-2">
          <li className="flex items-center gap-2">
            1. Tap <Share className="size-4 text-pine" aria-label="Share" /> in Safari's toolbar.
          </li>
          <li className="flex items-center gap-2">
            2. Choose <SquarePlus className="size-4" aria-hidden /> <b className="font-medium">Add to Home Screen</b>.
          </li>
          <li>3. Open Nookling from your Home Screen and sign in.</li>
        </ol>
      )}
    </>
  );
}

/* ── Grouped list, as in phone settings apps ── */

function Group({ children }: { children: ReactNode }) {
  return <div className="divide-y divide-line overflow-hidden rounded-2xl bg-card shadow-[var(--shadow-panel)] md:border md:border-line md:shadow-none">{children}</div>;
}

function Row({
  icon,
  label,
  description,
  children,
  to,
  href,
  onClick,
  danger,
}: {
  icon: ReactNode;
  label: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  to?: string;
  href?: string;
  onClick?: () => void;
  danger?: boolean;
}) {
  const inner = (
    <>
      <span className={cx("shrink-0 [&_svg]:size-5", danger ? "text-red-600" : "text-muted")}>{icon}</span>
      <span className="min-w-0 flex-1">
        <span className={cx("block text-[15px]", danger && "text-red-600")}>{label}</span>
        {description && <span className="block text-[13px] leading-snug text-muted">{description}</span>}
      </span>
      {children}
      {(to || href) && <ChevronRight className="size-5 shrink-0 text-faint" />}
    </>
  );
  const cls = "flex min-h-13 w-full items-center gap-3 px-4 py-2.5 text-left";
  if (to)
    return (
      <Link to={to} className={cx(cls, "active:bg-ink/5")}>
        {inner}
      </Link>
    );
  if (href)
    return (
      <a href={href} target="_blank" rel="noreferrer" className={cx(cls, "active:bg-ink/5")}>
        {inner}
      </a>
    );
  if (onClick)
    return (
      <button type="button" onClick={onClick} className={cx(cls, "active:bg-ink/5")}>
        {inner}
      </button>
    );
  return <div className={cls}>{inner}</div>;
}

function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cx("relative h-7 w-12 shrink-0 rounded-full transition-colors disabled:opacity-50", checked ? "bg-pine" : "bg-line-2")}
    >
      <span className={cx("absolute top-0.5 left-0 size-6 rounded-full bg-white shadow transition-transform", checked ? "translate-x-5.5" : "translate-x-0.5")} />
    </button>
  );
}
