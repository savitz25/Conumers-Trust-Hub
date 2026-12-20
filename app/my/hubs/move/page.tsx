import Link from "next/link";
import { MoveSpecialistPortal } from "@/components/my-trusthub/move-specialist-portal";
import { MyTrustHubShell, PageHeading } from "@/components/my-trusthub/my-shell";
import { loadMovePortal } from "@/lib/my-trusthub/specialist-portal-data";
import { requireWorkspace } from "@/lib/my-trusthub/page-data";

export default async function MovePortalPage() {
  const { adapter, user } = await requireWorkspace("/my/hubs/move");
  const loaded = await loadMovePortal(adapter);

  return (
    <MyTrustHubShell active="Home" email={user.email ?? "Signed in"}>
      <PageHeading eyebrow="SPECIALIST PORTAL" title="Move">
        Continue in the existing My Move workspace, then return here.
      </PageHeading>
      <section className="myth-grid">
        {loaded.status === "ready" ? (
          <MoveSpecialistPortal portal={loaded.portal} />
        ) : (
          <article className="myth-panel myth-span-three">
            <div className="myth-panel-heading">
              <h2>Move</h2>
              <a href={loaded.workspaceHref}>Open My Move</a>
            </div>
            <p className="myth-muted">{loaded.message}</p>
          </article>
        )}
      </section>
      <p className="myth-muted">
        <Link href="/my">Return to My TrustHub</Link>
      </p>
    </MyTrustHubShell>
  );
}
