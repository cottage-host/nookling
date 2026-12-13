import { ProviderSettings, type ProviderCopy } from "../issues/ProviderSettings";

const copy: ProviderCopy = {
  id: "github",
  name: "GitHub",
  intro: "Create GitHub issues from feedback posts and conversations, or link existing ones. When an issue closes, the post updates and its voters hear about it.",
  tokenLabel: "Token",
  tokenPlaceholder: "github_pat_…",
  tokenHelp: (
    <>
      Create a{" "}
      <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noreferrer" className="text-pine underline-offset-2 hover:underline">
        fine-grained personal access token
      </a>{" "}
      with access to your repositories and the <b className="font-medium text-ink-2">Issues: read and write</b> permission. A GitHub App installation token works too.
    </>
  ),
  targetLabel: "Repository",
  targetHint: "Where new issues go unless you pick another one. Also used for #123 shorthand when linking.",
  webhookHelp: (
    <>
      In the repository (or organization), open Settings → Webhooks → Add webhook. Use content type <span className="font-mono">application/json</span> and pick
      the <b className="font-medium text-ink-2">Issues</b> and <b className="font-medium text-ink-2">Pull requests</b> events.
    </>
  ),
  states: [
    { state: "open", when: "Opened or reopened" },
    { state: "in_progress", when: "Open with an “in progress” label" },
    { state: "completed", when: "Closed as completed, or a pull request merged" },
    { state: "canceled", when: "Closed as not planned, or a pull request closed without merging" },
  ],
};

/** Settings → Integrations → GitHub (mounted by the settings routes at /admin/settings/integrations/github). */
export function GithubSettings() {
  return <ProviderSettings copy={copy} />;
}
