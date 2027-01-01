/** Pure V2-2 policy. Environment is server-controlled; never pass client claims here. */
export type AccountEnv = Record<string, string | undefined>;
export type AccountUser = { id: string; email?: string; email_confirmed_at?: string; app_metadata?: Record<string, unknown> };
export const PARENT_ORIGIN = 'https://www.asktrusthub.com';
export const PARENT_BACKEND = 'https://qvvxvbcdmbjzrgvwjatw.supabase.co';
export const enabled = (value?: string) => value?.trim().toLowerCase() === 'true';
const list = (value?: string) => (value ?? '').split(',').map(v => v.trim().toLowerCase()).filter(Boolean);

export function accessMode(env: AccountEnv): 'internal' | 'invitation' | 'public' | 'closed' {
  const mode = env.MY_TRUSTHUB_ACCESS_MODE;
  if (!mode) return 'internal'; // No implicit public activation from the legacy canary toggle.
  return mode === 'internal' || mode === 'invitation' || mode === 'public' ? mode : 'closed';
}
/**
 * Password sign-in for an already-approved isolated preview or local dev pair.
 * Production and an unset VERCEL_ENV ignore the flag. It does not open signup,
 * email delivery, or the My TrustHub workspace master gate.
 */
export function previewAccountAccess(env: AccountEnv): boolean {
  if (env.VERCEL_ENV !== 'preview' && env.VERCEL_ENV !== 'development') return false;
  if (!enabled(env.MY_TRUSTHUB_PREVIEW_ACCOUNT_ACCESS)) return false;
  return accountRuntime(env) !== null;
}

export function accountSignInEnabled(env: AccountEnv): boolean {
  return enabled(env.MY_TRUSTHUB_ENABLED) || previewAccountAccess(env);
}

/** Login can use preview account access. Every other account form still requires the master gate. */
export function accountFormAvailable(operation: 'signup' | 'login' | 'link' | 'recovery' | 'password', env: AccountEnv): boolean {
  if (!accountRuntime(env)) return false;
  if (isolatedSaveAccount(env) && operation !== 'login') return false;
  if (operation === 'login') return accountSignInEnabled(env);
  return enabled(env.MY_TRUSTHUB_ENABLED);
}
/** The isolated V2-3 packet admits existing password users only. In particular,
 * the workspace master flag must not activate Auth-provider email operations. */
export function isolatedSaveAccount(env: AccountEnv): boolean {
  return env.VERCEL_ENV === 'preview' && env.MY_TRUSTHUB_V23_PROFILE_SAVE_ENABLED === 'true';
}

export function admitted(user: AccountUser | null, env: AccountEnv): boolean {
  if (!accountSignInEnabled(env) || !user?.email_confirmed_at) return false;
  const mode = accessMode(env);
  // Preview account access never widens to every confirmed user. Public admission
  // still requires the master gate.
  if (mode === 'public') return enabled(env.MY_TRUSTHUB_ENABLED);
  if (mode === 'closed') return false;
  const prefix = mode === 'internal' ? 'MY_TRUSTHUB_CANARY' : 'MY_TRUSTHUB_INVITED';
  const eligible = list(env[`${prefix}_USER_IDS`]).includes(user.id.toLowerCase()) ||
    list(env[`${prefix}_EMAILS`]).includes((user.email ?? '').toLowerCase());
  return eligible && (mode !== 'internal' || user.app_metadata?.my_trusthub_canary === true);
}
export function registrationAllowed(email: string, env: AccountEnv): boolean {
  if (!enabled(env.MY_TRUSTHUB_ENABLED) || !enabled(env.MY_TRUSTHUB_SIGNUP_ENABLED)) return false;
  return accessMode(env) === 'public' || (accessMode(env) === 'invitation' && list(env.MY_TRUSTHUB_INVITED_EMAILS).includes(email.toLowerCase()));
}
/** Whether public entry points should advertise the registration route. */
export function registrationInvitationAvailable(env: AccountEnv): boolean {
  if (isolatedSaveAccount(env)) return false;
  if (!enabled(env.MY_TRUSTHUB_ENABLED) || !enabled(env.MY_TRUSTHUB_SIGNUP_ENABLED)) return false;
  const mode = accessMode(env);
  return mode === 'public' || (mode === 'invitation' && list(env.MY_TRUSTHUB_INVITED_EMAILS).length > 0);
}
export function emailRequestAllowed(email: string, env: AccountEnv): boolean {
  if (!enabled(env.MY_TRUSTHUB_ENABLED)) return false;
  const mode = accessMode(env);
  if (mode === 'public') return true;
  if (mode === 'closed') return false;
  const prefix = mode === 'internal' ? 'MY_TRUSTHUB_CANARY' : 'MY_TRUSTHUB_INVITED';
  // IDs cannot be looked up anonymously. Existing-user-only links may be sent;
  // verified session admission still enforces exact eligibility after exchange.
  return list(env[`${prefix}_EMAILS`]).includes(email.toLowerCase()) || list(env[`${prefix}_USER_IDS`]).length > 0;
}
function originOnly(raw?: string): string | null {
  if (!raw || raw !== raw.trim()) return null;
  try {
    const u = new URL(raw);
    if (u.username || u.password || u.search || u.hash || u.pathname !== '/') return null;
    // DNS treats a trailing dot as the same host. Do not let a textual alias of
    // the production project pass the isolated-pair exclusion below.
    if (u.hostname.endsWith('.')) return null;
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
    return u.protocol === 'https:' || (u.protocol === 'http:' && local) ? u.origin : null;
  } catch { return null; }
}
export function accountRuntime(env: AccountEnv): { origin: string; backend: string } | null {
  const origin = originOnly(env.NEXT_PUBLIC_SITE_URL);
  const backend = originOnly(env.NEXT_PUBLIC_MY_TRUSTHUB_SUPABASE_URL);
  if (!origin || !backend) return null;
  if (env.VERCEL_ENV === 'production') return origin === PARENT_ORIGIN && backend === PARENT_BACKEND ? { origin, backend } : null;
  if (!enabled(env.MY_TRUSTHUB_NONPRODUCTION_APPROVED) || backend === PARENT_BACKEND ||
      /(^|\.)((ask|consumers)trusthub\.com)$/.test(new URL(origin).hostname)) return null;
  if (origin !== originOnly(env.MY_TRUSTHUB_TEST_ORIGIN) || backend !== originOnly(env.MY_TRUSTHUB_TEST_SUPABASE_URL)) return null;
  return { origin, backend };
}
/**
 * Eligible sign-in goes to the validated workspace path. Password setup stays
 * on its own screen. A sign-out that could not be confirmed stays on sign-in
 * so the retry warning remains. Signup, email link, and recovery stay put.
 * Ineligible or unsigned sessions are not sent into the workspace.
 */
export function admittedWorkspaceRedirect(
  operation: 'signup' | 'login' | 'link' | 'recovery' | 'password',
  user: AccountUser | null,
  env: AccountEnv,
  next: string,
  signOutUnconfirmed: boolean,
): string | null {
  if (operation !== 'login' || signOutUnconfirmed) return null;
  if (!admitted(user, env)) return null;
  return next;
}
function safeSpecialistContinueReturn(decoded: string): string | null {
  if (/[\\\s#%\u0000-\u001f]/.test(decoded) || decoded.startsWith('//') || decoded.includes('://')) return null;
  const u = new URL(decoded, PARENT_ORIGIN);
  if (u.origin !== PARENT_ORIGIN || u.hash || u.username || u.password) return null;
  if (u.pathname === '/my/specialist-continue') {
    if ([...u.searchParams.keys()].join(',') !== 'hub' || u.searchParams.get('hub') !== 'lender') return null;
    return '/my/specialist-continue?hub=lender';
  }
  if (u.pathname === '/my/specialist-continue/mint') {
    const keys = [...u.searchParams.keys()].sort().join(',');
    const nonce = u.searchParams.get('nonce') ?? '';
    if (keys !== 'hub,nonce' || u.searchParams.get('hub') !== 'lender') return null;
    if (!/^[A-Za-z0-9_-]+$/.test(nonce)) return null;
    try {
      const padded = nonce.replace(/-/g, '+').replace(/_/g, '/');
      const decodedNonce = atob(padded + '='.repeat((4 - (padded.length % 4)) % 4));
      if (decodedNonce.length < 32) return null;
    } catch {
      return null;
    }
    return `/my/specialist-continue/mint?hub=lender&nonce=${nonce}`;
  }
  return null;
}
/** Paths only: no research, opaque handoff tokens or arbitrary query payloads. */
export function safeReturn(value: unknown): string {
  if (typeof value !== 'string' || value.length > 300 || !value.startsWith('/') || value.startsWith('//')) return '/my';
  try {
    const decoded = decodeURIComponent(value);
    if (/[\\\s#%\u0000-\u001f]/.test(decoded) || decoded.startsWith('//')) return '/my';
    const specialist = safeSpecialistContinueReturn(decoded);
    if (specialist) return specialist;
    if (decoded.includes('?')) return '/my';
    const u = new URL(decoded, PARENT_ORIGIN);
    if (u.origin !== PARENT_ORIGIN) return '/my';
    const path = u.pathname;
    if (['/my', '/my/saved', '/my/projects', '/my/you', '/my/profile-save', '/my/hubs/move'].includes(path)) return path;
    if (/^\/my\/(projects|sessions)\/[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(path)) return path;
  } catch { /* malformed input is not a destination */ }
  return '/my';
}
export function captchaState(env: AccountEnv, token: string): 'ready' | 'missing' | 'unconfigured' {
  if (!env.NEXT_PUBLIC_MY_TRUSTHUB_TURNSTILE_SITE_KEY?.trim()) return 'unconfigured';
  return token && token.length <= 4096 ? 'ready' : 'missing';
}

/** Proposed dual-hub loopback. Not a dashboard approval. */
export const ASK_QA_SUPABASE_URL = 'https://rhnqsgnxllxuiemqwjwr.supabase.co';
export const PROPOSED_ASK_QA_LOOPBACK_ORIGIN = 'http://127.0.0.1:3410';

/**
 * Password sign-in may omit Turnstile only for the explicit ASK_QA loopback pair
 * when the site key is unset. Production and every other project still fail closed.
 */
export function passwordLoginSkipsCaptcha(env: AccountEnv): boolean {
  if (env.VERCEL_ENV === 'production') return false;
  if (env.NEXT_PUBLIC_MY_TRUSTHUB_TURNSTILE_SITE_KEY?.trim()) return false;
  const runtime = accountRuntime(env);
  if (!runtime) return false;
  if (runtime.backend !== ASK_QA_SUPABASE_URL) return false;
  return runtime.origin === PROPOSED_ASK_QA_LOOPBACK_ORIGIN;
}
export function recentVerifiedAuthentication(claims: Record<string, unknown> | null, userId: string, now = Date.now()): boolean {
  if (!claims || claims.sub !== userId || !Array.isArray(claims.amr)) return false;
  return claims.amr.some((entry: unknown) => {
    if (!entry || typeof entry !== 'object') return false;
    const { method, timestamp } = entry as { method?: string; timestamp?: number };
    return ['password', 'otp', 'magiclink', 'recovery'].includes(method ?? '') && typeof timestamp === 'number' &&
      timestamp * 1000 <= now && now - timestamp * 1000 < 10 * 60 * 1000;
  });
}
