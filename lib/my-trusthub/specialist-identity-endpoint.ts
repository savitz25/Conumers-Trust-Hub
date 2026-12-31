/**
 * Local Ask issuer for specialist continuation and revocation.
 * The synthetic functions answer only when MTH_SPECIALIST_IDENTITY_SYNTHETIC=local-test
 * and VERCEL_ENV is not production, and only when the caller passes the test-only key.
 * Production issuance uses verifiedParent and does not sign with that key.
 */
import { verifiedParent } from "./profile-save/verified-parent.ts";
import { mintProductionSpecialistAssertion, productionLinkingStatus, resolveContinuationHub } from "./specialist-identity-production.ts";
import { createSyntheticIdentityStore, fixtureSessionVerifier } from "./specialist-identity-bridge.ts";
import {
  CONTINUE_ASSERTION_PURPOSE,
  REVOKE_ASSERTION_PURPOSE,
  SPECIALIST_IDENTITY_CONTRACT,
  SPECIALIST_IDENTITY_KEY_ID,
  SYNTHETIC_MOVE_AUDIENCE,
  browserBindingHash,
  signSyntheticAssertion,
  syntheticIdentityRuntimeAllowed,
  type SpecialistAssertionClaims,
} from "./specialist-identity-assertion.ts";

type ParentEnv = Parameters<typeof verifiedParent>[1];
type ParentAuth = Parameters<typeof verifiedParent>[2];
type ParentAuthority = Parameters<typeof verifiedParent>[3];

type EndpointResult = { status: number; body: Record<string, unknown> };

let sequence = 0;
let store = createStore();

function createStore() {
  sequence = 0;
  return createSyntheticIdentityStore({
    verify: fixtureSessionVerifier(),
    ids: () => `synthetic-${++sequence}`,
  });
}

export function resetSyntheticAskIdentity() {
  store = createStore();
}

/**
 * Production specialist issuance. A central session must pass verifiedParent.
 * A missing linking flag or Ed25519 signing key fails closed. The synthetic
 * test key is never used on this path.
 */
export async function issueAuthenticatedSpecialistAssertion(
  request: Request,
  env: ParentEnv,
  auth: ParentAuth,
  authority: ParentAuthority,
  clock?: { now: () => number },
): Promise<EndpointResult> {
  const parent = await verifiedParent(request, env, auth, authority);
  if (!parent) return { status: 401, body: { ok: false, reason: "parent_session_required" } };
  if (syntheticIdentityRuntimeAllowed(env)) {
    return { status: 404, body: { ok: false, reason: "synthetic_disabled" } };
  }
  const gate = productionLinkingStatus(env);
  if (!gate.ok) return { status: gate.status, body: { ok: false, reason: gate.reason } };
  const now = clock?.now() ?? Date.now();
  const verified = await auth.getClaims();
  const exp = verified.data?.claims?.exp;
  if (verified.error || typeof exp !== "number" || !Number.isInteger(exp)) {
    return { status: 401, body: { ok: false, reason: "parent_session_required" } };
  }
  const centralExp = exp * 1000;
  if (!(centralExp > now)) {
    return { status: 401, body: { ok: false, reason: "parent_session_required" } };
  }
  const payload = await request.json().catch(() => null);
  const body = payload && typeof payload === "object" ? payload as Record<string, unknown> : {};
  const hub = resolveContinuationHub(body, env);
  if (!hub.ok) return { status: hub.status, body: { ok: false, reason: hub.reason } };
  const nonceCookie = typeof body.nonceCookie === "string" ? body.nonceCookie : "";
  const email = parent.label.includes("@") ? parent.label : "";
  return mintProductionSpecialistAssertion({
    subject: parent.subject,
    email,
    emailVerified: email.includes("@"),
    nonceCookie,
    now,
    centralExp,
    ...(hub.hub === "insurance" ? { hub: "insurance" as const } : {}),
  }, gate.privatePkcs8);
}

export function postSpecialistContinuation(
  input: unknown,
  env: Record<string, string | undefined>,
  privatePkcs8?: string,
): EndpointResult {
  if (!syntheticIdentityRuntimeAllowed(env)) return disabled();
  if (!privatePkcs8) return { status: 404, body: { ok: false, reason: "synthetic_key_refused" } };
  const body = asRecord(input);
  const centralSubject = stringField(body, "centralSubject");
  const centralProof = stringField(body, "centralProof");
  const nonceCookie = stringField(body, "nonceCookie");
  const now = numberField(body, "now") ?? 0;
  const centralExp = numberField(body, "centralSessionExpiresAt") ?? now + 60 * 60 * 1000;
  if (!centralSubject || !centralProof || !nonceCookie) return { status: 400, body: { ok: false, reason: "claims_rejected" } };
  store.openProvisional({ centralSubject, centralProof });
  if (body?.freshCentralSignIn === true) {
    const resumed = store.resumeAfterFreshSignIn({ centralSubject, centralProof });
    if (!resumed.ok) return { status: 403, body: { ok: false, reason: resumed.reason } };
  }
  const issued = store.issueGrant({
    centralSubject,
    centralProof,
    browserBinding: browserBindingHash(nonceCookie),
    purpose: "move.workspace:continue",
    now,
  });
  if (!issued.ok) return { status: 403, body: { ok: false, reason: issued.reason } };
  const claims: SpecialistAssertionClaims = {
    aud: SYNTHETIC_MOVE_AUDIENCE,
    centralExp,
    contract: SPECIALIST_IDENTITY_CONTRACT,
    email: typeof body?.email === "string" ? body.email : "",
    emailVerified: body?.emailVerified === true,
    exp: now + 60_000,
    iat: now,
    jti: issued.grant.grantId,
    keyId: SPECIALIST_IDENTITY_KEY_ID,
    nonceHash: browserBindingHash(nonceCookie),
    purpose: CONTINUE_ASSERTION_PURPOSE,
    sub: centralSubject,
    unlink: false,
  };
  const signed = signSyntheticAssertion(claims, privatePkcs8);
  if (!signed.ok) return { status: 403, body: { ok: false, reason: signed.reason } };
  return { status: 200, body: { ok: true, assertion: signed.body, signature: signed.signature, registrationRequired: false } };
}

export function postSpecialistRevoke(
  input: unknown,
  env: Record<string, string | undefined>,
  privatePkcs8?: string,
): EndpointResult {
  if (!syntheticIdentityRuntimeAllowed(env)) return disabled();
  if (!privatePkcs8) return { status: 404, body: { ok: false, reason: "synthetic_key_refused" } };
  const body = asRecord(input);
  const centralSubject = stringField(body, "centralSubject");
  const centralProof = stringField(body, "centralProof");
  const nonceCookie = stringField(body, "nonceCookie");
  const now = numberField(body, "now") ?? 0;
  const unlink = body?.unlink === true;
  if (!centralSubject || !centralProof || !nonceCookie) return { status: 400, body: { ok: false, reason: "claims_rejected" } };
  if (unlink) {
    const ended = store.unlink({ centralSubject, centralProof, confirmation: `unlink:${centralSubject}` });
    if (!ended.ok) return { status: 403, body: { ok: false, reason: ended.reason } };
  } else {
    store.signOut(centralSubject);
  }
  const claims: SpecialistAssertionClaims = {
    aud: SYNTHETIC_MOVE_AUDIENCE,
    centralExp: now + 60_000,
    contract: SPECIALIST_IDENTITY_CONTRACT,
    email: "",
    emailVerified: false,
    exp: now + 60_000,
    iat: now,
    jti: `revoke-${++sequence}`,
    keyId: SPECIALIST_IDENTITY_KEY_ID,
    nonceHash: browserBindingHash(nonceCookie),
    purpose: REVOKE_ASSERTION_PURPOSE,
    sub: centralSubject,
    unlink,
  };
  const signed = signSyntheticAssertion(claims, privatePkcs8);
  if (!signed.ok) return { status: 403, body: { ok: false, reason: signed.reason } };
  return { status: 200, body: { ok: true, assertion: signed.body, signature: signed.signature, sessionsEnded: true, grantsBlocked: unlink } };
}

function disabled(): EndpointResult {
  return { status: 404, body: { ok: false, reason: "synthetic_disabled" } };
}

function asRecord(input: unknown): Record<string, unknown> | null {
  return input && typeof input === "object" ? input as Record<string, unknown> : null;
}

function stringField(body: Record<string, unknown> | null, key: string): string | null {
  const value = body?.[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

function numberField(body: Record<string, unknown> | null, key: string): number | null {
  const value = body?.[key];
  return typeof value === "number" && Number.isInteger(value) ? value : null;
}
