import { useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Building2, UserRound, Users, UserSearch } from "lucide-react";
import { SubNav, SubNavAction, SubNavGroup, SubNavItem } from "@/components/kit";
import { api, qs } from "@/lib/api";
import { Button, ErrorText, Field, Input, Menu, MenuItem, Modal, toast } from "@/components/ui";
import type { ContactFull } from "../inbox/types";
import { companyKeys } from "../companies/lib";
import { CompanyFormModal } from "../companies/modals";

/** People views shown in the Contacts sub-nav; `kind` is the list's URL param. */
export const PEOPLE_VIEWS = [
  { kind: "", label: "All people", icon: <Users /> },
  { kind: "user", label: "Users", icon: <UserRound /> },
  { kind: "lead", label: "Leads", icon: <UserSearch /> },
] as const;

function useTotal(key: readonly unknown[], path: string) {
  return useQuery({ queryKey: key, queryFn: () => api.get<{ total: number }>(path).then((r) => r.total), staleTime: 30_000 }).data;
}

/** Contacts module sub-nav: people views, companies, and a "+" to add either. */
export function ContactsNav() {
  const { pathname } = useLocation();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [dialog, setDialog] = useState<"contact" | "company" | null>(null);
  const onCompanies = pathname.startsWith("/admin/contacts/companies");
  const onPeopleList = pathname === "/admin/contacts" || pathname === "/admin/contacts/";
  const kind = onPeopleList ? (params.get("kind") ?? "") : "";

  const counts = {
    "": useTotal(["contacts", "count", ""], `/contacts${qs({ limit: 1 })}`),
    user: useTotal(["contacts", "count", "user"], `/contacts${qs({ kind: "user", limit: 1 })}`),
    lead: useTotal(["contacts", "count", "lead"], `/contacts${qs({ kind: "lead", limit: 1 })}`),
  };
  const companies = useTotal([...companyKeys.all, "count"], `/companies${qs({ limit: 1 })}`);

  // Switching views keeps the search and sort you had on the people list.
  const peopleTo = (k: string) => {
    const next = new URLSearchParams(onPeopleList ? params : undefined);
    if (k) next.set("kind", k);
    else next.delete("kind");
    const s = next.toString();
    return `/admin/contacts${s ? `?${s}` : ""}`;
  };

  return (
    <>
      <SubNav
        title="Contacts"
        actions={
          <Menu align="right" trigger={(t) => <SubNavAction label="Add a contact or company" onClick={t} />}>
            {(close) => (
              <>
                <MenuItem onClick={() => { close(); setDialog("contact"); }}><UserRound /> New contact</MenuItem>
                <MenuItem onClick={() => { close(); setDialog("company"); }}><Building2 /> New company</MenuItem>
              </>
            )}
          </Menu>
        }
      >
        <SubNavGroup label="People" collapsible={false}>
          {PEOPLE_VIEWS.map((v) => (
            <SubNavItem key={v.kind} to={peopleTo(v.kind)} icon={v.icon} label={v.label} count={counts[v.kind]} active={!onCompanies && kind === v.kind && (onPeopleList || v.kind === "")} />
          ))}
        </SubNavGroup>
        <SubNavGroup label="Accounts" collapsible={false}>
          <SubNavItem to="/admin/contacts/companies" icon={<Building2 />} label="Companies" count={companies} active={onCompanies} />
        </SubNavGroup>
      </SubNav>
      <NewContactModal open={dialog === "contact"} onClose={() => setDialog(null)} />
      <CompanyFormModal open={dialog === "company"} onClose={() => setDialog(null)} onSaved={(c) => navigate(`/admin/contacts/companies/${c.id}`)} />
    </>
  );
}

export function NewContactModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const create = useMutation({
    mutationFn: () => api.post<{ contact: ContactFull }>("/contacts", { email, name: name || undefined }),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ["contacts"] });
      toast.ok("Contact added");
      onClose();
      setEmail("");
      setName("");
      navigate(`/admin/contacts/${r.contact.id}`);
    },
  });
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="New contact"
      width={440}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!email.trim()} loading={create.isPending} onClick={() => create.mutate()}>Add contact</Button>
        </>
      }
    >
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (email.trim()) create.mutate(); }}>
        <Field label="Email"><Input autoFocus type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@company.com" /></Field>
        <Field label="Name"><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Optional" /></Field>
        <ErrorText error={create.error} />
      </form>
    </Modal>
  );
}
