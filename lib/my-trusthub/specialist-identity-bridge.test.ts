import assert from "node:assert/strict";
import test from "node:test";
import {
  ACTIVITY_PURPOSE,
  CONTINUE_PURPOSE,
  createSyntheticIdentityStore,
  fixtureSessionVerifier,
  presentVerifiedMoveActivity,
  SPECIALIST_IDENTITY_CONTRACT,
  type MoveActivitySnapshot,
  type SpecialistAccessGrant,
} from "./specialist-identity-bridge.ts";

const NOW = 1_000_000;

function store() {
  let n = 0;
  return createSyntheticIdentityStore({
    verify: fixtureSessionVerifier(),
    ids: () => `id-${++n}`,
    provisionMoveUser: () => "11111111-1111-4111-8111-111111111111",
  });
}

function proof(subject: string): string {
  return `synthetic-proof:${subject}`;
}

function snapshot(grant: SpecialistAccessGrant, counts: MoveActivitySnapshot["counts"]): MoveActivitySnapshot {
  return {
    contract: SPECIALIST_IDENTITY_CONTRACT,
    grantId: grant.grantId,
    centralSubject: grant.centralSubject,
    hub: "move",
    device: "not-included",
    counts,
  };
}

test("a provisional specialist mapping does not create a second consumer account", () => {
  const identity = store();
  const opened = identity.openProvisional({ centralSubject: "central-a", centralProof: proof("central-a") });
  assert.equal(opened.ok, true);
  if (!opened.ok) return;
  assert.equal(opened.mapping.mode, "provisional");
  assert.equal(opened.mapping.specialistSubject, null);
  assert.equal(opened.createsConsumerAccount, false);
  assert.equal(opened.specialistLoginRequired, false);
  const again = identity.openProvisional({ centralSubject: "central-a", centralProof: proof("central-a") });
  assert.equal(again.ok, true);
  if (again.ok) assert.equal(again.mapping.mode, "provisional");
});

test("email equality and a missing proof do not link accounts", () => {
  const identity = store();
  const emailOnly = identity.linkExisting({
    centralSubject: "central-a",
    centralProof: "",
    specialistSubject: "move-a",
    specialistProof: "",
    confirmation: "link:central-a:move-a",
    email: "same@example.com",
  });
  assert.deepEqual(emailOnly, { ok: false, reason: "email_only" });
  const mailedSubject = identity.openProvisional({ centralSubject: "person@example.com", centralProof: proof("person@example.com") });
  assert.deepEqual(mailedSubject, { ok: false, reason: "proof_missing" });
});

test("an existing link requires both proofs and does not transfer a conflict", () => {
  const identity = store();
  const linked = identity.linkExisting({
    centralSubject: "central-a",
    centralProof: proof("central-a"),
    specialistSubject: "move-a",
    specialistProof: proof("move-a"),
    confirmation: "link:central-a:move-a",
  });
  assert.equal(linked.ok, true);
  if (!linked.ok) return;
  assert.equal(linked.mapping.mode, "linked");
  assert.equal(linked.createsConsumerAccount, false);
  const same = identity.linkExisting({
    centralSubject: "central-a",
    centralProof: proof("central-a"),
    specialistSubject: "move-a",
    specialistProof: proof("move-a"),
    confirmation: "link:central-a:move-a",
  });
  assert.equal(same.ok, true);
  const centralConflict = identity.linkExisting({
    centralSubject: "central-a",
    centralProof: proof("central-a"),
    specialistSubject: "move-b",
    specialistProof: proof("move-b"),
    confirmation: "link:central-a:move-b",
  });
  assert.deepEqual(centralConflict, { ok: false, reason: "central_conflict" });
  const specialistConflict = identity.linkExisting({
    centralSubject: "central-b",
    centralProof: proof("central-b"),
    specialistSubject: "move-a",
    specialistProof: proof("move-a"),
    confirmation: "link:central-b:move-a",
  });
  assert.deepEqual(specialistConflict, { ok: false, reason: "specialist_conflict" });
});

test("a provisional mapping can upgrade and saved:write is refused", () => {
  const identity = store();
  identity.openProvisional({ centralSubject: "central-a", centralProof: proof("central-a") });
  const upgraded = identity.linkExisting({
    centralSubject: "central-a",
    centralProof: proof("central-a"),
    specialistSubject: "move-a",
    specialistProof: proof("move-a"),
    confirmation: "link:central-a:move-a",
  });
  assert.equal(upgraded.ok, true);
  if (upgraded.ok && upgraded.mapping.mode === "linked") {
    assert.equal(upgraded.mapping.specialistSubject, "move-a");
  }
  const refused = identity.issueGrant({
    centralSubject: "central-a",
    centralProof: proof("central-a"),
    browserBinding: "browser-a",
    purpose: "saved:write" as never,
    now: NOW,
  });
  assert.deepEqual(refused, { ok: false, reason: "scope_refused" });
});

test("continuation is single use, bound to the browser, and does not create a login", () => {
  const identity = store();
  identity.linkExisting({
    centralSubject: "central-a",
    centralProof: proof("central-a"),
    specialistSubject: "move-a",
    specialistProof: proof("move-a"),
    confirmation: "link:central-a:move-a",
  });
  const issued = identity.issueGrant({
    centralSubject: "central-a",
    centralProof: proof("central-a"),
    browserBinding: "browser-a",
    purpose: CONTINUE_PURPOSE,
    now: NOW,
  });
  assert.equal(issued.ok, true);
  if (!issued.ok) return;
  const continued = identity.continueWorkspace({
    grantId: issued.grant.grantId,
    nonce: issued.grant.nonce,
    browserBinding: "browser-a",
    now: NOW + 1_000,
  });
  assert.equal(continued.ok, true);
  if (continued.ok) {
    assert.equal(continued.centralSubject, "central-a");
    assert.equal(continued.specialistSubject, "move-a");
    assert.equal(continued.createsConsumerAccount, false);
    assert.equal(continued.specialistLoginRequired, false);
  }
  const replay = identity.continueWorkspace({
    grantId: issued.grant.grantId,
    nonce: issued.grant.nonce,
    browserBinding: "browser-a",
    now: NOW + 1_000,
  });
  assert.deepEqual(replay, { ok: false, reason: "replayed" });
  const mismatch = identity.issueGrant({
    centralSubject: "central-a",
    centralProof: proof("central-a"),
    browserBinding: "browser-a",
    purpose: CONTINUE_PURPOSE,
    now: NOW,
  });
  assert.equal(mismatch.ok, true);
  if (!mismatch.ok) return;
  assert.deepEqual(
    identity.continueWorkspace({
      grantId: mismatch.grant.grantId,
      nonce: mismatch.grant.nonce,
      browserBinding: "other-browser",
      now: NOW,
    }),
    { ok: false, reason: "browser_mismatch" },
  );
  assert.deepEqual(
    identity.continueWorkspace({
      grantId: mismatch.grant.grantId,
      nonce: mismatch.grant.nonce,
      browserBinding: "browser-a",
      now: mismatch.grant.expiresAt,
    }),
    { ok: false, reason: "expired" },
  );
});

test("central revocation invalidates the specialist session before the pass expires", () => {
  const identity = store();
  identity.linkExisting({
    centralSubject: "central-a",
    centralProof: proof("central-a"),
    specialistSubject: "move-a",
    specialistProof: proof("move-a"),
    confirmation: "link:central-a:move-a",
  });
  const issued = identity.issueGrant({
    centralSubject: "central-a",
    centralProof: proof("central-a"),
    browserBinding: "browser-a",
    purpose: CONTINUE_PURPOSE,
    now: NOW,
  });
  assert.equal(issued.ok, true);
  if (!issued.ok) return;
  const centralSessionExpiresAt = NOW + 60 * 60 * 1000;
  const continued = identity.continueWorkspace({
    grantId: issued.grant.grantId,
    nonce: issued.grant.nonce,
    browserBinding: "browser-a",
    now: NOW + 1_000,
    centralSessionExpiresAt,
  });
  assert.equal(continued.ok, true);
  if (!continued.ok) return;
  assert.equal(identity.specialistSession(continued.sessionId, NOW + 2_000).ok, true);
  identity.revoke("central-a");
  const after = identity.specialistSession(continued.sessionId, NOW + 2_000);
  assert.deepEqual(after, { ok: false, reason: "revoked" });
  assert.ok(centralSessionExpiresAt > NOW + 2_000);
  assert.deepEqual(
    identity.continueWorkspace({
      grantId: issued.grant.grantId,
      nonce: issued.grant.nonce,
      browserBinding: "browser-a",
      now: NOW + 2_000,
      centralSessionExpiresAt,
    }),
    { ok: false, reason: "revoked" },
  );
});

test("sign-out and unlink both refuse the same proof, and a fresh sign-in does not undo unlink", () => {
  const identity = store();
  identity.openProvisional({ centralSubject: "central-a", centralProof: proof("central-a") });
  const issued = identity.issueGrant({
    centralSubject: "central-a",
    centralProof: proof("central-a"),
    browserBinding: "browser-a",
    purpose: ACTIVITY_PURPOSE,
    now: NOW,
  });
  assert.equal(issued.ok, true);
  if (!issued.ok) return;
  identity.signOut("central-a");
  assert.equal(identity.readActivity(issued.grant, snapshot(issued.grant, emptyCounts()), NOW), null);
  assert.deepEqual(
    identity.issueGrant({
      centralSubject: "central-a",
      centralProof: proof("central-a"),
      browserBinding: "browser-a",
      purpose: ACTIVITY_PURPOSE,
      now: NOW,
    }),
    { ok: false, reason: "revoked" },
  );
  assert.equal(identity.resumeAfterFreshSignIn({ centralSubject: "central-a", centralProof: proof("central-a") }).ok, true);
  const resumed = identity.issueGrant({
    centralSubject: "central-a",
    centralProof: proof("central-a"),
    browserBinding: "browser-a",
    purpose: CONTINUE_PURPOSE,
    now: NOW,
  });
  assert.equal(resumed.ok, true);
  identity.revoke("central-a");
  assert.deepEqual(
    identity.resumeAfterFreshSignIn({ centralSubject: "central-a", centralProof: proof("central-a") }),
    { ok: false, reason: "revoked" },
  );
  assert.deepEqual(
    identity.issueGrant({
      centralSubject: "central-a",
      centralProof: proof("central-a"),
      browserBinding: "browser-a",
      purpose: CONTINUE_PURPOSE,
      now: NOW,
    }),
    { ok: false, reason: "revoked" },
  );
});

test("a verified new customer is minted, a collision shows proof, and an unverified email is refused", () => {
  const identity = store();
  identity.openProvisional({ centralSubject: "central-a", centralProof: proof("central-a") });
  const unverified = identity.issueGrant({
    centralSubject: "central-a",
    centralProof: proof("central-a"),
    browserBinding: "browser-a",
    purpose: CONTINUE_PURPOSE,
    now: NOW,
  });
  assert.equal(unverified.ok, true);
  if (!unverified.ok) return;
  const refused = identity.continueWorkspace({
    grantId: unverified.grant.grantId,
    nonce: unverified.grant.nonce,
    browserBinding: "browser-a",
    now: NOW + 1_000,
    email: "same@example.com",
    emailVerified: false,
  });
  assert.equal(refused.ok, false);
  if (refused.ok) return;
  assert.equal(refused.reason, "email_unverified");
  assert.equal(refused.specialistSubject, null);

  const collisionGrant = identity.issueGrant({
    centralSubject: "central-a",
    centralProof: proof("central-a"),
    browserBinding: "browser-a",
    purpose: CONTINUE_PURPOSE,
    now: NOW,
  });
  assert.equal(collisionGrant.ok, true);
  if (!collisionGrant.ok) return;
  const collision = identity.continueWorkspace({
    grantId: collisionGrant.grant.grantId,
    nonce: collisionGrant.grant.nonce,
    browserBinding: "browser-a",
    now: NOW + 1_000,
    email: "same@example.com",
    emailVerified: true,
    existingSpecialistSubjectForEmail: "move-existing",
  });
  assert.equal(collision.ok, false);
  if (collision.ok) return;
  assert.equal(collision.reason, "proof_required");
  assert.equal(collision.accountOutcome, "proof_screen");
  assert.equal(collision.specialistSubject, null);
  assert.equal(collision.registrationRequired, false);
  assert.equal(collision.createsConsumerAccount, false);
  assert.notEqual(collision.specialistSubject, "move-existing");

  const createdGrant = identity.issueGrant({
    centralSubject: "central-a",
    centralProof: proof("central-a"),
    browserBinding: "browser-a",
    purpose: CONTINUE_PURPOSE,
    now: NOW,
  });
  assert.equal(createdGrant.ok, true);
  if (!createdGrant.ok) return;
  const created = identity.continueWorkspace({
    grantId: createdGrant.grant.grantId,
    nonce: createdGrant.grant.nonce,
    browserBinding: "browser-a",
    now: NOW + 1_000,
    email: "same@example.com",
    emailVerified: true,
  });
  assert.equal(created.ok, true);
  if (!created.ok) return;
  assert.equal(created.specialistSubject, "11111111-1111-4111-8111-111111111111");
  assert.equal(created.provisionOrder, "user_then_link");
  assert.equal(identity.moveUserExists(created.specialistSubject), true);
  assert.notEqual(created.specialistSubject, "new:central-a");
  assert.equal(created.specialistLoginRequired, false);
  assert.equal(created.registrationRequired, false);
  assert.equal(created.createsConsumerAccount, false);
  assert.equal(created.accountOutcome, "new_specialist_account");
  assert.equal(created.emailLookup, "refused");
  assert.equal(identity.selectExistingByEmail({ email: "same@example.com", centralSubject: "central-a" }).reason, "email_lookup_refused");
  const replay = identity.continueWorkspace({
    grantId: createdGrant.grant.grantId,
    nonce: createdGrant.grant.nonce,
    browserBinding: "browser-a",
    now: NOW + 1_000,
    email: "same@example.com",
    emailVerified: true,
  });
  assert.deepEqual(replay, { ok: false, reason: "replayed" });
});

test("a null specialist count stays hidden and a bad snapshot is refused", () => {
  const grant: SpecialistAccessGrant = {
    contract: SPECIALIST_IDENTITY_CONTRACT,
    grantId: "grant-1",
    centralSubject: "central-a",
    hub: "move",
    purpose: ACTIVITY_PURPOSE,
    browserBinding: "browser-a",
    expiresAt: NOW + 60_000,
    nonce: "nonce-1",
    consumed: false,
    revoked: false,
    specialistSubject: "move-a",
  };
  const counts = emptyCounts();
  counts.movers = null;
  counts.inventories = 0;
  const presented = presentVerifiedMoveActivity(grant, snapshot(grant, counts), NOW);
  assert.ok(presented);
  const movers = presented?.find((metric) => metric.id === "specialist-movers");
  const inventories = presented?.find((metric) => metric.id === "specialist-inventories");
  assert.equal(movers?.status, "unavailable");
  if (movers?.status === "unavailable") assert.match(movers.reason, /not zero/);
  assert.equal(inventories?.status, "counted");
  if (inventories?.status === "counted") assert.equal(inventories.value, 0);
  assert.equal(presentVerifiedMoveActivity(grant, { ...snapshot(grant, emptyCounts()), device: "included" as "not-included" }, NOW), null);
  assert.equal(
    presentVerifiedMoveActivity(grant, { ...snapshot(grant, { ...emptyCounts(), notes: "private" as never }), }, NOW),
    null,
  );
  const extra = snapshot(grant, emptyCounts()) as MoveActivitySnapshot & { counts: MoveActivitySnapshot["counts"] & { body: string } };
  extra.counts = { ...emptyCounts(), body: "research text" };
  assert.equal(presentVerifiedMoveActivity(grant, extra, NOW), null);
  const otherAccount = snapshot(grant, emptyCounts());
  otherAccount.centralSubject = "central-b";
  assert.equal(presentVerifiedMoveActivity(grant, otherAccount, NOW), null);
  const otherGrant = snapshot(grant, emptyCounts());
  otherGrant.grantId = "grant-b";
  assert.equal(presentVerifiedMoveActivity(grant, otherGrant, NOW), null);
});

function emptyCounts(): MoveActivitySnapshot["counts"] {
  return {
    movers: 0,
    inventories: 0,
    plans: 0,
    reports: 0,
    comparisons: 0,
    notes: 0,
    sessions: 0,
  };
}
