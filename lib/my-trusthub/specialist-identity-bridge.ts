/**
 * Local specialist identity contract. This is not a parent-save handoff and
 * it is not a cross-hub BFF scope. Production signing keys are not used.
 * The fixture verifier is for synthetic tests. A missing verifier accepts nothing.
 * A new Move specialist is a provisioned user uuid. new:{central} is not a move_user_id.
 *
 * Activity grants stay readable until they expire or the link is revoked.
 * They are not single-use. Continuation grants are single-use.
 * Insurance and Lender need a later constraint change. This contract is Move only.
 */

import { randomUUID } from "node:crypto";

export const SPECIALIST_IDENTITY_CONTRACT = "mth-specialist-identity/1" as const;
export const ACTIVITY_PURPOSE = "move.activity:read" as const;
export const CONTINUE_PURPOSE = "move.workspace:continue" as const;
export const ACTIVITY_GRANT_POLICY = "repeatable-until-expiry-or-revocation" as const;
export const CURRENT_SPECIALIST_HUB = "move" as const;
export const FUTURE_SPECIALIST_HUBS = ["insurance", "lender"] as const;

const ACTIVITY_TTL_MS = 120_000;
const CONTINUE_TTL_MS = 90_000;

export type SessionVerifier = (subject: string, proof: string) => boolean;

export type SpecialistMapping = {
  mode: "provisional" | "linked" | "new_specialist_account";
  centralSubject: string;
  hub: "move";
  specialistSubject: string | null;
  revokedAt: number | null;
  /** Central sign-out. A later grant needs a fresh central sign-in. Unlink stays revoked. */
  centralSignedOut: boolean;
  /** Incremented on sign-out, unlink, and re-link. Old specialist sessions do not match. */
  sessionGeneration: number;
  linkMethod: "provisional" | "verified_ownership" | "new_specialist_account";
};

export type SpecialistSession = {
  sessionId: string;
  centralSubject: string;
  specialistSubject: string | null;
  openedAt: number;
  expiresAt: number;
  revoked: boolean;
  sessionGeneration: number;
  appMetadata: { session_generation: number };
};

export type SpecialistAccessGrant = {
  contract: typeof SPECIALIST_IDENTITY_CONTRACT;
  grantId: string;
  centralSubject: string;
  hub: "move";
  purpose: typeof ACTIVITY_PURPOSE | typeof CONTINUE_PURPOSE;
  browserBinding: string;
  expiresAt: number;
  nonce: string;
  consumed: boolean;
  revoked: boolean;
  specialistSubject: string | null;
};

export type MoveActivitySnapshot = {
  contract: typeof SPECIALIST_IDENTITY_CONTRACT;
  grantId: string;
  centralSubject: string;
  hub: "move";
  device: "not-included";
  counts: {
    movers: number | null;
    inventories: number | null;
    plans: number | null;
    reports: number | null;
    comparisons: number | null;
    notes: number | null;
    sessions: number | null;
  };
};

export type CountMetric =
  | { id: string; label: string; status: "counted"; value: number }
  | { id: string; label: string; status: "unavailable"; reason: string };

const HIDDEN = "This count is hidden because the verified read did not succeed. It is not zero.";

export function fixtureSessionVerifier(): SessionVerifier {
  return (subject, proof) => isSubject(subject) && proof === `synthetic-proof:${subject}`;
}

export function isMoveUserUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

export function createSyntheticIdentityStore(options: {
  verify: SessionVerifier;
  ids: () => string;
  provisionMoveUser?: () => string;
}) {
  const mappings: SpecialistMapping[] = [];
  const moveUsers = new Map<string, { id: string; centralSubject: string }>();
  const grants: SpecialistAccessGrant[] = [];
  const sessions: SpecialistSession[] = [];

  function findCentral(subject: string): SpecialistMapping | null {
    return mappings.find((item) => item.centralSubject === subject) ?? null;
  }

  function findSpecialist(subject: string): SpecialistMapping | null {
    return mappings.find((item) => item.specialistSubject === subject) ?? null;
  }

  function createMoveUser(centralSubject: string): string | null {
    const id = (options.provisionMoveUser ?? randomUUID)();
    if (!isMoveUserUuid(id) || moveUsers.has(id)) return null;
    moveUsers.set(id, { id, centralSubject });
    return id;
  }

  function endSessions(centralSubject: string) {
    for (const grant of grants) {
      if (grant.centralSubject === centralSubject) grant.revoked = true;
    }
    for (const session of sessions) {
      if (session.centralSubject === centralSubject) session.revoked = true;
    }
  }

  return {
    openProvisional(input: { centralSubject: string; centralProof: string }) {
      if (!isSubject(input.centralSubject) || !options.verify(input.centralSubject, input.centralProof)) {
        return { ok: false as const, reason: "proof_missing" as const };
      }
      const existing = findCentral(input.centralSubject);
      if (existing) {
        return { ok: true as const, mapping: existing, createsConsumerAccount: false as const, specialistLoginRequired: false as const, registrationRequired: false as const };
      }
      const mapping: SpecialistMapping = {
        mode: "provisional",
        centralSubject: input.centralSubject,
        hub: "move",
        specialistSubject: null,
        revokedAt: null,
        centralSignedOut: false,
        sessionGeneration: 0,
        linkMethod: "provisional",
      };
      mappings.push(mapping);
      return { ok: true as const, mapping, createsConsumerAccount: false as const, specialistLoginRequired: false as const, registrationRequired: false as const };
    },

    linkExisting(input: {
      centralSubject: string;
      centralProof: string;
      specialistSubject: string;
      specialistProof: string;
      confirmation: string;
      email?: string;
    }) {
      if (input.email && (!input.centralProof || !input.specialistProof)) {
        return { ok: false as const, reason: "email_only" as const };
      }
      if (!isSubject(input.centralSubject) || !isSubject(input.specialistSubject)) {
        return { ok: false as const, reason: "proof_missing" as const };
      }
      if (!options.verify(input.centralSubject, input.centralProof) || !options.verify(input.specialistSubject, input.specialistProof)) {
        return { ok: false as const, reason: "proof_missing" as const };
      }
      if (input.confirmation !== `link:${input.centralSubject}:${input.specialistSubject}`) {
        return { ok: false as const, reason: "confirmation_missing" as const };
      }
      const byCentral = findCentral(input.centralSubject);
      const bySpecialist = findSpecialist(input.specialistSubject);
      if (byCentral?.mode === "linked" && byCentral.revokedAt == null && byCentral.specialistSubject !== input.specialistSubject) {
        return { ok: false as const, reason: "central_conflict" as const };
      }
      if (bySpecialist && bySpecialist.centralSubject !== input.centralSubject && bySpecialist.revokedAt == null) {
        return { ok: false as const, reason: "specialist_conflict" as const };
      }
      if (byCentral?.mode === "linked" && byCentral.revokedAt == null && byCentral.specialistSubject === input.specialistSubject) {
        byCentral.centralSignedOut = false;
        return { ok: true as const, mapping: byCentral, createsConsumerAccount: false as const };
      }
      const mapping: SpecialistMapping = {
        mode: "linked",
        centralSubject: input.centralSubject,
        hub: "move",
        specialistSubject: input.specialistSubject,
        revokedAt: null,
        centralSignedOut: false,
        sessionGeneration: byCentral ? byCentral.sessionGeneration + 1 : 0,
        linkMethod: "verified_ownership",
      };
      if (byCentral) {
        mappings[mappings.indexOf(byCentral)] = mapping;
      } else {
        mappings.push(mapping);
      }
      return { ok: true as const, mapping, createsConsumerAccount: false as const };
    },

    /**
     * Email is never a selector. An existing Move user with the same mailbox
     * stays unselected until linkExisting proves both sessions.
     */
    selectExistingByEmail(_input?: { email?: string; centralSubject?: string }) {
      return {
        ok: false as const,
        reason: "email_lookup_refused" as const,
        registrationRequired: false as const,
        specialistLoginRequired: false as const,
        selectedSpecialistSubject: null,
      };
    },

    moveUserExists(id: string) {
      return moveUsers.has(id);
    },

    issueGrant(input: {
      centralSubject: string;
      centralProof: string;
      browserBinding: string;
      purpose: typeof ACTIVITY_PURPOSE | typeof CONTINUE_PURPOSE;
      now: number;
    }) {
      if (input.purpose !== ACTIVITY_PURPOSE && input.purpose !== CONTINUE_PURPOSE) {
        return { ok: false as const, reason: "scope_refused" as const };
      }
      if (!options.verify(input.centralSubject, input.centralProof)) {
        return { ok: false as const, reason: "proof_missing" as const };
      }
      const mapping = findCentral(input.centralSubject);
      if (!mapping) return { ok: false as const, reason: "link_required" as const };
      if (mapping.revokedAt != null || mapping.centralSignedOut) return { ok: false as const, reason: "revoked" as const };
      if (!input.browserBinding || input.browserBinding.length > 200) {
        return { ok: false as const, reason: "browser_missing" as const };
      }
      const ttl = input.purpose === CONTINUE_PURPOSE ? CONTINUE_TTL_MS : ACTIVITY_TTL_MS;
      const grant: SpecialistAccessGrant = {
        contract: SPECIALIST_IDENTITY_CONTRACT,
        grantId: options.ids(),
        centralSubject: input.centralSubject,
        hub: "move",
        purpose: input.purpose,
        browserBinding: input.browserBinding,
        expiresAt: input.now + ttl,
        nonce: options.ids(),
        consumed: false,
        revoked: false,
        specialistSubject: mapping.specialistSubject,
      };
      grants.push(grant);
      return { ok: true as const, grant, createsConsumerAccount: false as const, specialistLoginRequired: false as const };
    },

    continueWorkspace(input: {
      grantId: string;
      nonce: string;
      browserBinding: string;
      now: number;
      centralSessionExpiresAt?: number;
      email?: string;
      emailVerified?: boolean;
      existingSpecialistSubjectForEmail?: string | null;
    }) {
      const grant = grants.find((item) => item.grantId === input.grantId);
      if (!grant || grant.purpose !== CONTINUE_PURPOSE) return { ok: false as const, reason: "not_continuation" as const };
      if (grant.revoked) return { ok: false as const, reason: "revoked" as const };
      if (grant.consumed || grant.nonce !== input.nonce) return { ok: false as const, reason: "replayed" as const };
      if (!(grant.expiresAt > input.now) || grant.expiresAt > input.now + CONTINUE_TTL_MS) {
        return { ok: false as const, reason: "expired" as const };
      }
      if (grant.browserBinding !== input.browserBinding) return { ok: false as const, reason: "browser_mismatch" as const };
      const mapping = findCentral(grant.centralSubject);
      if (!mapping || mapping.revokedAt != null || mapping.centralSignedOut) return { ok: false as const, reason: "revoked" as const };
      const sessionExpiresAt = input.centralSessionExpiresAt ?? grant.expiresAt;
      if (!(sessionExpiresAt > input.now)) return { ok: false as const, reason: "expired" as const };
      let specialistSubject = mapping.specialistSubject;
      let accountOutcome: "linked" | "new_specialist_account" = "linked";
      if (mapping.mode !== "linked") {
        const email = input.email ?? "";
        const verified = input.emailVerified === true && email.includes("@") && !email.includes(" ") && email.length <= 200;
        if (!verified) {
          grant.consumed = true;
          return {
            ok: false as const,
            reason: "email_unverified" as const,
            registrationRequired: false as const,
            specialistLoginRequired: false as const,
            accountOutcome: "email_unverified" as const,
            specialistSubject: null,
            createsConsumerAccount: false as const,
            emailLookup: "refused" as const,
          };
        }
        if (input.existingSpecialistSubjectForEmail) {
          grant.consumed = true;
          return {
            ok: false as const,
            reason: "proof_required" as const,
            registrationRequired: false as const,
            specialistLoginRequired: true as const,
            accountOutcome: "proof_screen" as const,
            specialistSubject: null,
            createsConsumerAccount: false as const,
            emailLookup: "refused" as const,
          };
        }
        if (mapping.specialistSubject && moveUsers.has(mapping.specialistSubject)) {
          specialistSubject = mapping.specialistSubject;
          accountOutcome = "new_specialist_account";
        } else {
          const moveUserId = createMoveUser(mapping.centralSubject);
          if (!moveUserId || !moveUsers.has(moveUserId)) {
            return { ok: false as const, reason: "move_user_missing" as const };
          }
          const taken = findSpecialist(moveUserId);
          if (taken && taken.centralSubject !== mapping.centralSubject && taken.revokedAt == null) {
            return { ok: false as const, reason: "specialist_conflict" as const };
          }
          mapping.mode = "new_specialist_account";
          mapping.specialistSubject = moveUserId;
          mapping.linkMethod = "new_specialist_account";
          specialistSubject = moveUserId;
          accountOutcome = "new_specialist_account";
        }
      }
      if (!specialistSubject) return { ok: false as const, reason: "proof_missing" as const };
      grant.consumed = true;
      grant.specialistSubject = specialistSubject;
      const session: SpecialistSession = {
        sessionId: options.ids(),
        centralSubject: grant.centralSubject,
        specialistSubject,
        openedAt: input.now,
        expiresAt: sessionExpiresAt,
        revoked: false,
        sessionGeneration: mapping.sessionGeneration,
        appMetadata: { session_generation: mapping.sessionGeneration },
      };
      sessions.push(session);
      return {
        ok: true as const,
        sessionId: session.sessionId,
        centralSubject: grant.centralSubject,
        specialistSubject,
        createsConsumerAccount: false as const,
        specialistLoginRequired: false as const,
        registrationRequired: false as const,
        accountOutcome,
        provisionOrder: accountOutcome === "new_specialist_account" ? "user_then_link" as const : "existing_link" as const,
        emailLookup: "refused" as const,
      };
    },

    specialistSession(sessionId: string, now: number) {
      const session = sessions.find((item) => item.sessionId === sessionId);
      if (!session) return { ok: false as const, reason: "missing" as const };
      if (session.revoked) return { ok: false as const, reason: "revoked" as const };
      const mapping = findCentral(session.centralSubject);
      if (!mapping || mapping.revokedAt != null || mapping.centralSignedOut || mapping.sessionGeneration !== session.sessionGeneration) {
        return { ok: false as const, reason: "revoked" as const };
      }
      if (!(session.expiresAt > now)) return { ok: false as const, reason: "expired" as const };
      return { ok: true as const, session };
    },

    readActivity(grant: SpecialistAccessGrant, snapshot: MoveActivitySnapshot, now: number): CountMetric[] | null {
      const current = grants.find((item) => item.grantId === grant.grantId);
      if (!current || current.revoked || current.consumed) return null;
      return presentVerifiedMoveActivity(current, snapshot, now);
    },

    /** Unlink. Outstanding grants and specialist sessions end, and the same proof cannot open another one. */
    revoke(centralSubject: string) {
      const mapping = findCentral(centralSubject);
      if (mapping) {
        if (mapping.revokedAt == null) mapping.revokedAt = 1;
        mapping.centralSignedOut = true;
        mapping.sessionGeneration += 1;
      }
      endSessions(centralSubject);
    },

    /**
     * Central sign-out. The link remains, but grants and continuation are refused
     * until resumeAfterFreshSignIn. A shorter token is not this barrier.
     */
    signOut(centralSubject: string) {
      const mapping = findCentral(centralSubject);
      if (mapping) {
        mapping.centralSignedOut = true;
        mapping.sessionGeneration += 1;
      }
      endSessions(centralSubject);
    },

    /** A new central sign-in. Unlink still refuses. Sign-out alone does not. */
    resumeAfterFreshSignIn(input: { centralSubject: string; centralProof: string }) {
      if (!isSubject(input.centralSubject) || !options.verify(input.centralSubject, input.centralProof)) {
        return { ok: false as const, reason: "proof_missing" as const };
      }
      const mapping = findCentral(input.centralSubject);
      if (!mapping || mapping.revokedAt != null) return { ok: false as const, reason: "revoked" as const };
      mapping.centralSignedOut = false;
      return { ok: true as const };
    },

    unlink(input: { centralSubject: string; centralProof: string; confirmation: string }) {
      if (!isSubject(input.centralSubject) || !options.verify(input.centralSubject, input.centralProof)) {
        return { ok: false as const, reason: "proof_missing" as const };
      }
      if (input.confirmation !== `unlink:${input.centralSubject}`) {
        return { ok: false as const, reason: "confirmation_missing" as const };
      }
      const mapping = findCentral(input.centralSubject);
      if (mapping) {
        if (mapping.revokedAt == null) mapping.revokedAt = 1;
        mapping.centralSignedOut = true;
        mapping.sessionGeneration += 1;
      }
      endSessions(input.centralSubject);
      return { ok: true as const, sessionsEnded: true as const, grantsBlocked: true as const, registrationRequired: false as const };
    },
  };
}

export function presentVerifiedMoveActivity(
  grant: SpecialistAccessGrant,
  snapshot: MoveActivitySnapshot,
  now: number,
): CountMetric[] | null {
  if (grant.contract !== SPECIALIST_IDENTITY_CONTRACT || grant.purpose !== ACTIVITY_PURPOSE) return null;
  if (grant.revoked || grant.consumed || grant.hub !== "move") return null;
  if (!isSubject(grant.centralSubject)) return null;
  if (!(grant.expiresAt > now) || grant.expiresAt > now + ACTIVITY_TTL_MS) return null;
  if (snapshot.contract !== SPECIALIST_IDENTITY_CONTRACT || snapshot.device !== "not-included") return null;
  if (snapshot.grantId !== grant.grantId || snapshot.centralSubject !== grant.centralSubject || snapshot.hub !== "move") return null;
  const counts = snapshot.counts;
  if (!counts || typeof counts !== "object") return null;
  const fields = ["movers", "inventories", "plans", "reports", "comparisons", "notes", "sessions"] as const;
  if (Object.keys(counts).some((key) => !fields.includes(key as (typeof fields)[number]))) return null;
  const values = fields.map((field) => countValue(counts[field]));
  if (values.some((value) => value === undefined)) return null;
  const labels = [
    ["specialist-movers", "Saved movers in the linked Move account"],
    ["specialist-inventories", "Saved inventories and calculations in the linked Move account"],
    ["specialist-plans", "Move plans in the linked Move account"],
    ["specialist-reports", "Plans at the report step in the linked Move account"],
    ["specialist-comparisons", "Saved comparisons in the linked Move account"],
    ["specialist-notes", "Private notes on linked Move movers"],
    ["specialist-sessions", "Move research sessions for this linked account"],
  ] as const;
  return labels.map(([id, label], index) => metric(id, label, values[index] ?? null));
}

function metric(id: string, label: string, value: number | null): CountMetric {
  if (value == null) return { id, label, status: "unavailable", reason: HIDDEN };
  return { id, label, status: "counted", value };
}

function countValue(value: unknown): number | null | undefined {
  if (value === null) return null;
  if (typeof value === "number" && Number.isInteger(value) && value >= 0) return value;
  return undefined;
}

function isSubject(value: string): boolean {
  return typeof value === "string"
    && value.length > 0
    && value.length <= 200
    && !value.includes("@")
    && !/[\u0000-\u001f\s]/.test(value);
}
