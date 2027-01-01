import assert from "node:assert/strict";
import { createHash, generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  ASK_PRODUCTION_ORIGIN,
  LENDER_ARRIVE_URL,
  LENDER_BEGIN_URL,
  SPECIALIST_CONTINUE_HUB_ALLOWLIST,
  askLenderHandoffMenuEnabled,
  escapeHtml,
  specialistContinueAssertionField,
  specialistContinueRestartPage,
  validSpecialistContinueNonce,
} from "./specialist-continue.ts";
import {
  handleSpecialistContinueGet,
  handleSpecialistContinueMint,
  handleSpecialistContinuePost,
} from "./specialist-continue-runtime.ts";
import { PARENT_BACKEND, PARENT_ORIGIN, safeReturn, withAuthComplete, type AccountEnv } from "./account-policy.ts";
import { exchangeAccountCode } from "./account-callback.ts";
import { runAccountOperation, type AuthApi } from "./account-service.ts";

const A = "11111111-1111-4111-8111-111111111111";
const NOW = 1_700_000_000_000;
const NONCE = Buffer.alloc(32, 7).toString("base64url");

function keys() {
  const generated = generateKeyPairSync("ed25519");
  return generated.privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
}

function env(extra: Record<string, string | undefined> = {}) {
  return {
    MY_TRUSTHUB_ENABLED: "true",
    MY_TRUSTHUB_SPECIALIST_HANDOFF_ENABLED: "true",
    ASK_LENDER_HANDOFF_ENABLED: "true",
    MTH_SPECIALIST_IDENTITY_SIGNING_KEY: keys(),
    ...extra,
  };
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

test("the continue allowlist is Lender only and Senior or Investor stay absent", () => {
  assert.deepEqual(SPECIALIST_CONTINUE_HUB_ALLOWLIST, ["lender"]);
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
  const previewOwn = await handleSpecialistContinuePost(
    post("https://preview.example", "lender", "https://preview.example/my/specialist-continue"),
    env({ VERCEL_ENV: "preview" }),
    authenticate,
  );
  assert.equal(previewOwn.status, 303);
  assert.equal(previewOwn.headers.get("location"), LENDER_BEGIN_URL);
  const productionPreviewOrigin = await handleSpecialistContinuePost(
    post("https://preview.example", "lender", "https://preview.example/my/specialist-continue"),
    env({ VERCEL_ENV: "production" }),
    authenticate,
  );
  assert.match(productionPreviewOrigin.headers.get("location") ?? "", /error=specialist-handoff-origin/);
});

test("POST rejects an unknown hub, flags off, signed out, and unverified email", async () => {
  const origin = ASK_PRODUCTION_ORIGIN;
  const unknown = await handleSpecialistContinuePost(post(origin, "senior"), env(), async () => parent());
  assert.match(unknown.headers.get("location") ?? "", /error=specialist-handoff-hub/);
  const flagsOff = await handleSpecialistContinuePost(post(origin), env({ ASK_LENDER_HANDOFF_ENABLED: "false" }), async () => parent());
  assert.match(flagsOff.headers.get("location") ?? "", /error=specialist-handoff-disabled/);
  const masterOff = await handleSpecialistContinuePost(post(origin), env({ MY_TRUSTHUB_ENABLED: "false" }), async () => parent());
  assert.match(masterOff.headers.get("location") ?? "", /error=specialist-handoff-disabled/);
  const signedOut = await handleSpecialistContinuePost(post(origin), env(), async () => null);
  assert.equal(signedOut.status, 303);
  assert.equal(
    signedOut.headers.get("location"),
    `${ASK_PRODUCTION_ORIGIN}/my/sign-in?next=${encodeURIComponent("/my/specialist-continue?hub=lender")}`,
  );
  const unverified = await handleSpecialistContinuePost(post(origin), env(), async () => parent({ emailVerified: false }));
  assert.match(unverified.headers.get("location") ?? "", /error=specialist-handoff-email/);
});

test("POST with a valid signed-in verified user redirects to the Lender begin URL", async () => {
  const response = await handleSpecialistContinuePost(post(ASK_PRODUCTION_ORIGIN), env(), async () => parent());
  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), LENDER_BEGIN_URL);
  assert.equal(response.headers.get("location")?.includes("assertion"), false);
});

test("mint rejects a bad nonce format, flags off, unknown hub, signed out, and unverified email", async () => {
  const clock = { now: () => NOW };
  const badNonce = await handleSpecialistContinueMint(new Request(mintUrl("short")), env(), async () => parent(), clock);
  assert.match(badNonce.headers.get("location") ?? "", /error=specialist-handoff-nonce/);
  assert.equal(validSpecialistContinueNonce("short"), false);
  assert.equal(validSpecialistContinueNonce(NONCE), true);
  const unknown = await handleSpecialistContinueMint(new Request(mintUrl(NONCE, "investor")), env(), async () => parent(), clock);
  assert.match(unknown.headers.get("location") ?? "", /error=specialist-handoff-hub/);
  const flagsOff = await handleSpecialistContinueMint(
    new Request(mintUrl()),
    env({ MY_TRUSTHUB_SPECIALIST_HANDOFF_ENABLED: "TRUE" }),
    async () => parent(),
    clock,
  );
  assert.match(flagsOff.headers.get("location") ?? "", /error=specialist-handoff-disabled/);
  const masterOff = await handleSpecialistContinueMint(
    new Request(mintUrl()),
    env({ MY_TRUSTHUB_ENABLED: undefined }),
    async () => parent(),
    clock,
  );
  assert.match(masterOff.headers.get("location") ?? "", /error=specialist-handoff-disabled/);
  const signedOut = await handleSpecialistContinueMint(new Request(mintUrl()), env(), async () => null, clock);
  assert.equal(
    signedOut.headers.get("location"),
    `${ASK_PRODUCTION_ORIGIN}/my/sign-in?next=${encodeURIComponent("/my/specialist-continue?hub=lender")}`,
  );
  assert.equal((signedOut.headers.get("location") ?? "").includes("nonce"), false);
  assert.equal((signedOut.headers.get("location") ?? "").includes(NONCE), false);
  const unverified = await handleSpecialistContinueMint(new Request(mintUrl()), env(), async () => parent({ emailVerified: false }), clock);
  assert.match(unverified.headers.get("location") ?? "", /error=specialist-handoff-email/);
});

test("mint returns escaped relay HTML with fixed action, required headers, and no assertion in Location", async () => {
  const response = await handleSpecialistContinueMint(
    new Request(mintUrl()),
    env(),
    async () => parent(),
    { now: () => NOW },
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("location"), null);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("referrer-policy"), "strict-origin");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  const csp = response.headers.get("content-security-policy") ?? "";
  assert.match(csp, /^default-src 'none'; form-action https:\/\/www\.lendertrusthub\.com; script-src 'nonce-[A-Za-z0-9_-]+'; frame-ancestors 'none'$/);
  assert.equal(csp.includes("*"), false);
  assert.equal(csp.includes("'self'"), false);
  const html = await response.text();
  assert.match(html, new RegExp(`<form method="post" action="${LENDER_ARRIVE_URL}">`));
  assert.match(html, /Continuing to My Lending…/);
  assert.match(html, /<noscript><button type="submit">Continuing to My Lending…<\/button><\/noscript>/);
  assert.equal(html.includes("nonce was"), false);
  assert.equal(html.toLowerCase().includes("handoff nonce"), false);
  assert.match(html, /history\.replaceState\(null,"","\/my\/specialist-continue\/mint\?hub=lender"\)/);
  assert.match(html, /document\.forms\[0\]\.submit\(\)/);
  assert.equal(html.includes(`nonce=${NONCE}`), false);
  assert.equal(html.includes("<iframe"), false);
  assert.equal(html.includes("fetch("), false);
  assert.equal(html.includes("target="), false);
  assert.equal(html.includes(LENDER_ARRIVE_URL + "?"), false);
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
  assert.equal(claims.aud, "https://www.lendertrusthub.com");
  assert.equal(claims.purpose, "lender.workspace:continue");
  assert.equal(claims.nonceHash, createHash("sha256").update(NONCE).digest("hex"));
  assert.equal(claims.iat, NOW);
  assert.equal(claims.exp, NOW + 60_000);
  assert.equal(html.includes(packed.assertion), false);
  assert.equal(specialistContinueAssertionField(packed.assertion, packed.signature).includes('"'), true);
  assert.equal(assertionMatch[1].includes("&quot;"), true);
});

test("signed-out continue and mint resume through a safe sign-in next, and open redirects are rejected", async () => {
  assert.equal(safeReturn("/my/specialist-continue?hub=lender"), "/my/specialist-continue?hub=lender");
  assert.equal(safeReturn(`/my/specialist-continue/mint?hub=lender&nonce=${NONCE}`), "/my");
  for (const next of [
    "//evil.example",
    "/\\evil.example",
    "https://evil.example",
    "/my/specialist-continue?hub=lender&next=https://evil.example",
    "/my/specialist-continue/mint?hub=lender&nonce=short",
    "/my/specialist-continue?hub=https://evil.example",
    "/my/specialist-continue/mint?hub=lender&nonce=abc&next=//evil.example",
    `/my/specialist-continue/mint?hub=lender&nonce=${NONCE}`,
  ]) {
    assert.equal(safeReturn(next), "/my", next);
  }
  const restart = await handleSpecialistContinueGet(
    new Request(`${ASK_PRODUCTION_ORIGIN}/my/specialist-continue?hub=lender`),
    env(),
    async () => parent(),
  );
  assert.equal(restart.status, 200);
  assert.equal(restart.headers.get("referrer-policy"), "strict-origin");
  assert.equal(restart.headers.get("cache-control"), "no-store");
  assert.equal(restart.headers.get("x-content-type-options"), "nosniff");
  const restartCsp = restart.headers.get("content-security-policy") ?? "";
  const restartNonce = restartCsp.match(/script-src 'nonce-([A-Za-z0-9_-]+)'/)?.[1];
  assert.ok(restartNonce);
  assert.equal(
    restartCsp,
    `default-src 'none'; script-src 'nonce-${restartNonce}'; style-src 'nonce-${restartNonce}'; form-action 'self' https://www.lendertrusthub.com; frame-ancestors 'none'; base-uri 'none'`,
  );
  const html = await restart.text();
  assert.match(html, /Continuing to My Lending…/);
  assert.match(html, /<form method="post" action="\/my\/specialist-continue">/);
  assert.match(html, new RegExp(`<script nonce="${restartNonce}">document\\.forms\\[0\\]\\.submit\\(\\)<\\/script>`));
  assert.match(html, new RegExp(`<style nonce="${restartNonce}">`));
  const signedOutGet = await handleSpecialistContinueGet(
    new Request(`${ASK_PRODUCTION_ORIGIN}/my/specialist-continue?hub=lender`),
    env(),
    async () => null,
  );
  assert.equal(
    signedOutGet.headers.get("location"),
    `${ASK_PRODUCTION_ORIGIN}/my/sign-in?next=${encodeURIComponent("/my/specialist-continue?hub=lender")}`,
  );
});

test("sign-in action and callback resume the restart page with hub=lender and auth=complete", async () => {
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
  const next = "/my/specialist-continue?hub=lender";
  const form = new FormData();
  form.set("email", user.email);
  form.set("password", "long fixture password");
  form.set("captchaToken", "mock-only-token");
  form.set("next", next);
  const login = await runAccountOperation("login", form, api as unknown as AuthApi, accountEnv, () => {});
  assert.equal(login.destination, next);
  const actionSource = readFileSync(new URL("../../app/my/account-actions.ts", import.meta.url), "utf8");
  assert.match(actionSource, /withAuthComplete\(result\.destination\)/);
  assert.equal(actionSource.includes("`${result.destination}?auth=complete`"), false);
  const actionDestination = withAuthComplete(login.destination ?? "");
  current = null;
  const callbackDestination = await exchangeAccountCode(
    api as unknown as Parameters<typeof exchangeAccountCode>[0],
    "verified-link-fixture",
    next,
    accountEnv,
  );
  for (const destination of [actionDestination, callbackDestination]) {
    assert.equal(destination.includes("?hub=lender?"), false, destination);
    const parsed = new URL(destination, ASK_PRODUCTION_ORIGIN);
    assert.equal(parsed.pathname, "/my/specialist-continue");
    assert.equal(parsed.searchParams.get("hub"), "lender");
    assert.equal(parsed.searchParams.get("auth"), "complete");
    const restart = await handleSpecialistContinueGet(
      new Request(parsed.toString()),
      env(),
      async () => parent(),
    );
    assert.equal(restart.status, 200);
    const restartCsp = restart.headers.get("content-security-policy") ?? "";
    const restartNonce = restartCsp.match(/script-src 'nonce-([A-Za-z0-9_-]+)'/)?.[1];
    assert.ok(restartNonce);
    assert.equal(
      restartCsp,
      `default-src 'none'; script-src 'nonce-${restartNonce}'; style-src 'nonce-${restartNonce}'; form-action 'self' https://www.lendertrusthub.com; frame-ancestors 'none'; base-uri 'none'`,
    );
    const html = await restart.text();
    assert.match(html, /<form method="post" action="\/my\/specialist-continue">/);
    assert.match(html, /name="hub" value="lender"/);
    assert.match(html, new RegExp(`<script nonce="${restartNonce}">document\\.forms\\[0\\]\\.submit\\(\\)<\\/script>`));
    assert.match(html, new RegExp(`<style nonce="${restartNonce}">`));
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

test("restart page auto-continues with matching CSP nonces, escaped values, and a fresh nonce per response", async () => {
  const first = await handleSpecialistContinueGet(
    new Request(`${ASK_PRODUCTION_ORIGIN}/my/specialist-continue?hub=lender&auth=complete`),
    env(),
    async () => parent(),
  );
  const second = await handleSpecialistContinueGet(
    new Request(`${ASK_PRODUCTION_ORIGIN}/my/specialist-continue?hub=lender&auth=complete`),
    env(),
    async () => parent(),
  );
  assert.equal(first.status, 200);
  assert.equal(first.headers.get("referrer-policy"), "strict-origin");
  assert.equal(first.headers.get("cache-control"), "no-store");
  assert.equal(first.headers.get("x-content-type-options"), "nosniff");
  const firstCsp = first.headers.get("content-security-policy") ?? "";
  const secondCsp = second.headers.get("content-security-policy") ?? "";
  const firstNonce = firstCsp.match(/script-src 'nonce-([A-Za-z0-9_-]+)'/)?.[1];
  const secondNonce = secondCsp.match(/script-src 'nonce-([A-Za-z0-9_-]+)'/)?.[1];
  assert.ok(firstNonce && secondNonce);
  assert.notEqual(firstNonce, secondNonce);
  assert.equal(
    firstCsp,
    `default-src 'none'; script-src 'nonce-${firstNonce}'; style-src 'nonce-${firstNonce}'; form-action 'self' https://www.lendertrusthub.com; frame-ancestors 'none'; base-uri 'none'`,
  );
  const html = await first.text();
  assert.match(html, new RegExp(`<script nonce="${firstNonce}">document\\.forms\\[0\\]\\.submit\\(\\)<\\/script>`));
  assert.match(html, new RegExp(`<style nonce="${firstNonce}">`));
  assert.match(html, /<form method="post" action="\/my\/specialist-continue">/);
  assert.match(html, /name="hub" value="lender"/);
  assert.match(html, /<button type="submit">Continuing to My Lending…<\/button>/);
  assert.match(html, /<noscript><p>Select the button to continue\.<\/p><\/noscript>/);
  const escaped = specialistContinueRestartPage({
    hub: `lender"><script>alert(1)</script>`,
    hubLabel: `My Lending<script>alert(1)</script>`,
    hubOrigin: "https://www.lendertrusthub.com",
  });
  assert.equal(escaped.html.includes("<script>alert(1)</script>"), false);
  assert.equal(escaped.html.includes(`lender"><script>`), false);
  assert.match(escaped.html, /name="hub" value="lender&quot;&gt;&lt;script&gt;alert\(1\)&lt;\/script&gt;"/);
  assert.match(escaped.html, /Continuing to My Lending&lt;script&gt;alert\(1\)&lt;\/script&gt;…/);
  assert.throws(
    () => specialistContinueRestartPage({
      hub: "lender",
      hubLabel: "My Lending",
      hubOrigin: "https://www.lendertrusthub.com; script-src *",
    }),
    /INVALID_RESTART/,
  );
});

test("mint handles an expired parent session", async () => {
  const expired = await handleSpecialistContinueMint(
    new Request(mintUrl()),
    env(),
    async () => parent({ sessionExpiresAt: NOW - 1 }),
    { now: () => NOW },
  );
  assert.equal(expired.status, 303);
  assert.match(expired.headers.get("location") ?? "", /error=specialist-handoff-expired/);
  assert.equal((expired.headers.get("location") ?? "").includes("assertion"), false);
});
