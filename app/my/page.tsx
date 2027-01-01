import Link from "next/link";
import { redirect } from "next/navigation";
import {
  ArrowRight,
  Bookmark,
  FolderKanban,
} from "lucide-react";
import {
  MyTrustHubEmpty,
  MyTrustHubShell,
  PageHeading,
} from "@/components/my-trusthub/my-shell";
import { isMyTrustHubCanaryOnly } from "@/lib/my-trusthub/canary-access";
import { getEnabledAdapter } from "@/lib/my-trusthub/page-data";
import { isMyTrustHubFeatureEnabled } from "@/lib/my-trusthub/feature-flags";
import { homeWorkspaceGate } from "@/lib/my-trusthub/workspace-gate";
import { SessionCard } from "@/components/my-trusthub/session-card";
import { registrationInvitationAvailable } from "@/lib/my-trusthub/account-policy";
import { MoveSpecialistPortal } from "@/components/my-trusthub/move-specialist-portal";
import { moveOrigin } from "@/lib/network/move-origin";
import {
  accountReturnRuntime,
  askReturnForRuntime,
  buildMovePortal,
  CONTINUE_SESSION_LIMIT,
  moveWorkspaceHref,
  SAVED_ENTITY_COUNT_LIMIT,
  SESSIONS_COUNT_REASON,
  SESSIONS_DISABLED_REASON,
} from "@/lib/my-trusthub/specialist-portal";

const SPECIALIST_HANDOFF_ERRORS: Record<string, string> = {
  "specialist-handoff-origin": "My Lending could not start because this request did not come from Ask Trust Hub.",
  "specialist-handoff-hub": "That specialist workspace is not available from this menu.",
  "specialist-handoff-disabled": "My Lending is not available right now.",
  "specialist-handoff-email": "Verify your email before continuing to My Lending.",
  "specialist-handoff-nonce": "My Lending could not continue because the handoff nonce was missing or invalid.",
  "specialist-handoff-expired": "Your sign-in expired. Sign in again, then open My Lending.",
  "specialist-handoff-unavailable": "My Lending could not be opened. Try again from this menu.",
};

export default async function MyTrustHubHome({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const query = await searchParams;
  const specialistHandoffError = typeof query.error === "string" ? SPECIALIST_HANDOFF_ERRORS[query.error] : undefined;
  const featureEnabled = isMyTrustHubFeatureEnabled("MY_TRUSTHUB_ENABLED");
  const adapter = await getEnabledAdapter();
  const user = adapter ? await adapter.getUser() : null;
  const gate = homeWorkspaceGate({
    featureEnabled,
    adapterAvailable: Boolean(adapter),
    userPresent: Boolean(user),
  });
  if (gate.kind === "redirect") redirect(gate.href);
  const canaryOnly = isMyTrustHubCanaryOnly();
  const registrationAvailable = registrationInvitationAvailable(process.env);

  const runtime = accountReturnRuntime();
  const askReturn = askReturnForRuntime(process.env.NODE_ENV, process.env.NEXT_PUBLIC_ASK_ORIGIN, runtime);
  const guestMoveHref = moveWorkspaceHref(moveOrigin(), askReturn, runtime);

  if (gate.kind === "lander" || !adapter || !user) {
    return (
      <main className="myth-lander">
        <div className="myth-lander-inner">
          <p className="myth-eyebrow">MY TRUSTHUB</p>
          <h1>
            {canaryOnly
              ? "Internal canary access"
              : "Save it. Organize it. You decide."}
          </h1>
          <p>
            {canaryOnly
              ? "My TrustHub is available only to approved internal test accounts during this launch gate."
              : "Keep private research and organize life-event Projects."}
          </p>
          <Link className="myth-primary" href="/my/sign-in">
            Sign in to My TrustHub
            <ArrowRight aria-hidden="true" size={18} />
          </Link>
          {registrationAvailable ? <Link className="myth-secondary" href="/my/create-account">Create account</Link> : null}
          <a className="myth-secondary" href={guestMoveHref}>Continue in My Move</a>
          <p className="myth-disclosure">
            My Move is the Move workspace. Guest research stays on this device. This page does not count it.
          </p>
          <p className="myth-disclosure">
            TrustHub organizes research. It does not approve, rank, or recommend
            your selection.
          </p>
        </div>
      </main>
    );
  }

  const sessionsEnabled = isMyTrustHubFeatureEnabled("MY_TRUSTHUB_SESSIONS_ENABLED");
  const [projects, saved, sessionRows] = await Promise.all([
    adapter.listProjects(),
    adapter.listSavedEntities(),
    sessionsEnabled ? adapter.listSavedSessions(CONTINUE_SESSION_LIMIT) : Promise.resolve([]),
  ]);
  const sessions = sessionRows ?? [];
  const savedCountKnown = saved.length < SAVED_ENTITY_COUNT_LIMIT;
  const movePortal = buildMovePortal({
    saved: saved.map((item) => ({ primaryHub: item.primary_hub, removedAt: item.removed_at })),
    sessions: null,
    sessionsUnavailableReason: sessionsEnabled ? SESSIONS_COUNT_REASON : SESSIONS_DISABLED_REASON,
    moveOrigin: moveOrigin(),
    askReturn,
    runtime,
  });
  const activeProjects = projects.filter((project) => project.status === "active");
  const activeSaved = saved.filter((item) => !item.removed_at);
  const unfiled = activeSaved.filter((item) => item.project_ids.length === 0);
  const recentActivity = [
    ...activeSaved.map((item) => ({
      key: `saved-${item.saved_entity_id}`,
      at: item.saved_at,
      title: `Saved ${item.canonical_name}`,
      detail: item.project_ids.length ? `Filed in ${item.project_ids.length} Project${item.project_ids.length === 1 ? "" : "s"}` : "Unfiled research",
      href: "/my/saved",
    })),
    ...projects.map((project) => ({
      key: `project-${project.project_id}`,
      at: project.updated_at,
      title: `${project.status === "archived" ? "Archived" : "Updated"} ${project.name}`,
      detail: `${project.saved_count} Saved record${project.saved_count === 1 ? "" : "s"}`,
      href: `/my/projects/${project.project_id}`,
    })),
  ].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, 5);

  return (
    <MyTrustHubShell active="Home" email={user.email ?? "Signed in"}>
      <PageHeading eyebrow="MY TRUSTHUB" title="Your research workspace">
        Your Saved Research and Projects—kept together privately.
      </PageHeading>
      {specialistHandoffError ? <p className="myth-warning" role="alert">{specialistHandoffError}</p> : null}
      <section className="myth-grid">
        <MoveSpecialistPortal portal={movePortal} />
        <article className="myth-panel myth-span-three">
          <div className="myth-panel-heading"><h2>Continue your research</h2><Link href="/my/saved">View Saved Research</Link></div>
          {sessions.length ? sessions.filter((session) => session.status === "active").map((session) => <SessionCard session={session} key={session.saved_session_id} />) : <p className="myth-muted">Saved calculators, worksheets, and comparisons appear here when a supported specialist experience is available.</p>}
        </article>
        <article className="myth-panel myth-span-two">
          <div className="myth-panel-heading">
            <h2>Active Projects</h2>
            <Link href="/my/projects">View all</Link>
          </div>
          {activeProjects.length ? activeProjects.map((project) => (
            <Link
              className="myth-row"
              key={project.project_id}
              href={`/my/projects/${project.project_id}`}
            >
              <FolderKanban aria-hidden="true" />
              <span>
                <strong>{project.name}</strong>
                <small>
                  {project.saved_count} Saved records ·{" "}
                  {project.life_event_type.replaceAll("_", " ")}
                </small>
              </span>
              <ArrowRight aria-hidden="true" />
            </Link>
          )) : (
            <MyTrustHubEmpty title="Start with a Project">
              <p>
                Projects organize a life event, but saving research without one
                is always allowed.
              </p>
              <Link className="myth-primary" href="/my/projects">
                Create a Project
              </Link>
            </MyTrustHubEmpty>
          )}
        </article>
        <article className="myth-panel">
          <div className="myth-panel-heading"><h2>Workspace</h2></div>
          <dl className="myth-stats">
            <div>
              <dt><Bookmark aria-hidden="true" />Saved</dt>
              <dd>{savedCountKnown ? activeSaved.length : "Not counted"}</dd>
            </div>
            <div>
              <dt><FolderKanban aria-hidden="true" />Projects</dt>
              <dd>{activeProjects.length}</dd>
            </div>
          </dl>
          <p className="myth-muted">
            Counts come from your private consumer workspace and do not affect
            public profiles.
          </p>
        </article>
        <article className="myth-panel myth-span-three">
          <div className="myth-panel-heading">
            <h2>Unfiled research</h2>
            <Link href="/my/saved">Review</Link>
          </div>
          <p className="myth-large-number">{savedCountKnown ? unfiled.length : "Not counted"}</p>
          <p className="myth-muted">
            {savedCountKnown
              ? "Saved records do not need a Project."
              : "This page loaded only part of Saved research, so the Saved and unfiled totals are not counted."}
          </p>
        </article>
        <article className="myth-panel myth-span-three">
          <div className="myth-panel-heading"><h2>Recent activity</h2></div>
          {recentActivity.length ? recentActivity.map((activity) => (
            <Link className="myth-row" href={activity.href} key={activity.key}>
              <span>
                <strong>{activity.title}</strong>
                <small>{activity.detail} · {new Date(activity.at).toLocaleDateString()}</small>
              </span>
              <ArrowRight aria-hidden="true" />
            </Link>
          )) : <p className="myth-muted">Activity appears here after you Save research or create a Project.</p>}
          <p className="myth-muted">
            {savedCountKnown
              ? "This timeline uses supported Saved and Project timestamps only."
              : "This timeline shows the returned page only. It is not a complete count."}
          </p>
        </article>
      </section>
    </MyTrustHubShell>
  );
}
