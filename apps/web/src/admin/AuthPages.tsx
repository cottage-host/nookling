import { useState, type FormEvent, type ReactNode } from "react";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { KeyRound } from "lucide-react";
import { Button, ErrorText, Field, Input, PageLoader, cx } from "@/components/ui";
import { Callout } from "@/components/kit";
import { ssoErrorMessage } from "./security/ssoErrors";
import { OwlMark } from "@/components/OwlMark";

/** Centered card on the admin frame, shared by every signed-out admin page. */
function AuthShell({ title, subtitle, children, footer }: { title: string; subtitle?: ReactNode; children?: ReactNode; footer?: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center bg-frame px-4 py-12">
      <div className="w-full max-w-[420px]">
        <div className="mb-6 flex items-center justify-center gap-2.5">
          <OwlMark size={40} className="text-pine [--owl-eyes:var(--color-frame)]" />
          <span className="text-lg font-semibold tracking-[-0.02em]">Nookling</span>
        </div>
        <div className="rounded-2xl bg-card p-6 shadow-[var(--shadow-panel)] sm:p-8">
          <h1 className="text-xl font-semibold tracking-[-0.02em]">{title}</h1>
          {subtitle && <p className="mt-1.5 text-sm text-muted">{subtitle}</p>}
          {children && <div className="mt-6">{children}</div>}
        </div>
        {footer && <div className="mt-5 text-center text-sm text-muted">{footer}</div>}
      </div>
    </div>
  );
}

function AuthLoader() {
  return (
    <div className="flex min-h-dvh items-center justify-center bg-frame">
      <PageLoader />
    </div>
  );
}

function useAuthSubmit<T>(fn: () => Promise<T>, onDone: (r: T) => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: async (r) => {
      // refetchType "all": the admin layout isn't mounted yet, so its queries are inactive and
      // would otherwise keep their old answers (e.g. needsSetup: true) and bounce straight back.
      await qc.invalidateQueries({ queryKey: ["me"], refetchType: "all" });
      await qc.invalidateQueries({ queryKey: ["setup"], refetchType: "all" });
      onDone(r);
    },
  });
}

export function SetupPage() {
  const navigate = useNavigate();
  const [form, setForm] = useState({ workspaceName: "", name: "", email: "", password: "" });
  const setup = useQuery({ queryKey: ["setup"], queryFn: () => api.get<{ needsSetup: boolean }>("/auth/setup") });
  const m = useAuthSubmit(() => api.post("/auth/setup", form), () => navigate("/admin/inbox", { replace: true }));
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value });
  if (setup.isLoading) return <AuthLoader />;
  // Already set up: send people to the admin, which shows sign-in if they need it.
  if (setup.data && !setup.data.needsSetup && !m.isPending && !m.isSuccess) return <Navigate to="/admin" replace />;
  return (
    <AuthShell title="Set up Nookling" subtitle="Create your workspace and the owner account. You can invite your team afterwards.">
      <form className="space-y-4" onSubmit={(e: FormEvent) => { e.preventDefault(); m.mutate(); }}>
        <Field label="Company or product name"><Input required value={form.workspaceName} onChange={set("workspaceName")} placeholder="Acme" autoFocus /></Field>
        <Field label="Your name"><Input required value={form.name} onChange={set("name")} autoComplete="name" /></Field>
        <Field label="Email"><Input required type="email" value={form.email} onChange={set("email")} autoComplete="email" /></Field>
        <Field label="Password" hint="At least 8 characters."><Input required type="password" minLength={8} value={form.password} onChange={set("password")} autoComplete="new-password" /></Field>
        <ErrorText error={m.error} />
        <Button variant="primary" className="h-10 w-full" loading={m.isPending}>Create workspace</Button>
      </form>
    </AuthShell>
  );
}

type TeamSso = { enabled: boolean; buttonLabel: string; requireSso: boolean };

export function LoginPage() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [form, setForm] = useState({ email: "", password: "" });
  const [ownerSignIn, setOwnerSignIn] = useState(false);
  const next = params.get("next")?.startsWith("/admin") ? params.get("next")! : "/admin/inbox";
  const sso = useQuery({ queryKey: ["sso", "team"], queryFn: () => api.get<TeamSso>("/auth/sso"), staleTime: 60_000 });
  const m = useAuthSubmit(() => api.post("/auth/login", form), () => navigate(next));
  const ssoError = ssoErrorMessage(params.get("error"));
  if (sso.isLoading) return <AuthLoader />;
  const ssoOn = sso.data?.enabled;
  const showPassword = !sso.data?.requireSso || ownerSignIn;
  return (
    <AuthShell title="Sign in to your workspace" subtitle="Team members only. Customers sign in from the portal.">
      {ssoError && <div className="mb-4"><Callout tone="danger">{ssoError}</Callout></div>}
      {ssoOn && (
        <a
          href={`/api/auth/oidc/start?next=${encodeURIComponent(next)}`}
          className={cx(
            "flex h-10 w-full items-center justify-center gap-2 rounded-full text-sm font-medium transition-colors",
            showPassword ? "border border-line-2 bg-card text-ink hover:bg-paper" : "bg-pine text-on-pine hover:bg-pine-dark",
          )}
        >
          <KeyRound className="size-4" /> {sso.data!.buttonLabel}
        </a>
      )}
      {ssoOn && showPassword && (
        <div className="my-5 flex items-center gap-3 text-xs text-muted" aria-hidden>
          <span className="h-px flex-1 bg-line" /> or use your password <span className="h-px flex-1 bg-line" />
        </div>
      )}
      {showPassword ? (
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
          <Field label="Email"><Input required type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} autoComplete="email" autoFocus={!ssoOn || ownerSignIn} /></Field>
          <Field label="Password"><Input required type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} autoComplete="current-password" /></Field>
          <ErrorText error={m.error} />
          <Button variant="primary" className="h-10 w-full" loading={m.isPending}>Sign in</Button>
          <p className="text-center text-[13px]"><Link to="/admin/forgot-password" className="text-muted hover:text-ink hover:underline">Forgot your password?</Link></p>
        </form>
      ) : (
        <p className="mt-6 text-center text-sm">
          <button type="button" onClick={() => setOwnerSignIn(true)} className="text-muted underline-offset-2 hover:text-ink hover:underline">Owner sign-in</button>
        </p>
      )}
    </AuthShell>
  );
}

export function AcceptInvitePage() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const token = params.get("token") ?? "";
  const invite = useQuery({ queryKey: ["invite", token], queryFn: () => api.get<{ email: string }>(`/auth/invite/${token}`) });
  const [form, setForm] = useState({ name: "", password: "" });
  const m = useAuthSubmit(
    () => api.post<{ ssoRequired?: boolean }>("/auth/invite/accept", { token, ...form }),
    (r) => navigate(r.ssoRequired ? "/admin/login" : "/admin/inbox"),
  );
  if (invite.isLoading) return <AuthLoader />;
  if (invite.error) return <AuthShell title="Invite not found" subtitle="This invite is invalid or has expired. Ask a teammate to send a new one." footer={<Link to="/admin/login" className="hover:text-ink hover:underline">Go to sign in</Link>} />;
  return (
    <AuthShell title="Join your team" subtitle={<>You're joining as <strong className="text-ink">{invite.data?.email}</strong>.</>}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
        <Field label="Your name"><Input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} autoFocus /></Field>
        <Field label="Password" hint="At least 8 characters."><Input required type="password" minLength={8} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} autoComplete="new-password" /></Field>
        <ErrorText error={m.error} />
        <Button variant="primary" className="h-10 w-full" loading={m.isPending}>Join</Button>
      </form>
    </AuthShell>
  );
}

export function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const m = useMutation({ mutationFn: () => api.post("/auth/password/forgot", { email }) });
  return (
    <AuthShell title="Reset your password" subtitle="We'll email you a link to choose a new one." footer={<Link to="/admin/login" className="hover:text-ink hover:underline">Back to sign in</Link>}>
      {m.isSuccess ? (
        <Callout tone="success">If an account exists for {email}, a reset link is on its way.</Callout>
      ) : (
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
          <Field label="Email"><Input required type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoFocus /></Field>
          <ErrorText error={m.error} />
          <Button variant="primary" className="h-10 w-full" loading={m.isPending}>Send reset link</Button>
        </form>
      )}
    </AuthShell>
  );
}

export function ResetPasswordPage() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [password, setPassword] = useState("");
  const m = useAuthSubmit(() => api.post("/auth/password/reset", { token: params.get("token"), password }), () => navigate("/admin/inbox"));
  return (
    <AuthShell title="Choose a new password">
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
        <Field label="New password" hint="At least 8 characters."><Input required type="password" minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" autoFocus /></Field>
        <ErrorText error={m.error} />
        <Button variant="primary" className="h-10 w-full" loading={m.isPending}>Save password</Button>
      </form>
    </AuthShell>
  );
}
