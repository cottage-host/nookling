import { useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { KeyRound } from "lucide-react";
import { api } from "@/lib/api";
import { usePublicSettings } from "@/lib/session";
import { Button, ErrorText, Field, Input, PageLoader, cx } from "@/components/ui";
import { ssoErrorMessage } from "@/admin/security/ssoErrors";
import { Callout, PortalContainer, PortalFormCard } from "@/components/kit";

type PortalSso = { enabled: boolean; buttonLabel: string; ssoOnly: boolean };

/** Portal sign-in: optional SSO, then magic link by default and password as an alternative (Featurebase-style). */
export function PortalLogin() {
  const [params] = useSearchParams();
  const next = params.get("next")?.startsWith("/") && !params.get("next")!.startsWith("//") ? params.get("next")! : "/";
  const settings = usePublicSettings();
  const sso = useQuery({ queryKey: ["sso", "portal"], queryFn: () => api.get<PortalSso>("/portal/auth/sso"), staleTime: 60_000 });
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [mode, setMode] = useState<"link" | "password" | "signup">("link");
  const [form, setForm] = useState({ email: "", password: "", name: "" });
  const done = async () => {
    await qc.invalidateQueries();
    navigate(next);
  };
  const m = useMutation({
    mutationFn: () =>
      mode === "link"
        ? api.post("/portal/auth/magic-link", { email: form.email, redirect: next })
        : mode === "password"
          ? api.post("/portal/auth/login", form)
          : api.post("/portal/auth/signup", form),
    onSuccess: () => mode !== "link" && done(),
  });
  const error = params.get("error");
  const ssoError = ssoErrorMessage(error);
  if (sso.isLoading) return <PageLoader />;
  const ssoOn = Boolean(sso.data?.enabled);
  const ssoOnly = ssoOn && Boolean(sso.data?.ssoOnly);

  return (
    <>
      <PortalContainer width="narrow" className="pt-14">
        <PortalFormCard title={`Sign in to ${settings.data?.workspace.name ?? "continue"}`} description="To vote, comment and follow your requests.">
          {(error === "expired" || ssoError) && (
            <div className="mb-5">
              <Callout tone="danger">{ssoError ?? "That sign-in link has expired. Request a new one."}</Callout>
            </div>
          )}
          {ssoOn && (
            <a
              href={`/api/portal/auth/oidc/start?next=${encodeURIComponent(next)}`}
              className={cx(
                "flex h-10 w-full items-center justify-center gap-2 rounded-full text-sm font-medium transition-colors",
                ssoOnly ? "bg-brand text-on-brand hover:brightness-95" : "border border-line-2 bg-card text-ink hover:bg-paper",
              )}
            >
              <KeyRound className="size-4" /> {sso.data!.buttonLabel}
            </a>
          )}
          {!ssoOnly && (
            <>
              {ssoOn && (
                <div className="my-5 flex items-center gap-3 text-xs text-muted" aria-hidden>
                  <span className="h-px flex-1 bg-line" /> or <span className="h-px flex-1 bg-line" />
                </div>
              )}
              {m.isSuccess && mode === "link" ? (
                <Callout tone="success" title="Check your email">
                  We sent a sign-in link to {form.email}. It expires in 30 minutes.
                </Callout>
              ) : (
                <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
                  {mode === "signup" && <Field label="Name"><Input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} autoComplete="name" /></Field>}
                  <Field label="Email"><Input required type="email" autoFocus={!ssoOn} value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} autoComplete="email" /></Field>
                  {mode !== "link" && (
                    <Field label="Password" hint={mode === "signup" ? "At least 8 characters." : undefined}>
                      <Input required type="password" minLength={mode === "signup" ? 8 : undefined} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} autoComplete={mode === "signup" ? "new-password" : "current-password"} />
                    </Field>
                  )}
                  <ErrorText error={m.error} />
                  <Button variant="brand" className="h-10 w-full" loading={m.isPending}>
                    {mode === "link" ? "Email me a sign-in link" : mode === "password" ? "Sign in" : "Create account"}
                  </Button>
                </form>
              )}
              <div className="mt-5 flex flex-wrap justify-center gap-x-4 gap-y-2 text-sm">
                {(["link", "password", "signup"] as const).filter((x) => x !== mode).map((x) => (
                  <button key={x} onClick={() => { setMode(x); m.reset(); }} className="text-muted underline-offset-2 hover:text-ink hover:underline">
                    {x === "link" ? "Use a sign-in link" : x === "password" ? "Sign in with password" : "Create an account"}
                  </button>
                ))}
              </div>
            </>
          )}
        </PortalFormCard>
      </PortalContainer>
    </>
  );
}
