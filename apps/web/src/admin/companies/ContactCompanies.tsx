import { Link } from "react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Building2, Plus, X } from "lucide-react";
import { api } from "@/lib/api";
import { toast } from "@/components/ui";
import { DetailSection } from "@/components/kit";
import { companyKeys, money, useContactCompanies } from "./lib";
import { AddToCompanyPicker, CompanyMark } from "./modals";

/** "Companies" section for the contact page and the inbox side panel. */
export function ContactCompanies({ contactId, contactName }: { contactId: string; contactName: string }) {
  const qc = useQueryClient();
  const q = useContactCompanies(contactId);
  const remove = useMutation({
    mutationFn: (companyId: string) => api.delete(`/companies/${companyId}/people/${contactId}`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: companyKeys.all }),
    onError: (e) => toast.error((e as Error).message),
  });
  const list = q.data ?? [];
  return (
    <DetailSection id="contact-companies" icon={<Building2 />} title={list.length > 1 ? `Companies (${list.length})` : "Company"}>
      {q.isLoading ? (
        <p className="text-[13px] text-muted">Loading…</p>
      ) : (
        <>
          {list.length === 0 && <p className="py-1 text-[13px] text-muted">Not part of a company.</p>}
          <ul className="-mx-2 space-y-0.5">
            {list.map((c) => (
              <li key={c.id} className="group flex items-center gap-2 rounded-md px-2 py-1 hover:bg-ink/[0.04]">
                <Link to={`/admin/contacts/companies/${c.id}`} className="flex min-w-0 flex-1 items-center gap-2.5">
                  <CompanyMark name={c.name} size={26} />
                  <span className="min-w-0">
                    <span className="flex items-center gap-1.5 text-[13px] font-medium text-ink">
                      <span className="truncate">{c.name}</span>
                      {c.isPrimary && list.length > 1 && <span className="shrink-0 rounded bg-pine-wash px-1 text-[11px] font-normal text-pine">Primary</span>}
                    </span>
                    <span className="block truncate text-xs text-muted">{[c.plan, money(c.monthlySpend) && `${money(c.monthlySpend)}/mo`].filter(Boolean).join(" · ") || "No plan"}</span>
                  </span>
                </Link>
                <button
                  aria-label={`Remove from ${c.name}`}
                  title={`Remove from ${c.name}`}
                  onClick={() => remove.mutate(c.id)}
                  className="invisible rounded p-0.5 text-faint group-hover:visible group-focus-within:visible hover:text-danger focus-visible:visible"
                >
                  <X className="size-3.5" />
                </button>
              </li>
            ))}
          </ul>
          <AddToCompanyPicker
            contactId={contactId}
            contactName={contactName}
            existing={new Set(list.map((c) => c.id))}
            trigger={(toggle) => (
              <button onClick={toggle} className="mt-1 inline-flex items-center gap-1 text-[13px] text-muted hover:text-ink">
                <Plus className="size-3.5" /> Add to a company
              </button>
            )}
          />
        </>
      )}
    </DetailSection>
  );
}
