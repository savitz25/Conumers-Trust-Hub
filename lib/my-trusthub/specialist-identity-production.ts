/**
 * Production Ed25519 mint for an authenticated Ask consumer.
 * This module does not read MTH_SPECIALIST_IDENTITY_SYNTHETIC_KEY and does not
 * sign the synthetic audience. When the synthetic flag is unset, a missing
 * linking flag or signing key fails closed.
 *
 * Env names, never values:
 * MY_TRUSTHUB_ENABLED
 * MY_TRUSTHUB_SPECIALIST_HANDOFF_ENABLED
 * ASK_INSURANCE_HANDOFF_ENABLED
 * ASK_LENDER_HANDOFF_ENABLED
 * ASK_CONTRACTOR_HANDOFF_ENABLED
 * ASK_SENIOR_HANDOFF_ENABLED
 * ASK_INVESTOR_HANDOFF_ENABLED
 * MTH_SPECIALIST_IDENTITY_SIGNING_KEY
 *
 * A missing hub stays Move. Insurance needs ASK_INSURANCE_HANDOFF_ENABLED
 * exactly "true". Lender needs ASK_LENDER_HANDOFF_ENABLED exactly "true".
 * Contractor needs ASK_CONTRACTOR_HANDOFF_ENABLED exactly "true".
 * Senior needs ASK_SENIOR_HANDOFF_ENABLED exactly "true".
 * Investor needs ASK_INVESTOR_HANDOFF_ENABLED exactly "true".
 * All six audiences use the same signing key. Revoke is unchanged.
 */
import { createHash, createPrivateKey, randomUUID, sign } from "node:crypto";

export const PRODUCTION_ASK_ISSUER = "https://www.asktrusthub.com";
export const PRODUCTION_MOVE_AUDIENCE = "https://www.movetrusthub.com";
export const PRODUCTION_INSURANCE_AUDIENCE = "https://www.insurancetrusthub.com";
export const PRODUCTION_LENDER_AUDIENCE = "https://www.lendertrusthub.com";
export const PRODUCTION_CONTRACTOR_AUDIENCE = "https://www.contractortrusthub.com";
export const PRODUCTION_SENIOR_AUDIENCE = "https://www.seniortrusthub.com";
export const PRODUCTION_INVESTOR_AUDIENCE = "https://www.investortrusthub.com";
const CONTRACT = "mth-specialist-identity/1";
const KEY_ID = "mth-specialist-identity/1";
const MAX_ASSERTION_TTL_MS = 60_000;
const MOVE_CONTINUE_PURPOSE = "move.workspace:continue";
const INSURANCE_CONTINUE_PURPOSE = "insurance.workspace:continue";
const LENDER_CONTINUE_PURPOSE = "lender.workspace:continue";
const CONTRACTOR_CONTINUE_PURPOSE = "contractor.workspace:continue";
const SENIOR_CONTINUE_PURPOSE = "senior.workspace:continue";
const INVESTOR_CONTINUE_PURPOSE = "investor.workspace:continue";

export type ContinuationHub = "move" | "insurance" | "lender" | "contractor" | "senior" | "investor";

const CONTINUE_AUDIENCE: Record<ContinuationHub, string> = {
  move: PRODUCTION_MOVE_AUDIENCE,
  insurance: PRODUCTION_INSURANCE_AUDIENCE,
  lender: PRODUCTION_LENDER_AUDIENCE,
  contractor: PRODUCTION_CONTRACTOR_AUDIENCE,
  senior: PRODUCTION_SENIOR_AUDIENCE,
  investor: PRODUCTION_INVESTOR_AUDIENCE,
};
const CONTINUE_PURPOSE: Record<ContinuationHub, string> = {
  move: MOVE_CONTINUE_PURPOSE,
  insurance: INSURANCE_CONTINUE_PURPOSE,
  lender: LENDER_CONTINUE_PURPOSE,
  contractor: CONTRACTOR_CONTINUE_PURPOSE,
  senior: SENIOR_CONTINUE_PURPOSE,
  investor: INVESTOR_CONTINUE_PURPOSE,
};

type EndpointResult = { status: number; body: Record<string, unknown> };

export type ProductionParent = {
  subject: string;
  email: string;
  emailVerified: boolean;
  /** Verified Ask session expiry in milliseconds. Not a request-body field. */
  sessionExpiresAt: number;
};

/** Test-only clock. The HTTP route does not pass this and does not read it from JSON. */
export type SpecialistMintClock = { now: () => number };

export function productionLinkingStatus(
  env: Record<string, string | undefined>,
): { ok: true; privatePkcs8: string } | { ok: false; status: 404 | 503; reason: "linking_disabled" | "linking_unconfigured" } {
  if (env.MY_TRUSTHUB_ENABLED !== "true" || env.MY_TRUSTHUB_SPECIALIST_HANDOFF_ENABLED !== "true") {
    return { ok: false, status: 404, reason: "linking_disabled" };
  }
  const privatePkcs8 = env.MTH_SPECIALIST_IDENTITY_SIGNING_KEY?.trim() ?? "";
  if (!ed25519Private(privatePkcs8)) return { ok: false, status: 503, reason: "linking_unconfigured" };
  return { ok: true, privatePkcs8 };
}

export function mintProductionSpecialistAssertion(
  input: {
    subject: string;
    email: string;
    emailVerified: boolean;
    nonceCookie: string;
    now: number;
    centralExp: number;
    jti?: string;
    /** Omitted and "move" sign the live Move audience. */
    hub?: ContinuationHub;
  },
  privatePkcs8: string,
): EndpointResult {
  if (!input.subject || input.subject.includes("@") || input.subject.length > 200) {
    return { status: 400, body: { ok: false, reason: "claims_rejected" } };
  }
  if (!input.nonceCookie) return { status: 400, body: { ok: false, reason: "claims_rejected" } };
  if (!input.emailVerified || !input.email.includes("@") || input.email.includes(" ")) {
    return { status: 403, body: { ok: false, reason: "email_unverified" } };
  }
  if (!Number.isInteger(input.now) || !Number.isInteger(input.centralExp)) {
    return { status: 400, body: { ok: false, reason: "claims_rejected" } };
  }
  if (!(input.centralExp > input.now)) {
    return { status: 400, body: { ok: false, reason: "claims_rejected" } };
  }
  const exp = Math.min(input.now + MAX_ASSERTION_TTL_MS, input.centralExp);
  if (!(exp > input.now)) {
    return { status: 400, body: { ok: false, reason: "claims_rejected" } };
  }
  const hub = input.hub ?? "move";
  const claims = {
    aud: CONTINUE_AUDIENCE[hub],
    centralExp: input.centralExp,
    contract: CONTRACT,
    email: input.email,
    emailVerified: true as const,
    exp,
    iat: input.now,
    iss: PRODUCTION_ASK_ISSUER,
    jti: input.jti ?? randomUUID(),
    keyId: KEY_ID,
    nonceHash: createHash("sha256").update(input.nonceCookie).digest("hex"),
    purpose: CONTINUE_PURPOSE[hub],
    sub: input.subject,
    unlink: false as const,
  };
  try {
    const body = JSON.stringify(claims);
    const key = createPrivateKey({ key: Buffer.from(privatePkcs8, "base64"), format: "der", type: "pkcs8" });
    if (key.asymmetricKeyType !== "ed25519") {
      return { status: 503, body: { ok: false, reason: "linking_unconfigured" } };
    }
    return {
      status: 200,
      body: { ok: true, assertion: body, signature: sign(null, Buffer.from(body), key).toString("base64") },
    };
  } catch {
    return { status: 503, body: { ok: false, reason: "linking_unconfigured" } };
  }
}

export async function openProductionContinuation(
  request: Request,
  env: Record<string, string | undefined>,
  authenticate: () => Promise<ProductionParent | null>,
  clock?: SpecialistMintClock,
): Promise<EndpointResult> {
  const gate = productionLinkingStatus(env);
  if (!gate.ok) return { status: gate.status, body: { ok: false, reason: gate.reason } };
  const parent = await authenticate();
  if (!parent?.subject) return { status: 401, body: { ok: false, reason: "parent_session_required" } };
  const now = clock?.now() ?? Date.now();
  const centralExp = parent.sessionExpiresAt;
  if (!Number.isInteger(centralExp) || !(centralExp > now)) {
    return { status: 401, body: { ok: false, reason: "parent_session_required" } };
  }
  const payload = await request.json().catch(() => null);
  const body = payload && typeof payload === "object" ? payload as Record<string, unknown> : {};
  const hub = resolveContinuationHub(body, env);
  if (!hub.ok) return { status: hub.status, body: { ok: false, reason: hub.reason } };
  const nonceCookie = typeof body.nonceCookie === "string" ? body.nonceCookie : "";
  return mintProductionSpecialistAssertion({
    subject: parent.subject,
    email: parent.email,
    emailVerified: parent.emailVerified,
    nonceCookie,
    now,
    centralExp,
    ...(hub.hub === "move" ? {} : { hub: hub.hub }),
  }, gate.privatePkcs8);
}

/**
 * Missing hub is Move. Only "move", "insurance", "lender", "contractor",
 * "senior", and "investor" are accepted. Insurance, Lender, Contractor,
 * Senior, and Investor each stay dark unless their own flag is exactly "true".
 */
export function resolveContinuationHub(
  body: Record<string, unknown>,
  env: Record<string, string | undefined>,
): { ok: true; hub: ContinuationHub } | { ok: false; status: 400 | 404; reason: "claims_rejected" | "linking_disabled" } {
  if (!Object.prototype.hasOwnProperty.call(body, "hub")) return { ok: true, hub: "move" };
  if (body.hub === "move") return { ok: true, hub: "move" };
  if (body.hub === "insurance") {
    if (env.ASK_INSURANCE_HANDOFF_ENABLED === "true") return { ok: true, hub: "insurance" };
    return { ok: false, status: 404, reason: "linking_disabled" };
  }
  if (body.hub === "lender") {
    if (env.ASK_LENDER_HANDOFF_ENABLED === "true") return { ok: true, hub: "lender" };
    return { ok: false, status: 404, reason: "linking_disabled" };
  }
  if (body.hub === "contractor") {
    if (env.ASK_CONTRACTOR_HANDOFF_ENABLED === "true") return { ok: true, hub: "contractor" };
    return { ok: false, status: 404, reason: "linking_disabled" };
  }
  if (body.hub === "senior") {
    if (env.ASK_SENIOR_HANDOFF_ENABLED === "true") return { ok: true, hub: "senior" };
    return { ok: false, status: 404, reason: "linking_disabled" };
  }
  if (body.hub === "investor") {
    if (env.ASK_INVESTOR_HANDOFF_ENABLED === "true") return { ok: true, hub: "investor" };
    return { ok: false, status: 404, reason: "linking_disabled" };
  }
  return { ok: false, status: 400, reason: "claims_rejected" };
}

function ed25519Private(privatePkcs8: string): boolean {
  try {
    if (!privatePkcs8) return false;
    const key = createPrivateKey({ key: Buffer.from(privatePkcs8, "base64"), format: "der", type: "pkcs8" });
    return key.asymmetricKeyType === "ed25519";
  } catch {
    return false;
  }
}
