import { useState, type ReactNode } from "react";
import {
  Archive,
  BookOpen,
  Check,
  CircleDot,
  Copy,
  Download,
  Filter,
  Inbox,
  Mail,
  MoreHorizontal,
  Pencil,
  Plus,
  Rocket,
  Settings2,
  Sparkles,
  Star,
  Tag,
  Trash2,
  User,
  Users,
} from "lucide-react";
import {
  AsideBlock,
  Breadcrumbs,
  Callout,
  Card,
  CardGrid,
  CellTitle,
  DetailRow,
  DetailSection,
  DetailsSidebar,
  DocHeader,
  FilterBar,
  FilterChip,
  HelpLink,
  IconTile,
  Kbd,
  ModuleLayout,
  Panel,
  PanelBody,
  PanelHeader,
  PortalCard,
  PortalColumns,
  PortalContainer,
  PortalFormCard,
  PortalHero,
  PortalList,
  PortalListItem,
  PortalSection,
  ResultsBar,
  SearchField,
  Segmented,
  SettingsSection,
  StatCard,
  StatusPill,
  SubNav,
  SubNavAction,
  SubNavGroup,
  SubNavItem,
  Table,
  Tabs,
  Td,
  Th,
  Tr,
  List,
  ListRow,
  type Tone,
} from "@/components/kit";
import {
  Avatar,
  Badge,
  Button,
  EmptyState,
  ErrorText,
  Field,
  IconButton,
  Input,
  Menu,
  MenuItem,
  Modal,
  Select,
  Spinner,
  Textarea,
  Toggle,
  toast,
} from "@/components/ui";

/**
 * /admin/kit: a living style guide. Every admin and portal kit component with realistic
 * sample content. Static on purpose: nothing here talks to the API.
 */

const SECTIONS = [
  { id: "layout", label: "Module layout", icon: <Inbox /> },
  { id: "headers", label: "Panel headers", icon: <Settings2 /> },
  { id: "lists", label: "Filters and tables", icon: <Filter /> },
  { id: "details", label: "Details sidebar", icon: <User /> },
  { id: "settings", label: "Settings", icon: <Settings2 /> },
  { id: "status", label: "Status and feedback", icon: <CircleDot /> },
  { id: "controls", label: "Buttons and controls", icon: <Pencil /> },
  { id: "display", label: "Display", icon: <Star /> },
  { id: "overlays", label: "Modal and menu", icon: <Sparkles /> },
  { id: "portal", label: "Portal", icon: <BookOpen /> },
] as const;

const go = (id: string) =>
  document
    .getElementById(`kit-${id}`)
    ?.scrollIntoView({ behavior: "smooth", block: "start" });

function Specimen({
  id,
  title,
  description,
  children,
  frame,
}: {
  id: string;
  title: string;
  description: ReactNode;
  children: ReactNode;
  frame?: boolean;
}) {
  return (
    <section id={`kit-${id}`} className="scroll-mt-4">
      <h2 className="text-[17px] font-semibold tracking-[-0.015em]">{title}</h2>
      <p className="mt-1 max-w-3xl text-[13px] text-muted">{description}</p>
      {frame ? (
        // A nested ModuleLayout without a nav, so demo headers don't toggle this page's SubNav.
        <div className="mt-4 rounded-2xl bg-frame p-3">
          <ModuleLayout id="kit-specimen">
            <div className="flex min-w-0 flex-1 flex-col gap-2">{children}</div>
          </ModuleLayout>
        </div>
      ) : (
        <div className="mt-4 space-y-6">{children}</div>
      )}
    </section>
  );
}

/** Small caption above a group of specimens. */
function Label({ children }: { children: ReactNode }) {
  return <p className="mb-2 text-xs font-medium text-muted">{children}</p>;
}

const people = [
  {
    name: "Maya Lindqvist",
    email: "maya@northwind.io",
    company: "Northwind",
    plan: "Scale",
    status: ["Active", "success"] as [string, Tone],
    seen: "2 min ago",
  },
  {
    name: "Tomás Reyes",
    email: "tomas@brightpath.co",
    company: "Brightpath",
    plan: "Starter",
    status: ["Trial", "info"] as [string, Tone],
    seen: "1 hour ago",
  },
  {
    name: "Priya Shah",
    email: "priya@ledgerly.app",
    company: "Ledgerly",
    plan: "Scale",
    status: ["Overdue", "warning"] as [string, Tone],
    seen: "Yesterday",
  },
  {
    name: "Jon Okafor",
    email: "jon@fieldnote.dev",
    company: "Fieldnote",
    plan: "Free",
    status: ["Churned", "neutral"] as [string, Tone],
    seen: "3 weeks ago",
  },
];

export function KitPage() {
  const [active, setActive] = useState<string>("layout");
  const [tab, setTab] = useState("overview");
  const [view, setView] = useState<"list" | "board">("list");
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<string | undefined>("Open");
  const [toggle, setToggle] = useState(true);
  const [modal, setModal] = useState(false);
  const [selected, setSelected] = useState(0);
  const [portalQ, setPortalQ] = useState("");

  const nav = (
    <SubNav
      title="UI kit"
      actions={
        <SubNavAction
          label="Example action"
          onClick={() => toast.ok("SubNavAction clicked")}
        />
      }
    >
      {SECTIONS.map((s) => (
        <SubNavItem
          key={s.id}
          icon={s.icon}
          label={s.label}
          active={active === s.id}
          onClick={() => {
            setActive(s.id);
            go(s.id);
          }}
        />
      ))}
    </SubNav>
  );

  return (
    <ModuleLayout id="kit" nav={nav}>
      <Panel className="flex-1">
        <PanelHeader
          title="UI kit"
          subtitle="Every admin and portal building block, with sample content. Import them from @/components/kit."
          actions={<HelpLink href="https://lucide.dev/icons">Icons</HelpLink>}
        />
        <PanelBody padded width="wide">
          <div className="space-y-14 pb-10">
            {/* ── Layout ── */}
            <Specimen
              id="layout"
              frame
              title="Module layout"
              description="ModuleLayout puts a SubNav panel next to the page. The SubNav holds the module title, a + SubNavAction, items with icons and counts, and collapsible SubNavGroups. This page uses one on the left."
            >
              <div className="h-[420px]">
                <ModuleLayout
                  id="kit-demo"
                  nav={
                    <SubNav
                      title="Inbox"
                      actions={
                        <SubNavAction
                          label="New conversation"
                          onClick={() => {}}
                        />
                      }
                      footer={
                        <SubNavItem
                          icon={<Settings2 />}
                          label="Inbox settings"
                          onClick={() => {}}
                        />
                      }
                    >
                      <SubNavItem
                        icon={<Inbox />}
                        label="Your inbox"
                        count={4}
                        active={selected === 0}
                        onClick={() => setSelected(0)}
                      />
                      <SubNavItem
                        icon={<Users />}
                        label="Unassigned"
                        count={12}
                        active={selected === 1}
                        onClick={() => setSelected(1)}
                      />
                      <SubNavItem
                        icon={<Mail />}
                        label="All"
                        count={86}
                        active={selected === 2}
                        onClick={() => setSelected(2)}
                      />
                      <SubNavGroup
                        label="Teams"
                        action={
                          <SubNavAction label="New team" onClick={() => {}} />
                        }
                      >
                        <SubNavItem
                          icon={<span>💳</span>}
                          label="Billing"
                          count={3}
                          onClick={() => {}}
                        />
                        <SubNavItem
                          icon={<span>🛠️</span>}
                          label="Technical support"
                          count={7}
                          onClick={() => {}}
                        />
                      </SubNavGroup>
                      <SubNavGroup label="Tags" defaultOpen={false}>
                        <SubNavItem
                          icon={<Tag />}
                          label="Bug report"
                          onClick={() => {}}
                        />
                      </SubNavGroup>
                    </SubNav>
                  }
                >
                  <Panel className="flex-1">
                    <PanelHeader
                      title={["Your inbox", "Unassigned", "All"][selected]}
                      subtitle="The page is always a Panel starting with a PanelHeader. The button on the left collapses the SubNav."
                    />
                    <EmptyState
                      icon={<Inbox className="size-8" />}
                      title="You're all caught up"
                      body="New conversations assigned to you show up here."
                    />
                  </Panel>
                </ModuleLayout>
              </div>
            </Specimen>

            {/* ── Headers ── */}
            <Specimen
              id="headers"
              frame
              title="Panel headers"
              description="Title, optional subtitle, actions on the right (secondary first, the one primary last). Detail pages use back instead of the menu toggle; sub-sections use Tabs."
            >
              <div className="space-y-2">
                <Panel>
                  <PanelHeader
                    title="Contacts"
                    subtitle="2,481 people · 312 seen this week"
                    actions={
                      <>
                        <Button variant="outline">
                          <Download /> Export
                        </Button>
                        <Button variant="primary">
                          <Plus /> New contact
                        </Button>
                      </>
                    }
                  />
                </Panel>
                <Panel>
                  <PanelHeader
                    back={{ to: "/admin/kit", label: "Back to contacts" }}
                    title="Maya Lindqvist"
                    subtitle="maya@northwind.io · Northwind"
                    actions={
                      <>
                        <IconButton label="More actions" filled>
                          <MoreHorizontal />
                        </IconButton>
                        <Button variant="primary">
                          <Mail /> Message
                        </Button>
                      </>
                    }
                    tabs={
                      <Tabs
                        value={tab}
                        onChange={setTab}
                        items={[
                          { value: "overview", label: "Overview" },
                          {
                            value: "conversations",
                            label: "Conversations",
                            count: 14,
                          },
                          { value: "tickets", label: "Tickets", count: 2 },
                          { value: "activity", label: "Activity" },
                        ]}
                      />
                    }
                  />
                  <div className="px-6 py-5 text-sm text-muted">
                    Showing the “{tab}” tab.
                  </div>
                </Panel>
              </div>
            </Specimen>

            {/* ── Lists ── */}
            <Specimen
              id="lists"
              frame
              title="Filters, results and tables"
              description="FilterBar (SearchField first, then FilterChips or Segmented), ResultsBar (count and bulk actions), then Table, or List for rows that aren't tabular. Row actions go in a ⋯ menu at the end of the row."
            >
              <div className="space-y-2">
                <Panel>
                  <PanelHeader
                    title="All contacts"
                    actions={
                      <Button variant="primary">
                        <Plus /> New contact
                      </Button>
                    }
                  />
                  <FilterBar
                    end={
                      <Segmented
                        label="View"
                        value={view}
                        onChange={setView}
                        options={[
                          { value: "list", label: "List" },
                          { value: "board", label: "Board" },
                        ]}
                      />
                    }
                  >
                    <SearchField
                      value={q}
                      onChange={setQ}
                      placeholder="Search contacts"
                    />
                    <FilterChip
                      label="Status"
                      value={status}
                      onClear={() => setStatus(undefined)}
                      onClick={() => setStatus("Open")}
                    />
                    <FilterChip label="Plan" icon={<Star />} />
                    <FilterChip label="Company" />
                  </FilterBar>
                  <ResultsBar
                    count={people.length}
                    noun={["contact", "contacts"]}
                    actions={
                      <>
                        <Button size="sm" variant="outline">
                          <Tag /> Add tag
                        </Button>
                        <Button size="sm" variant="ghost">
                          <Archive /> Archive
                        </Button>
                      </>
                    }
                    end={
                      <span className="text-xs text-muted">
                        Sorted by last seen
                      </span>
                    }
                  />
                  <Table>
                    <thead>
                      <tr>
                        <Th>Name</Th>
                        <Th className="hidden md:table-cell">Company</Th>
                        <Th>Status</Th>
                        <Th sort="desc" onSort={() => {}}>
                          Last seen
                        </Th>
                        <Th className="w-12">
                          <span className="sr-only">Actions</span>
                        </Th>
                      </tr>
                    </thead>
                    <tbody>
                      {people.map((p, i) => (
                        <Tr
                          key={p.email}
                          onClick={() => setSelected(i)}
                          selected={selected === i}
                        >
                          <Td>
                            <CellTitle
                              leading={<Avatar name={p.name} size={32} />}
                              title={p.name}
                              subtitle={p.email}
                            />
                          </Td>
                          <Td className="hidden md:table-cell">
                            {p.company} <Badge className="ml-1">{p.plan}</Badge>
                          </Td>
                          <Td>
                            <StatusPill tone={p.status[1]}>
                              {p.status[0]}
                            </StatusPill>
                          </Td>
                          <Td muted>{p.seen}</Td>
                          <Td align="right">
                            <span onClick={(e) => e.stopPropagation()}>
                              <RowMenu name={p.name} />
                            </span>
                          </Td>
                        </Tr>
                      ))}
                    </tbody>
                  </Table>
                </Panel>
                <Panel>
                  <PanelHeader
                    title="Saved replies"
                    subtitle="List and ListRow, for rows that read better than a table."
                  />
                  <List className="py-2">
                    {[
                      [
                        "Refund policy",
                        "Refunds are available within 30 days of purchase. Reply with your order number and we'll sort it out.",
                      ],
                      [
                        "Password reset",
                        "You can reset your password from the sign-in page. The link is valid for one hour.",
                      ],
                      [
                        "Thanks for the idea",
                        "Thanks for sharing this. I've added your vote to the request so the product team sees it.",
                      ],
                    ].map(([title, body], i) => (
                      <ListRow key={title} onClick={() => {}}>
                        <div className="min-w-0 flex-1">
                          <p className="font-medium">{title}</p>
                          <p className="truncate text-[13px] text-muted">
                            {body}
                          </p>
                        </div>
                        <span className="text-xs text-muted">
                          Used {[42, 17, 8][i]} times
                        </span>
                      </ListRow>
                    ))}
                  </List>
                </Panel>
              </div>
            </Specimen>

            {/* ── Details ── */}
            <Specimen
              id="details"
              frame
              title="Details sidebar"
              description="Detail views add a DetailsSidebar on the right, with collapsible DetailSections of DetailRow label and value pairs."
            >
              <div className="flex h-[440px] gap-2">
                <Panel className="flex-1">
                  <PanelHeader
                    back={{ to: "/admin/kit", label: "Back to inbox" }}
                    title="Can't export invoices to CSV"
                    subtitle="Maya Lindqvist · Northwind"
                    actions={
                      <Button variant="primary">
                        <Check /> Close
                      </Button>
                    }
                  />
                  <PanelBody padded>
                    <div className="flex gap-3">
                      <Avatar name="Maya Lindqvist" size={32} />
                      <div className="max-w-lg rounded-2xl bg-paper px-4 py-3 text-sm">
                        Hi! The export button on the invoices page spins forever
                        and nothing downloads. It worked last week. Any ideas?
                      </div>
                    </div>
                  </PanelBody>
                </Panel>
                <DetailsSidebar
                  title="Details"
                  actions={
                    <IconButton label="Sidebar options">
                      <MoreHorizontal />
                    </IconButton>
                  }
                >
                  <DetailSection title="Conversation" icon={<Mail />}>
                    <dl>
                      <DetailRow label="Assignee">
                        <span className="inline-flex items-center gap-1.5">
                          <Avatar name="Ann Weber" size={18} /> Ann Weber
                        </span>
                      </DetailRow>
                      <DetailRow label="Team">💳 Billing</DetailRow>
                      <DetailRow label="Status">
                        <StatusPill tone="success">Open</StatusPill>
                      </DetailRow>
                      <DetailRow label="Started">Today, 09:42</DetailRow>
                    </dl>
                  </DetailSection>
                  <DetailSection title="Contact" icon={<User />}>
                    <dl>
                      <DetailRow label="Email">maya@northwind.io</DetailRow>
                      <DetailRow label="Company">Northwind</DetailRow>
                      <DetailRow label="Plan">
                        <Badge>Scale</Badge>
                      </DetailRow>
                    </dl>
                  </DetailSection>
                  <DetailSection
                    title="Recent conversations"
                    defaultOpen={false}
                  >
                    <p className="text-[13px] text-muted">
                      3 earlier conversations
                    </p>
                  </DetailSection>
                </DetailsSidebar>
              </div>
            </Specimen>

            {/* ── Settings ── */}
            <Specimen
              id="settings"
              title="Settings sections"
              description="SettingsPage gives a Panel with Save in the header. Each SettingsSection is a card: explanation on the left, controls on the right. Destructive actions go in a danger section at the bottom."
            >
              <SettingsSection
                title="Workspace"
                description="Shown on your portal, in the messenger and in emails."
                help={{
                  href: "https://example.com",
                  label: "How branding works",
                }}
              >
                <Field label="Name">
                  <Input defaultValue="Acme" />
                </Field>
                <Field
                  label="Time zone"
                  hint="Used for office hours and reports."
                >
                  <Select defaultValue="Europe/Berlin">
                    <option>Europe/Berlin</option>
                    <option>America/New_York</option>
                  </Select>
                </Field>
              </SettingsSection>
              <SettingsSection
                layout="stack"
                title="Notifications"
                description='layout="stack" puts the controls under the heading, for lists and wide content.'
                footer={<Button variant="primary">Save notifications</Button>}
              >
                <div className="divide-y divide-line rounded-xl border border-line px-4">
                  <Toggle
                    label="New conversation"
                    description="Email me when a conversation is assigned to me."
                    checked={toggle}
                    onChange={setToggle}
                  />
                  <Toggle
                    label="Weekly summary"
                    checked={!toggle}
                    onChange={(v) => setToggle(!v)}
                  />
                </div>
              </SettingsSection>
              <SettingsSection
                tone="danger"
                title="Delete workspace"
                description="Removes every conversation, contact and article. This can't be undone."
              >
                <div>
                  <Button variant="danger">
                    <Trash2 /> Delete workspace
                  </Button>
                </div>
              </SettingsSection>
            </Specimen>

            {/* ── Status ── */}
            <Specimen
              id="status"
              title="Status and feedback"
              description="StatusPill for states (not coloured badges), Callout for page-level notices, ErrorText for a failed request, StatCard for numbers."
            >
              <div>
                <Label>StatusPill tones</Label>
                <div className="flex flex-wrap gap-2">
                  {(
                    [
                      "neutral",
                      "success",
                      "warning",
                      "danger",
                      "info",
                      "brand",
                    ] as Tone[]
                  ).map((t) => (
                    <StatusPill key={t} tone={t}>
                      {
                        {
                          neutral: "Draft",
                          success: "Published",
                          warning: "Degraded",
                          danger: "Outage",
                          info: "Scheduled",
                          brand: "In progress",
                        }[t]
                      }
                    </StatusPill>
                  ))}
                </div>
              </div>
              <div className="grid gap-3 lg:grid-cols-2">
                <Callout tone="info" title="Email isn't connected yet">
                  Replies are queued until you set SMTP_HOST in your
                  environment.
                </Callout>
                <Callout tone="success" icon={<Check />}>
                  Your domain is verified. HTTPS certificates are issued
                  automatically.
                </Callout>
                <Callout
                  tone="warning"
                  title="Trial ends in 3 days"
                  action={
                    <Button size="sm" variant="outline">
                      Upgrade
                    </Button>
                  }
                >
                  Add a payment method to keep your history.
                </Callout>
                <Callout tone="danger" onDismiss={() => {}}>
                  We couldn't reach your identity provider. Check the issuer URL
                  and try again.
                </Callout>
              </div>
              <div>
                <Label>ErrorText</Label>
                <ErrorText
                  error={new Error("That email is already on your team.")}
                />
              </div>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <StatCard
                  label="New conversations"
                  value="1,284"
                  trend={{ value: "+12%", good: true }}
                  hint="vs last week"
                />
                <StatCard
                  label="Median first reply"
                  value="4m 12s"
                  trend={{ value: "+38s", good: false }}
                  hint="vs last week"
                />
                <StatCard label="Closed" value="1,107" hint="86% of new" />
                <StatCard label="Satisfaction" value="94%" />
              </div>
            </Specimen>

            {/* ── Controls ── */}
            <Specimen
              id="controls"
              title="Buttons and controls"
              description="One primary button per screen. Lucide icons in Button, IconButton and MenuItem size themselves. brand is for the portal only."
            >
              <div>
                <Label>Button variants (md, then sm)</Label>
                <div className="flex flex-wrap items-center gap-2">
                  <Button variant="primary">
                    <Plus /> Primary
                  </Button>
                  <Button variant="secondary">Secondary</Button>
                  <Button variant="outline">Outline</Button>
                  <Button variant="ghost">Ghost</Button>
                  <Button variant="danger">Danger</Button>
                  <Button variant="brand">Brand</Button>
                  <Button variant="primary" loading>
                    Saving
                  </Button>
                  <Button disabled>Disabled</Button>
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <Button size="sm" variant="primary">
                    <Plus /> Primary
                  </Button>
                  <Button size="sm" variant="secondary">
                    Secondary
                  </Button>
                  <Button size="sm" variant="outline">
                    <Copy /> Outline
                  </Button>
                  <Button size="sm" variant="ghost">
                    Ghost
                  </Button>
                  <Button size="sm" variant="danger">
                    Danger
                  </Button>
                  <Button size="sm" variant="brand">
                    Brand
                  </Button>
                </div>
              </div>
              <div>
                <Label>IconButton (plain, filled, small)</Label>
                <div className="flex items-center gap-2">
                  <IconButton label="Edit">
                    <Pencil />
                  </IconButton>
                  <IconButton label="More actions" filled>
                    <MoreHorizontal />
                  </IconButton>
                  <IconButton label="Copy" size="sm">
                    <Copy />
                  </IconButton>
                  <IconButton label="Add" size="sm" filled>
                    <Plus />
                  </IconButton>
                  <IconButton label="Delete" className="hover:text-danger">
                    <Trash2 />
                  </IconButton>
                </div>
              </div>
              <div className="grid gap-4 md:grid-cols-2">
                <Field label="Email" hint="We'll send the invite here.">
                  <Input type="email" placeholder="jane@example.com" />
                </Field>
                <Field label="Role">
                  <Select defaultValue="agent">
                    <option value="agent">Agent</option>
                    <option value="admin">Admin</option>
                  </Select>
                </Field>
                <Field label="Name" error="Give the tag a name.">
                  <Input />
                </Field>
                <Field label="Description">
                  <Textarea rows={2} placeholder="Optional" />
                </Field>
                <div className="rounded-xl border border-line px-4">
                  <Toggle
                    label="Round-robin assignment"
                    description="Give new conversations to the next teammate who isn't away."
                    checked={toggle}
                    onChange={setToggle}
                  />
                </div>
                <div className="flex items-center gap-3">
                  <Segmented
                    label="Status"
                    value={view}
                    onChange={setView}
                    options={[
                      { value: "list", label: "Published" },
                      { value: "board", label: "Drafts" },
                    ]}
                  />
                  <SearchField
                    value={q}
                    onChange={setQ}
                    placeholder="Search"
                    className="w-48"
                  />
                </div>
              </div>
            </Specimen>

            {/* ── Display ── */}
            <Specimen
              id="display"
              title="Display"
              description="Badge for neutral tags and labels, Avatar, Card for grouped content, EmptyState for empty lists, Kbd for shortcuts, Spinner and PageLoader while loading."
            >
              <div className="flex flex-wrap items-center gap-2">
                <Badge>Scale plan</Badge>
                <Badge>Customer ticket</Badge>
                <Badge color="#2f6fb3">Bug report</Badge>
                <Badge color="#b8860b">Billing</Badge>
                <span className="mx-2 h-5 w-px bg-line" />
                <Avatar name="Ann Weber" size={24} />
                <Avatar name="Tomás Reyes" size={32} />
                <Avatar name="Priya Shah" size={40} />
                <span className="mx-2 h-5 w-px bg-line" />
                <span className="text-[13px] text-muted">
                  Open palette <Kbd>⌘</Kbd> <Kbd>K</Kbd>
                </span>
                <Spinner className="ml-2" />
              </div>
              <div className="grid gap-3 lg:grid-cols-2">
                <Card
                  title="Conversations by channel"
                  actions={
                    <Button size="sm" variant="ghost">
                      View report
                    </Button>
                  }
                >
                  <div className="space-y-2 text-sm">
                    {[
                      ["Messenger", 64],
                      ["Email", 28],
                      ["API", 8],
                    ].map(([k, v]) => (
                      <div key={k} className="flex items-center gap-3">
                        <span className="w-20 text-muted">{k}</span>
                        <span
                          className="h-2 rounded-full bg-pine"
                          style={{ width: `${v}%` }}
                        />
                        <span className="text-xs text-muted tabular-nums">
                          {v}%
                        </span>
                      </div>
                    ))}
                  </div>
                </Card>
                <Card padded={false}>
                  <EmptyState
                    icon={<Tag className="size-8" />}
                    title="No tags yet"
                    body="Create tags like “Billing” or “Bug report” to sort conversations."
                    action={
                      <Button variant="primary">
                        <Plus /> New tag
                      </Button>
                    }
                  />
                </Card>
              </div>
            </Specimen>

            {/* ── Overlays ── */}
            <Specimen
              id="overlays"
              title="Modal and menu"
              description="Modal for focused tasks with the confirm action in the footer; Menu anchored to its trigger for row and header actions."
            >
              <div className="flex flex-wrap items-center gap-3">
                <Button variant="outline" onClick={() => setModal(true)}>
                  Open modal
                </Button>
                <Menu
                  trigger={(t) => (
                    <Button variant="outline" onClick={t}>
                      Open menu
                    </Button>
                  )}
                >
                  {(close) => (
                    <>
                      <MenuItem onClick={close}>
                        <Pencil /> Edit
                      </MenuItem>
                      <MenuItem onClick={close} active>
                        <Check /> Mark as done
                      </MenuItem>
                      <MenuItem onClick={close}>
                        <Copy /> Duplicate
                      </MenuItem>
                      <MenuItem onClick={close} danger>
                        <Trash2 /> Delete
                      </MenuItem>
                    </>
                  )}
                </Menu>
                <RowMenu name="this row" />
                <Button
                  variant="ghost"
                  onClick={() => toast.ok("Changes saved")}
                >
                  Show a toast
                </Button>
              </div>
              <Modal
                open={modal}
                onClose={() => setModal(false)}
                title="Invite a teammate"
                footer={
                  <>
                    <Button variant="ghost" onClick={() => setModal(false)}>
                      Cancel
                    </Button>
                    <Button variant="primary" onClick={() => setModal(false)}>
                      Send invite
                    </Button>
                  </>
                }
              >
                <div className="space-y-4">
                  <Field label="Email">
                    <Input
                      type="email"
                      autoFocus
                      placeholder="jane@example.com"
                    />
                  </Field>
                  <Field label="Role">
                    <Select defaultValue="agent">
                      <option value="agent">
                        Agent — answers conversations, edits content
                      </option>
                      <option value="admin">
                        Admin — also manages settings and team
                      </option>
                    </Select>
                  </Field>
                </div>
              </Modal>
            </Specimen>

            {/* ── Portal ── */}
            <Specimen
              id="portal"
              title="Portal"
              description="Customer-facing pages: one PortalHero, then a PortalContainer with Breadcrumbs, PortalSections, CardGrid + PortalCard, PortalList, PortalColumns + AsideBlock, DocHeader and PortalFormCard. Accents use brand, never pine."
            >
              <div className="portal overflow-hidden rounded-2xl border border-line bg-paper text-ink">
                <PortalHero
                  title="How can we help?"
                  subtitle="Guides and answers from the Acme team."
                  search={{
                    value: portalQ,
                    onChange: setPortalQ,
                    placeholder: "Search for articles",
                  }}
                />
                <PortalContainer>
                  <PortalSection
                    title="Collections"
                    description="Browse by topic."
                  >
                    <CardGrid>
                      {[
                        [
                          <Rocket key="r" />,
                          "Getting started",
                          "Set up your workspace and invite your team.",
                          12,
                        ],
                        [
                          <Users key="u" />,
                          "Account and billing",
                          "Plans, invoices and seats.",
                          8,
                        ],
                        [
                          <Sparkles key="s" />,
                          "Integrations",
                          "Connect Slack, GitHub and Linear.",
                          5,
                        ],
                      ].map(([icon, title, body, n]) => (
                        <PortalCard key={String(title)} to="/admin/kit">
                          <IconTile>{icon}</IconTile>
                          <p className="mt-4 font-semibold">{title}</p>
                          <p className="mt-1 text-sm text-muted">{body}</p>
                          <p className="mt-3 text-xs text-faint">
                            {n} articles
                          </p>
                        </PortalCard>
                      ))}
                    </CardGrid>
                  </PortalSection>
                  <PortalSection
                    title="Popular articles"
                    action={
                      <Button variant="brand" size="sm">
                        Contact us
                      </Button>
                    }
                  >
                    <PortalList>
                      <PortalListItem
                        to="/admin/kit"
                        title="Invite your team"
                        description="Add teammates as agents or admins and set their roles."
                        meta="Getting started · 3 min read"
                      />
                      <PortalListItem
                        to="/admin/kit"
                        title="Export invoices"
                        description="Download invoices as CSV or PDF from the billing page."
                        meta="Account and billing · 2 min read"
                      />
                      <PortalListItem
                        title="Connect Slack"
                        description="Get notified about new conversations in a channel."
                        meta="Integrations"
                        trailing={<StatusPill tone="info">New</StatusPill>}
                      />
                    </PortalList>
                  </PortalSection>
                </PortalContainer>
              </div>

              <div className="portal overflow-hidden rounded-2xl border border-line bg-paper text-ink">
                <PortalHero size="compact" />
                <PortalContainer>
                  <Breadcrumbs
                    items={[
                      { label: "Help center", to: "/admin/kit" },
                      { label: "Getting started", to: "/admin/kit" },
                      { label: "Invite your team" },
                    ]}
                  />
                  <PortalColumns
                    aside={
                      <>
                        <AsideBlock title="On this page">
                          <ul className="space-y-1.5 text-sm text-muted">
                            <li className="text-brand">Send an invite</li>
                            <li>Choose a role</li>
                            <li>Resend or revoke</li>
                          </ul>
                        </AsideBlock>
                        <AsideBlock title="Need more help?">
                          <Button variant="brand" size="sm">
                            Contact us
                          </Button>
                        </AsideBlock>
                      </>
                    }
                  >
                    <DocHeader
                      title="Invite your team"
                      description="Add teammates so they can answer conversations and write articles."
                      meta={
                        <>
                          <Avatar name="Ann Weber" size={24} /> Written by Ann
                          Weber · Updated 2 days ago
                        </>
                      }
                    />
                    <p className="text-[15px] leading-relaxed text-ink-2">
                      Open Settings, choose Teammates and select Invite
                      teammate. Enter their email and pick a role. They get an
                      email with a link that's valid for seven days.
                    </p>
                  </PortalColumns>
                </PortalContainer>
              </div>

              <div className="portal rounded-2xl border border-line bg-paper px-5 py-10 text-ink">
                <PortalFormCard
                  title="Sign in"
                  description="Sign in to vote on ideas and follow your requests."
                  footer={
                    <>
                      No account yet?{" "}
                      <a href="#" className="text-brand hover:underline">
                        Create one
                      </a>
                    </>
                  }
                >
                  <div className="space-y-4">
                    <Field label="Email">
                      <Input type="email" placeholder="you@company.com" />
                    </Field>
                    <Button variant="brand" className="h-10 w-full">
                      Continue with email
                    </Button>
                  </div>
                </PortalFormCard>
              </div>
            </Specimen>
          </div>
        </PanelBody>
      </Panel>
    </ModuleLayout>
  );
}

function RowMenu({ name }: { name: string }) {
  return (
    <Menu
      align="right"
      trigger={(t) => (
        <IconButton label={`Options for ${name}`} onClick={t}>
          <MoreHorizontal />
        </IconButton>
      )}
    >
      {(close) => (
        <>
          <MenuItem onClick={close}>
            <Pencil /> Edit
          </MenuItem>
          <MenuItem onClick={close} danger>
            <Trash2 /> Delete
          </MenuItem>
        </>
      )}
    </Menu>
  );
}
