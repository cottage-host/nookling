import { useEffect, useMemo, useState } from "react";
import { Link, useLocation } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { Copy, ExternalLink } from "lucide-react";
import { Card, FilterBar, Panel, PanelBody, PanelHeader, SearchField, Table, Td, Th } from "@/components/kit";
import { Button, ErrorText, IconButton, PageLoader, cx, toast } from "@/components/ui";

/** Just the parts of OpenAPI 3.1 this page renders. */
type Schema = {
  type?: string | string[];
  enum?: string[];
  description?: string;
  format?: string;
  items?: Schema;
  properties?: Record<string, Schema>;
  required?: string[];
  $ref?: string;
  oneOf?: Schema[];
  allOf?: Schema[];
};
type Parameter = { name: string; in: "path" | "query" | "header"; required?: boolean; schema: Schema };
type Operation = {
  operationId: string;
  tags: string[];
  summary: string;
  description?: string;
  "x-scope": "read" | "read_write";
  parameters: Parameter[];
  requestBody?: { content: { "application/json": { schema: Schema; example?: unknown } } };
  responses: Record<string, { description: string; content?: { "application/json": { schema: Schema } } }>;
};
type Spec = {
  info: { title: string; description: string };
  servers: { url: string }[];
  tags: { name: string }[];
  paths: Record<string, Record<string, Operation>>;
  webhooks: Record<string, { post: { description: string } }>;
  components: { schemas: Record<string, Schema> };
};

const methodTone: Record<string, string> = {
  get: "bg-pine-wash text-pine",
  post: "bg-brass-wash text-brass",
  patch: "bg-[#4a5a8a1f] text-[#4a5a8a] dark:bg-[#8fa2d833] dark:text-[#a9b8e6]",
  put: "bg-[#4a5a8a1f] text-[#4a5a8a] dark:bg-[#8fa2d833] dark:text-[#a9b8e6]",
  delete: "bg-danger-wash text-danger",
};

const refName = (s: Schema | undefined) => s?.$ref?.split("/").pop();

function typeLabel(s: Schema | undefined): string {
  if (!s) return "";
  if (s.$ref) return refName(s)!;
  if (s.oneOf) return s.oneOf.map(typeLabel).join(" | ");
  if (s.allOf) return s.allOf.map(typeLabel).join(" & ");
  if (s.enum) return s.enum.map((v) => `"${v}"`).join(" | ");
  const t = Array.isArray(s.type) ? s.type.join(" | ") : (s.type ?? "any");
  if (t.startsWith("array")) return `${typeLabel(s.items)}[]${t.includes("null") ? " | null" : ""}`;
  return s.format === "date-time" ? t.replace("string", "datetime") : t;
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-");

function CodeBlock({ code, label }: { code: string; label: string }) {
  return (
    <div className="relative">
      <pre className="overflow-x-auto rounded-lg bg-console px-3 py-2.5 pr-10 font-mono text-[12px] leading-relaxed text-white/90">{code}</pre>
      <IconButton
        label={`Copy ${label}`}
        className="absolute top-1.5 right-1.5 text-white/60 hover:bg-white/10 hover:text-white"
        onClick={() => void navigator.clipboard.writeText(code).then(() => toast.ok("Copied"))}
      >
        <Copy />
      </IconButton>
    </div>
  );
}

function curlFor(base: string, method: string, path: string, op: Operation) {
  const example = op.requestBody?.content["application/json"].example;
  const query = method === "get" && op.parameters.some((p) => p.name === "limit") ? "?limit=25" : "";
  const lines = [`curl${method === "get" ? "" : ` -X ${method.toUpperCase()}`} "${base}${path.replace(/\{(\w+)\}/g, (_m, n: string) => n.toUpperCase())}${query}"`, `  -H "Authorization: Bearer $NOOKLING_API_KEY"`];
  if (example !== undefined) {
    lines.push(`  -H "Content-Type: application/json"`);
    lines.push(`  -d '${JSON.stringify(example)}'`);
  }
  return lines.join(" \\\n");
}

function FieldTable({ rows }: { rows: { name: string; schema: Schema; required?: boolean; where?: string }[] }) {
  if (!rows.length) return null;
  return (
    <table className="w-full text-[13px]">
      <tbody className="divide-y divide-line">
        {rows.map((r) => (
          <tr key={`${r.where}-${r.name}`} className="align-top">
            <td className="w-48 py-1.5 pr-3">
              <code className="font-mono font-medium">{r.name}</code>
              {r.required && <span className="ml-1 text-[11px] text-danger">required</span>}
              {r.where && <span className="block text-[11px] text-faint">{r.where}</span>}
            </td>
            <td className="py-1.5">
              <span className="font-mono text-[12px] text-ink-2">{typeLabel(r.schema)}</span>
              {r.schema.description && <span className="block text-muted">{r.schema.description}</span>}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function OperationCard({ base, method, path, op }: { base: string; method: string; path: string; op: Operation }) {
  const body = op.requestBody?.content["application/json"].schema;
  const required = new Set(body?.required ?? []);
  const okCode = Object.keys(op.responses).find((c) => c.startsWith("2"))!;
  const resSchema = op.responses[okCode]?.content?.["application/json"].schema;
  const data = resSchema?.properties?.data;
  const returns = data ? (data.items ? `{ data: ${refName(data.items)}[], next_cursor }` : data.$ref ? `{ data: ${refName(data)} }` : "{ data }") : "";
  return (
    <article id={op.operationId} className="scroll-mt-6 border-t border-line py-6 first:border-0 first:pt-0">
      <div className="flex flex-wrap items-center gap-2">
        <span className={cx("rounded-md px-1.5 py-0.5 font-mono text-[11px] font-semibold uppercase", methodTone[method])}>{method}</span>
        <code className="font-mono text-[13px] font-medium">{path}</code>
        {op["x-scope"] === "read_write" && <span className="text-[12px] text-muted">needs a read &amp; write key</span>}
      </div>
      <h4 className="mt-2 text-[15px] font-semibold">{op.summary}</h4>
      {op.description && <p className="mt-1 text-sm text-ink-2">{op.description}</p>}
      <div className="mt-3 grid gap-4 xl:grid-cols-[1fr_minmax(0,420px)]">
        <div className="min-w-0 space-y-3">
          <FieldTable rows={op.parameters.map((p) => ({ name: p.name, schema: p.schema, required: p.required, where: p.in === "path" ? "path" : "query" }))} />
          {body?.properties && <FieldTable rows={Object.entries(body.properties).map(([name, schema]) => ({ name, schema, required: required.has(name), where: "body" }))} />}
          {returns && (
            <p className="text-[13px] text-muted">
              Returns <code className="font-mono text-ink-2">{returns}</code> with status {okCode}.
            </p>
          )}
        </div>
        <CodeBlock code={curlFor(base, method, path, op)} label="curl example" />
      </div>
    </article>
  );
}

const verifyNode = `import crypto from "node:crypto";

// Use the raw request body, before any JSON parsing.
function verify(rawBody, header, secret, toleranceSeconds = 300) {
  const parts = Object.fromEntries(header.split(",").map((p) => p.split("=")));
  const expected = crypto.createHmac("sha256", secret).update(\`\${parts.t}.\${rawBody}\`).digest("hex");
  const fresh = Math.abs(Date.now() / 1000 - Number(parts.t)) < toleranceSeconds;
  return fresh && parts.v1?.length === expected.length &&
    crypto.timingSafeEqual(Buffer.from(parts.v1), Buffer.from(expected));
}

// verify(body, req.headers["nookling-signature"], process.env.NOOKLING_WEBHOOK_SECRET)`;

const verifyPython = `import hmac, hashlib, time

def verify(raw_body: bytes, header: str, secret: str, tolerance=300) -> bool:
    parts = dict(p.split("=", 1) for p in header.split(","))
    signed = f"{parts['t']}.".encode() + raw_body
    expected = hmac.new(secret.encode(), signed, hashlib.sha256).hexdigest()
    fresh = abs(time.time() - int(parts["t"])) < tolerance
    return fresh and hmac.compare_digest(expected, parts.get("v1", ""))`;

/** Settings → API reference, rendered from /api/v1/openapi.json. */
export function ApiReference() {
  const spec = useQuery({
    queryKey: ["developers", "openapi"],
    queryFn: async () => {
      const res = await fetch("/api/v1/openapi.json");
      if (!res.ok) throw new Error("Couldn't load the API description");
      return (await res.json()) as Spec;
    },
    staleTime: Infinity,
  });
  const location = useLocation();
  useEffect(() => {
    if (!spec.data || !location.hash) return;
    document.getElementById(location.hash.slice(1))?.scrollIntoView();
  }, [spec.data, location.hash]);

  const groups = useMemo(() => {
    const out = new Map<string, { method: string; path: string; op: Operation }[]>();
    for (const t of spec.data?.tags ?? []) out.set(t.name, []);
    for (const [path, methods] of Object.entries(spec.data?.paths ?? {}))
      for (const [method, op] of Object.entries(methods)) out.get(op.tags[0]!)?.push({ method, path, op });
    return out;
  }, [spec.data]);
  const [filter, setFilter] = useState("");

  const header = (
    <PanelHeader
      title="API reference"
      subtitle={
        <>
          Everything the REST API can do, with a curl example for each endpoint. Create a key in{" "}
          <Link to="/admin/settings/developers" className="font-medium text-pine hover:underline">API &amp; webhooks</Link>.
        </>
      }
      actions={
        <Button variant="outline" onClick={() => window.open("/api/v1/openapi.json", "_blank", "noreferrer")}>
          <ExternalLink /> OpenAPI document
        </Button>
      }
    />
  );
  if (spec.error)
    return (
      <Panel className="flex-1">
        {header}
        <PanelBody padded>
          <ErrorText error={spec.error} />
        </PanelBody>
      </Panel>
    );
  if (!spec.data)
    return (
      <Panel className="flex-1">
        {header}
        <PageLoader />
      </Panel>
    );
  const base = spec.data.servers[0]?.url ?? `${window.location.origin}/api/v1`;
  const f = filter.trim().toLowerCase();

  return (
    <Panel className="flex-1">
      {header}
      <FilterBar className="border-b border-line">
        <SearchField value={filter} onChange={setFilter} placeholder="Filter endpoints" className="w-56" />
        <nav aria-label="API sections" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px]">
          {[...groups.keys()].map((g) => (
            <a key={g} href={`#${slug(g)}`} className="text-ink-2 hover:text-pine">{g}</a>
          ))}
          <a href="#webhooks" className="text-ink-2 hover:text-pine">Webhooks</a>
          <a href="#objects" className="text-ink-2 hover:text-pine">Objects</a>
        </nav>
      </FilterBar>
      <PanelBody padded width="wide">
      <div className="space-y-4">
      <Card title="Basics">
      <section className="space-y-3 text-sm text-ink-2">
        <ul className="list-disc space-y-1.5 pl-5">
          <li>
            Base URL <code className="font-mono text-[13px]">{base}</code>. Send <code className="font-mono text-[13px]">Authorization: Bearer nk_live_…</code> on every request.
          </li>
          <li>Read-only keys can call GET endpoints; everything else needs a read &amp; write key (otherwise 403 <code className="font-mono text-[13px]">insufficient_scope</code>).</li>
          <li>
            Lists return <code className="font-mono text-[13px]">{"{ data, next_cursor }"}</code>, newest first. Pass <code className="font-mono text-[13px]">limit</code> (1–100) and the previous page's <code className="font-mono text-[13px]">next_cursor</code> as <code className="font-mono text-[13px]">cursor</code>. Single objects come back as <code className="font-mono text-[13px]">{"{ data }"}</code>.
          </li>
          <li>
            Errors look like <code className="font-mono text-[13px]">{'{ "error": { "code": "not_found", "message": "Contact not found" } }'}</code>. Fields are snake_case; timestamps are ISO 8601 in UTC.
          </li>
          <li>
            Writes that act as a teammate (replies, status changes, articles) accept <code className="font-mono text-[13px]">author_id</code> or <code className="font-mono text-[13px]">author_email</code>; without them they act as the teammate who created the key.
          </li>
          <li>
            Each key may make 600 requests per minute. Every response carries <code className="font-mono text-[13px]">X-RateLimit-Limit</code>, <code className="font-mono text-[13px]">X-RateLimit-Remaining</code> and <code className="font-mono text-[13px]">X-RateLimit-Reset</code> (Unix seconds); over the limit you get 429 with <code className="font-mono text-[13px]">Retry-After</code>.
          </li>
        </ul>
      </section>
      </Card>

      {[...groups.entries()].map(([group, ops]) => {
        const shown = f ? ops.filter((o) => `${o.method} ${o.path} ${o.op.summary}`.toLowerCase().includes(f)) : ops;
        if (!shown.length) return null;
        return (
          <div key={group} id={slug(group)} className="scroll-mt-6">
            <Card title={group}>
              {shown.map((o) => (
                <OperationCard key={`${o.method} ${o.path}`} base={base} {...o} />
              ))}
            </Card>
          </div>
        );
      })}

      <div id="webhooks" className="scroll-mt-6">
      <Card title="Webhooks">
      <div className="space-y-4">
        <p className="max-w-2xl text-sm text-ink-2">
          Each event is a POST with a JSON body <code className="font-mono text-[13px]">{"{ id, type, created_at, data }"}</code>. <code className="font-mono text-[13px]">data</code> holds the objects involved, in the same shapes as the API (for example{" "}
          <code className="font-mono text-[13px]">{"{ conversation, message }"}</code>). Respond with any 2xx within 10 seconds. Other responses and timeouts are retried with backoff (1 min, 5 min, 30 min, 2 h, 5 h, 8 h, 8 h; 8 attempts in total). After 50 failed attempts in a row the endpoint is switched off and admins get an email. The same event can arrive more than once, so use <code className="font-mono text-[13px]">id</code> to skip duplicates.
        </p>
        <div className="text-sm text-ink-2">
          <p className="font-medium text-ink">Headers</p>
          <ul className="mt-1 list-disc space-y-1 pl-5">
            <li><code className="font-mono text-[13px]">Nookling-Event</code>: the event type.</li>
            <li><code className="font-mono text-[13px]">Nookling-Delivery</code>: unique id of this delivery attempt series (shown in the delivery log).</li>
            <li>
              <code className="font-mono text-[13px]">Nookling-Signature</code>: <code className="font-mono text-[13px]">t=&lt;unix seconds&gt;,v1=&lt;hex&gt;</code>, where v1 is the HMAC-SHA256 of <code className="font-mono text-[13px]">&lt;t&gt;.&lt;raw body&gt;</code> keyed with the endpoint's signing secret.
            </li>
          </ul>
        </div>
        <p className="text-sm text-ink-2">Verify the signature before trusting the payload, and reject old timestamps to stop replays:</p>
        <div className="grid gap-3 xl:grid-cols-2">
          <CodeBlock code={verifyNode} label="Node.js example" />
          <CodeBlock code={verifyPython} label="Python example" />
        </div>
        <Table flush>
          <thead>
            <tr>
              <Th>Event</Th>
              <Th>When</Th>
            </tr>
          </thead>
          <tbody>
            {Object.entries(spec.data.webhooks).map(([type, w]) => (
              <tr key={type}>
                <Td className="w-72 font-mono text-[13px]">{type}</Td>
                <Td className="text-[13px] text-ink-2">{w.post.description}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      </div>
      </Card>
      </div>

      <div id="objects" className="scroll-mt-6">
      <Card title="Objects">
      <div className="space-y-6">
        {Object.entries(spec.data.components.schemas)
          .filter(([, s]) => s.properties)
          .map(([name, s]) => (
            <div key={name} id={`schema-${name}`} className="scroll-mt-6">
              <h4 className="mb-1 font-mono text-[14px] font-semibold">{name}</h4>
              <FieldTable rows={Object.entries(s.properties!).map(([field, schema]) => ({ name: field, schema }))} />
            </div>
          ))}
      </div>
      </Card>
      </div>
      </div>
      </PanelBody>
    </Panel>
  );
}
