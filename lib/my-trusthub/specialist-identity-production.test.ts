import assert from "node:assert/strict";
import { createHash, createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import { ASK_PREVIEW, ISOLATED_PROJECT, MOVE_PREVIEW } from "./profile-save/isolated-config.ts";
import { issueAuthenticatedSpecialistAssertion } from "./specialist-identity-endpoint.ts";
import {
  PRODUCTION_ASK_ISSUER,
  PRODUCTION_CONTRACTOR_AUDIENCE,
  PRODUCTION_INSURANCE_AUDIENCE,
  PRODUCTION_INVESTOR_AUDIENCE,
  PRODUCTION_LENDER_AUDIENCE,
  PRODUCTION_MOVE_AUDIENCE,
  PRODUCTION_SENIOR_AUDIENCE,
  mintProductionSpecialistAssertion,
  openProductionContinuation,
  productionLinkingStatus,
} from "./specialist-identity-production.ts";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const NOW = 1_700_000_000_000;
const SESSION = "99999999-9999-4999-8999-999999999999";

const baseEnv = {
  VERCEL_ENV: "preview",
  NEXT_PUBLIC_SITE_URL: ASK_PREVIEW,
  MY_TRUSTHUB_TEST_ORIGIN: ASK_PREVIEW,
  NEXT_PUBLIC_MY_TRUSTHUB_SUPABASE_URL: `https://${ISOLATED_PROJECT}.supabase.co`,
  MY_TRUSTHUB_TEST_SUPABASE_URL: `https://${ISOLATED_PROJECT}.supabase.co`,
  MY_TRUSTHUB_NONPRODUCTION_APPROVED: "true",
  MY_TRUSTHUB_ENABLED: "true",
  MY_TRUSTHUB_SAVED_ENABLED: "true",
  MY_TRUSTHUB_SPECIALIST_HANDOFF_ENABLED: "true",
  MY_TRUSTHUB_V23_PROFILE_SAVE_ENABLED: "true",
  MY_TRUSTHUB_V23_PARENT_ORIGIN: ASK_PREVIEW,
  MY_TRUSTHUB_V23_MOVE_ORIGIN: MOVE_PREVIEW,
  MY_TRUSTHUB_V23_ISOLATED_PROJECT: ISOLATED_PROJECT,
  MY_TRUSTHUB_V23_SESSION_AFFINITY: "dedicated",
  MY_TRUSTHUB_ACCESS_MODE: "invitation",
  MY_TRUSTHUB_SIGNUP_ENABLED: "false",
  MY_TRUSTHUB_EMAIL_ENABLED: "false",
  MY_TRUSTHUB_WATCH_ENABLED: "false",
  MY_TRUSTHUB_ALERTS_ENABLED: "false",
  MY_TRUSTHUB_SOURCE_MONITORING_ENABLED: "false",
  MY_TRUSTHUB_INVITED_USER_IDS: `${A},${B}`,
};

function keys() {
  const generated = generateKeyPairSync("ed25519");
  return {
    privatePkcs8: generated.privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
    publicSpki: generated.publicKey.export({ format: "der", type: "spki" }).toString("base64"),
  };
}

function request() {
  return new Request(`${ASK_PREVIEW}/api/specialist-identity/continuation`, {
    method: "POST",
    body: JSON.stringify({
      nonceCookie: "cookie-value",
      now: NOW,
      centralSessionExpiresAt: NOW + 60 * 60 * 1000,
    }),
  });
}

function auth() {
  const user = { id: A, email_confirmed_at: "2026-09-01", email: "person@example.com" };
  return {
    getUser: async () => ({ data: { user }, error: null }),
    getClaims: async () => ({
      data: {
        claims: {
          sub: A,
          session_id: SESSION,
          exp: Math.floor(Date.now() / 1000) + 3600,
          iss: `https://${ISOLATED_PROJECT}.supabase.co/auth/v1`,
        },
      },
      error: null,
    }),
  };
}

const authority = {
  bind: async () => true,
  live: async () => true,
};

test("synthetic mode off with a real Ed25519 key mints for an authenticated parent", async () => {
  const pair = keys();
  const env = { ...baseEnv, MTH_SPECIALIST_IDENTITY_SIGNING_KEY: pair.privatePkcs8 };
  assert.equal(productionLinkingStatus(env).ok, true);
  const minted = await issueAuthenticatedSpecialistAssertion(request(), env, auth(), authority);
  assert.equal(minted.status, 200);
  const assertion = String(minted.body.assertion);
  const claims = JSON.parse(assertion) as { aud: string; iss: string; sub: string };
  assert.equal(claims.aud, PRODUCTION_MOVE_AUDIENCE);
  assert.equal(claims.iss, PRODUCTION_ASK_ISSUER);
  assert.equal(claims.sub, A);
  const key = createPublicKey({ key: Buffer.from(pair.publicSpki, "base64"), format: "der", type: "spki" });
  assert.equal(verify(null, Buffer.from(assertion), key, Buffer.from(String(minted.body.signature), "base64")), true);
  const synthetic = await issueAuthenticatedSpecialistAssertion(
    request(),
    { ...env, MTH_SPECIALIST_IDENTITY_SYNTHETIC: "local-test" },
    auth(),
    authority,
  );
  assert.equal(synthetic.status, 404);
  assert.equal(synthetic.body.reason, "synthetic_disabled");
  const closed = await openProductionContinuation(request(), env, async () => null);
  assert.equal(closed.status, 401);
  assert.equal(closed.body.reason, "parent_session_required");
});

test("synthetic mode off fails closed when the linking flag or signing key is missing", async () => {
  const pair = keys();
  let called = 0;
  const authenticate = async () => {
    called += 1;
    return { subject: A, email: "person@example.com", emailVerified: true, sessionExpiresAt: NOW + 60_000 };
  };
  const missingFlag = await openProductionContinuation(request(), {
    MY_TRUSTHUB_ENABLED: "true",
    MTH_SPECIALIST_IDENTITY_SIGNING_KEY: pair.privatePkcs8,
  }, authenticate);
  assert.equal(missingFlag.status, 404);
  assert.equal(missingFlag.body.reason, "linking_disabled");
  const missingKey = await openProductionContinuation(request(), {
    MY_TRUSTHUB_ENABLED: "true",
    MY_TRUSTHUB_SPECIALIST_HANDOFF_ENABLED: "true",
  }, authenticate);
  assert.equal(missingKey.status, 503);
  assert.equal(missingKey.body.reason, "linking_unconfigured");
  assert.equal(called, 0);
  const parent = await issueAuthenticatedSpecialistAssertion(request(), baseEnv, auth(), authority);
  assert.equal(parent.status, 503);
  assert.equal(parent.body.reason, "linking_unconfigured");
});

test("the continuation route keeps synthetic signing behind the local-test flag", () => {
  const source = readFileSync(new URL("../../app/api/specialist-identity/continuation/route.ts", import.meta.url), "utf8");
  const syntheticAt = source.indexOf("syntheticIdentityRuntimeAllowed");
  const syntheticKeyAt = source.indexOf("MTH_SPECIALIST_IDENTITY_SYNTHETIC_KEY");
  const productionAt = source.indexOf("openProductionContinuation");
  assert.ok(syntheticAt >= 0 && syntheticKeyAt > syntheticAt && productionAt > syntheticKeyAt);
  assert.equal(source.includes("specialist-identity-test-only-key"), false);
  assert.equal(source.includes("getClaims"), true);
  assert.equal(source.includes("sessionExpiresAt"), true);
  assert.equal(source.includes("centralSessionExpiresAt"), false);
  assert.equal(source.includes("body.now"), false);
  const production = readFileSync(new URL("./specialist-identity-production.ts", import.meta.url), "utf8");
  assert.equal(production.includes("centralSessionExpiresAt"), false);
  assert.equal(production.includes("body.now"), false);
  const endpoint = readFileSync(new URL("./specialist-identity-endpoint.ts", import.meta.url), "utf8");
  const issue = endpoint.slice(
    endpoint.indexOf("export async function issueAuthenticatedSpecialistAssertion"),
    endpoint.indexOf("export function postSpecialistContinuation"),
  );
  assert.equal(issue.includes("centralSessionExpiresAt"), false);
  assert.equal(issue.includes("body.now"), false);
  assert.equal(issue.includes("getClaims"), true);
});

test("a client-supplied future now and centralSessionExpiresAt cannot extend an assertion", async () => {
  const pair = keys();
  const env = { ...baseEnv, MTH_SPECIALIST_IDENTITY_SIGNING_KEY: pair.privatePkcs8 };
  const serverNow = 1_800_000_000_000;
  const sessionExpiresAt = serverNow + 10_000;
  const clientNow = serverNow + 10 * 365 * 24 * 60 * 60 * 1000;
  const clientSession = clientNow + 48 * 60 * 60 * 1000;
  const parent = {
    subject: A,
    email: "person@example.com",
    emailVerified: true,
    sessionExpiresAt,
  };
  const minted = await openProductionContinuation(new Request(`${ASK_PREVIEW}/api/specialist-identity/continuation`, {
    method: "POST",
    body: JSON.stringify({ nonceCookie: "cookie-value", now: clientNow, centralSessionExpiresAt: clientSession }),
  }), env, async () => parent, { now: () => serverNow });
  assert.equal(minted.status, 200);
  const claims = JSON.parse(String(minted.body.assertion)) as { iat: number; exp: number; centralExp: number };
  assert.equal(claims.iat, serverNow);
  assert.equal(claims.centralExp, sessionExpiresAt);
  assert.equal(claims.exp, sessionExpiresAt);
  assert.notEqual(claims.iat, clientNow);
  assert.notEqual(claims.centralExp, clientSession);
  const longSession = await openProductionContinuation(new Request(`${ASK_PREVIEW}/api/specialist-identity/continuation`, {
    method: "POST",
    body: JSON.stringify({ nonceCookie: "cookie-value", now: clientNow, centralSessionExpiresAt: clientSession }),
  }), env, async () => ({ ...parent, sessionExpiresAt: serverNow + 60 * 60 * 1000 }), { now: () => serverNow });
  const longClaims = JSON.parse(String(longSession.body.assertion)) as { iat: number; exp: number; centralExp: number };
  assert.equal(longClaims.iat, serverNow);
  assert.equal(longClaims.exp, serverNow + 60_000);
  assert.equal(longClaims.centralExp, serverNow + 60 * 60 * 1000);
  const expired = await openProductionContinuation(new Request(`${ASK_PREVIEW}/api/specialist-identity/continuation`, {
    method: "POST",
    body: JSON.stringify({ nonceCookie: "cookie-value", now: clientNow, centralSessionExpiresAt: clientSession }),
  }), env, async () => ({ ...parent, sessionExpiresAt: serverNow - 1 }), { now: () => serverNow });
  assert.equal(expired.status, 401);
  assert.equal(expired.body.reason, "parent_session_required");
  const missing = await openProductionContinuation(new Request(`${ASK_PREVIEW}/api/specialist-identity/continuation`, {
    method: "POST",
    body: JSON.stringify({ nonceCookie: "cookie-value", now: clientNow, centralSessionExpiresAt: clientSession }),
  }), env, async () => ({ subject: A, email: "person@example.com", emailVerified: true, sessionExpiresAt: Number.NaN }), { now: () => serverNow });
  assert.equal(missing.status, 401);
  const sessionExpSeconds = Math.floor(Date.now() / 1000) + 15;
  const before = Date.now();
  const issued = await issueAuthenticatedSpecialistAssertion(new Request(`${ASK_PREVIEW}/api/specialist-identity/continuation`, {
    method: "POST",
    body: JSON.stringify({ nonceCookie: "cookie-value", now: clientNow, centralSessionExpiresAt: clientSession }),
  }), env, {
    getUser: async () => ({ data: { user: { id: A, email_confirmed_at: "2026-09-01", email: "person@example.com" } }, error: null }),
    getClaims: async () => ({
      data: {
        claims: {
          sub: A,
          session_id: SESSION,
          exp: sessionExpSeconds,
          iss: `https://${ISOLATED_PROJECT}.supabase.co/auth/v1`,
        },
      },
      error: null,
    }),
  }, authority);
  const after = Date.now();
  assert.equal(issued.status, 200);
  const issuedClaims = JSON.parse(String(issued.body.assertion)) as { iat: number; exp: number; centralExp: number };
  assert.ok(issuedClaims.iat >= before && issuedClaims.iat <= after);
  assert.equal(issuedClaims.centralExp, sessionExpSeconds * 1000);
  assert.equal(issuedClaims.exp, issuedClaims.centralExp);
  assert.notEqual(issuedClaims.iat, clientNow);
  assert.notEqual(issuedClaims.centralExp, clientSession);
});

const CLAIM_KEYS = [
  "aud", "centralExp", "contract", "email", "emailVerified", "exp", "iat", "iss", "jti",
  "keyId", "nonceHash", "purpose", "sub", "unlink",
];

function continuationRequest(extra: Record<string, unknown> = {}) {
  return new Request(`${ASK_PREVIEW}/api/specialist-identity/continuation`, {
    method: "POST",
    body: JSON.stringify({ nonceCookie: "cookie-value", ...extra }),
  });
}

function parentAt(sessionExpiresAt: number) {
  return { subject: A, email: "person@example.com", emailVerified: true, sessionExpiresAt };
}

test("a missing hub and an explicit move hub stay the live Move assertion", async () => {
  const pair = keys();
  const env = { ...baseEnv, MTH_SPECIALIST_IDENTITY_SIGNING_KEY: pair.privatePkcs8 };
  const clock = { now: () => NOW };
  const sessionExpiresAt = NOW + 60 * 60 * 1000;
  const missing = await openProductionContinuation(continuationRequest(), env, async () => parentAt(sessionExpiresAt), clock);
  const explicit = await openProductionContinuation(
    continuationRequest({ hub: "move" }),
    { ...env, ASK_INSURANCE_HANDOFF_ENABLED: "false" },
    async () => parentAt(sessionExpiresAt),
    clock,
  );
  assert.equal(missing.status, 200);
  assert.equal(explicit.status, 200);
  const missingClaims = JSON.parse(String(missing.body.assertion)) as Record<string, unknown>;
  const explicitClaims = JSON.parse(String(explicit.body.assertion)) as Record<string, unknown>;
  assert.deepEqual(Object.keys(missingClaims), CLAIM_KEYS);
  assert.equal(missingClaims.aud, PRODUCTION_MOVE_AUDIENCE);
  assert.equal(missingClaims.purpose, "move.workspace:continue");
  assert.equal(missingClaims.iss, PRODUCTION_ASK_ISSUER);
  assert.equal(missingClaims.iat, NOW);
  assert.equal(missingClaims.centralExp, sessionExpiresAt);
  assert.equal(missingClaims.exp, NOW + 60_000);
  const { jti: missingJti, ...missingRest } = missingClaims;
  const { jti: explicitJti, ...explicitRest } = explicitClaims;
  assert.deepEqual(missingRest, explicitRest);
  assert.notEqual(missingJti, explicitJti);
  const fixed = {
    subject: A,
    email: "person@example.com",
    emailVerified: true,
    nonceCookie: "cookie-value",
    now: NOW,
    centralExp: NOW + 60_000,
    jti: "fixed-jti",
  };
  const omitted = mintProductionSpecialistAssertion(fixed, pair.privatePkcs8);
  const moveHub = mintProductionSpecialistAssertion({ ...fixed, hub: "move" }, pair.privatePkcs8);
  assert.equal(omitted.status, 200);
  assert.equal(omitted.body.assertion, moveHub.body.assertion);
  assert.equal(omitted.body.signature, moveHub.body.signature);
});

test("hub insurance signs the insurance audience with the same key and claim order", async () => {
  const pair = keys();
  const env = {
    ...baseEnv,
    MTH_SPECIALIST_IDENTITY_SIGNING_KEY: pair.privatePkcs8,
    ASK_INSURANCE_HANDOFF_ENABLED: "true",
  };
  const sessionExpiresAt = NOW + 10 * 60 * 1000;
  const minted = await openProductionContinuation(
    continuationRequest({ hub: "insurance" }),
    env,
    async () => parentAt(sessionExpiresAt),
    { now: () => NOW },
  );
  assert.equal(minted.status, 200);
  const assertion = String(minted.body.assertion);
  const claims = JSON.parse(assertion) as Record<string, unknown>;
  assert.deepEqual(Object.keys(claims), CLAIM_KEYS);
  assert.equal(claims.aud, PRODUCTION_INSURANCE_AUDIENCE);
  assert.equal(claims.purpose, "insurance.workspace:continue");
  assert.equal(claims.iss, PRODUCTION_ASK_ISSUER);
  assert.equal(claims.iat, NOW);
  assert.equal(claims.exp, NOW + 60_000);
  assert.equal(claims.centralExp, sessionExpiresAt);
  assert.equal(claims.sub, A);
  assert.equal(claims.unlink, false);
  const key = createPublicKey({ key: Buffer.from(pair.publicSpki, "base64"), format: "der", type: "spki" });
  assert.equal(verify(null, Buffer.from(assertion), key, Buffer.from(String(minted.body.signature), "base64")), true);
});

test("insurance handoff stays disabled unless its flag is exactly true, and Move still mints", async () => {
  const pair = keys();
  const env = { ...baseEnv, MTH_SPECIALIST_IDENTITY_SIGNING_KEY: pair.privatePkcs8 };
  const clock = { now: () => NOW };
  const parent = async () => parentAt(NOW + 60_000);
  for (const flag of [undefined, "false", "TRUE", " true"] as const) {
    const flagged = flag === undefined ? env : { ...env, ASK_INSURANCE_HANDOFF_ENABLED: flag };
    const denied = await openProductionContinuation(continuationRequest({ hub: "insurance" }), flagged, parent, clock);
    assert.equal(denied.status, 404);
    assert.equal(denied.body.reason, "linking_disabled");
    assert.equal(denied.body.assertion, undefined);
  }
  const move = await openProductionContinuation(continuationRequest(), env, parent, clock);
  assert.equal(move.status, 200);
  const claims = JSON.parse(String(move.body.assertion)) as { aud: string; purpose: string };
  assert.equal(claims.aud, PRODUCTION_MOVE_AUDIENCE);
  assert.equal(claims.purpose, "move.workspace:continue");
});

test("an unknown hub is rejected and does not mint", async () => {
  const pair = keys();
  const env = {
    ...baseEnv,
    MTH_SPECIALIST_IDENTITY_SIGNING_KEY: pair.privatePkcs8,
    ASK_INSURANCE_HANDOFF_ENABLED: "true",
  };
  const clock = { now: () => NOW };
  for (const hub of ["", "Move", "Insurance", "Lender", "Contractor", "Senior", "Investor", null]) {
    const rejected = await openProductionContinuation(
      continuationRequest({ hub }),
      env,
      async () => parentAt(NOW + 60_000),
      clock,
    );
    assert.equal(rejected.status, 400, `hub ${String(hub)}`);
    assert.equal(rejected.body.reason, "claims_rejected");
    assert.equal(rejected.body.assertion, undefined);
  }
});

test("ask revoke stays the synthetic Move path", () => {
  const revoke = readFileSync(new URL("../../app/api/specialist-identity/revoke/route.ts", import.meta.url), "utf8");
  const endpoint = readFileSync(new URL("./specialist-identity-endpoint.ts", import.meta.url), "utf8");
  const revokeFn = endpoint.slice(
    endpoint.indexOf("export function postSpecialistRevoke"),
    endpoint.indexOf("function disabled"),
  );
  assert.match(revoke, /VERCEL_ENV === "production"/);
  assert.match(revoke, /synthetic_disabled/);
  assert.equal(revoke.includes("ASK_INSURANCE_HANDOFF_ENABLED"), false);
  assert.equal(revoke.includes("ASK_LENDER_HANDOFF_ENABLED"), false);
  assert.equal(revoke.includes("ASK_CONTRACTOR_HANDOFF_ENABLED"), false);
  assert.equal(revoke.includes("ASK_SENIOR_HANDOFF_ENABLED"), false);
  assert.equal(revoke.includes("ASK_INVESTOR_HANDOFF_ENABLED"), false);
  assert.equal(revoke.includes("insurancetrusthub.com"), false);
  assert.equal(revoke.includes("lendertrusthub.com"), false);
  assert.equal(revoke.includes("contractortrusthub.com"), false);
  assert.equal(revoke.includes("seniortrusthub.com"), false);
  assert.equal(revoke.includes("investortrusthub.com"), false);
  assert.equal(revokeFn.includes("insurancetrusthub.com"), false);
  assert.equal(revokeFn.includes("REVOKE_ASSERTION_PURPOSE"), true);
  assert.equal(revokeFn.includes("SYNTHETIC_MOVE_AUDIENCE"), true);
});

test("hub lender signs the lender audience with the same key and claim order", async () => {
  const pair = keys();
  const env = {
    ...baseEnv,
    MTH_SPECIALIST_IDENTITY_SIGNING_KEY: pair.privatePkcs8,
    ASK_LENDER_HANDOFF_ENABLED: "true",
  };
  const sessionExpiresAt = NOW + 10 * 60 * 1000;
  const minted = await openProductionContinuation(
    continuationRequest({ hub: "lender" }),
    env,
    async () => parentAt(sessionExpiresAt),
    { now: () => NOW },
  );
  assert.equal(minted.status, 200);
  const assertion = String(minted.body.assertion);
  const claims = JSON.parse(assertion) as Record<string, unknown>;
  assert.deepEqual(Object.keys(claims), CLAIM_KEYS);
  assert.equal(claims.aud, PRODUCTION_LENDER_AUDIENCE);
  assert.equal(claims.purpose, "lender.workspace:continue");
  assert.equal(claims.iss, PRODUCTION_ASK_ISSUER);
  assert.equal(claims.iat, NOW);
  assert.equal(claims.exp, NOW + 60_000);
  assert.equal(claims.centralExp, sessionExpiresAt);
  assert.equal(claims.sub, A);
  assert.equal(claims.unlink, false);
  const key = createPublicKey({ key: Buffer.from(pair.publicSpki, "base64"), format: "der", type: "spki" });
  assert.equal(verify(null, Buffer.from(assertion), key, Buffer.from(String(minted.body.signature), "base64")), true);
});

test("lender handoff stays disabled unless its flag is exactly true, and Move still mints", async () => {
  const pair = keys();
  const env = { ...baseEnv, MTH_SPECIALIST_IDENTITY_SIGNING_KEY: pair.privatePkcs8 };
  const clock = { now: () => NOW };
  const parent = async () => parentAt(NOW + 60_000);
  for (const flag of [undefined, "false", "TRUE", " true"] as const) {
    const flagged = flag === undefined ? env : { ...env, ASK_LENDER_HANDOFF_ENABLED: flag };
    const denied = await openProductionContinuation(continuationRequest({ hub: "lender" }), flagged, parent, clock);
    assert.equal(denied.status, 404);
    assert.equal(denied.body.reason, "linking_disabled");
    assert.equal(denied.body.assertion, undefined);
  }
  const move = await openProductionContinuation(continuationRequest(), env, parent, clock);
  assert.equal(move.status, 200);
  const claims = JSON.parse(String(move.body.assertion)) as { aud: string; purpose: string };
  assert.equal(claims.aud, PRODUCTION_MOVE_AUDIENCE);
  assert.equal(claims.purpose, "move.workspace:continue");
});

test("insurance and lender flags do not change each other's mint", async () => {
  const pair = keys();
  const signing = { ...baseEnv, MTH_SPECIALIST_IDENTITY_SIGNING_KEY: pair.privatePkcs8 };
  const clock = { now: () => NOW };
  const parent = async () => parentAt(NOW + 60_000);
  const insuranceOnly = { ...signing, ASK_INSURANCE_HANDOFF_ENABLED: "true" };
  const insurance = await openProductionContinuation(continuationRequest({ hub: "insurance" }), insuranceOnly, parent, clock);
  const lenderDenied = await openProductionContinuation(continuationRequest({ hub: "lender" }), insuranceOnly, parent, clock);
  assert.equal(insurance.status, 200);
  assert.equal(JSON.parse(String(insurance.body.assertion)).aud, PRODUCTION_INSURANCE_AUDIENCE);
  assert.equal(JSON.parse(String(insurance.body.assertion)).purpose, "insurance.workspace:continue");
  assert.equal(lenderDenied.status, 404);
  assert.equal(lenderDenied.body.reason, "linking_disabled");
  const lenderOnly = { ...signing, ASK_LENDER_HANDOFF_ENABLED: "true" };
  const lender = await openProductionContinuation(continuationRequest({ hub: "lender" }), lenderOnly, parent, clock);
  const insuranceDenied = await openProductionContinuation(continuationRequest({ hub: "insurance" }), lenderOnly, parent, clock);
  const move = await openProductionContinuation(continuationRequest(), lenderOnly, parent, clock);
  assert.equal(lender.status, 200);
  assert.equal(JSON.parse(String(lender.body.assertion)).aud, PRODUCTION_LENDER_AUDIENCE);
  assert.equal(JSON.parse(String(lender.body.assertion)).purpose, "lender.workspace:continue");
  assert.equal(insuranceDenied.status, 404);
  assert.equal(insuranceDenied.body.reason, "linking_disabled");
  assert.equal(move.status, 200);
  assert.equal(JSON.parse(String(move.body.assertion)).aud, PRODUCTION_MOVE_AUDIENCE);
});

test("hub contractor signs the contractor audience with the same key and claim order", async () => {
  const pair = keys();
  const env = {
    ...baseEnv,
    MTH_SPECIALIST_IDENTITY_SIGNING_KEY: pair.privatePkcs8,
    ASK_CONTRACTOR_HANDOFF_ENABLED: "true",
  };
  const sessionExpiresAt = NOW + 10 * 60 * 1000;
  const minted = await openProductionContinuation(
    continuationRequest({ hub: "contractor" }),
    env,
    async () => parentAt(sessionExpiresAt),
    { now: () => NOW },
  );
  assert.equal(minted.status, 200);
  const assertion = String(minted.body.assertion);
  const claims = JSON.parse(assertion) as Record<string, unknown>;
  assert.deepEqual(Object.keys(claims), CLAIM_KEYS);
  assert.equal(claims.aud, PRODUCTION_CONTRACTOR_AUDIENCE);
  assert.equal(claims.purpose, "contractor.workspace:continue");
  assert.equal(claims.iss, PRODUCTION_ASK_ISSUER);
  assert.equal(claims.iat, NOW);
  assert.equal(claims.exp, NOW + 60_000);
  assert.equal(claims.centralExp, sessionExpiresAt);
  assert.equal(claims.sub, A);
  assert.equal(claims.unlink, false);
  const key = createPublicKey({ key: Buffer.from(pair.publicSpki, "base64"), format: "der", type: "spki" });
  assert.equal(verify(null, Buffer.from(assertion), key, Buffer.from(String(minted.body.signature), "base64")), true);
});

test("contractor handoff stays disabled unless its flag is exactly true, and Move still mints", async () => {
  const pair = keys();
  const env = { ...baseEnv, MTH_SPECIALIST_IDENTITY_SIGNING_KEY: pair.privatePkcs8 };
  const clock = { now: () => NOW };
  const parent = async () => parentAt(NOW + 60_000);
  for (const flag of [undefined, "false", "TRUE", " true"] as const) {
    const flagged = flag === undefined ? env : { ...env, ASK_CONTRACTOR_HANDOFF_ENABLED: flag };
    const denied = await openProductionContinuation(continuationRequest({ hub: "contractor" }), flagged, parent, clock);
    assert.equal(denied.status, 404);
    assert.equal(denied.body.reason, "linking_disabled");
    assert.equal(denied.body.assertion, undefined);
  }
  const move = await openProductionContinuation(continuationRequest(), env, parent, clock);
  assert.equal(move.status, 200);
  const claims = JSON.parse(String(move.body.assertion)) as { aud: string; purpose: string };
  assert.equal(claims.aud, PRODUCTION_MOVE_AUDIENCE);
  assert.equal(claims.purpose, "move.workspace:continue");
});

test("hub senior signs the senior audience with the same key and claim order", async () => {
  const pair = keys();
  const env = {
    ...baseEnv,
    MTH_SPECIALIST_IDENTITY_SIGNING_KEY: pair.privatePkcs8,
    ASK_SENIOR_HANDOFF_ENABLED: "true",
  };
  const sessionExpiresAt = NOW + 10 * 60 * 1000;
  const minted = await openProductionContinuation(
    continuationRequest({ hub: "senior" }),
    env,
    async () => parentAt(sessionExpiresAt),
    { now: () => NOW },
  );
  assert.equal(minted.status, 200);
  const assertion = String(minted.body.assertion);
  const claims = JSON.parse(assertion) as Record<string, unknown>;
  assert.deepEqual(Object.keys(claims), CLAIM_KEYS);
  assert.equal(claims.aud, PRODUCTION_SENIOR_AUDIENCE);
  assert.equal(claims.purpose, "senior.workspace:continue");
  assert.equal(claims.iss, PRODUCTION_ASK_ISSUER);
  assert.equal(claims.iat, NOW);
  assert.equal(claims.exp, NOW + 60_000);
  assert.equal(claims.centralExp, sessionExpiresAt);
  assert.equal(claims.sub, A);
  assert.equal(claims.unlink, false);
  const key = createPublicKey({ key: Buffer.from(pair.publicSpki, "base64"), format: "der", type: "spki" });
  assert.equal(verify(null, Buffer.from(assertion), key, Buffer.from(String(minted.body.signature), "base64")), true);
});

test("senior handoff stays disabled unless its flag is exactly true, and Move still mints", async () => {
  const pair = keys();
  const env = { ...baseEnv, MTH_SPECIALIST_IDENTITY_SIGNING_KEY: pair.privatePkcs8 };
  const clock = { now: () => NOW };
  const parent = async () => parentAt(NOW + 60_000);
  for (const flag of [undefined, "false", "TRUE", " true"] as const) {
    const flagged = flag === undefined ? env : { ...env, ASK_SENIOR_HANDOFF_ENABLED: flag };
    const denied = await openProductionContinuation(continuationRequest({ hub: "senior" }), flagged, parent, clock);
    assert.equal(denied.status, 404);
    assert.equal(denied.body.reason, "linking_disabled");
    assert.equal(denied.body.assertion, undefined);
  }
  const move = await openProductionContinuation(continuationRequest(), env, parent, clock);
  assert.equal(move.status, 200);
  const claims = JSON.parse(String(move.body.assertion)) as { aud: string; purpose: string };
  assert.equal(claims.aud, PRODUCTION_MOVE_AUDIENCE);
  assert.equal(claims.purpose, "move.workspace:continue");
});

test("hub investor signs the investor audience with the same key and claim order", async () => {
  const pair = keys();
  const env = {
    ...baseEnv,
    MTH_SPECIALIST_IDENTITY_SIGNING_KEY: pair.privatePkcs8,
    ASK_INVESTOR_HANDOFF_ENABLED: "true",
  };
  const sessionExpiresAt = NOW + 10 * 60 * 1000;
  const minted = await openProductionContinuation(
    continuationRequest({ hub: "investor" }),
    env,
    async () => parentAt(sessionExpiresAt),
    { now: () => NOW },
  );
  assert.equal(minted.status, 200);
  const assertion = String(minted.body.assertion);
  const claims = JSON.parse(assertion) as Record<string, unknown>;
  assert.deepEqual(Object.keys(claims), CLAIM_KEYS);
  assert.equal(claims.aud, PRODUCTION_INVESTOR_AUDIENCE);
  assert.equal(claims.purpose, "investor.workspace:continue");
  assert.equal(claims.iss, PRODUCTION_ASK_ISSUER);
  assert.equal(claims.iat, NOW);
  assert.equal(claims.exp, NOW + 60_000);
  assert.equal(claims.centralExp, sessionExpiresAt);
  assert.equal(claims.sub, A);
  assert.equal(claims.unlink, false);
  const key = createPublicKey({ key: Buffer.from(pair.publicSpki, "base64"), format: "der", type: "spki" });
  assert.equal(verify(null, Buffer.from(assertion), key, Buffer.from(String(minted.body.signature), "base64")), true);
});

test("investor handoff stays disabled unless its flag is exactly true, and Move still mints", async () => {
  const pair = keys();
  const env = { ...baseEnv, MTH_SPECIALIST_IDENTITY_SIGNING_KEY: pair.privatePkcs8 };
  const clock = { now: () => NOW };
  const parent = async () => parentAt(NOW + 60_000);
  for (const flag of [undefined, "false", "TRUE", " true"] as const) {
    const flagged = flag === undefined ? env : { ...env, ASK_INVESTOR_HANDOFF_ENABLED: flag };
    const denied = await openProductionContinuation(continuationRequest({ hub: "investor" }), flagged, parent, clock);
    assert.equal(denied.status, 404);
    assert.equal(denied.body.reason, "linking_disabled");
    assert.equal(denied.body.assertion, undefined);
  }
  const move = await openProductionContinuation(continuationRequest(), env, parent, clock);
  assert.equal(move.status, 200);
  const claims = JSON.parse(String(move.body.assertion)) as { aud: string; purpose: string };
  assert.equal(claims.aud, PRODUCTION_MOVE_AUDIENCE);
  assert.equal(claims.purpose, "move.workspace:continue");
});

test("contractor, senior, and investor flags do not change Move, Insurance, or Lender minting", async () => {
  const pair = keys();
  const signing = { ...baseEnv, MTH_SPECIALIST_IDENTITY_SIGNING_KEY: pair.privatePkcs8 };
  const clock = { now: () => NOW };
  const parent = async () => parentAt(NOW + 60_000);
  const remainingOnly = {
    ...signing,
    ASK_CONTRACTOR_HANDOFF_ENABLED: "true",
    ASK_SENIOR_HANDOFF_ENABLED: "true",
    ASK_INVESTOR_HANDOFF_ENABLED: "true",
  };
  const contractor = await openProductionContinuation(continuationRequest({ hub: "contractor" }), remainingOnly, parent, clock);
  const senior = await openProductionContinuation(continuationRequest({ hub: "senior" }), remainingOnly, parent, clock);
  const investor = await openProductionContinuation(continuationRequest({ hub: "investor" }), remainingOnly, parent, clock);
  const insuranceDenied = await openProductionContinuation(continuationRequest({ hub: "insurance" }), remainingOnly, parent, clock);
  const lenderDenied = await openProductionContinuation(continuationRequest({ hub: "lender" }), remainingOnly, parent, clock);
  const move = await openProductionContinuation(continuationRequest(), remainingOnly, parent, clock);
  assert.equal(contractor.status, 200);
  assert.equal(JSON.parse(String(contractor.body.assertion)).aud, PRODUCTION_CONTRACTOR_AUDIENCE);
  assert.equal(JSON.parse(String(contractor.body.assertion)).purpose, "contractor.workspace:continue");
  assert.equal(senior.status, 200);
  assert.equal(JSON.parse(String(senior.body.assertion)).aud, PRODUCTION_SENIOR_AUDIENCE);
  assert.equal(JSON.parse(String(senior.body.assertion)).purpose, "senior.workspace:continue");
  assert.equal(investor.status, 200);
  assert.equal(JSON.parse(String(investor.body.assertion)).aud, PRODUCTION_INVESTOR_AUDIENCE);
  assert.equal(JSON.parse(String(investor.body.assertion)).purpose, "investor.workspace:continue");
  assert.equal(insuranceDenied.status, 404);
  assert.equal(insuranceDenied.body.reason, "linking_disabled");
  assert.equal(lenderDenied.status, 404);
  assert.equal(lenderDenied.body.reason, "linking_disabled");
  assert.equal(move.status, 200);
  assert.equal(JSON.parse(String(move.body.assertion)).aud, PRODUCTION_MOVE_AUDIENCE);

  const existingOnly = {
    ...signing,
    ASK_INSURANCE_HANDOFF_ENABLED: "true",
    ASK_LENDER_HANDOFF_ENABLED: "true",
  };
  const insurance = await openProductionContinuation(continuationRequest({ hub: "insurance" }), existingOnly, parent, clock);
  const lender = await openProductionContinuation(continuationRequest({ hub: "lender" }), existingOnly, parent, clock);
  const contractorDenied = await openProductionContinuation(continuationRequest({ hub: "contractor" }), existingOnly, parent, clock);
  const seniorDenied = await openProductionContinuation(continuationRequest({ hub: "senior" }), existingOnly, parent, clock);
  const investorDenied = await openProductionContinuation(continuationRequest({ hub: "investor" }), existingOnly, parent, clock);
  assert.equal(insurance.status, 200);
  assert.equal(JSON.parse(String(insurance.body.assertion)).aud, PRODUCTION_INSURANCE_AUDIENCE);
  assert.equal(JSON.parse(String(insurance.body.assertion)).purpose, "insurance.workspace:continue");
  assert.equal(lender.status, 200);
  assert.equal(JSON.parse(String(lender.body.assertion)).aud, PRODUCTION_LENDER_AUDIENCE);
  assert.equal(JSON.parse(String(lender.body.assertion)).purpose, "lender.workspace:continue");
  assert.equal(contractorDenied.status, 404);
  assert.equal(contractorDenied.body.reason, "linking_disabled");
  assert.equal(seniorDenied.status, 404);
  assert.equal(seniorDenied.body.reason, "linking_disabled");
  assert.equal(investorDenied.status, 404);
  assert.equal(investorDenied.body.reason, "linking_disabled");
});

test("UI mint reuses production continuation claims for hub lender and a bound nonce", async () => {
  const pair = keys();
  const env = {
    ...baseEnv,
    MTH_SPECIALIST_IDENTITY_SIGNING_KEY: pair.privatePkcs8,
    ASK_LENDER_HANDOFF_ENABLED: "true",
  };
  const nonceCookie = "ui-handoff-nonce-value";
  const sessionExpiresAt = NOW + 10 * 60 * 1000;
  const minted = await openProductionContinuation(
    continuationRequest({ hub: "lender", nonceCookie }),
    env,
    async () => parentAt(sessionExpiresAt),
    { now: () => NOW },
  );
  assert.equal(minted.status, 200);
  const claims = JSON.parse(String(minted.body.assertion)) as Record<string, unknown>;
  assert.equal(claims.aud, PRODUCTION_LENDER_AUDIENCE);
  assert.equal(claims.purpose, "lender.workspace:continue");
  assert.equal(claims.nonceHash, createHash("sha256").update(nonceCookie).digest("hex"));
  const expired = await openProductionContinuation(
    continuationRequest({ hub: "lender", nonceCookie }),
    env,
    async () => parentAt(NOW - 1),
    { now: () => NOW },
  );
  assert.equal(expired.status, 401);
  assert.equal(expired.body.reason, "parent_session_required");
  const continuation = readFileSync(new URL("../../app/api/specialist-identity/continuation/route.ts", import.meta.url), "utf8");
  assert.equal(continuation.includes("openProductionContinuation"), true);
  assert.equal(continuation.includes("/my/specialist-continue"), false);
});
