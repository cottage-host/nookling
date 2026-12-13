/**
 * Linear issues over the GraphQL API with a personal API key (Settings → Security & access → API keys).
 * `LINEAR_API_URL` points it at a mock.
 */
import { hmacMatches, requestJson } from "../issues/http.js";
import { IntegrationError, type HeaderGetter, type Issue, type IssueProvider, type IssueState, type Target } from "../issues/types.js";

const apiUrl = () => process.env.LINEAR_API_URL ?? "https://api.linear.app/graphql";

type LnIssue = { id: string; identifier: string; title: string; url: string; state?: { name: string; type: string } | null };

const FIELDS = "id identifier title url state { name type }";

async function gql<T>(token: string, query: string, variables: Record<string, unknown> = {}): Promise<T> {
  const { status, data } = await requestJson<{ data?: T; errors?: { message: string; extensions?: { code?: string; type?: string } }[] }>("Linear", apiUrl(), {
    method: "POST",
    headers: { Authorization: token, "Content-Type": "application/json", "User-Agent": "Nookling" },
    body: JSON.stringify({ query, variables }),
  });
  const err = data?.errors?.[0];
  const authFailed = status === 401 || /authenticat/i.test(err?.extensions?.code ?? err?.extensions?.type ?? "") || /authenticat/i.test(err?.message ?? "");
  if (authFailed) throw new IntegrationError("Linear rejected the API key. Create a new personal API key and paste it again.");
  if (err) throw new IntegrationError(`Linear: ${err.message}`);
  if (status !== 200 || !data?.data) throw new IntegrationError(`Linear answered with HTTP ${status}.`);
  return data.data;
}

/** Linear workflow state types → normalized state. */
export function stateOf(type: string | undefined): IssueState {
  if (type === "started") return "in_progress";
  if (type === "completed") return "completed";
  if (type === "canceled" || type === "duplicate") return "canceled";
  return "open"; // triage, backlog, unstarted
}

export const toIssue = (i: LnIssue): Issue => ({
  externalId: i.id,
  key: i.identifier,
  title: i.title,
  url: i.url,
  state: stateOf(i.state?.type),
  stateName: i.state?.name ?? "Unknown",
});

/** `https://linear.app/acme/issue/ENG-123/some-slug` or `ENG-123`. */
export function parseRef(ref: string): string | null {
  const s = ref.trim();
  const url = s.match(/^https?:\/\/[^/]+\/[^/]+\/issue\/([A-Za-z][A-Za-z0-9]*-\d+)/);
  if (url) return url[1].toUpperCase();
  return /^[A-Za-z][A-Za-z0-9]*-\d+$/.test(s) ? s.toUpperCase() : null;
}

async function getIssue(token: string, id: string) {
  try {
    const d = await gql<{ issue: LnIssue | null }>(token, `query($id: String!) { issue(id: $id) { ${FIELDS} } }`, { id });
    return d.issue ? toIssue(d.issue) : null;
  } catch (err) {
    // Unknown ids come back as an "Entity not found" error.
    if (err instanceof IntegrationError && /not found/i.test(err.message)) return null;
    throw err;
  }
}

export const linear: IssueProvider = {
  id: "linear",
  label: "Linear",

  async testToken(token) {
    const d = await gql<{ viewer: { name: string; email: string }; organization: { name: string } }>(token, "query { viewer { name email } organization { name } }");
    return { account: `${d.viewer.name} · ${d.organization.name}` };
  },

  async listTargets(token) {
    const d = await gql<{ teams: { nodes: { id: string; key: string; name: string }[] } }>(token, "query { teams(first: 100) { nodes { id key name } } }");
    return d.teams.nodes.map((t): Target => ({ id: t.id, name: `${t.name} (${t.key})` })).sort((a, b) => a.name.localeCompare(b.name));
  },

  async create(cfg, input) {
    const teamId = input.target || cfg.defaultTarget?.id;
    if (!teamId) throw new IntegrationError("Pick a Linear team for the issue.");
    const d = await gql<{ issueCreate: { success: boolean; issue: LnIssue | null } }>(
      cfg.token,
      `mutation($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { ${FIELDS} } } }`,
      { input: { teamId, title: input.title, description: input.body } },
    );
    if (!d.issueCreate.success || !d.issueCreate.issue) throw new IntegrationError("Linear didn't create the issue. Check that the API key can write to this team.");
    return toIssue(d.issueCreate.issue);
  },

  async resolve(cfg, ref) {
    const id = parseRef(ref);
    return id ? getIssue(cfg.token, id) : null;
  },

  async fetch(cfg, link) {
    return getIssue(cfg.token, link.externalId);
  },

  async search(cfg, q) {
    const text = q.trim();
    const direct = parseRef(text);
    if (direct) {
      const one = await getIssue(cfg.token, direct);
      return one ? [one] : [];
    }
    if (!text) return [];
    const d = await gql<{ searchIssues: { nodes: LnIssue[] } }>(cfg.token, `query($term: String!) { searchIssues(term: $term, first: 10) { nodes { ${FIELDS} } } }`, { term: text });
    return d.searchIssues.nodes.map(toIssue);
  },

  verifySignature(raw, header, secret) {
    if (!hmacMatches(secret, raw, header("linear-signature"))) return false;
    // Reject replays: Linear stamps every delivery (ms since epoch).
    try {
      const ts = Number((JSON.parse(raw) as { webhookTimestamp?: number }).webhookTimestamp);
      return !ts || Math.abs(Date.now() - ts) < 5 * 60_000;
    } catch {
      return false;
    }
  },

  async fromWebhook(cfg, _header: HeaderGetter, payload) {
    const p = payload as { type?: string; action?: string; data?: LnIssue & { stateId?: string } };
    if (p.type !== "Issue" || !p.data?.id || p.action === "remove") return [];
    if (p.data.state?.type && p.data.identifier) return [toIssue(p.data)];
    // Payload without the state object: read the issue.
    const fresh = cfg.token ? await getIssue(cfg.token, p.data.id) : null;
    return fresh ? [fresh] : [];
  },
};
