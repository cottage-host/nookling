import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleCheck, CircleDot, CircleDotDashed, CircleX, Plus, Search, X } from "lucide-react";
import { api } from "@/lib/api";
import { Button, Field, IconButton, Input, Menu, MenuItem, MenuSeparator, Modal, Select, Spinner, Textarea, cx, toast } from "@/components/ui";
import { SearchPicker, type PickerOption } from "@/components/search-picker";
import { PROVIDER_LABEL, STATE_LABEL, issueKeys, targetQuery, useIssueLinks, type FoundIssue, type IssueLink, type IssueState, type IssueTarget, type ProviderId, type ProviderStatus, type Target } from "./api";

const stateIcon: Record<IssueState, { icon: typeof CircleDot; className: string }> = {
  open: { icon: CircleDot, className: "text-pine" },
  in_progress: { icon: CircleDotDashed, className: "text-[#b7791f]" },
  completed: { icon: CircleCheck, className: "text-[#6e40c9]" },
  canceled: { icon: CircleX, className: "text-muted" },
};

export function IssueStateIcon({ state, className }: { state: IssueState; className?: string }) {
  const { icon: Icon, className: tone } = stateIcon[state];
  return <Icon aria-hidden className={cx("size-4 shrink-0", tone, className)} />;
}

/**
 * GitHub/Linear issues linked to a feedback post or a conversation, with "Create issue" and
 * "Link existing issue". `variant` matches the host: the post pane, or the
 * Links section of the inbox details sidebar (no frame, an "Issues" subheading).
 */
export function IssueLinks({ target, variant = "pane" }: { target: IssueTarget; variant?: "pane" | "panel" }) {
  const q = useIssueLinks(target);
  const [modal, setModal] = useState<{ kind: "create" | "link"; provider: ProviderId } | null>(null);
  const connected = (q.data?.providers ?? []).filter((p) => p.connected);
  const links = q.data?.links ?? [];

  const addMenu = connected.length > 0 && (
    <Menu
      align="right"
      trigger={(open) =>
        variant === "pane" ? (
          <Button size="sm" variant="ghost" onClick={open} aria-label="Add a linked issue">
            <Plus className="size-3.5" /> Add
          </Button>
        ) : (
          <IconButton label="Add a linked issue" size="sm" onClick={open}>
            <Plus />
          </IconButton>
        )
      }
    >
      {(close) => (
        <>
          {connected.map((p) => (
            <MenuItem key={`c-${p.id}`} onClick={() => { close(); setModal({ kind: "create", provider: p.id }); }}>
              Create {p.label} issue
            </MenuItem>
          ))}
          <MenuSeparator />
          {connected.map((p) => (
            <MenuItem key={`l-${p.id}`} onClick={() => { close(); setModal({ kind: "link", provider: p.id }); }}>
              Link existing {p.label} issue
            </MenuItem>
          ))}
        </>
      )}
    </Menu>
  );

  const addControl = addMenu && (
    <LinkIssuePicker target={target} provider={modal?.kind === "link" ? modal.provider : null} onClose={() => setModal(null)}>
      {addMenu}
    </LinkIssuePicker>
  );

  return (
    <section aria-label="Linked issues" className={variant === "pane" ? "mx-5 border-t border-line py-3" : undefined}>
      {variant === "pane" ? (
        <div className="flex min-h-7 items-center justify-between gap-2">
          <h3 className="text-[13px] font-medium text-muted">Linked issues</h3>
          {addControl}
        </div>
      ) : (
        <div className="flex h-7 items-center justify-between gap-2">
          <h3 className="text-[13px] font-normal text-muted">Issues</h3>
          {addControl}
        </div>
      )}

      {q.isLoading ? (
        <p className="py-1 text-[13px] text-faint">Loading…</p>
      ) : links.length ? (
        <ul className="mt-1 -mx-2 space-y-0.5">
          {links.map((l) => <LinkRow key={l.id} link={l} target={target} />)}
        </ul>
      ) : connected.length ? (
        <p className="mt-1 text-[13px] text-muted">Track the engineering work here. When the issue ships, {"postId" in target ? "voters hear about it." : "you get a note in this conversation."}</p>
      ) : (
        <p className="mt-1 text-[13px] text-muted">
          Connect <Link to="/admin/settings/integrations/github" className="text-pine hover:underline">GitHub</Link> or{" "}
          <Link to="/admin/settings/integrations/linear" className="text-pine hover:underline">Linear</Link> to link issues here.
        </p>
      )}

      {modal?.kind === "create" && (
        <CreateIssueModal target={target} provider={connected.find((p) => p.id === modal.provider)!} onClose={() => setModal(null)} />
      )}
    </section>
  );
}

function LinkRow({ link, target }: { link: IssueLink; target: IssueTarget }) {
  const qc = useQueryClient();
  const remove = useMutation({
    mutationFn: () => api.delete(`/integrations/issues/links/${link.id}`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: issueKeys.links(target) }),
    onError: (e) => toast.error((e as Error).message),
  });
  return (
    <li className="group flex items-start gap-2 rounded-md px-2 py-1.5 hover:bg-paper">
      <span title={`${STATE_LABEL[link.state]} in ${PROVIDER_LABEL[link.provider]}`} className="mt-0.5">
        <IssueStateIcon state={link.state} />
      </span>
      <a href={link.url} target="_blank" rel="noreferrer" className="min-w-0 flex-1 text-[13px]">
        <span className="block truncate text-ink group-hover:underline">{link.title}</span>
        <span className="block truncate text-xs text-muted">
          {PROVIDER_LABEL[link.provider]} · {link.key} · {link.stateName ?? STATE_LABEL[link.state]}
        </span>
      </a>
      <button
        aria-label={`Unlink ${link.key}`}
        title="Unlink"
        disabled={remove.isPending}
        onClick={() => confirm(`Unlink ${link.key}? The issue itself isn't changed.`) && remove.mutate()}
        className="rounded p-0.5 text-faint opacity-0 group-hover:opacity-100 hover:text-danger focus-visible:opacity-100"
      >
        <X className="size-3.5" />
      </button>
    </li>
  );
}

function useInvalidateOnLink(target: IssueTarget, onClose: () => void) {
  const qc = useQueryClient();
  return (l: { link: IssueLink }, verb: string) => {
    void qc.invalidateQueries({ queryKey: issueKeys.links(target) });
    toast.ok(`${verb} ${l.link.key}`);
    onClose();
  };
}

function CreateIssueModal({ target, provider, onClose }: { target: IssueTarget; provider: ProviderStatus; onClose: () => void }) {
  const done = useInvalidateOnLink(target, onClose);
  const draft = useQuery({ queryKey: ["issue-links", "draft", target], queryFn: () => api.get<{ title: string; body: string }>(`/integrations/issues/draft${targetQuery(target)}`), staleTime: 0 });
  const targets = useQuery({ queryKey: ["issue-links", "targets", provider.id], queryFn: () => api.get<{ targets: Target[] }>(`/integrations/issues/targets?provider=${provider.id}`), staleTime: 5 * 60_000 });
  const [title, setTitle] = useState<string | null>(null);
  const [body, setBody] = useState<string | null>(null);
  const [dest, setDest] = useState(provider.defaultTarget?.id ?? "");
  useEffect(() => {
    if (!dest && targets.data?.targets[0]) setDest(targets.data.targets[0].id);
  }, [dest, targets.data]);

  const create = useMutation({
    mutationFn: () =>
      api.post<{ link: IssueLink }>("/integrations/issues/create", { ...target, provider: provider.id, title: title ?? draft.data?.title ?? "", body: body ?? draft.data?.body ?? "", target: dest }),
    onSuccess: (r) => done(r, "Created and linked"),
    onError: (e) => toast.error((e as Error).message),
  });
  const what = provider.id === "github" ? "Repository" : "Team";

  return (
    <Modal
      open
      onClose={onClose}
      title={`Create ${provider.label} issue`}
      width={600}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={create.isPending} disabled={!draft.data || !dest || !(title ?? draft.data.title).trim()} onClick={() => create.mutate()}>
            Create issue
          </Button>
        </>
      }
    >
      {draft.isLoading ? (
        <div className="flex justify-center py-8"><Spinner /></div>
      ) : (
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
          <Field label={what} error={targets.error ? (targets.error as Error).message : null}>
            <Select value={dest} onChange={(e) => setDest(e.target.value)} disabled={targets.isLoading}>
              {!targets.data && dest && <option value={dest}>{provider.defaultTarget?.name ?? dest}</option>}
              {targets.data?.targets.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </Select>
          </Field>
          <Field label="Title">
            <Input autoFocus value={title ?? draft.data?.title ?? ""} onChange={(e) => setTitle(e.target.value)} maxLength={256} />
          </Field>
          <Field label="Description" hint="Markdown. Includes a link back here so engineers can see who asked.">
            <Textarea rows={9} value={body ?? draft.data?.body ?? ""} onChange={(e) => setBody(e.target.value)} className="font-mono text-[13px]" />
          </Field>
        </form>
      )}
    </Modal>
  );
}

/** Search an issue tracker and link a result, or paste a URL / key and press Enter. Anchored to the Add button. */
function LinkIssuePicker({ target, provider, onClose, children }: { target: IssueTarget; provider: ProviderId | null; onClose: () => void; children: ReactNode }) {
  const done = useInvalidateOnLink(target, onClose);
  const [text, setText] = useState("");
  const [debounced, setDebounced] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setDebounced(text.trim()), 300);
    return () => clearTimeout(t);
  }, [text]);
  const search = useQuery({
    queryKey: ["issue-links", "search", provider, debounced],
    queryFn: () => api.get<{ issues: FoundIssue[] }>(`/integrations/issues/search?provider=${provider}&q=${encodeURIComponent(debounced)}`),
    enabled: !!provider && debounced.length > 1,
    retry: false,
  });
  const link = useMutation({
    mutationFn: (ref: string) => api.post<{ link: IssueLink }>("/integrations/issues/links", { ...target, provider, ref }),
    onSuccess: (r) => done(r, "Linked"),
    onError: (e) => toast.error((e as Error).message),
  });
  const issues = debounced.length > 1 && text.trim() === debounced ? (search.data?.issues ?? []) : [];
  const options: PickerOption[] = issues.map((i) => ({
    id: i.key,
    label: i.title,
    icon: <IssueStateIcon state={i.state} />,
    hint: `${i.key} · ${i.stateName}`,
  }));
  const name = provider ? PROVIDER_LABEL[provider] : "";
  return (
    <SearchPicker
      open={!!provider}
      onOpenChange={(o) => !o && onClose()}
      trigger={() => children}
      align="end"
      width={400}
      query={text}
      onQuery={setText}
      options={options}
      onPick={(key) => link.mutate(key)}
      keepOpen
      onEnter={(raw) => link.mutate(raw)}
      loading={search.isFetching || link.isPending}
      placeholder={provider === "github" ? "Search GitHub issues" : "Search Linear issues"}
      label={`Link existing ${name} issue`}
      empty={search.error ? (search.error as Error).message : debounced.length > 1 ? `No issues match “${debounced}”.` : "Type to search."}
      footer={<>Or paste an issue URL or {provider === "github" ? "owner/repo#123" : "key like ENG-123"} and press Enter.</>}
    />
  );
}
