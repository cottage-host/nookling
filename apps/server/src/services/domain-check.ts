/**
 * "Check DNS" for a custom domain: resolves the name and probes http(s)://<domain>/api/health with a random
 * token. Only a response carrying the matching HMAC (keyed with SECRET_KEY) proves the domain reaches this
 * install, so a DNS record alone never verifies a domain (it may sit behind a CDN or a misrouted proxy).
 */
import dns from "node:dns/promises";
import net from "node:net";
import { createHmac } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import { config } from "../config.js";
import { randomToken } from "../lib/crypto.js";
import { appHost, refreshDomains, type CustomDomain } from "../lib/domains.js";

/** What /api/health returns for `?token=`; the checker recomputes it. */
export const healthProof = (token: string) => createHmac("sha256", config.secret).update(`domain-check:${token}`).digest("hex");

export type DomainCheck = {
  at: string;
  expected: { cname: string; addresses: string[] };
  found: { cname: string[]; addresses: string[] };
  dnsPointsHere: boolean;
  http: { ok: boolean; url: string | null; error: string | null };
  message: string;
};

async function addressesOf(host: string) {
  if (net.isIP(host)) return [host];
  const out = new Set<string>();
  await Promise.all([
    dns.resolve4(host).then((a) => a.forEach((x) => out.add(x)), () => {}),
    dns.resolve6(host).then((a) => a.forEach((x) => out.add(x)), () => {}),
  ]);
  // The system resolver also sees /etc/hosts and *.localhost (local testing, split-horizon DNS).
  if (!out.size) await dns.lookup(host, { all: true }).then((a) => a.forEach((x) => out.add(x.address)), () => {});
  return [...out];
}

async function cnamesOf(host: string) {
  return dns.resolveCname(host).then((a) => a.map((x) => x.toLowerCase().replace(/\.$/, "")), () => [] as string[]);
}

/** Tries https, then http, then (in local setups) APP_URL's port. Returns the first URL that proves itself. */
async function probe(hostname: string) {
  const app = new URL(config.appUrl);
  const candidates = [`https://${hostname}`, `http://${hostname}`];
  if (app.port) candidates.push(`${app.protocol}//${hostname}:${app.port}`);
  const token = randomToken(16);
  const expected = healthProof(token);
  const errors: string[] = [];
  for (const base of candidates) {
    const url = `${base}/api/health?token=${token}`;
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(5000), redirect: "follow", headers: { accept: "application/json" } });
      const body = (await res.json().catch(() => null)) as { proof?: string } | null;
      if (res.ok && body?.proof === expected) return { ok: true, url: base, error: null };
      errors.push(`${base}: ${res.ok ? "answered, but not as this Nookling install" : `HTTP ${res.status}`}`);
    } catch (e) {
      const err = e as Error & { cause?: { code?: string; message?: string } };
      errors.push(`${base}: ${err.cause?.code ?? err.cause?.message ?? err.message}`);
    }
  }
  return { ok: false, url: null, error: errors.join("; ") };
}

export async function checkDomain(d: CustomDomain) {
  const target = appHost();
  const [cname, addresses, expectedAddresses] = await Promise.all([cnamesOf(d.hostname), addressesOf(d.hostname), addressesOf(target)]);
  const dnsPointsHere = cname.includes(target) || addresses.some((a) => expectedAddresses.includes(a));
  const http = await probe(d.hostname);

  let status: CustomDomain["status"];
  let message: string;
  if (http.ok) {
    status = "verified";
    message = `${d.hostname} reaches this install.`;
  } else if (!cname.length && !addresses.length) {
    status = "pending";
    message = `No DNS records found for ${d.hostname} yet. New records can take a few minutes (sometimes hours) to appear.`;
  } else if (!dnsPointsHere) {
    status = "misconfigured";
    message = `${d.hostname} points to ${[...cname, ...addresses].join(", ")}, not ${target}.`;
  } else {
    status = "misconfigured";
    message = `DNS points here, but ${d.hostname} didn't answer as this install. Check that your proxy forwards this hostname to Nookling.`;
  }

  const lastCheck: DomainCheck = {
    at: new Date().toISOString(),
    expected: { cname: target, addresses: expectedAddresses },
    found: { cname, addresses },
    dnsPointsHere,
    http,
    message,
  };
  const now = new Date();
  const [row] = await db
    .update(schema.customDomains)
    .set({
      status,
      lastCheck,
      lastCheckedAt: now,
      verifiedAt: status === "verified" ? (d.verifiedAt ?? now) : null,
    })
    .where(eq(schema.customDomains.id, d.id))
    .returning();
  await refreshDomains();
  return row;
}
