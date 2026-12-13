import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import type { Channel, Person, Status } from "../inbox/types";

/** Mirrors apps/server/src/routes/companies.ts. Money is in cents. */
export type Company = {
  id: string;
  externalId: string | null;
  name: string;
  website: string | null;
  plan: string | null;
  monthlySpend: number | null;
  size: number | null;
  customAttributes: Record<string, unknown>;
  remoteCreatedAt: string | null;
  lastSeenAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type CompanyRow = Company & { peopleCount: number };
export type ContactCompany = Company & { isPrimary: boolean };

export type CompanyPerson = {
  id: string;
  displayName: string;
  name: string | null;
  email: string | null;
  avatarUrl: string | null;
  kind: "lead" | "user";
  lastSeenAt: string | null;
  isPrimary: boolean;
  linkedAt: string;
};

export type CompanyDetail = {
  company: Company;
  people: CompanyPerson[];
  conversations: {
    id: string;
    number: number;
    subject: string | null;
    channel: Channel;
    status: Status;
    preview: string | null;
    lastMessageAt: string;
    contact: { id: string; displayName: string; avatarUrl: string | null };
    assignee: Person | null;
  }[];
  stats: { people: number; conversations: number; openConversations: number };
  posts: { id: string; slug: string; title: string; voteCount: number; createdAt: string; status: { id: string; name: string; color: string } | null; companyVotes: number; authored: boolean }[];
};

export const companyKeys = {
  all: ["companies"] as const,
  detail: (id: string) => ["companies", "detail", id] as const,
  forContact: (contactId: string) => ["companies", "contact", contactId] as const,
};

const usd = new Intl.NumberFormat(undefined, { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const usdCents = new Intl.NumberFormat(undefined, { style: "currency", currency: "USD", minimumFractionDigits: 2 });

/** Cents → "$1,299" (or "$29.99" when there are cents). */
export function money(cents: number | null | undefined) {
  if (cents === null || cents === undefined) return null;
  return cents % 100 === 0 ? usd.format(cents / 100) : usdCents.format(cents / 100);
}

/** Cents → "$1.3k" for tight columns. */
export function moneyShort(cents: number) {
  const v = cents / 100;
  if (v >= 1_000_000) return `$${(v / 1_000_000).toFixed(v >= 10_000_000 ? 0 : 1)}M`;
  if (v >= 10_000) return `$${Math.round(v / 1000)}k`;
  if (v >= 1000) return `$${(v / 1000).toFixed(1)}k`;
  return usd.format(v);
}

export const websiteHref = (w: string) => (/^https?:\/\//i.test(w) ? w : `https://${w}`);

export function useContactCompanies(contactId: string) {
  return useQuery({
    queryKey: companyKeys.forContact(contactId),
    queryFn: () => api.get<{ companies: ContactCompany[] }>(`/companies/for-contact/${contactId}`).then((r) => r.companies),
  });
}
