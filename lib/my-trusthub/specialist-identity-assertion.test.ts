import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

import {
  PRODUCTION_MOVE_AUDIENCE,
  SYNTHETIC_MOVE_AUDIENCE,
  browserBindingHash,
  signSyntheticAssertion,
  syntheticIdentityRuntimeAllowed,
  verifySyntheticAssertion,
  type SpecialistAssertionClaims,
} from "./specialist-identity-assertion.ts";
import { issueAuthenticatedSpecialistAssertion, postSpecialistContinuation, postSpecialistRevoke, resetSyntheticAskIdentity } from "./specialist-identity-endpoint.ts";
import { SYNTHETIC_TEST_PRIVATE_PKCS8, SYNTHETIC_TEST_PUBLIC_SPKI } from "./specialist-identity-test-only-key.ts";

const ENV = { MTH_SPECIALIST_IDENTITY_SYNTHETIC: "local-test" };
const TEST_KEY = SYNTHETIC_TEST_PRIVATE_PKCS8;
const NOW = 1_700_000_000_000;

function claims(overrides: Partial<SpecialistAssertionClaims> = {}): SpecialistAssertionClaims {
  return {
    aud: SYNTHETIC_MOVE_AUDIENCE,
    centralExp: NOW + 60 * 60 * 1000,
    contract: "mth-specialist-identity/1",
    email: "",
    emailVerified: false,
    exp: NOW + 60_000,
    iat: NOW,
    jti: "jti-1",
    keyId: "mth-specialist-identity/1",
    nonceHash: browserBindingHash("cookie-value"),
    purpose: "move.workspace:continue",
    sub: "central-a",
    unlink: false,
    ...overrides,
  };
}

test("the synthetic key signs a short-lived audience-bound assertion and refuses production", () => {
  assert.equal(syntheticIdentityRuntimeAllowed({}), false);
  assert.equal(syntheticIdentityRuntimeAllowed({ VERCEL_ENV: "production", MTH_SPECIALIST_IDENTITY_SYNTHETIC: "local-test" }), false);
  assert.equal(syntheticIdentityRuntimeAllowed(ENV), true);
  const signed = signSyntheticAssertion(claims(), TEST_KEY);
  assert.equal(signed.ok, true);
  if (!signed.ok) return;
  assert.equal(verifySyntheticAssertion(signed.body, signed.signature), false);
  assert.equal(verifySyntheticAssertion(signed.body, signed.signature, SYNTHETIC_TEST_PUBLIC_SPKI), true);
  assert.equal(verifySyntheticAssertion(signed.body, signed.signature + "x", SYNTHETIC_TEST_PUBLIC_SPKI), false);
  assert.deepEqual(signSyntheticAssertion(claims({ aud: PRODUCTION_MOVE_AUDIENCE }), TEST_KEY), { ok: false, reason: "production_audience_refused" });
  assert.equal(signSyntheticAssertion(claims({ exp: NOW + 120_000 }), TEST_KEY).ok, false);
  assert.equal(signSyntheticAssertion(claims()).ok, false);
});

test("production identity modules do not embed the synthetic key material", () => {
  const assertion = readFileSync(new URL("./specialist-identity-assertion.ts", import.meta.url), "utf8");
  const endpoint = readFileSync(new URL("./specialist-identity-endpoint.ts", import.meta.url), "utf8");
  for (const source of [assertion, endpoint]) {
    assert.equal(source.includes(SYNTHETIC_TEST_PRIVATE_PKCS8), false);
    assert.equal(source.includes(SYNTHETIC_TEST_PUBLIC_SPKI), false);
    assert.equal(source.includes("specialist-identity-test-only-key"), false);
  }
});

test("app routes do not import the synthetic private key module", () => {
  const continuation = readFileSync(new URL("../../app/api/specialist-identity/continuation/route.ts", import.meta.url), "utf8");
  const revoke = readFileSync(new URL("../../app/api/specialist-identity/revoke/route.ts", import.meta.url), "utf8");
  for (const source of [continuation, revoke]) {
    assert.equal(source.includes("specialist-identity-test-only-key"), false);
    assert.equal(source.includes("MTH_SPECIALIST_IDENTITY_SYNTHETIC_KEY"), true);
  }
});

test("continuation and revoke endpoints stay closed without the local test flag", () => {
  resetSyntheticAskIdentity();
  const open = postSpecialistContinuation({
    centralSubject: "central-a",
    centralProof: "synthetic-proof:central-a",
    nonceCookie: "cookie-value",
    now: NOW,
    centralSessionExpiresAt: NOW + 60 * 60 * 1000,
  }, ENV, TEST_KEY);
  assert.equal(open.status, 200);
  assert.equal(open.body.registrationRequired, false);
  assert.equal(typeof open.body.assertion, "string");
  assert.equal(postSpecialistContinuation({ centralSubject: "central-a", centralProof: "synthetic-proof:central-a", nonceCookie: "cookie-value", now: NOW }, {}).status, 404);
  const revoked = postSpecialistRevoke({
    centralSubject: "central-a",
    centralProof: "synthetic-proof:central-a",
    nonceCookie: "cookie-value",
    now: NOW,
    unlink: true,
  }, ENV, TEST_KEY);
  assert.equal(revoked.status, 200);
  assert.equal(revoked.body.grantsBlocked, true);
  const assertion = JSON.parse(String(revoked.body.assertion));
  assert.equal(assertion.unlink, true);
  assert.equal(assertion.purpose, "move.session:revoke");
  assert.equal(assertion.sub, "central-a");
  assert.equal(postSpecialistRevoke({
    centralSubject: "central-a",
    centralProof: "synthetic-proof:central-a",
    nonceCookie: "cookie-value",
    now: NOW,
    unlink: true,
  }, {}).status, 404);
  const blocked = postSpecialistContinuation({
    centralSubject: "central-a",
    centralProof: "synthetic-proof:central-a",
    nonceCookie: "cookie-value",
    now: NOW,
    centralSessionExpiresAt: NOW + 60 * 60 * 1000,
  }, ENV, TEST_KEY);
  assert.equal(blocked.status, 403);
  assert.equal(blocked.body.reason, "revoked");
});

test("production issuance uses verifiedParent and does not sign with the test key", async () => {
  const result = await issueAuthenticatedSpecialistAssertion(
    new Request("https://example.invalid/api/specialist-identity/continuation"),
    {},
    {
      getUser: async () => ({ data: { user: null }, error: null }),
      getClaims: async () => ({ data: null, error: null }),
    },
    { bind: async () => false, live: async () => false },
  );
  assert.equal(result.status, 401);
  assert.equal(result.body.reason, "parent_session_required");
});
