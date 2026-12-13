/** Messages for the `?error=` codes the OIDC callbacks redirect back with (see apps/server/src/services/oidc.ts). */
const messages: Record<string, string> = {
  sso_no_account: "There's no teammate account for that email. Ask an admin to invite you, then try again.",
  sso_domain: "Accounts on that email domain can't sign in here. Use your work account.",
  sso_unverified: "Your identity provider hasn't verified your email address, so we couldn't sign you in.",
  sso_no_email: "Your identity provider didn't share an email address. Ask your admin to allow the email scope.",
  sso_state: "Your sign-in attempt expired or couldn't be verified. Start again.",
  sso_denied: "Sign-in was cancelled at your identity provider.",
  sso_idp: "Your identity provider reported an error. Try again, or contact your admin.",
  sso_unreachable: "We couldn't reach your identity provider. Try again in a moment.",
  sso_disabled: "Single sign-on isn't set up for this workspace.",
  sso_blocked: "This account can't sign in. Contact the team if you think that's a mistake.",
  sso_config: "Single sign-on is misconfigured. Ask your admin to check the settings.",
  sso_failed: "Single sign-on didn't work. Try again, or contact your admin.",
};

export const ssoErrorMessage = (code: string | null) => (code ? (messages[code] ?? (code.startsWith("sso_") ? messages.sso_failed : null)) : null);
