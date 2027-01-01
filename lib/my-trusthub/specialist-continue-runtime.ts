import {
  mintProductionSpecialistAssertion,
  productionLinkingStatus,
  type ProductionParent,
  type SpecialistMintClock,
} from "./specialist-identity-production.ts";
import { safeReturn } from "./account-policy.ts";
import {
  isSpecialistContinueHub,
  specialistContinueAssertionField,
  specialistContinueErrorPath,
  specialistContinueFlagsOn,
  specialistContinueMintPath,
  specialistContinueOriginAllowed,
  specialistContinueRelayForm,
  specialistContinueRestartForm,
  specialistContinueRestartPath,
  specialistContinueSignInPath,
  SPECIALIST_CONTINUE_HUBS,
  validSpecialistContinueNonce,
  type SpecialistContinueHub,
} from "./specialist-continue.ts";

const NO_STORE = { "Cache-Control": "no-store" };

export type SpecialistContinueAuthenticate = () => Promise<ProductionParent | null>;

function redirectSeeOther(request: Request, path: string): Response {
  return new Response(null, {
    status: 303,
    headers: { ...NO_STORE, Location: new URL(path, request.url).toString() },
  });
}

function signedOut(request: Request, next: string): Response {
  return redirectSeeOther(request, specialistContinueSignInPath(safeReturn(next)));
}

function failed(request: Request, reason: string): Response {
  return redirectSeeOther(request, specialistContinueErrorPath(reason));
}

async function readHub(request: Request): Promise<string> {
  const contentType = request.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    const payload = await request.json().catch(() => null);
    const body = payload && typeof payload === "object" ? payload as Record<string, unknown> : {};
    return typeof body.hub === "string" ? body.hub : "";
  }
  const raw = await request.text().catch(() => "");
  return new URLSearchParams(raw).get("hub") ?? "";
}

function verifiedParent(parent: ProductionParent | null): parent is ProductionParent {
  return Boolean(parent?.subject);
}

export async function handleSpecialistContinuePost(
  request: Request,
  env: Record<string, string | undefined>,
  authenticate: SpecialistContinueAuthenticate,
): Promise<Response> {
  if (!specialistContinueOriginAllowed(request, env)) {
    return failed(request, "specialist-handoff-origin");
  }
  const hubValue = await readHub(request);
  if (!isSpecialistContinueHub(hubValue)) {
    return failed(request, "specialist-handoff-hub");
  }
  const hub: SpecialistContinueHub = hubValue;
  if (!specialistContinueFlagsOn(env, hub)) {
    return failed(request, "specialist-handoff-disabled");
  }
  const parent = await authenticate();
  if (!verifiedParent(parent)) return signedOut(request, specialistContinueRestartPath(hub));
  if (!parent.emailVerified) return failed(request, "specialist-handoff-email");
  return new Response(null, {
    status: 303,
    headers: { ...NO_STORE, Location: SPECIALIST_CONTINUE_HUBS[hub].beginUrl },
  });
}

export async function handleSpecialistContinueGet(
  request: Request,
  env: Record<string, string | undefined>,
  authenticate: SpecialistContinueAuthenticate,
): Promise<Response> {
  const hubValue = new URL(request.url).searchParams.get("hub") ?? "";
  if (!isSpecialistContinueHub(hubValue)) {
    return failed(request, "specialist-handoff-hub");
  }
  const hub: SpecialistContinueHub = hubValue;
  if (!specialistContinueFlagsOn(env, hub)) {
    return failed(request, "specialist-handoff-disabled");
  }
  const parent = await authenticate();
  if (!verifiedParent(parent)) return signedOut(request, specialistContinueRestartPath(hub));
  if (!parent.emailVerified) return failed(request, "specialist-handoff-email");
  const restart = specialistContinueRestartForm(hub);
  return new Response(restart.html, { status: 200, headers: restart.headers });
}

export async function handleSpecialistContinueMint(
  request: Request,
  env: Record<string, string | undefined>,
  authenticate: SpecialistContinueAuthenticate,
  clock?: SpecialistMintClock,
): Promise<Response> {
  const url = new URL(request.url);
  const hubValue = url.searchParams.get("hub") ?? "";
  const nonce = url.searchParams.get("nonce") ?? "";
  if (!isSpecialistContinueHub(hubValue)) {
    return failed(request, "specialist-handoff-hub");
  }
  const hub: SpecialistContinueHub = hubValue;
  if (!specialistContinueFlagsOn(env, hub)) {
    return failed(request, "specialist-handoff-disabled");
  }
  if (!validSpecialistContinueNonce(nonce)) {
    return failed(request, "specialist-handoff-nonce");
  }
  const parent = await authenticate();
  if (!verifiedParent(parent)) return signedOut(request, specialistContinueMintPath(hub, nonce));
  if (!parent.emailVerified) return failed(request, "specialist-handoff-email");
  const now = clock?.now() ?? Date.now();
  if (!Number.isInteger(parent.sessionExpiresAt) || !(parent.sessionExpiresAt > now)) {
    return failed(request, "specialist-handoff-expired");
  }
  const gate = productionLinkingStatus(env);
  if (!gate.ok) return failed(request, "specialist-handoff-unavailable");
  const minted = mintProductionSpecialistAssertion({
    subject: parent.subject,
    email: parent.email,
    emailVerified: parent.emailVerified,
    nonceCookie: nonce,
    now,
    centralExp: parent.sessionExpiresAt,
    hub,
  }, gate.privatePkcs8);
  if (minted.status !== 200 || typeof minted.body.assertion !== "string" || typeof minted.body.signature !== "string") {
    if (minted.body.reason === "email_unverified") return failed(request, "specialist-handoff-email");
    if (minted.status === 401) return failed(request, "specialist-handoff-expired");
    return failed(request, "specialist-handoff-unavailable");
  }
  const relay = specialistContinueRelayForm(
    hub,
    specialistContinueAssertionField(minted.body.assertion, minted.body.signature),
    nonce,
  );
  return new Response(relay.html, { status: 200, headers: relay.headers });
}

export async function authenticateProductionSpecialistParent(): Promise<ProductionParent | null> {
  const { createMyTrustHubSupabaseClient } = await import("@/lib/supabase/server");
  const client = await createMyTrustHubSupabaseClient();
  if (!client) return null;
  const user = await client.auth.getUser();
  if (user.error || !user.data.user?.id) return null;
  let exp: unknown;
  try {
    const verified = await client.auth.getClaims();
    exp = verified.data?.claims?.exp;
  } catch {
    return null;
  }
  if (typeof exp !== "number" || !Number.isInteger(exp)) return null;
  const sessionExpiresAt = exp * 1000;
  const email = user.data.user.email ?? "";
  return {
    subject: user.data.user.id,
    email,
    emailVerified: Boolean(user.data.user.email_confirmed_at) && email.includes("@") && !email.includes(" "),
    sessionExpiresAt,
  };
}
