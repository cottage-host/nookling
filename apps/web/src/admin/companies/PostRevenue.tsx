import { Link } from "react-router";
import { money, moneyShort } from "./lib";
import { CompanyMark } from "./modals";

/** Team-only fields the feedback API adds to posts (see routes/feedback.ts). Spend in cents. */
export type PostRevenueFields = {
  revenue?: { companyCount: number; monthlySpend: number };
  companies?: { id: string; name: string; plan: string | null; monthlySpend: number | null; voters: number }[];
};

/** Posts list cell: total monthly spend of the companies that voted. */
export function RevenueCell({ revenue }: { revenue?: PostRevenueFields["revenue"] }) {
  if (!revenue || revenue.companyCount === 0) return <span className="text-faint">—</span>;
  const label = `${revenue.companyCount} ${revenue.companyCount === 1 ? "company" : "companies"}, ${money(revenue.monthlySpend)} a month`;
  return (
    <span className="block text-right tabular-nums" title={label}>
      <span className="block text-sm text-ink">{moneyShort(revenue.monthlySpend)}</span>
      <span className="block text-xs text-muted">{revenue.companyCount} {revenue.companyCount === 1 ? "co." : "cos."}</span>
    </span>
  );
}

/** Post pane: which companies want this, biggest spend first (Featurebase's "revenue impact"). */
export function PostCompanies({ post }: { post: PostRevenueFields }) {
  const list = post.companies ?? [];
  const total = post.revenue?.monthlySpend ?? 0;
  return (
    <section aria-label="Companies" className="mx-5 border-t border-line py-4">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="text-sm font-semibold">Companies <span className="font-normal text-muted">{post.revenue?.companyCount ?? list.length}</span></h3>
        {total > 0 && <span className="text-[13px] text-ink-2 tabular-nums">{money(total)} a month</span>}
      </div>
      {list.length === 0 ? (
        <p className="mt-1 text-[13px] text-muted">None of the voters belong to a company yet.</p>
      ) : (
        <ul className="mt-2 space-y-1">
          {list.slice(0, 8).map((c) => (
            <li key={c.id} className="flex items-center gap-2.5 text-sm">
              <CompanyMark name={c.name} size={22} />
              <Link to={`/admin/contacts/companies/${c.id}`} className="min-w-0 truncate text-ink hover:underline">{c.name}</Link>
              {c.plan && <span className="min-w-0 truncate text-xs text-muted">{c.plan}</span>}
              <span className="ml-auto shrink-0 text-xs text-muted tabular-nums">
                {c.voters > 1 && `${c.voters} votes · `}
                {money(c.monthlySpend) ?? "—"}
              </span>
            </li>
          ))}
          {list.length > 8 && <li className="text-xs text-muted">and {list.length - 8} more</li>}
        </ul>
      )}
    </section>
  );
}
