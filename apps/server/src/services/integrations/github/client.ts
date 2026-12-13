/**
 * GitHub issues over the REST API with an admin-supplied token: a fine-grained personal
 * access token (Issues: read and write, Metadata: read) or a GitHub App installation token.
 * `GITHUB_API_URL` points it at GitHub Enterprise Server or a mock.
 */
import { hmacMatches, requestJson } from "../issues/http.js";
import { IntegrationError, type HeaderGetter, type Issue, type IssueProvider, type ProviderConfig, type Target } from "../issues/types.js";

const apiBase = () => (process.env.GITHUB_API_URL ?? "https://api.github.com").replace(/\/$/, "");

type GhIssue = {
  id: number;
  number: number;
  title: string;
  html_url: string;
  state: "open" | "closed";
  state_reason?: string | null;
  labels?: (string | { name?: string })[];
  pull_request?: { merged_at?: string | null } | null;
  repository_url?: string;
};
type GhRepo = { full_name: string; private: boolean; has_issues?: boolean; archived?: boolean };

async function gh<T>(token: string, path: string, init: { method?: string; body?: unknown } = {}) {
  const { status, data } = await requestJson<T & { message?: string }>("GitHub", `${apiBase()}${path}`, {
    method: init.method ?? "GET",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "Nookling",
      ...(init.body ? { "Content-Type": "application/json" } : {}),
    },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  return { status, data };
}

function fail(status: number, data: { message?: string } | null, what: string): never {
  if (status === 401) throw new IntegrationError("GitHub rejected the token. Check that it hasn't expired or been revoked.");
  if (status === 403) throw new IntegrationError(`GitHub refused to ${what}. Give the token Issues: read and write and access to this repository.`);
  if (status === 404) throw new IntegrationError(`GitHub couldn't find that (or the token can't see it) while trying to ${what}.`);
  if (status === 410) throw new IntegrationError("Issues are turned off for this repository.");
  throw new IntegrationError(`GitHub couldn't ${what}${data?.message ? `: ${data.message}` : ` (HTTP ${status})`}.`);
}

const repoOf = (i: GhIssue, fallback?: string) => {
  const m = i.repository_url?.match(/\/repos\/([^/]+\/[^/]+)$/) ?? i.html_url.match(/^https?:\/\/[^/]+\/([^/]+\/[^/]+)\/(?:issues|pull)\//);
  return m?.[1] ?? fallback ?? "";
};

const labelNames = (i: GhIssue) => (i.labels ?? []).map((l) => (typeof l === "string" ? l : (l.name ?? "")));

/** GitHub has no "in progress"; an open issue labelled "in progress" counts as one. */
export function toIssue(i: GhIssue, repo?: string): Issue {
  const key = `${repoOf(i, repo)}#${i.number}`;
  const base = { externalId: String(i.id), key, title: i.title, url: i.html_url };
  if (i.state === "open") {
    return labelNames(i).some((n) => /^in[\s_-]?progress$/i.test(n.trim()))
      ? { ...base, state: "in_progress", stateName: "In progress" }
      : { ...base, state: "open", stateName: "Open" };
  }
  if (i.pull_request) return i.pull_request.merged_at ? { ...base, state: "completed", stateName: "Merged" } : { ...base, state: "canceled", stateName: "Closed without merging" };
  return i.state_reason === "not_planned"
    ? { ...base, state: "canceled", stateName: "Closed as not planned" }
    : { ...base, state: "completed", stateName: "Closed" };
}

/** `https://github.com/o/r/issues/45`, `o/r#45`, `#45` or `45` (default repo). */
export function parseRef(ref: string, defaultRepo?: string | null): { repo: string; number: number } | null {
  const s = ref.trim();
  const url = s.match(/^https?:\/\/[^/]+\/([\w.-]+)\/([\w.-]+)\/(?:issues|pull)\/(\d+)/i);
  if (url) return { repo: `${url[1]}/${url[2]}`, number: Number(url[3]) };
  const full = s.match(/^([\w.-]+\/[\w.-]+)#(\d+)$/);
  if (full) return { repo: full[1], number: Number(full[2]) };
  const bare = s.match(/^#?(\d+)$/);
  if (bare && defaultRepo) return { repo: defaultRepo, number: Number(bare[1]) };
  return null;
}

async function getIssue(token: string, repo: string, number: number) {
  const { status, data } = await gh<GhIssue>(token, `/repos/${repo}/issues/${number}`);
  if (status === 404 || status === 410) return null;
  if (status !== 200) fail(status, data, "read the issue");
  return toIssue(data, repo);
}

export const github: IssueProvider = {
  id: "github",
  label: "GitHub",

  async testToken(token) {
    const user = await gh<{ login: string }>(token, "/user");
    if (user.status === 200) return { account: user.data.login };
    // Installation tokens can't read /user but can list the installation's repositories.
    const inst = await gh<{ total_count: number; repositories: GhRepo[] }>(token, "/installation/repositories?per_page=1");
    if (inst.status === 200) {
      const owner = inst.data.repositories[0]?.full_name.split("/")[0];
      return { account: owner ? `${owner} (GitHub App)` : "GitHub App installation" };
    }
    fail(user.status, user.data, "verify the token");
  },

  async listTargets(token) {
    let repos: GhRepo[] = [];
    const user = await gh<GhRepo[]>(token, "/user/repos?per_page=100&sort=updated");
    if (user.status === 200) repos = user.data;
    else {
      const inst = await gh<{ repositories: GhRepo[] }>(token, "/installation/repositories?per_page=100");
      if (inst.status !== 200) fail(user.status, user.data, "list repositories");
      repos = inst.data.repositories;
    }
    return repos
      .filter((r) => r.has_issues !== false && !r.archived)
      .map((r): Target => ({ id: r.full_name, name: r.private ? `${r.full_name} (private)` : r.full_name }))
      .sort((a, b) => a.id.localeCompare(b.id));
  },

  async create(cfg, input) {
    const repo = input.target || cfg.defaultTarget?.id;
    if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new IntegrationError("Pick a repository for the issue.");
    const { status, data } = await gh<GhIssue>(cfg.token, `/repos/${repo}/issues`, { method: "POST", body: { title: input.title, body: input.body } });
    if (status !== 201) fail(status, data, "create the issue");
    return toIssue(data, repo);
  },

  async resolve(cfg, ref) {
    const r = parseRef(ref, cfg.defaultTarget?.id);
    if (!r) return null;
    return getIssue(cfg.token, r.repo, r.number);
  },

  async fetch(cfg, link) {
    const r = parseRef(link.key);
    return r ? getIssue(cfg.token, r.repo, r.number) : null;
  },

  async search(cfg, q) {
    const text = q.trim();
    const direct = parseRef(text, cfg.defaultTarget?.id);
    if (direct) {
      const one = await getIssue(cfg.token, direct.repo, direct.number);
      return one ? [one] : [];
    }
    const query = [text, cfg.defaultTarget ? `repo:${cfg.defaultTarget.id}` : ""].filter(Boolean).join(" ");
    if (!query) return [];
    const { status, data } = await gh<{ items: GhIssue[] }>(cfg.token, `/search/issues?per_page=10&q=${encodeURIComponent(query)}`);
    if (status !== 200) fail(status, data, "search issues");
    return data.items.map((i) => toIssue(i));
  },

  verifySignature(raw, header, secret) {
    const sig = header("x-hub-signature-256");
    return Boolean(sig?.startsWith("sha256=")) && hmacMatches(secret, raw, sig!.slice(7));
  },

  async fromWebhook(_cfg, header, payload) {
    const event = header("x-github-event");
    const p = payload as { issue?: GhIssue; pull_request?: GhIssue & { merged?: boolean; merged_at?: string | null }; repository?: { full_name: string } };
    const repo = p.repository?.full_name;
    if (event === "issues" && p.issue) return [toIssue(p.issue, repo)];
    if (event === "pull_request" && p.pull_request) {
      const pr = p.pull_request;
      // A PR linked through the issues API has the issue's id, so it's matched by key.
      return [toIssue({ ...pr, pull_request: { merged_at: pr.merged_at ?? (pr.merged ? new Date().toISOString() : null) } }, repo)];
    }
    return [];
  },
};
