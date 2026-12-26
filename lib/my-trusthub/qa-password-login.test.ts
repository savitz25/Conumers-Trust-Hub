import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  ASK_QA_SUPABASE_URL,
  PARENT_BACKEND,
  PARENT_ORIGIN,
  PROPOSED_ASK_QA_LOOPBACK_ORIGIN,
  passwordLoginSkipsCaptcha,
  type AccountEnv,
} from './account-policy.ts';
import { runAccountOperation, type AuthApi } from './account-service.ts';

const user = { id: '10000000-0000-4000-8000-000000000001', email: 'ordinary@example.test', email_confirmed_at: '2026-09-19T00:00:00Z', app_metadata: {} };

const production: AccountEnv = {
  MY_TRUSTHUB_ENABLED: 'true',
  MY_TRUSTHUB_ACCESS_MODE: 'public',
  MY_TRUSTHUB_AUTH_SECURITY_READY: 'true',
  NEXT_PUBLIC_MY_TRUSTHUB_TURNSTILE_SITE_KEY: 'fixture-key-not-a-provider-token',
  VERCEL_ENV: 'production',
  NEXT_PUBLIC_SITE_URL: PARENT_ORIGIN,
  NEXT_PUBLIC_MY_TRUSTHUB_SUPABASE_URL: PARENT_BACKEND,
};

const qa: AccountEnv = {
  MY_TRUSTHUB_ENABLED: 'true',
  MY_TRUSTHUB_ACCESS_MODE: 'public',
  MY_TRUSTHUB_NONPRODUCTION_APPROVED: 'true',
  NEXT_PUBLIC_SITE_URL: PROPOSED_ASK_QA_LOOPBACK_ORIGIN,
  NEXT_PUBLIC_MY_TRUSTHUB_SUPABASE_URL: ASK_QA_SUPABASE_URL,
  MY_TRUSTHUB_TEST_ORIGIN: PROPOSED_ASK_QA_LOOPBACK_ORIGIN,
  MY_TRUSTHUB_TEST_SUPABASE_URL: ASK_QA_SUPABASE_URL,
};

function form(extra: Record<string, string> = {}) {
  const data = new FormData();
  for (const [key, value] of Object.entries({ email: user.email, password: 'long fixture password', next: '/my/saved', ...extra })) data.set(key, value);
  return data;
}

function fixture() {
  const calls: { name: string; input?: unknown }[] = [];
  let current: typeof user | null = null;
  const api = {
    getUser: async () => ({ data: { user: current }, error: null }),
    getClaims: async () => ({ data: { claims: null }, error: null }),
    signUp: async (input: unknown) => { calls.push({ name: 'signUp', input }); return { data: { user, session: null }, error: null }; },
    signInWithPassword: async (input: unknown) => { calls.push({ name: 'login', input }); current = user; return { data: { user }, error: null }; },
    signInWithOtp: async (input: unknown) => { calls.push({ name: 'link', input }); return { error: null }; },
    resetPasswordForEmail: async (...input: unknown[]) => { calls.push({ name: 'recovery', input }); return { error: null }; },
    updateUser: async () => ({ data: { user: current }, error: null }),
    signOut: async () => { current = null; return { error: null }; },
  };
  return { api: api as unknown as AuthApi, calls };
}

test('production sign-in still requires the Turnstile site key', async () => {
  assert.equal(passwordLoginSkipsCaptcha(production), false);
  assert.equal(passwordLoginSkipsCaptcha({ ...production, NEXT_PUBLIC_MY_TRUSTHUB_TURNSTILE_SITE_KEY: undefined }), false);
  const missingKey = fixture();
  const blocked = await runAccountOperation('login', form(), missingKey.api, { ...production, NEXT_PUBLIC_MY_TRUSTHUB_TURNSTILE_SITE_KEY: undefined }, () => {});
  assert.match(blocked.error ?? '', /security verification is unavailable/i);
  assert.equal(missingKey.calls.length, 0);
  const missingToken = fixture();
  const challenged = await runAccountOperation('login', form(), missingToken.api, production, () => {});
  assert.match(challenged.error ?? '', /security check/i);
  assert.equal(missingToken.calls.length, 0);
});

test('ASK_QA password sign-in works only for the proposed loopback without a site key', async () => {
  assert.equal(passwordLoginSkipsCaptcha(qa), true);
  const signedIn = fixture();
  const result = await runAccountOperation('login', form(), signedIn.api, qa, () => {});
  assert.equal(result.completion, 'login');
  assert.equal(result.destination, '/my/saved');
  assert.equal(signedIn.calls.length, 1);
  assert.equal(signedIn.calls[0].name, 'login');
  assert.deepEqual(signedIn.calls[0].input, { email: user.email, password: 'long fixture password' });

  for (const operation of ['signup', 'link', 'recovery'] as const) {
    const blocked = fixture();
    const output = await runAccountOperation(operation, form({ confirmPassword: 'long fixture password' }), blocked.api, qa, () => {});
    assert.match(output.error ?? '', /security verification is unavailable/i);
    assert.equal(blocked.calls.length, 0);
  }
});

test('ASK_QA does not skip Turnstile for another origin, project, or a present site key', async () => {
  const wrongPort = {
    ...qa,
    NEXT_PUBLIC_SITE_URL: 'http://127.0.0.1:3000',
    MY_TRUSTHUB_TEST_ORIGIN: 'http://127.0.0.1:3000',
  };
  const localhost = {
    ...qa,
    NEXT_PUBLIC_SITE_URL: 'http://localhost:3410',
    MY_TRUSTHUB_TEST_ORIGIN: 'http://localhost:3410',
  };
  const otherProject = {
    ...qa,
    NEXT_PUBLIC_MY_TRUSTHUB_SUPABASE_URL: 'https://bbbbbbbbbbbbbbbbbbbb.supabase.co',
    MY_TRUSTHUB_TEST_SUPABASE_URL: 'https://bbbbbbbbbbbbbbbbbbbb.supabase.co',
  };
  const keyed = { ...qa, NEXT_PUBLIC_MY_TRUSTHUB_TURNSTILE_SITE_KEY: 'fixture-key-not-a-provider-token' };
  for (const env of [wrongPort, localhost, otherProject, keyed, { ...qa, VERCEL_ENV: 'production' }]) {
    assert.equal(passwordLoginSkipsCaptcha(env), false);
  }
  const keyedRun = fixture();
  const blocked = await runAccountOperation('login', form(), keyedRun.api, keyed, () => {});
  assert.match(blocked.error ?? '', /security check/i);
  assert.equal(keyedRun.calls.length, 0);
});

test('sign-in renders no Turnstile script when the QA password path omits the widget', () => {
  const formSource = readFileSync(new URL('../../components/my-trusthub/account-form.tsx', import.meta.url), 'utf8');
  const widgetSource = readFileSync(new URL('../../components/my-trusthub/turnstile-field.tsx', import.meta.url), 'utf8');
  const entrySource = readFileSync(new URL('../../components/my-trusthub/account-entry.tsx', import.meta.url), 'utf8');
  assert.equal(formSource.includes('challenges.cloudflare.com'), false);
  assert.match(widgetSource, /challenges\.cloudflare\.com\/turnstile\/v0\/api\.js/);
  assert.match(formSource, /captchaRequired && !siteKey/);
  assert.match(formSource, /passwordLoginWithoutCaptcha && !siteKey/);
  assert.match(entrySource, /passwordLoginSkipsCaptcha\(process\.env\)/);
});
