/**
 * Ask UI allowlist for signed-in specialist continuation.
 * One table maps each hub to its production origin, flag, and menu label.
 *
 * Menu and route flags are exact "true":
 * MY_TRUSTHUB_ENABLED
 * MY_TRUSTHUB_SPECIALIST_HANDOFF_ENABLED
 * ASK_LENDER_HANDOFF_ENABLED
 * ASK_SENIOR_HANDOFF_ENABLED
 * ASK_INVESTOR_HANDOFF_ENABLED
 */
import { randomBytes } from "node:crypto";

export const ASK_PRODUCTION_ORIGIN = "https://www.asktrusthub.com";
export const LENDER_PRODUCTION_ORIGIN = "https://www.lendertrusthub.com";
export const SENIOR_PRODUCTION_ORIGIN = "https://www.seniortrusthub.com";
export const INVESTOR_PRODUCTION_ORIGIN = "https://www.investortrusthub.com";
export const LENDER_BEGIN_URL = "https://www.lendertrusthub.com/api/specialist-identity/begin?return=ask";
export const LENDER_ARRIVE_URL = "https://www.lendertrusthub.com/api/specialist-identity/arrive";
export const SENIOR_BEGIN_URL = "https://www.seniortrusthub.com/api/specialist-identity/begin?return=ask";
export const SENIOR_ARRIVE_URL = "https://www.seniortrusthub.com/api/specialist-identity/arrive";
export const INVESTOR_BEGIN_URL = "https://www.investortrusthub.com/api/specialist-identity/begin?return=ask";
export const INVESTOR_ARRIVE_URL = "https://www.investortrusthub.com/api/specialist-identity/arrive";

export const SPECIALIST_CONTINUE_HUBS = {
  lender: {
    origin: LENDER_PRODUCTION_ORIGIN,
    flag: "ASK_LENDER_HANDOFF_ENABLED",
    label: "My Lending",
    beginUrl: LENDER_BEGIN_URL,
    arriveUrl: LENDER_ARRIVE_URL,
    formActionOrigin: LENDER_PRODUCTION_ORIGIN,
  },
  senior: {
    origin: SENIOR_PRODUCTION_ORIGIN,
    flag: "ASK_SENIOR_HANDOFF_ENABLED",
    label: "My Senior",
    beginUrl: SENIOR_BEGIN_URL,
    arriveUrl: SENIOR_ARRIVE_URL,
    formActionOrigin: SENIOR_PRODUCTION_ORIGIN,
  },
  investor: {
    origin: INVESTOR_PRODUCTION_ORIGIN,
    flag: "ASK_INVESTOR_HANDOFF_ENABLED",
    label: "My Investor",
    beginUrl: INVESTOR_BEGIN_URL,
    arriveUrl: INVESTOR_ARRIVE_URL,
    formActionOrigin: INVESTOR_PRODUCTION_ORIGIN,
  },
} as const;

export type SpecialistContinueHub = keyof typeof SPECIALIST_CONTINUE_HUBS;

export const SPECIALIST_CONTINUE_HUB_ALLOWLIST = Object.keys(SPECIALIST_CONTINUE_HUBS) as SpecialistContinueHub[];

export function isSpecialistContinueHub(value: unknown): value is SpecialistContinueHub {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(SPECIALIST_CONTINUE_HUBS, value);
}

export function specialistContinueBeginUrl(hub: SpecialistContinueHub): string {
  return SPECIALIST_CONTINUE_HUBS[hub].beginUrl;
}

export function specialistContinueArriveUrl(hub: SpecialistContinueHub): string {
  return SPECIALIST_CONTINUE_HUBS[hub].arriveUrl;
}

export function askLenderHandoffMenuEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return specialistContinueFlagsOn(env, "lender");
}

export function specialistContinueMenuHubs(
  env: Record<string, string | undefined> = process.env,
): SpecialistContinueHub[] {
  return SPECIALIST_CONTINUE_HUB_ALLOWLIST.filter((hub) => specialistContinueFlagsOn(env, hub));
}

export function specialistContinueFlagsOn(
  env: Record<string, string | undefined>,
  hub: SpecialistContinueHub,
): boolean {
  return env.MY_TRUSTHUB_ENABLED === "true"
    && env.MY_TRUSTHUB_SPECIALIST_HANDOFF_ENABLED === "true"
    && env[SPECIALIST_CONTINUE_HUBS[hub].flag] === "true";
}

export function specialistContinueOriginAllowed(
  request: Request,
  env: Record<string, string | undefined>,
): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  if (origin === ASK_PRODUCTION_ORIGIN) return true;
  if (env.VERCEL_ENV === "production") return false;
  try {
    return origin === new URL(request.url).origin;
  } catch {
    return false;
  }
}

/** Query nonce: base64url of at least 32 bytes, no padding. */
export function validSpecialistContinueNonce(value: unknown): value is string {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) return false;
  try {
    const decoded = Buffer.from(value, "base64url");
    return decoded.length >= 32 && decoded.toString("base64url") === value;
  } catch {
    return false;
  }
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Signed mint material for the arrive form. Continuation returns assertion and
 * signature separately; hub consume needs both, so the assertion field
 * carries that pair as JSON.
 */
export function specialistContinueAssertionField(assertion: string, signature: string): string {
  return JSON.stringify({ assertion, signature });
}

export function specialistContinueRelayForm(hub: SpecialistContinueHub, assertionField: string, nonce: string): {
  html: string;
  headers: Record<string, string>;
} {
  const config = SPECIALIST_CONTINUE_HUBS[hub];
  const destination = config.arriveUrl;
  const formAction = config.formActionOrigin;
  if (destination !== `${config.origin}/api/specialist-identity/arrive` || formAction !== config.origin) {
    throw new Error("INVALID_RELAY");
  }
  const label = config.label;
  const nonceAttr = randomBytes(16).toString("base64url");
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Continuing to ${escapeHtml(label)}…</title></head><body><main><h1>Continuing to ${escapeHtml(label)}…</h1><form method="post" action="${escapeHtml(destination)}"><input type="hidden" name="assertion" value="${escapeHtml(assertionField)}"><input type="hidden" name="nonce" value="${escapeHtml(nonce)}"><noscript><button type="submit">Continuing to ${escapeHtml(label)}…</button></noscript></form></main><script nonce="${nonceAttr}">history.replaceState(null,"","/my/specialist-continue/mint?hub=${hub}");document.forms[0].submit()</script></body></html>`;
  return {
    html,
    headers: {
      "Cache-Control": "no-store",
      // strict-origin sends only scheme+host, never path or query, so the mint
      // nonce cannot leak through Referer. no-referrer would make Chrome POST
      // with Origin:null, which hub arrive rejects.
      "Referrer-Policy": "strict-origin",
      "X-Content-Type-Options": "nosniff",
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": `default-src 'none'; form-action ${formAction}; script-src 'nonce-${nonceAttr}'; frame-ancestors 'none'`,
    },
  };
}

export function specialistContinueErrorPath(reason: string): string {
  return `/my?error=${encodeURIComponent(reason)}`;
}

export function specialistContinueSignInPath(next: string): string {
  return `/my/sign-in?next=${encodeURIComponent(next)}`;
}

export function specialistContinueRestartPath(hub: SpecialistContinueHub): string {
  return `/my/specialist-continue?hub=${hub}`;
}

const RESTART_STYLE = "body{margin:0;font-family:system-ui,sans-serif;background:#fff;color:#111;line-height:1.5}main{max-width:32rem;margin:3rem auto;padding:0 1.25rem}h1{font-size:1.5rem;font-weight:600;margin:0 0 1rem}button{margin-top:.5rem;padding:.6rem 1rem;font:inherit;cursor:pointer}";

function specialistContinueHttpsOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.origin === value;
  } catch {
    return false;
  }
}

/**
 * Static post-sign-in restart page. Shared so later hubs can pass their own
 * label and origin. The form POSTs same-origin; the continue handler then 303s
 * to the hub begin URL, so form-action must allow both 'self' and hubOrigin.
 */
export function specialistContinueRestartPage(input: {
  hub: string;
  hubLabel: string;
  hubOrigin: string;
}): {
  html: string;
  headers: Record<string, string>;
} {
  if (!specialistContinueHttpsOrigin(input.hubOrigin)) {
    throw new Error("INVALID_RESTART");
  }
  const nonceAttr = randomBytes(16).toString("base64url");
  const hub = escapeHtml(input.hub);
  const label = escapeHtml(input.hubLabel);
  const nonce = escapeHtml(nonceAttr);
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Continuing to ${label}…</title><style nonce="${nonce}">${RESTART_STYLE}</style></head><body><main><h1>Continuing to ${label}…</h1><form method="post" action="/my/specialist-continue"><input type="hidden" name="hub" value="${hub}"><button type="submit">Continuing to ${label}…</button><noscript><p>Select the button to continue.</p></noscript></form></main><script nonce="${nonce}">document.forms[0].submit()</script></body></html>`;
  return {
    html,
    headers: {
      "Cache-Control": "no-store",
      // strict-origin sends only scheme+host, never path or query. The restart
      // form POST needs a real Origin; no-referrer would send Origin:null.
      "Referrer-Policy": "strict-origin",
      "X-Content-Type-Options": "nosniff",
      "Content-Type": "text/html; charset=utf-8",
      // Chrome applies form-action to redirects after a form POST. The continue
      // handler 303s to the hub begin URL, so form-action must allow that origin.
      "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonceAttr}'; style-src 'nonce-${nonceAttr}'; form-action 'self' ${input.hubOrigin}; frame-ancestors 'none'; base-uri 'none'`,
    },
  };
}

export function specialistContinueRestartForm(hub: SpecialistContinueHub): {
  html: string;
  headers: Record<string, string>;
} {
  const destination = SPECIALIST_CONTINUE_HUBS[hub];
  return specialistContinueRestartPage({
    hub,
    hubLabel: destination.label,
    hubOrigin: destination.formActionOrigin,
  });
}
