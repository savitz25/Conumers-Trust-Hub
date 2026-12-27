import assert from "node:assert/strict";
import { createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import { ASK_PREVIEW, ISOLATED_PROJECT, MOVE_PREVIEW } from "./profile-save/isolated-config.ts";
import { issueAuthenticatedSpecialistAssertion } from "./specialist-identity-endpoint.ts";
import {
  PRODUCTION_ASK_ISSUER,
  PRODUCTION_MOVE_AUDIENCE,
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
