import type { ReactNode } from "react";
import { useNavigate } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { Button } from "@/components/ui";
import { Card, SettingsPage, StatusPill } from "@/components/kit";

/**
 * Settings → Integrations. Each integration has its own page at
 * /admin/settings/integrations/<name>. A card shows "Connected" when
 * GET /api/integrations/<name> answers `{ connected: true }`.
 */

export function SlackMark({ className = "size-6" }: { className?: string }) {
  return (
    <svg viewBox="0 0 54 54" className={className} aria-hidden="true">
      <path fill="#36C5F0" d="M19.7 0a5.4 5.4 0 0 0 0 10.8h5.4V5.4A5.4 5.4 0 0 0 19.7 0Zm0 14.4H5.4a5.4 5.4 0 0 0 0 10.8h14.3a5.4 5.4 0 0 0 0-10.8Z" />
      <path fill="#2EB67D" d="M54 19.8a5.4 5.4 0 0 0-10.8 0v5.4h5.4a5.4 5.4 0 0 0 5.4-5.4Zm-14.4 0V5.4a5.4 5.4 0 0 0-10.8 0v14.4a5.4 5.4 0 0 0 10.8 0Z" />
      <path fill="#ECB22E" d="M34.2 54a5.4 5.4 0 0 0 0-10.8h-5.4v5.4a5.4 5.4 0 0 0 5.4 5.4Zm0-14.4h14.4a5.4 5.4 0 0 0 0-10.8H34.2a5.4 5.4 0 0 0 0 10.8Z" />
      <path fill="#E01E5A" d="M0 34.2a5.4 5.4 0 0 0 10.8 0v-5.4H5.4A5.4 5.4 0 0 0 0 34.2Zm14.4 0v14.4a5.4 5.4 0 0 0 10.8 0V34.2a5.4 5.4 0 0 0-10.8 0Z" />
    </svg>
  );
}

function GithubMark({ className = "size-6" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
      <path
        fill="currentColor"
        d="M12 .5a11.5 11.5 0 0 0-3.64 22.41c.58.1.79-.25.79-.56v-2c-3.2.7-3.87-1.37-3.87-1.37-.53-1.33-1.28-1.69-1.28-1.69-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.7 1.26 3.36.96.1-.75.4-1.26.73-1.55-2.56-.29-5.25-1.28-5.25-5.7 0-1.26.45-2.29 1.19-3.1-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.77 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.84 1.19 3.1 0 4.43-2.7 5.4-5.27 5.69.41.36.78 1.06.78 2.14v3.17c0 .31.21.67.8.56A11.5 11.5 0 0 0 12 .5Z"
      />
    </svg>
  );
}

function LinearMark({ className = "size-6" }: { className?: string }) {
  return (
    <svg viewBox="0 0 100 100" className={className} aria-hidden="true">
      <path
        fill="#5E6AD2"
        d="M1.2 61.5c-.2-1 1-1.6 1.7-.9l36.5 36.5c.7.7.1 1.9-.9 1.7A50.1 50.1 0 0 1 1.2 61.5ZM0 46.9c0 .4.1.8.4 1.1l51.6 51.6c.3.3.7.4 1.1.4 2.4-.1 4.7-.4 7-.8.8-.2 1.1-1.1.5-1.7L2.5 39.4c-.6-.6-1.5-.3-1.7.5-.4 2.3-.7 4.6-.8 7Zm4.2-17c-.2.4-.1.9.2 1.2l64.5 64.5c.3.3.8.4 1.2.2 1.8-.8 3.5-1.7 5.2-2.7.5-.3.6-1.1.2-1.5L8.4 24.4c-.4-.4-1.2-.4-1.5.2-1 1.7-1.9 3.4-2.7 5.3Zm8.4-11.6c-.3-.3-.4-.9 0-1.3A50 50 0 1 1 83 87.4c-.4.4-1 .4-1.3 0L12.6 18.3Z"
      />
    </svg>
  );
}

type Integration = { name: string; title: string; description: string; icon: ReactNode };

const cards: Integration[] = [
  {
    name: "slack",
    title: "Slack",
    description: "Post new conversations, tickets, feedback, incidents and changelog entries to channels. Reply to customers from Slack threads.",
    icon: <SlackMark />,
  },
  {
    name: "github",
    title: "GitHub",
    description: "Create and link GitHub issues from conversations and feedback posts, and follow their state.",
    icon: <GithubMark className="size-6 text-ink" />,
  },
  {
    name: "linear",
    title: "Linear",
    description: "Create and link Linear issues from conversations and feedback posts, and follow their state.",
    icon: <LinearMark />,
  },
];

function useConnected(name: string) {
  const q = useQuery({
    queryKey: ["integrations", name, "status"],
    queryFn: () => api.get<{ connected?: boolean }>(`/integrations/${name}`),
    retry: false,
    staleTime: 30_000,
  });
  return !!q.data?.connected;
}

function IntegrationCard({ c }: { c: Integration }) {
  const navigate = useNavigate();
  const connected = useConnected(c.name);
  return (
    <Card className="flex flex-col" padded={false}>
      <div className="flex h-full flex-col gap-4 p-5">
        <div className="flex items-start justify-between gap-3">
          <span className="grid size-10 shrink-0 place-items-center rounded-xl border border-line bg-card">{c.icon}</span>
          {connected ? <StatusPill tone="success">Connected</StatusPill> : <StatusPill>Not connected</StatusPill>}
        </div>
        <div className="min-w-0 flex-1">
          <h2 className="text-[15px] font-semibold tracking-[-0.01em]">{c.title}</h2>
          <p className="mt-1 text-[13px] leading-relaxed text-muted">{c.description}</p>
        </div>
        <div>
          <Button variant={connected ? "outline" : "secondary"} onClick={() => navigate(`/admin/settings/integrations/${c.name}`)}>
            {connected ? "Manage" : `Set up ${c.title}`}
          </Button>
        </div>
      </div>
    </Card>
  );
}

export function IntegrationsPage() {
  return (
    <SettingsPage
      title="Integrations"
      subtitle="Connect the tools your team already works in. Each integration uses an app you create in that tool, so your data goes straight from this server to it."
    >
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {cards.map((c) => (
          <IntegrationCard key={c.name} c={c} />
        ))}
      </div>
    </SettingsPage>
  );
}
