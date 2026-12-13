import { Navigate } from "react-router";
import { usePublicSettings } from "@/lib/session";
import { EmptyState, PageLoader } from "@/components/ui";
import { PortalContainer, PortalHero } from "@/components/kit";

/** The portal opens on the first enabled module, like Featurebase. */
export function PortalHome() {
  const s = usePublicSettings();
  if (!s.data) return <PageLoader />;
  const m = s.data.workspace.modules;
  const first = m.feedback ? "/feedback" : m.help ? "/help" : m.changelog ? "/changelog" : m.roadmap ? "/roadmap" : m.status ? "/status" : null;
  if (!first)
    return (
      <>
        <PortalHero title={s.data.workspace.name} />
        <PortalContainer>
          <EmptyState title="Nothing to see here yet" body="This workspace hasn't opened its help center, feedback or status pages yet. Check back soon." />
        </PortalContainer>
      </>
    );
  return <Navigate to={first} replace />;
}
