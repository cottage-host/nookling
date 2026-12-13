import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { useInfiniteQuery } from "@tanstack/react-query";
import { ArrowDownUp, Building2, Plus } from "lucide-react";
import { api, qs } from "@/lib/api";
import { ago } from "@/lib/format";
import {
  CellTitle, FilterBar, FilterChip, ModuleLayout, Panel, PanelBody, PanelHeader, ResultsBar, SearchField, Table, Td, Th, Tr,
} from "@/components/kit";
import { Badge, Button, EmptyState, ErrorText, Menu, MenuItem, PageLoader } from "@/components/ui";
import { ContactsNav } from "../contacts/ContactsNav";
import { money, type CompanyRow } from "./lib";
import { CompanyFormModal, CompanyMark } from "./modals";

type Page = { companies: CompanyRow[]; total: number; nextCursor: string | null };
const SORTS = [
  { id: "name", label: "Name" },
  { id: "people", label: "Most people" },
  { id: "spend", label: "Highest spend" },
  { id: "last_seen", label: "Last seen" },
  { id: "created", label: "Newest" },
] as const;
// Fixed direction per sort, as the API orders them.
const SORT_DIR = { name: "asc", people: "desc", spend: "desc", last_seen: "desc", created: "desc" } as const;

export function CompaniesList() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const sort = params.get("sort") ?? "name";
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
    queryKey: ["companies", "list", { sort, q }],
    queryFn: ({ pageParam }) => api.get<Page>(`/companies${qs({ sort, q, cursor: pageParam })}`),
    initialPageParam: "",
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const rows = list.data?.pages.flatMap((p) => p.companies) ?? [];
  const total = list.data?.pages[0]?.total;
  const open = (id: string) => navigate(`/admin/contacts/companies/${id}`);
  const setSort = (s: string) => set("sort", s === "name" ? "" : s);
  const sortOf = (s: keyof typeof SORT_DIR) => (sort === s ? SORT_DIR[s] : null);

  return (
    <ModuleLayout id="contacts" nav={<ContactsNav />}>
      <Panel className="flex-1">
        <PanelHeader
          title="Companies"
          subtitle="The accounts your contacts belong to, with their plan and what they spend."
          actions={<Button variant="primary" onClick={() => setCreating(true)}><Plus /> New company</Button>}
        />
        <FilterBar>
          <SearchField value={search} onChange={setSearch} placeholder="Search name, ID, website or plan" className="w-72" />
          <Menu
            trigger={(t) => (
              <FilterChip
                icon={<ArrowDownUp />}
                label="Sort"
                value={sort !== "name" ? SORTS.find((s) => s.id === sort)?.label : undefined}
                onClear={() => setSort("name")}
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
              icon={<Building2 className="size-8" />}
              title={q ? "No companies match" : "No companies yet"}
              body={
                q ? "Try a different name, ID or plan." : (
                  <>Companies appear when the messenger identifies a user with a <code className="rounded bg-ink/5 px-1 font-mono text-[12px]">company</code>, through the API or a CSV import. You can also add one yourself.</>
                )
              }
              action={!q && <Button variant="primary" onClick={() => setCreating(true)}><Plus /> Add a company</Button>}
            />
          ) : (
            <>
              <ResultsBar count={total} noun={["company", "companies"]} />
              <Table>
                <thead>
                  <tr>
                    <Th sort={sortOf("name")} onSort={() => setSort("name")}>Name</Th>
                    <Th className="hidden md:table-cell">Plan</Th>
                    <Th className="w-36" align="right" sort={sortOf("spend")} onSort={() => setSort("spend")}>Monthly spend</Th>
                    <Th className="hidden w-24 md:table-cell" align="right" sort={sortOf("people")} onSort={() => setSort("people")}>People</Th>
                    <Th className="hidden w-28 xl:table-cell" align="right">Employees</Th>
                    <Th className="hidden w-32 lg:table-cell" sort={sortOf("last_seen")} onSort={() => setSort("last_seen")}>Last seen</Th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((c) => (
                    <Tr key={c.id} onClick={() => open(c.id)}>
                      <Td>
                        <CellTitle
                          leading={<CompanyMark name={c.name} size={32} />}
                          title={<Link to={`/admin/contacts/companies/${c.id}`} onClick={(e) => e.stopPropagation()} className="hover:underline">{c.name}</Link>}
                          subtitle={c.website?.replace(/^https?:\/\//, "")}
                        />
                      </Td>
                      <Td className="hidden md:table-cell">{c.plan ? <Badge>{c.plan}</Badge> : <span className="text-faint">—</span>}</Td>
                      <Td align="right" className="text-ink-2">{money(c.monthlySpend) ?? <span className="text-faint">—</span>}</Td>
                      <Td align="right" className="hidden text-ink-2 md:table-cell">{c.peopleCount}</Td>
                      <Td align="right" className="hidden text-ink-2 xl:table-cell">{c.size?.toLocaleString() ?? <span className="text-faint">—</span>}</Td>
                      <Td muted className="hidden lg:table-cell">{c.lastSeenAt ? ago(c.lastSeenAt) : "Never"}</Td>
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
      <CompanyFormModal open={creating} onClose={() => setCreating(false)} onSaved={(c) => open(c.id)} />
    </ModuleLayout>
  );
}
