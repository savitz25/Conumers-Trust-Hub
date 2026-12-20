/**
 * Synthetic Ed25519 assertion checks for local specialist identity tests.
 * The private fixture is not stored in this module. Callers that are allowed
 * to sign must pass the test-only key explicitly. This module refuses the
 * production Move audience. saved:write material is not used.
 */
import { createHash, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";

import { SPECIALIST_IDENTITY_CONTRACT } from "./specialist-identity-bridge.ts";

export { SPECIALIST_IDENTITY_CONTRACT };

export const SPECIALIST_IDENTITY_KEY_ID = "mth-specialist-identity/1" as const;
export const CONTINUE_ASSERTION_PURPOSE = "move.workspace:continue" as const;
export const REVOKE_ASSERTION_PURPOSE = "move.session:revoke" as const;
export const SYNTHETIC_MOVE_AUDIENCE = "https://synthetic.movetrusthub.test" as const;
export const PRODUCTION_MOVE_AUDIENCE = "https://www.movetrusthub.com" as const;
export const MAX_ASSERTION_TTL_MS = 60_000;
export const MAX_CENTRAL_SESSION_MS = 24 * 60 * 60 * 1000;

/** Synthetic test public key. Verification of local fixtures uses this value only when a caller passes it or relies on this local default. */
export const SYNTHETIC_TEST_PUBLIC_SPKI = "MCowBQYDK2VwAyEAgYvu85jq2iujgcFS74cJMfK3WQlmY4GTrD5YYJXNiQI=";

export type SpecialistAssertionClaims = {
  aud: string;
  centralExp: number;
  contract: typeof SPECIALIST_IDENTITY_CONTRACT;
  email: string;
  emailVerified: boolean;
  exp: number;
  iat: number;
  jti: string;
  keyId: typeof SPECIALIST_IDENTITY_KEY_ID;
  nonceHash: string;
  purpose: typeof CONTINUE_ASSERTION_PURPOSE | typeof REVOKE_ASSERTION_PURPOSE;
  sub: string;
  unlink: boolean;
};

export function syntheticIdentityRuntimeAllowed(env: Record<string, string | undefined>): boolean {
  if (env.VERCEL_ENV === "production") return false;
  return env.MTH_SPECIALIST_IDENTITY_SYNTHETIC === "local-test";
}

export function browserBindingHash(cookie: string): string {
  return createHash("sha256").update(cookie).digest("hex");
}

export function canonicalAssertionBody(claims: SpecialistAssertionClaims): string {
  const ordered = {
    aud: claims.aud,
    centralExp: claims.centralExp,
    contract: claims.contract,
    email: claims.email,
    emailVerified: claims.emailVerified,
    exp: claims.exp,
    iat: claims.iat,
    jti: claims.jti,
    keyId: claims.keyId,
    nonceHash: claims.nonceHash,
    purpose: claims.purpose,
    sub: claims.sub,
    unlink: claims.unlink,
  };
  return JSON.stringify(ordered);
}

export function signSyntheticAssertion(
  claims: SpecialistAssertionClaims,
  privatePkcs8?: string,
): { ok: true; body: string; signature: string } | { ok: false; reason: "production_audience_refused" | "claims_rejected" | "synthetic_key_refused" } {
  if (claims.aud === PRODUCTION_MOVE_AUDIENCE) return { ok: false, reason: "production_audience_refused" };
  if (!assertionClaimsValid(claims)) return { ok: false, reason: "claims_rejected" };
  if (!privatePkcs8) return { ok: false, reason: "synthetic_key_refused" };
  const body = canonicalAssertionBody(claims);
  const key = createPrivateKey({ key: Buffer.from(privatePkcs8, "base64"), format: "der", type: "pkcs8" });
  return { ok: true, body, signature: sign(null, Buffer.from(body), key).toString("base64") };
}

export function verifySyntheticAssertion(body: string, signature: string, publicSpki?: string): boolean {
  if (!publicSpki) return false;
  try {
    const raw = canonicalSignatureBytes(signature);
    if (!raw) return false;
    const key = createPublicKey({ key: Buffer.from(publicSpki, "base64"), format: "der", type: "spki" });
    return verify(null, Buffer.from(body), key, raw);
  } catch {
    return false;
  }
}

function canonicalSignatureBytes(signature: string): Buffer | null {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(signature)) return null;
  const raw = Buffer.from(signature, "base64");
  if (raw.length !== 64 || raw.toString("base64") !== signature) return null;
  return raw;
}

export function parseAssertionBody(body: string): SpecialistAssertionClaims | null {
  try {
    const parsed = JSON.parse(body) as SpecialistAssertionClaims;
    if (canonicalAssertionBody(parsed) !== body) return null;
    if (!assertionClaimsValid(parsed)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function assertionClaimsValid(claims: SpecialistAssertionClaims): boolean {
  if (claims.contract !== SPECIALIST_IDENTITY_CONTRACT || claims.keyId !== SPECIALIST_IDENTITY_KEY_ID) return false;
  if (claims.purpose !== CONTINUE_ASSERTION_PURPOSE && claims.purpose !== REVOKE_ASSERTION_PURPOSE) return false;
  if (claims.aud !== SYNTHETIC_MOVE_AUDIENCE) return false;
  if (!claims.sub || claims.sub.includes("@") || claims.sub.length > 200) return false;
  if (!claims.jti || !claims.nonceHash || claims.nonceHash.length !== 64) return false;
  if (!Number.isInteger(claims.iat) || !Number.isInteger(claims.exp) || !Number.isInteger(claims.centralExp)) return false;
  if (!(claims.exp > claims.iat) || claims.exp - claims.iat > MAX_ASSERTION_TTL_MS) return false;
  if (!(claims.centralExp > claims.iat) || claims.centralExp - claims.iat > MAX_CENTRAL_SESSION_MS) return false;
  if (typeof claims.emailVerified !== "boolean" || typeof claims.email !== "string" || claims.email.length > 200) return false;
  if (claims.emailVerified && (!claims.email.includes("@") || claims.email.includes(" "))) return false;
  if (typeof claims.unlink !== "boolean") return false;
  if (claims.purpose === CONTINUE_ASSERTION_PURPOSE && claims.unlink) return false;
  return true;
}
