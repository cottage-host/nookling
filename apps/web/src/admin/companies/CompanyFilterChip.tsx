import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { Building2, X } from "lucide-react";
import { api } from "@/lib/api";
import { companyKeys, type CompanyDetail } from "./lib";

/** Inbox list: "Acme Inc ×" while the list is filtered to one company. */
export function CompanyFilterChip({ companyId, onClear }: { companyId: string; onClear: () => void }) {
  const q = useQuery({ queryKey: companyKeys.detail(companyId), queryFn: () => api.get<CompanyDetail>(`/companies/${companyId}`) });
  const name = q.data?.company.name ?? (q.isError ? "Unknown company" : "Company");
  return (
    <div className="mt-2 flex items-center gap-1.5 text-[13px]">
      <span className="text-muted">From</span>
      <span className="inline-flex min-w-0 items-center gap-1 rounded-md bg-pine-wash py-0.5 pr-1 pl-1.5 text-pine">
        <Building2 className="size-3.5 shrink-0" aria-hidden />
        <Link to={`/admin/contacts/companies/${companyId}`} className="truncate font-medium hover:underline">{name}</Link>
        <button onClick={onClear} aria-label={`Show conversations from everyone, not just ${name}`} className="rounded p-0.5 hover:bg-pine/10">
          <X className="size-3" />
        </button>
      </span>
    </div>
  );
}
