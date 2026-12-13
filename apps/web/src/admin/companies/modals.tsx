import { useEffect, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { api, qs } from "@/lib/api";
import { Avatar, Button, ErrorText, Field, Input, Modal, cx, toast } from "@/components/ui";
import { SearchPicker, type PickerOption } from "@/components/search-picker";
import { companyKeys, type Company, type CompanyRow } from "./lib";

/** Create or edit a company. Spend is typed in dollars and stored in cents. */
export function CompanyFormModal({ open, onClose, company, onSaved }: { open: boolean; onClose: () => void; company?: Company | null; onSaved?: (c: Company) => void }) {
  const qc = useQueryClient();
  const [form, setForm] = useState({ name: "", externalId: "", website: "", plan: "", spend: "", size: "" });
  useEffect(() => {
    if (!open) return;
    setForm({
      name: company?.name ?? "",
      externalId: company?.externalId ?? "",
      website: company?.website ?? "",
      plan: company?.plan ?? "",
      spend: company?.monthlySpend != null ? String(company.monthlySpend / 100) : "",
      size: company?.size != null ? String(company.size) : "",
    });
  }, [open, company]);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const spend = form.spend.trim() === "" ? null : Number(form.spend.replace(/[$,\s]/g, ""));
  const size = form.size.trim() === "" ? null : Number(form.size.replace(/[,\s]/g, ""));
  const spendError = spend !== null && (!Number.isFinite(spend) || spend < 0) ? "Enter an amount like 49 or 1299.50" : null;
  const sizeError = size !== null && (!Number.isInteger(size) || size < 0) ? "Enter a whole number of employees" : null;

  const save = useMutation({
    mutationFn: () => {
      const body = {
        name: form.name.trim(),
        externalId: form.externalId.trim() || null,
        website: form.website.trim() || null,
        plan: form.plan.trim() || null,
        monthlySpend: spend === null ? null : Math.round(spend * 100),
        size,
      };
      return company ? api.patch<{ company: Company }>(`/companies/${company.id}`, body) : api.post<{ company: Company }>("/companies", body);
    },
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: companyKeys.all });
      toast.ok(company ? "Company saved" : "Company created");
      onClose();
      onSaved?.(r.company);
    },
  });
  const canSave = form.name.trim().length > 0 && !spendError && !sizeError;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={company ? `Edit ${company.name}` : "New company"}
      width={500}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!canSave} loading={save.isPending} onClick={() => save.mutate()}>{company ? "Save company" : "Create company"}</Button>
        </>
      }
    >
      <form className="grid gap-4 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); if (canSave) save.mutate(); }}>
        <Field label="Name" className="sm:col-span-2"><Input autoFocus value={form.name} onChange={set("name")} placeholder="Acme Inc." /></Field>
        <Field label="Company ID" hint="Your app's ID for it, as sent by the messenger or API."><Input value={form.externalId} onChange={set("externalId")} placeholder="Optional" className="font-mono text-[13px]" /></Field>
        <Field label="Website"><Input value={form.website} onChange={set("website")} placeholder="acme.com" /></Field>
        <Field label="Plan"><Input value={form.plan} onChange={set("plan")} placeholder="Business" /></Field>
        <Field label="Monthly spend" error={spendError}><Input inputMode="decimal" value={form.spend} onChange={set("spend")} placeholder="0.00" /></Field>
        <Field label="Employees" error={sizeError}><Input inputMode="numeric" value={form.size} onChange={set("size")} placeholder="Optional" /></Field>
        <div className="sm:col-span-2"><ErrorText error={save.error} /></div>
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}

type Hit = { id: string; displayName: string; email: string | null; avatarUrl: string | null; kind: "lead" | "user" };

/** Search contacts and add them to a company, from a dropdown on the trigger. Stays open to add several. */
export function AddPeoplePicker({ company, existing, trigger, align }: { company: Company; existing: Set<string>; trigger: (toggle: () => void) => ReactNode; align?: "start" | "end" }) {
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const [added, setAdded] = useState<Set<string>>(new Set());
  const q = search.trim();
  const hits = useQuery({
    queryKey: ["contacts", "search", q],
    queryFn: () => api.get<{ contacts: Hit[] }>(`/contacts${qs({ q, limit: 8 })}`),
    enabled: q.length > 1,
    placeholderData: (prev) => prev,
  });
  const add = useMutation({
    mutationFn: (contactId: string) => api.post(`/companies/${company.id}/people`, { contactId }),
    onSuccess: (_r, contactId) => {
      setAdded((s) => new Set(s).add(contactId));
      void qc.invalidateQueries({ queryKey: companyKeys.all });
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const options: PickerOption[] =
    q.length > 1
      ? (hits.data?.contacts ?? []).map((h) => ({
          id: h.id,
          label: h.displayName,
          icon: <Avatar name={h.displayName} src={h.avatarUrl} size={22} />,
          hint: h.email ?? "No email",
          done: existing.has(h.id) || added.has(h.id),
        }))
      : [];
  return (
    <SearchPicker
      trigger={trigger}
      align={align}
      width={360}
      keepOpen
      query={search}
      onQuery={setSearch}
      options={options}
      onPick={(id) => add.mutate(id)}
      loading={hits.isFetching || add.isPending}
      placeholder="Search by name, email or user ID"
      label={`Add people to ${company.name}`}
      empty={q.length > 1 ? `No contacts match “${q}”.` : "Type at least two characters."}
    />
  );
}

/** Pick a company (or create one by name) for a contact, from a dropdown on the trigger. */
export function AddToCompanyPicker({ contactId, contactName, existing, trigger }: { contactId: string; contactName: string; existing: Set<string>; trigger: (toggle: () => void) => ReactNode }) {
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const q = search.trim();
  const hits = useQuery({
    queryKey: [...companyKeys.all, "search", q],
    queryFn: () => api.get<{ companies: CompanyRow[] }>(`/companies${qs({ q, limit: 8 })}`),
    placeholderData: (prev) => prev,
  });
  const done = (name: string) => {
    void qc.invalidateQueries({ queryKey: companyKeys.all });
    toast.ok(`Added ${contactName} to ${name}`);
  };
  const add = useMutation({
    mutationFn: (c: { id: string; name: string }) => api.post(`/companies/${c.id}/people`, { contactId }).then(() => c),
    onSuccess: (c) => done(c.name),
    onError: (e) => toast.error((e as Error).message),
  });
  const create = useMutation({
    mutationFn: async (name: string) => {
      const r = await api.post<{ company: Company }>("/companies", { name });
      await api.post(`/companies/${r.company.id}/people`, { contactId });
      return r.company;
    },
    onSuccess: (c) => done(c.name),
    onError: (e) => toast.error((e as Error).message),
  });
  const companies = (hits.data?.companies ?? []).filter((c) => !existing.has(c.id));
  const exact = hits.data?.companies.some((c) => c.name.toLowerCase() === q.toLowerCase());
  const options: PickerOption[] = [
    ...companies.map((c) => ({
      id: c.id,
      label: c.name,
      icon: <CompanyMark name={c.name} size={22} />,
      hint: `${c.peopleCount} ${c.peopleCount === 1 ? "person" : "people"}`,
    })),
    ...(q && !exact
      ? [{ id: "__create", label: <>Create “{q}”</>, icon: <span className="flex size-[22px] shrink-0 items-center justify-center rounded-md border border-dashed border-pine/50 text-pine"><Plus className="size-3.5" /></span>, className: "text-pine" }]
      : []),
  ];
  return (
    <SearchPicker
      trigger={trigger}
      query={search}
      onQuery={setSearch}
      options={options}
      onPick={(id) => {
        if (id === "__create") create.mutate(q);
        else {
          const c = companies.find((x) => x.id === id);
          if (c) add.mutate(c);
        }
      }}
      loading={hits.isFetching}
      placeholder="Search or create a company"
      label={`Add ${contactName} to a company`}
      empty={hits.data ? "No companies yet. Type a name to create one." : undefined}
    />
  );
}

/** Square initial for a company (companies have no logo upload). */
export function CompanyMark({ name, size = 28, className }: { name: string; size?: number; className?: string }) {
  const letter = (name.trim()[0] ?? "?").toUpperCase();
  return (
    <span
      aria-hidden
      className={cx("inline-flex shrink-0 items-center justify-center rounded-md border border-line-2 bg-paper font-semibold text-ink-2", className)}
      style={{ width: size, height: size, fontSize: Math.round(size * 0.44) }}
    >
      {letter}
    </span>
  );
}
