import assert from "node:assert/strict";
import { createHash, generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  ASK_PRODUCTION_ORIGIN,
  INVESTOR_ARRIVE_URL,
  INVESTOR_BEGIN_URL,
  INVESTOR_PRODUCTION_ORIGIN,
  LENDER_ARRIVE_URL,
  LENDER_BEGIN_URL,
  LENDER_PRODUCTION_ORIGIN,
  SENIOR_ARRIVE_URL,
  SENIOR_BEGIN_URL,
  SENIOR_PRODUCTION_ORIGIN,
  SPECIALIST_CONTINUE_HUB_ALLOWLIST,
  SPECIALIST_CONTINUE_HUBS,
  askLenderHandoffMenuEnabled,
  escapeHtml,
  specialistContinueAssertionField,
  specialistContinueMenuHubs,
  specialistContinueRestartPage,
  validSpecialistContinueNonce,
  type SpecialistContinueHub,
} from "./specialist-continue.ts";
import {
  handleSpecialistContinueGet,
  handleSpecialistContinueMint,
  handleSpecialistContinuePost,
} from "./specialist-continue-runtime.ts";
import { PARENT_BACKEND, PARENT_ORIGIN, safeReturn, withAuthComplete, type AccountEnv } from "./account-policy.ts";
import { exchangeAccountCode } from "./account-callback.ts";
import { runAccountOperation, type AuthApi } from "./account-service.ts";
import { CANONICAL_ORIGINS } from "../network/registry.ts";

const A = "11111111-1111-4111-8111-111111111111";
const NOW = 1_700_000_000_000;
const NONCE = Buffer.alloc(32, 7).toString("base64url");

const HUBS = [
  {
    hub: "lender" as const,
    flag: "ASK_LENDER_HANDOFF_ENABLED",
    origin: LENDER_PRODUCTION_ORIGIN,
    beginUrl: LENDER_BEGIN_URL,
    arriveUrl: LENDER_ARRIVE_URL,
    label: "My Lending",
    audience: "https://www.lendertrusthub.com",
    purpose: "lender.workspace:continue",
  },
  {
    hub: "senior" as const,
    flag: "ASK_SENIOR_HANDOFF_ENABLED",
    origin: SENIOR_PRODUCTION_ORIGIN,
    beginUrl: SENIOR_BEGIN_URL,
    arriveUrl: SENIOR_ARRIVE_URL,
    label: "My Senior",
    audience: "https://www.seniortrusthub.com",
    purpose: "senior.workspace:continue",
  },
  {
    hub: "investor" as const,
    flag: "ASK_INVESTOR_HANDOFF_ENABLED",
    origin: INVESTOR_PRODUCTION_ORIGIN,
    beginUrl: INVESTOR_BEGIN_URL,
    arriveUrl: INVESTOR_ARRIVE_URL,
    label: "My Investor",
    audience: "https://www.investortrusthub.com",
    purpose: "investor.workspace:continue",
  },
] as const;

function keys() {
  const generated = generateKeyPairSync("ed25519");
  return generated.privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
}

function env(extra: Record<string, string | undefined> = {}) {
  return {
    MY_TRUSTHUB_ENABLED: "true",
    MY_TRUSTHUB_SPECIALIST_HANDOFF_ENABLED: "true",
    ASK_LENDER_HANDOFF_ENABLED: "true",
    ASK_SENIOR_HANDOFF_ENABLED: "true",
    ASK_INVESTOR_HANDOFF_ENABLED: "true",
    MTH_SPECIALIST_IDENTITY_SIGNING_KEY: keys(),
    ...extra,
  };
}

function hubEnv(hub: SpecialistContinueHub, extra: Record<string, string | undefined> = {}) {
  const flags = {
    ASK_LENDER_HANDOFF_ENABLED: hub === "lender" ? "true" : "false",
    ASK_SENIOR_HANDOFF_ENABLED: hub === "senior" ? "true" : "false",
    ASK_INVESTOR_HANDOFF_ENABLED: hub === "investor" ? "true" : "false",
  };
  return env({ ...flags, ...extra });
}

function parent(overrides: Partial<{ emailVerified: boolean; sessionExpiresAt: number }> = {}) {
  return {
    subject: A,
    email: "person@example.com",
    emailVerified: overrides.emailVerified ?? true,
    sessionExpiresAt: overrides.sessionExpiresAt ?? NOW + 60 * 60 * 1000,
  };
}

function post(origin: string | null, hub = "lender", url = `${ASK_PRODUCTION_ORIGIN}/my/specialist-continue`) {
  const headers = new Headers({ "content-type": "application/x-www-form-urlencoded" });
  if (origin !== null) headers.set("origin", origin);
  return new Request(url, {
    method: "POST",
    headers,
    body: `hub=${encodeURIComponent(hub)}`,
  });
}

function mintUrl(nonce = NONCE, hub = "lender") {
  return `${ASK_PRODUCTION_ORIGIN}/my/specialist-continue/mint?hub=${encodeURIComponent(hub)}&nonce=${encodeURIComponent(nonce)}`;
}

function assertRestartDocument(html: string, csp: string, hub: string, origin: string, label: string) {
  const scriptNonce = csp.match(/script-src 'nonce-([A-Za-z0-9_-]+)'/)?.[1];
  const styleNonce = csp.match(/style-src 'nonce-([A-Za-z0-9_-]+)'/)?.[1];
  assert.ok(scriptNonce);
  assert.equal(styleNonce, scriptNonce);
  assert.equal(
    csp,
    `default-src 'none'; script-src 'nonce-${scriptNonce}'; style-src 'nonce-${scriptNonce}'; form-action 'self' ${origin}; frame-ancestors 'none'; base-uri 'none'`,
  );
  assert.match(html, new RegExp(`<style nonce="${scriptNonce}">`));
  assert.match(html, new RegExp(`<script nonce="${scriptNonce}">document\\.forms\\[0\\]\\.submit\\(\\)<\\/script>`));
  assert.match(html, new RegExp(`Continuing to ${label}…`));
  assert.match(html, /<form method="post" action="\/my\/specialist-continue">/);
  assert.match(html, new RegExp(`name="hub" value="${hub}"`));
  assert.match(html, new RegExp(`<button type="submit">Continuing to ${label}…<\\/button>`));
  assert.match(html, /<noscript>/);
  assert.equal(html.includes("/_next/"), false);
}

test("the continue allowlist is Lender, Senior, and Investor, and each menu flag is independent", () => {
  assert.deepEqual(SPECIALIST_CONTINUE_HUB_ALLOWLIST, ["lender", "senior", "investor"]);
  assert.equal(CANONICAL_ORIGINS.senior, SENIOR_PRODUCTION_ORIGIN);
  assert.equal(CANONICAL_ORIGINS.investor, INVESTOR_PRODUCTION_ORIGIN);
  assert.equal(CANONICAL_ORIGINS.lender, LENDER_PRODUCTION_ORIGIN);
  assert.equal(SPECIALIST_CONTINUE_HUBS.senior.origin, "https://www.seniortrusthub.com");
  assert.equal(SPECIALIST_CONTINUE_HUBS.investor.origin, "https://www.investortrusthub.com");
  assert.equal(askLenderHandoffMenuEnabled({}), false);
  assert.equal(askLenderHandoffMenuEnabled({
    MY_TRUSTHUB_SPECIALIST_HANDOFF_ENABLED: "true",
    ASK_LENDER_HANDOFF_ENABLED: "true",
  }), false);
  assert.equal(askLenderHandoffMenuEnabled({
    MY_TRUSTHUB_ENABLED: "true",
    MY_TRUSTHUB_SPECIALIST_HANDOFF_ENABLED: "true",
    ASK_LENDER_HANDOFF_ENABLED: "true",
  }), true);
  assert.deepEqual(specialistContinueMenuHubs({
    MY_TRUSTHUB_ENABLED: "true",
    MY_TRUSTHUB_SPECIALIST_HANDOFF_ENABLED: "true",
    ASK_LENDER_HANDOFF_ENABLED: "true",
  }), ["lender"]);
  assert.deepEqual(specialistContinueMenuHubs({
    MY_TRUSTHUB_ENABLED: "true",
    MY_TRUSTHUB_SPECIALIST_HANDOFF_ENABLED: "true",
    ASK_SENIOR_HANDOFF_ENABLED: "true",
  }), ["senior"]);
  assert.deepEqual(specialistContinueMenuHubs({
    MY_TRUSTHUB_ENABLED: "true",
    MY_TRUSTHUB_SPECIALIST_HANDOFF_ENABLED: "true",
    ASK_INVESTOR_HANDOFF_ENABLED: "true",
  }), ["investor"]);
  assert.deepEqual(specialistContinueMenuHubs({
    MY_TRUSTHUB_ENABLED: "true",
    MY_TRUSTHUB_SPECIALIST_HANDOFF_ENABLED: "true",
    ASK_LENDER_HANDOFF_ENABLED: "true",
    ASK_SENIOR_HANDOFF_ENABLED: "true",
    ASK_INVESTOR_HANDOFF_ENABLED: "true",
  }), ["lender", "senior", "investor"]);
});

test("POST rejects a missing or wrong Origin", async () => {
  const authenticate = async () => parent();
  const missing = await handleSpecialistContinuePost(post(null), env({ VERCEL_ENV: "production" }), authenticate);
  assert.equal(missing.status, 303);
  assert.equal(new URL(missing.headers.get("location") ?? "", ASK_PRODUCTION_ORIGIN).searchParams.get("error"), "specialist-handoff-origin");
  const nullOrigin = await handleSpecialistContinuePost(post("null"), env({ VERCEL_ENV: "production" }), authenticate);
  assert.equal(nullOrigin.status, 303);
  assert.match(nullOrigin.headers.get("location") ?? "", /error=specialist-handoff-origin/);
  const wrong = await handleSpecialistContinuePost(post("https://evil.example"), env({ VERCEL_ENV: "production" }), authenticate);
  assert.equal(wrong.status, 303);
  assert.match(wrong.headers.get("location") ?? "", /error=specialist-handoff-origin/);
  for (const { hub, beginUrl } of HUBS) {
    const previewOwn = await handleSpecialistContinuePost(
      post("https://preview.example", hub, "https://preview.example/my/specialist-continue"),
      hubEnv(hub, { VERCEL_ENV: "preview" }),
      authenticate,
    );
    assert.equal(previewOwn.status, 303);
    assert.equal(previewOwn.headers.get("location"), beginUrl);
    const productionPreviewOrigin = await handleSpecialistContinuePost(
      post("https://preview.example", hub, "https://preview.example/my/specialist-continue"),
      hubEnv(hub, { VERCEL_ENV: "production" }),
      authenticate,
    );
    assert.match(productionPreviewOrigin.headers.get("location") ?? "", /error=specialist-handoff-origin/);
  }
});

test("POST rejects an unknown hub, flags off, signed out, and unverified email", async () => {
  const origin = ASK_PRODUCTION_ORIGIN;
  const unknown = await handleSpecialistContinuePost(post(origin, "contractor"), env(), async () => parent());
  assert.match(unknown.headers.get("location") ?? "", /error=specialist-handoff-hub/);
  for (const { hub, flag } of HUBS) {
    const flagsOff = await handleSpecialistContinuePost(post(origin, hub), hubEnv(hub, { [flag]: "false" }), async () => parent());
    assert.match(flagsOff.headers.get("location") ?? "", /error=specialist-handoff-disabled/);
    const masterOff = await handleSpecialistContinuePost(post(origin, hub), hubEnv(hub, { MY_TRUSTHUB_ENABLED: "false" }), async () => parent());
    assert.match(masterOff.headers.get("location") ?? "", /error=specialist-handoff-disabled/);
    const specialistOff = await handleSpecialistContinuePost(
      post(origin, hub),
      hubEnv(hub, { MY_TRUSTHUB_SPECIALIST_HANDOFF_ENABLED: "TRUE" }),
      async () => parent(),
    );
    assert.match(specialistOff.headers.get("location") ?? "", /error=specialist-handoff-disabled/);
    const otherHubOnly = await handleSpecialistContinuePost(
      post(origin, hub),
      env({
        ASK_LENDER_HANDOFF_ENABLED: hub === "lender" ? "false" : "true",
        ASK_SENIOR_HANDOFF_ENABLED: hub === "senior" ? "false" : "true",
        ASK_INVESTOR_HANDOFF_ENABLED: hub === "investor" ? "false" : "true",
      }),
      async () => parent(),
    );
    assert.match(otherHubOnly.headers.get("location") ?? "", /error=specialist-handoff-disabled/);
    const signedOut = await handleSpecialistContinuePost(post(origin, hub), hubEnv(hub), async () => null);
    assert.equal(signedOut.status, 303);
    assert.equal(
      signedOut.headers.get("location"),
      `${ASK_PRODUCTION_ORIGIN}/my/sign-in?next=${encodeURIComponent(`/my/specialist-continue?hub=${hub}`)}`,
    );
    const unverified = await handleSpecialistContinuePost(post(origin, hub), hubEnv(hub), async () => parent({ emailVerified: false }));
    assert.match(unverified.headers.get("location") ?? "", /error=specialist-handoff-email/);
  }
});

test("POST with a valid signed-in verified user redirects to that hub's begin URL", async () => {
  for (const { hub, beginUrl } of HUBS) {
    const response = await handleSpecialistContinuePost(post(ASK_PRODUCTION_ORIGIN, hub), hubEnv(hub), async () => parent());
    assert.equal(response.status, 303);
    assert.equal(response.headers.get("location"), beginUrl);
    assert.equal(response.headers.get("location")?.includes("assertion"), false);
    assert.equal(response.headers.get("location")?.includes("nonce"), false);
  }
});

test("mint rejects a bad nonce format, flags off, unknown hub, signed out, and unverified email", async () => {
  const clock = { now: () => NOW };
  const badNonce = await handleSpecialistContinueMint(new Request(mintUrl("short")), env(), async () => parent(), clock);
  assert.match(badNonce.headers.get("location") ?? "", /error=specialist-handoff-nonce/);
  assert.equal(validSpecialistContinueNonce("short"), false);
  assert.equal(validSpecialistContinueNonce(NONCE), true);
  const unknown = await handleSpecialistContinueMint(new Request(mintUrl(NONCE, "contractor")), env(), async () => parent(), clock);
  assert.match(unknown.headers.get("location") ?? "", /error=specialist-handoff-hub/);
  for (const { hub, flag } of HUBS) {
    const flagsOff = await handleSpecialistContinueMint(
      new Request(mintUrl(NONCE, hub)),
      hubEnv(hub, { MY_TRUSTHUB_SPECIALIST_HANDOFF_ENABLED: "TRUE" }),
      async () => parent(),
      clock,
    );
    assert.match(flagsOff.headers.get("location") ?? "", /error=specialist-handoff-disabled/);
    const hubFlagOff = await handleSpecialistContinueMint(
      new Request(mintUrl(NONCE, hub)),
      hubEnv(hub, { [flag]: "false" }),
      async () => parent(),
      clock,
    );
    assert.match(hubFlagOff.headers.get("location") ?? "", /error=specialist-handoff-disabled/);
    const masterOff = await handleSpecialistContinueMint(
      new Request(mintUrl(NONCE, hub)),
      hubEnv(hub, { MY_TRUSTHUB_ENABLED: undefined }),
      async () => parent(),
      clock,
    );
    assert.match(masterOff.headers.get("location") ?? "", /error=specialist-handoff-disabled/);
    const signedOut = await handleSpecialistContinueMint(new Request(mintUrl(NONCE, hub)), hubEnv(hub), async () => null, clock);
    assert.equal(
      signedOut.headers.get("location"),
      `${ASK_PRODUCTION_ORIGIN}/my/sign-in?next=${encodeURIComponent(`/my/specialist-continue?hub=${hub}`)}`,
    );
    assert.equal((signedOut.headers.get("location") ?? "").includes("nonce"), false);
    assert.equal((signedOut.headers.get("location") ?? "").includes(NONCE), false);
    const unverified = await handleSpecialistContinueMint(
      new Request(mintUrl(NONCE, hub)),
      hubEnv(hub),
      async () => parent({ emailVerified: false }),
      clock,
    );
    assert.match(unverified.headers.get("location") ?? "", /error=specialist-handoff-email/);
  }
});

test("mint returns escaped relay HTML with fixed action, required headers, and no assertion in Location", async () => {
  for (const { hub, arriveUrl, origin, label, audience, purpose } of HUBS) {
    const response = await handleSpecialistContinueMint(
      new Request(mintUrl(NONCE, hub)),
      hubEnv(hub),
      async () => parent(),
      { now: () => NOW },
    );
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("location"), null);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("referrer-policy"), "strict-origin");
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    const csp = response.headers.get("content-security-policy") ?? "";
    assert.match(csp, new RegExp(`^default-src 'none'; form-action ${origin.replace(/\./g, "\\.")}; script-src 'nonce-[A-Za-z0-9_-]+'; frame-ancestors 'none'$`));
    assert.equal(csp.includes("*"), false);
    assert.equal(csp.includes("'self'"), false);
    const html = await response.text();
    assert.match(html, new RegExp(`<form method="post" action="${arriveUrl}">`));
    assert.match(html, new RegExp(`Continuing to ${label}…`));
    assert.match(html, new RegExp(`<noscript><button type="submit">Continuing to ${label}…</button></noscript>`));
    assert.equal(html.includes("nonce was"), false);
    assert.equal(html.toLowerCase().includes("handoff nonce"), false);
    assert.match(html, new RegExp(`history\\.replaceState\\(null,"","/my/specialist-continue/mint\\?hub=${hub}"\\)`));
    assert.match(html, /document\.forms\[0\]\.submit\(\)/);
    assert.equal(html.includes(`nonce=${NONCE}`), false);
    assert.equal(html.includes("<iframe"), false);
    assert.equal(html.includes("fetch("), false);
    assert.equal(html.includes("target="), false);
    assert.equal(html.includes(arriveUrl + "?"), false);
    const assertionMatch = html.match(/name="assertion" value="([^"]*)"/);
    const nonceMatch = html.match(/name="nonce" value="([^"]*)"/);
    assert.ok(assertionMatch && nonceMatch);
    assert.equal(nonceMatch[1], escapeHtml(NONCE));
    const decoded = assertionMatch[1]
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&amp;/g, "&");
    const packed = JSON.parse(decoded) as { assertion: string; signature: string };
    const claims = JSON.parse(packed.assertion) as { aud: string; purpose: string; nonceHash: string; exp: number; iat: number };
    assert.equal(claims.aud, audience);
    assert.equal(claims.purpose, purpose);
    assert.equal(claims.nonceHash, createHash("sha256").update(NONCE).digest("hex"));
    assert.equal(claims.iat, NOW);
    assert.equal(claims.exp, NOW + 60_000);
    assert.equal(html.includes(packed.assertion), false);
    assert.equal(specialistContinueAssertionField(packed.assertion, packed.signature).includes('"'), true);
    assert.equal(assertionMatch[1].includes("&quot;"), true);
  }
});

test("signed-out continue and mint resume through a safe sign-in next, and open redirects are rejected", async () => {
  for (const { hub, origin, label } of HUBS) {
    assert.equal(safeReturn(`/my/specialist-continue?hub=${hub}`), `/my/specialist-continue?hub=${hub}`);
    assert.equal(safeReturn(`/my/specialist-continue/mint?hub=${hub}&nonce=${NONCE}`), "/my");
    for (const next of [
      "//evil.example",
      "/\\evil.example",
      "https://evil.example",
      `/my/specialist-continue?hub=${hub}&next=https://evil.example`,
      `/my/specialist-continue/mint?hub=${hub}&nonce=short`,
      "/my/specialist-continue?hub=https://evil.example",
      `/my/specialist-continue/mint?hub=${hub}&nonce=abc&next=//evil.example`,
      `/my/specialist-continue/mint?hub=${hub}&nonce=${NONCE}`,
    ]) {
      assert.equal(safeReturn(next), "/my", next);
    }
    const restart = await handleSpecialistContinueGet(
      new Request(`${ASK_PRODUCTION_ORIGIN}/my/specialist-continue?hub=${hub}&auth=complete`),
      hubEnv(hub),
      async () => parent(),
    );
    assert.equal(restart.status, 200);
    assert.equal(restart.headers.get("referrer-policy"), "strict-origin");
    assert.equal(restart.headers.get("cache-control"), "no-store");
    assert.equal(restart.headers.get("x-content-type-options"), "nosniff");
    const html = await restart.text();
    assertRestartDocument(html, restart.headers.get("content-security-policy") ?? "", hub, origin, label);
    const signedOutGet = await handleSpecialistContinueGet(
      new Request(`${ASK_PRODUCTION_ORIGIN}/my/specialist-continue?hub=${hub}`),
      hubEnv(hub),
      async () => null,
    );
    assert.equal(
      signedOutGet.headers.get("location"),
      `${ASK_PRODUCTION_ORIGIN}/my/sign-in?next=${encodeURIComponent(`/my/specialist-continue?hub=${hub}`)}`,
    );
    assert.equal((signedOutGet.headers.get("location") ?? "").includes("nonce"), false);
  }
});

test("sign-in action and callback resume the restart page with hub and auth=complete", async () => {
  const accountEnv: AccountEnv = {
    MY_TRUSTHUB_ENABLED: "true",
    MY_TRUSTHUB_ACCESS_MODE: "public",
    MY_TRUSTHUB_SIGNUP_ENABLED: "true",
    MY_TRUSTHUB_AUTH_SECURITY_READY: "true",
    NEXT_PUBLIC_MY_TRUSTHUB_TURNSTILE_SITE_KEY: "fixture-key-not-a-provider-token",
    VERCEL_ENV: "production",
    NEXT_PUBLIC_SITE_URL: PARENT_ORIGIN,
    NEXT_PUBLIC_MY_TRUSTHUB_SUPABASE_URL: PARENT_BACKEND,
  };
  const user = {
    id: A,
    email: "person@example.com",
    email_confirmed_at: "2026-09-19T00:00:00Z",
    app_metadata: {},
  };
  let current: typeof user | null = null;
  const api = {
    getUser: async () => ({ data: { user: current }, error: null }),
    getClaims: async () => ({ data: { claims: { sub: current?.id, amr: [{ method: "otp", timestamp: Math.floor(Date.now() / 1000) }] } }, error: null }),
    signInWithPassword: async () => {
      current = user;
      return { data: { user: current }, error: null };
    },
    signOut: async () => {
      current = null;
      return { error: null };
    },
    exchangeCodeForSession: async () => {
      current = user;
      return { data: { redirectType: null }, error: null };
    },
  };
  const actionSource = readFileSync(new URL("../../app/my/account-actions.ts", import.meta.url), "utf8");
  assert.match(actionSource, /withAuthComplete\(result\.destination\)/);
  assert.equal(actionSource.includes("`${result.destination}?auth=complete`"), false);
  for (const { hub, origin } of HUBS) {
    const next = `/my/specialist-continue?hub=${hub}`;
    const form = new FormData();
    form.set("email", user.email);
    form.set("password", "long fixture password");
    form.set("captchaToken", "mock-only-token");
    form.set("next", next);
    current = null;
    const login = await runAccountOperation("login", form, api as unknown as AuthApi, accountEnv, () => {});
    assert.equal(login.destination, next);
    const actionDestination = withAuthComplete(login.destination ?? "");
    current = null;
    const callbackDestination = await exchangeAccountCode(
      api as unknown as Parameters<typeof exchangeAccountCode>[0],
      "verified-link-fixture",
      next,
      accountEnv,
    );
    for (const destination of [actionDestination, callbackDestination]) {
      assert.equal(destination.includes(`?hub=${hub}?`), false, destination);
      const parsed = new URL(destination, ASK_PRODUCTION_ORIGIN);
      assert.equal(parsed.pathname, "/my/specialist-continue");
      assert.equal(parsed.searchParams.get("hub"), hub);
      assert.equal(parsed.searchParams.get("auth"), "complete");
      const restart = await handleSpecialistContinueGet(
        new Request(parsed.toString()),
        hubEnv(hub),
        async () => parent(),
      );
      assert.equal(restart.status, 200);
      const html = await restart.text();
      assertRestartDocument(
        html,
        restart.headers.get("content-security-policy") ?? "",
        hub,
        origin,
        SPECIALIST_CONTINUE_HUBS[hub].label,
      );
    }
  }
  assert.equal(withAuthComplete("/my/saved"), "/my/saved?auth=complete");
});

test("handoff form pages send Referrer-Policy strict-origin and leave other /my pages on no-referrer", () => {
  const config = readFileSync(new URL("../../next.config.ts", import.meta.url), "utf8");
  assert.match(config, /never the path or query/);
  const handoffBlock = config.slice(config.indexOf("const handoffFormPages"), config.indexOf("return ["));
  for (const source of [
    "'/my'",
    "'/my/saved'",
    "'/my/projects'",
    "'/my/projects/:projectId'",
    "'/my/you'",
    "'/my/watches'",
    "'/my/alerts'",
    "'/my/alerts/:alertId'",
    "'/my/hubs/move'",
    "'/my/sessions/:sessionId'",
    "'/my/specialist-continue'",
    "'/my/specialist-continue/mint'",
  ]) {
    assert.equal(handoffBlock.includes(source), true, source);
  }
  for (const source of ["'/my/sign-in'", "'/my/recover'", "'/my/create-account'"]) {
    assert.equal(handoffBlock.includes(source), false, source);
  }
  assert.match(config, /\{ source: '\/my\/:path\*', headers: privateHeaders \}/);
  assert.match(config, /header\.key === 'Referrer-Policy' \? \{ \.\.\.header, value: 'strict-origin' \}/);
  assert.equal(config.includes("form-action"), false);
  assert.equal(config.includes("Content-Security-Policy"), false);
});

test("restart script and style nonces match the CSP for each hub", async () => {
  for (const { hub, origin, label } of HUBS) {
    const first = await handleSpecialistContinueGet(
      new Request(`${ASK_PRODUCTION_ORIGIN}/my/specialist-continue?hub=${hub}&auth=complete`),
      hubEnv(hub),
      async () => parent(),
    );
    const second = await handleSpecialistContinueGet(
      new Request(`${ASK_PRODUCTION_ORIGIN}/my/specialist-continue?hub=${hub}&auth=complete`),
      hubEnv(hub),
      async () => parent(),
    );
    assert.equal(first.status, 200);
    assert.equal(first.headers.get("referrer-policy"), "strict-origin");
    assert.equal(first.headers.get("cache-control"), "no-store");
    assert.equal(first.headers.get("x-content-type-options"), "nosniff");
    const firstHtml = await first.text();
    const secondHtml = await second.text();
    const firstCsp = first.headers.get("content-security-policy") ?? "";
    const secondCsp = second.headers.get("content-security-policy") ?? "";
    assertRestartDocument(firstHtml, firstCsp, hub, origin, label);
    assertRestartDocument(secondHtml, secondCsp, hub, origin, label);
    const firstNonce = firstCsp.match(/script-src 'nonce-([A-Za-z0-9_-]+)'/)?.[1];
    const secondNonce = secondCsp.match(/script-src 'nonce-([A-Za-z0-9_-]+)'/)?.[1];
    assert.ok(firstNonce && secondNonce);
    assert.notEqual(firstNonce, secondNonce);
    const escaped = specialistContinueRestartPage({
      hub: `${hub}"><script>alert(1)</script>`,
      hubLabel: `${label}<script>alert(1)</script>`,
      hubOrigin: origin,
    });
    assert.equal(escaped.html.includes("<script>alert(1)</script>"), false);
    assert.equal(escaped.html.includes(`${hub}"><script>`), false);
    assert.throws(
      () => specialistContinueRestartPage({
        hub,
        hubLabel: label,
        hubOrigin: `${origin}; script-src *`,
      }),
      /INVALID_RESTART/,
    );
  }
});

test("mint handles an expired parent session", async () => {
  for (const { hub } of HUBS) {
    const expired = await handleSpecialistContinueMint(
      new Request(mintUrl(NONCE, hub)),
      hubEnv(hub),
      async () => parent({ sessionExpiresAt: NOW - 1 }),
      { now: () => NOW },
    );
    assert.equal(expired.status, 303);
    assert.match(expired.headers.get("location") ?? "", /error=specialist-handoff-expired/);
    assert.equal((expired.headers.get("location") ?? "").includes("assertion"), false);
    assert.equal((expired.headers.get("location") ?? "").includes("nonce"), false);
  }
});
