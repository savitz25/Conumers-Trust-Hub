/**
 * Self-contained HTML for specialist-continue pages that cannot use the Next
 * document shell. Each response gets its own CSP nonce for inline style and
 * the auto-submit script.
 */
import { randomBytes } from "node:crypto";

export function specialistContinueHtmlNonce(): string {
  return randomBytes(16).toString("base64url");
}

export function escapeSpecialistContinueHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const RESTART_STYLE = [
  "body{margin:0;font-family:Georgia,\"Times New Roman\",serif;color:#173448;background:#f6f8f7}",
  "main{max-width:36rem;margin:12vh auto;padding:0 1.25rem}",
  "h1{margin:0 0 1rem;font-size:1.6rem;line-height:1.2;color:#102d43}",
  "p{margin:0.75rem 0 0;color:#5b6d78}",
  "button{min-height:44px;padding:0.65rem 1rem;border:0;border-radius:7px;background:#102d43;color:#fff;font:inherit;cursor:pointer}",
].join("");

export function specialistContinueRestartDocument(
  hub: string,
  label: string,
  origin: string,
): { html: string; headers: Record<string, string>; nonce: string } {
  const nonce = specialistContinueHtmlNonce();
  const safeHub = escapeSpecialistContinueHtml(hub);
  const safeLabel = escapeSpecialistContinueHtml(label);
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Continuing to ${safeLabel}…</title><style nonce="${nonce}">${RESTART_STYLE}</style></head><body><main><h1>Continuing to ${safeLabel}…</h1><form method="post" action="/my/specialist-continue"><input type="hidden" name="hub" value="${safeHub}"><button type="submit">Continuing to ${safeLabel}…</button><noscript><p>JavaScript is off. Use the button to continue.</p></noscript></form></main><script nonce="${nonce}">document.forms[0].submit()</script></body></html>`;
  return {
    html,
    nonce,
    headers: {
      "Cache-Control": "no-store",
      // strict-origin sends only scheme+host, never path or query. The restart
      // form POST needs a real Origin; no-referrer would send Origin:null.
      "Referrer-Policy": "strict-origin",
      "X-Content-Type-Options": "nosniff",
      "Content-Type": "text/html; charset=utf-8",
      // Chrome applies form-action to redirects after a form POST. The continue
      // handler 303s to that hub's begin URL, so form-action must allow the
      // exact origin this restart page will redirect to.
      "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; form-action 'self' ${origin}; frame-ancestors 'none'; base-uri 'none'`,
    },
  };
}
