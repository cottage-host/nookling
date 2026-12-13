import { ProviderSettings, type ProviderCopy } from "../issues/ProviderSettings";

const copy: ProviderCopy = {
  id: "linear",
  name: "Linear",
  intro: "Create Linear issues from feedback posts and conversations, or link existing ones. When an issue is done, the post updates and its voters hear about it.",
  tokenLabel: "API key",
  tokenPlaceholder: "lin_api_…",
  tokenHelp: (
    <>
      In Linear, open Settings → Security &amp; access → Personal API keys and create a key that can read and create issues. Issues you create from here are
      attributed to that key's owner.
    </>
  ),
  targetLabel: "Team",
  targetHint: "The Linear team new issues are created in, unless you pick another one.",
  webhookHelp: (
    <>
      In Linear, open Settings → API → Webhooks → New webhook, paste the URL, and select the <b className="font-medium text-ink-2">Issues</b> data change
      events. Then copy Linear's signing secret into the field below.
    </>
  ),
  states: [
    { state: "open", when: "Triage, Backlog or Todo" },
    { state: "in_progress", when: "Any started state, like In Progress or In Review" },
    { state: "completed", when: "Done (any completed state)" },
    { state: "canceled", when: "Canceled or marked duplicate" },
  ],
};

/** Settings → Integrations → Linear (mounted by the settings routes at /admin/settings/integrations/linear). */
export function LinearSettings() {
  return <ProviderSettings copy={copy} />;
}
