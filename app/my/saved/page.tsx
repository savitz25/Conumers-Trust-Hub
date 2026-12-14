import { randomUUID } from "node:crypto";
import { Bookmark, LockKeyhole } from "lucide-react";
import {
  addSavedToProjectAction,
  createPrivateNoteAction,
  deletePrivateNoteAction,
  removeSavedFromProjectAction,
  saveCanaryEntityAction,
  updatePrivateNoteAction,
  saveMoveInventorySessionAction,
  unsaveSavedEntityAction,
} from "@/app/my/actions";
import { AnalyticsForm } from "@/components/analytics/analytics-form";
import { ProjectAddForm } from "@/components/analytics/tracked-action-form";
import { GuestRestore } from "@/components/my-trusthub/guest-restore";
import { GuestSessionRestore } from "@/components/my-trusthub/guest-session-restore";
import { SessionCard } from "@/components/my-trusthub/session-card";
import {
  MyTrustHubEmpty,
  MyTrustHubShell,
  PageHeading,
} from "@/components/my-trusthub/my-shell";
import { isMyTrustHubCanaryOnly } from "@/lib/my-trusthub/canary-access";
import { isMyTrustHubFeatureEnabled } from "@/lib/my-trusthub/feature-flags";
import { requireWorkspace } from "@/lib/my-trusthub/page-data";
import { IsolatedSaved } from '@/components/my-trusthub/isolated-saved';

const HUB_LABEL: Record<string, string> = {
  move: "Move Trust Hub", insurance: "Insurance Trust Hub", lender: "Lender Trust Hub",
  contractor: "Contractor Trust Hub", senior: "Senior Trust Hub", investor: "Investor Trust Hub",
};

export default async function SavedPage({
  searchParams,
}: {
  searchParams: Promise<{ import?: string; error?: string; session?: string; session_error?: string; session_import?: string; handoff?: string; unsaved?: string }>;
}) {
  if (process.env.VERCEL_ENV === 'preview' && process.env.MY_TRUSTHUB_V23_PROFILE_SAVE_ENABLED === 'true') {
    const { unsaved, error } = await searchParams;
    return <IsolatedSaved query={{ unsaved, error }} />;
  }
  const { adapter, user } = await requireWorkspace("/my/saved");
  const [query, saved, projects, notes, sessions] = await Promise.all([
    searchParams,
    adapter.listSavedEntities(),
    adapter.listProjects(),
    adapter.listNotes(),
    adapter.listSavedSessions(),
  ]);
  const { import: importState, error, session, session_error: sessionError, session_import: sessionImport } = query;
  const active = saved.filter((item) => !item.removed_at);
  const activeProjects = projects.filter((project) => project.status === "active");
  const canSave = isMyTrustHubFeatureEnabled("MY_TRUSTHUB_SAVED_ENABLED");
  const canUseSessions = isMyTrustHubFeatureEnabled("MY_TRUSTHUB_SESSIONS_ENABLED");
  const internalCanary = isMyTrustHubCanaryOnly();

  return (
    <MyTrustHubShell active="Saved" email={user.email ?? "Signed in"}>
      <PageHeading eyebrow="PRIVATE RESEARCH LIBRARY" title="Saved Research">
        Saved profiles stay available whether or not they belong to a Project.
      </PageHeading>
      {query.handoff === "failed" ? <p className="myth-warning" role="alert">This handoff is unavailable, expired, or already used. Return to the Contractor profile and try Save again.</p> : null}
      {query.handoff === "saved" ? <p className="myth-notice" role="status">Contractor profile saved to My TrustHub. Existing Saves are kept once. Watching is a separate choice.</p> : null}
      {query.unsaved === "1" ? <p className="myth-notice" role="status">Removed from My TrustHub. Any copy saved on your device stays on that device.</p> : null}
      {error === "unsave" ? <p className="myth-warning" role="alert">That profile could not be removed. If it is filed in a Project, remove it from the Project first.</p> : null}
      {importState === "invalid" ? <p className="myth-warning" role="alert">That guest research could not be restored safely.</p> : null}
      {error && error !== "unsave" ? <p className="myth-warning" role="alert">That change could not be completed. Refresh and try again.</p> : null}
      {session === "saved" ? <p className="myth-notice" role="status">Research session saved privately.</p> : null}
      {sessionError ? <p className="myth-warning" role="alert">That research session could not be saved safely.</p> : null}
      {sessionImport === "invalid" ? <p className="myth-warning" role="alert">That guest research session was incompatible or invalid.</p> : null}
      <GuestRestore projects={activeProjects} ownerId={user.id} ownerLabel={user.email ?? 'Your signed-in account'} />
      {canUseSessions ? <GuestSessionRestore projects={activeProjects} ownerId={user.id} ownerLabel={user.email ?? 'Your signed-in account'} /> : null}
      {canUseSessions ? (
        <details className="myth-create">
          <summary>Save a moving inventory session</summary>
          <form action={saveMoveInventorySessionAction} className="myth-form myth-form-grid">
            <input type="hidden" name="idempotencyKey" value={randomUUID()} />
            <label htmlFor="session-title">Session name</label><input id="session-title" name="title" defaultValue="Moving inventory estimate" required maxLength={120} />
            <label htmlFor="session-rooms">Rooms included</label><input id="session-rooms" name="rooms" type="number" min={1} max={20} defaultValue={5} required />
            <label htmlFor="session-volume">Estimated cubic feet</label><input id="session-volume" name="estimatedCubicFeet" type="number" min={50} max={20000} defaultValue={900} required />
            <label htmlFor="session-project">Project <span>(optional)</span></label><select id="session-project" name="projectId" defaultValue=""><option value="">Leave Unfiled</option>{activeProjects.map((project) => <option value={project.project_id} key={project.project_id}>{project.name}</option>)}</select>
            <button className="myth-primary" type="submit">Save research session</button>
          </form>
          <p className="myth-muted">Stores aggregate inventory planning fields only. It never starts a Watch or changes provider visibility.</p>
        </details>
      ) : null}
      {canSave && internalCanary ? (
        <details className="myth-create">
          <summary>Save controlled canary entity</summary>
          <AnalyticsForm action={saveCanaryEntityAction} className="myth-form myth-form-grid" analyticsEvent="profile_save_intent">
            <label htmlFor="binding-id">Approved binding UUID</label>
            <input
              id="binding-id"
              name="bindingId"
              inputMode="text"
              autoComplete="off"
              required
              maxLength={36}
              pattern="[0-9a-fA-F-]{36}"
            />
            <button className="myth-primary" type="submit">Save entity</button>
          </AnalyticsForm>
          <p className="myth-muted">
            Internal canary only. Use the binding created through the approved
            parent identity-governance path.
          </p>
        </details>
      ) : canSave ? null : (
        <p className="myth-warning">Save mutations are disabled by the launch gate.</p>
      )}
      <section className="myth-grid">
        <article className="myth-panel myth-span-three">
          <div className="myth-panel-heading"><h2>Continue research</h2><span>{sessions.length}</span></div>
          {sessions.length ? sessions.map((item) => <SessionCard session={item} key={item.saved_session_id} />) : <p className="myth-muted">No supported research sessions saved yet.</p>}
        </article>
        <article className="myth-panel myth-span-two">
          <div className="myth-panel-heading">
            <h2>Saved profiles</h2>
            <span>{active.length}</span>
          </div>
          {active.length ? active.map((item) => (
            <div className="myth-saved-block" key={item.saved_entity_id} data-saved-entity={item.saved_entity_id}>
              <div className="myth-row">
                <Bookmark aria-hidden="true" />
                <span>
                  <strong>{item.canonical_name}</strong>
                  <small>
                    Saved from {HUB_LABEL[item.primary_hub] ?? item.primary_hub} ·{" "}
                    {item.project_ids.length
                      ? `${item.project_ids.length} Projects`
                      : "Unfiled"}
                  </small>
                  {item.identity_resolution_state === "review_required" ? (
                    <em>Identity review required</em>
                  ) : null}
                </span>
                {!item.project_ids.length ? (
                  <form action={unsaveSavedEntityAction} className="myth-actions">
                    <input type="hidden" name="savedEntityId" value={item.saved_entity_id} />
                    <button className="myth-secondary" type="submit" aria-label={`Unsave ${item.canonical_name}`}>Unsave</button>
                  </form>
                ) : null}
              </div>
              <details className="myth-inline-details">
                <summary>Projects and private notes</summary>
                <div className="myth-membership-grid">
                  {activeProjects.map((project) => {
                    const assigned = item.project_ids.includes(project.project_id);
                    return (
                      assigned ? (
                        <form action={removeSavedFromProjectAction} key={project.project_id}>
                          <input type="hidden" name="projectId" value={project.project_id} />
                          <input type="hidden" name="savedEntityId" value={item.saved_entity_id} />
                          <span>{project.name}</span>
                          <button className="myth-secondary" type="submit">Remove</button>
                        </form>
                      ) : (
                        <ProjectAddForm action={addSavedToProjectAction} surface="my_saved" key={project.project_id}>
                          <input type="hidden" name="projectId" value={project.project_id} />
                          <input type="hidden" name="savedEntityId" value={item.saved_entity_id} />
                          <span>{project.name}</span>
                          <button className="myth-secondary" type="submit">Add</button>
                        </ProjectAddForm>
                      )
                    );
                  })}
                  {!activeProjects.length ? <p className="myth-muted">Create an active Project to file this research.</p> : null}
                </div>
                <div aria-label={`Private notes for ${item.canonical_name}`}>
                  {notes.filter((note) => note.saved_entity_id === item.saved_entity_id).map((note) => (
                    <form action={updatePrivateNoteAction} className="myth-note myth-form" key={note.id}>
                      <input type="hidden" name="noteId" value={note.id} />
                      <input type="hidden" name="rowVersion" value={note.row_version} />
                      <label htmlFor={`note-type-${note.id}`}>Note type</label>
                      <select id={`note-type-${note.id}`} name="noteType" defaultValue={note.note_type}>
                        <option value="general">General</option><option value="research">Research</option><option value="reminder">Reminder</option>
                      </select>
                      <label htmlFor={`note-body-${note.id}`}>Private note</label>
                      <textarea id={`note-body-${note.id}`} name="body" defaultValue={note.body} maxLength={4000} rows={3} required />
                      <div className="myth-actions">
                        <button className="myth-secondary" type="submit">Save note</button>
                        <button className="myth-text-danger" formAction={deletePrivateNoteAction} type="submit">Delete note</button>
                      </div>
                    </form>
                  ))}
                  <form action={createPrivateNoteAction} className="myth-note myth-form">
                    <input type="hidden" name="savedEntityId" value={item.saved_entity_id} />
                    <input type="hidden" name="noteType" value="research" />
                    <label htmlFor={`new-note-${item.saved_entity_id}`}>Add a private note</label>
                    <textarea id={`new-note-${item.saved_entity_id}`} name="body" maxLength={4000} rows={3} required />
                    <button className="myth-secondary" type="submit">Add note</button>
                  </form>
                </div>
              </details>
            </div>
          )) : (
            <MyTrustHubEmpty title="Nothing Saved yet">
              <p>
                {internalCanary
                  ? "Save the controlled canary entity. Saving never starts a Watch."
                  : "Save a profile from its Trust Hub page. Saving never starts a Watch."}
              </p>
            </MyTrustHubEmpty>
          )}
        </article>
        <article className="myth-panel">
          <div className="myth-panel-heading"><h2>Privacy</h2></div>
          <LockKeyhole aria-hidden="true" />
          <p>
            Saved Research belongs to your consumer workspace. Businesses cannot
            see your shortlist.
          </p>
        </article>
      </section>
    </MyTrustHubShell>
  );
}
