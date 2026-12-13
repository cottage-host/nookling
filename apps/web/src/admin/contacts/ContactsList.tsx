import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { useInfiniteQuery } from "@tanstack/react-query";
import { ArrowDownUp, Plus, Users } from "lucide-react";
import { api, qs } from "@/lib/api";
import { ago, fullDate } from "@/lib/format";
import {
  CellTitle, FilterBar, FilterChip, ModuleLayout, Panel, PanelBody, PanelHeader, ResultsBar, SearchField, StatusPill, Table, Td, Th, Tr,
} from "@/components/kit";
import { Avatar, Badge, Button, EmptyState, ErrorText, Menu, MenuItem, PageLoader } from "@/components/ui";
import type { ContactFull } from "../inbox/types";
import { ContactsNav, NewContactModal, PEOPLE_VIEWS } from "./ContactsNav";

export type ContactRow = ContactFull & { conversationCount: number };
type Page = { contacts: ContactRow[]; total: number; nextCursor: string | null };

const SORTS = [
  { id: "created", label: "Newest" },
  { id: "last_seen", label: "Last seen" },
  { id: "name", label: "Name" },
] as const;
// Fixed direction per sort, as the API orders them.
const SORT_DIR = { created: "desc", last_seen: "desc", name: "asc" } as const;

export function ContactsList() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const kind = params.get("kind") ?? "";
  const sort = params.get("sort") ?? "created";
  const q = params.get("q") ?? "";
  const [search, setSearch] = useState(q);
  const [creating, setCreating] = useState(false);

  const set = (k: string, v: string) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    setParams(next, { replace: true });
  };
  useEffect(() => {
    if (search === q) return;
    const t = setTimeout(() => set("q", search.trim()), 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);

  const list = useInfiniteQuery({
    queryKey: ["contacts", "list", { kind, sort, q }],
    queryFn: ({ pageParam }) => api.get<Page>(`/contacts${qs({ kind, sort, q, cursor: pageParam })}`),
    initialPageParam: "",
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const rows = list.data?.pages.flatMap((p) => p.contacts) ?? [];
  const total = list.data?.pages[0]?.total;
  const view = PEOPLE_VIEWS.find((v) => v.kind === kind) ?? PEOPLE_VIEWS[0];
  const setSort = (s: string) => set("sort", s === "created" ? "" : s);
  const sortOf = (s: keyof typeof SORT_DIR) => (sort === s ? SORT_DIR[s] : null);
  const open = (id: string) => navigate(`/admin/contacts/${id}`);

  return (
    <ModuleLayout id="contacts" nav={<ContactsNav />}>
      <Panel className="flex-1">
        <PanelHeader
          title={view.label}
          subtitle={<span className="max-md:hidden">Everyone who has talked to you, signed in to your portal or used the messenger.</span>}
          actions={<Button variant="primary" onClick={() => setCreating(true)} aria-label="New contact"><Plus /> <span className="max-md:hidden">New contact</span></Button>}
        />
        <FilterBar>
          <SearchField value={search} onChange={setSearch} placeholder="Search name, email or user ID" className="w-full md:w-72" />
          <Menu
            trigger={(t) => (
              <FilterChip
                icon={<ArrowDownUp />}
                label="Sort"
                value={sort !== "created" ? SORTS.find((s) => s.id === sort)?.label : undefined}
                onClear={() => setSort("created")}
                onClick={t}
              />
            )}
          >
            {(close) => SORTS.map((s) => (
              <MenuItem key={s.id} active={sort === s.id} onClick={() => { close(); setSort(s.id); }}>{s.label}</MenuItem>
            ))}
          </Menu>
        </FilterBar>
        <PanelBody>
          {list.isLoading ? (
            <PageLoader />
          ) : list.isError ? (
            <div className="px-6 py-4"><ErrorText error={list.error} /></div>
          ) : rows.length === 0 ? (
            <EmptyState
              icon={<Users className="size-8" />}
              title={q ? "No contacts match" : "No contacts yet"}
              body={q ? "Try a different name or email." : "People appear here when they message you, sign in to the portal or are added by your team."}
              action={!q && <Button variant="primary" onClick={() => setCreating(true)}><Plus /> Add a contact</Button>}
            />
          ) : (
            <>
              <ResultsBar count={total} noun={["person", "people"]} />
              <Table>
                <thead>
                  <tr>
                    <Th sort={sortOf("name")} onSort={() => setSort("name")}>Name</Th>
                    <Th className="hidden lg:table-cell">Email</Th>
                    <Th className="hidden w-24 md:table-cell">Type</Th>
                    <Th className="hidden w-32 xl:table-cell" align="right">Conversations</Th>
                    <Th className="w-32" sort={sortOf("last_seen")} onSort={() => setSort("last_seen")}>Last seen</Th>
                    <Th className="hidden w-44 md:table-cell" sort={sortOf("created")} onSort={() => setSort("created")}>Created</Th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((c) => (
                    <Tr key={c.id} onClick={() => open(c.id)}>
                      <Td>
                        <CellTitle
                          leading={<Avatar name={c.displayName} src={c.avatarUrl} size={32} />}
                          title={
                            <span className="inline-flex max-w-full items-center gap-2">
                              <Link to={`/admin/contacts/${c.id}`} onClick={(e) => e.stopPropagation()} className="truncate hover:underline">{c.displayName}</Link>
                              {c.blocked && <StatusPill tone="danger">Blocked</StatusPill>}
                            </span>
                          }
                          subtitle={<span className="lg:hidden">{c.email}</span>}
                        />
                      </Td>
                      <Td className="hidden max-w-64 truncate text-ink-2 lg:table-cell">{c.email ?? <span className="text-faint">—</span>}</Td>
                      <Td className="hidden md:table-cell"><Badge>{c.kind === "user" ? "User" : "Lead"}</Badge></Td>
                      <Td className="hidden text-ink-2 xl:table-cell" align="right">{c.conversationCount}</Td>
                      <Td muted>{c.lastSeenAt ? ago(c.lastSeenAt) : "Never"}</Td>
                      <Td muted className="hidden whitespace-nowrap md:table-cell">{fullDate(c.createdAt)}</Td>
                    </Tr>
                  ))}
                </tbody>
              </Table>
              {list.hasNextPage && (
                <div className="flex items-center justify-between px-6 pb-6 text-[13px] text-muted">
                  <span>{total !== undefined && `Showing ${rows.length} of ${total}`}</span>
                  <Button size="sm" variant="outline" onClick={() => void list.fetchNextPage()} loading={list.isFetchingNextPage}>Load more</Button>
                </div>
              )}
            </>
          )}
        </PanelBody>
      </Panel>
      <NewContactModal open={creating} onClose={() => setCreating(false)} />
    </ModuleLayout>
  );
}
