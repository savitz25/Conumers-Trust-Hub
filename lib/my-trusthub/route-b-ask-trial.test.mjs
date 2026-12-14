import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import ts from 'typescript';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const nodeRequire = createRequire(import.meta.url);
const read = (path) => readFileSync(resolve(root, path), 'utf8');

function compile(path, mocks = {}) {
  const source = ts.transpileModule(read(path), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const context = vm.createContext({
    exports: {},
    process,
    URL,
    require: (name) => {
      if (Object.prototype.hasOwnProperty.call(mocks, name)) return mocks[name];
      if (name.startsWith('node:')) return nodeRequire(name);
      assert.fail(`unexpected import ${name} from ${path}`);
    },
  });
  vm.runInContext(source, context, { filename: path });
  return context.exports;
}

const accountPolicy = compile('lib/my-trusthub/account-policy.ts');
const canaryAccess = compile('lib/my-trusthub/canary-access.ts', {
  'server-only': {},
  './account-policy': accountPolicy,
});
const savedProjectIds = compile('lib/my-trusthub/saved-project-ids.ts');
const adapterModule = compile('lib/my-trusthub/production-adapter.ts', {
  'server-only': {},
  '@/lib/my-trusthub/canary-access': canaryAccess,
  '@/lib/supabase/server': { createMyTrustHubSupabaseClient: async () => null },
  '@/lib/my-trusthub/saved-project-ids': savedProjectIds,
});

const sessionUser = {
  id: '10000000-0000-4000-8000-000000000001',
  email: 'ordinary@example.test',
  email_confirmed_at: '2026-09-19T00:00:00Z',
  app_metadata: { my_trusthub_canary: true },
};
const otherUserId = '20000000-0000-4000-8000-000000000002';

function withEnv(values, run) {
  const previous = new Map(Object.keys(values).map((key) => [key, process.env[key]]));
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  const finish = () => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
  try {
    const result = run();
    if (result && typeof result.then === 'function') return result.finally(finish);
    finish();
    return result;
  } catch (error) {
    finish();
    throw error;
  }
}

function clientFor(user, options = {}) {
  const upsertResults = options.upsertResults
    ?? [options.upsertResult ?? { data: null, error: null }];
  const writes = [];
  const rpcs = [];
  const client = {
    auth: { getUser: async () => ({ data: { user }, error: null }) },
    schema(name) {
      assert.equal(name, 'consumer');
      return {
        rpc(fn, args) {
          rpcs.push({ fn, args });
          if (options.rpc) return options.rpc(fn, args);
          throw new Error(`unexpected rpc ${fn}`);
        },
        from(table) {
          return {
            select() { throw new Error('profile insert must not select another row'); },
            upsert(row, upsertOptions) {
              const index = writes.length;
              writes.push({ table, row, options: upsertOptions });
              const result = upsertResults[Math.min(index, upsertResults.length - 1)];
              return {
                select(columns) {
                  writes[index].returning = columns;
                  return Promise.resolve(result);
                },
              };
            },
          };
        },
      };
    },
  };
  return { client, writes, rpcs, adapter: new adapterModule.ProductionMyTrustHubAdapter(client) };
}

const triggerDefaults = {
  p0_email_enabled: true,
  p1_digest_enabled: true,
  p2_digest_enabled: false,
  periodic_watch_summary_enabled: true,
  timezone: 'UTC',
  digest_time_local: '08:00:00',
  row_version: 1,
};

test('own profile insert writes only the signed-in user and repeats as a no-op request', async () => {
  await withEnv({
    MY_TRUSTHUB_ENABLED: 'true',
    MY_TRUSTHUB_ACCESS_MODE: 'internal',
    MY_TRUSTHUB_CANARY_USER_IDS: sessionUser.id,
  }, async () => {
    const { adapter, writes, rpcs } = clientFor(sessionUser);
    assert.equal(adapter.ensureOwnProfile.length, 0);
    await adapter.ensureOwnProfile();
    await adapter.ensureOwnProfile();
    assert.equal(writes.length, 2);
    assert.equal(rpcs.length, 0);
    for (const write of writes) {
      assert.equal(write.table, 'consumer_profiles');
      assert.equal(write.row.user_id, sessionUser.id);
      assert.equal(Object.keys(write.row).join(','), 'user_id');
      assert.equal(write.options.onConflict, 'user_id');
      assert.equal(write.options.ignoreDuplicates, true);
      assert.equal(write.returning, 'user_id');
      assert.equal(JSON.stringify(write).includes(otherUserId), false);
    }
  });
});

test('a newly created profile turns email off and leaves the other trigger defaults', async () => {
  await withEnv({
    MY_TRUSTHUB_ENABLED: 'true',
    MY_TRUSTHUB_ACCESS_MODE: 'internal',
    MY_TRUSTHUB_CANARY_USER_IDS: sessionUser.id,
  }, async () => {
    const { adapter, writes, rpcs } = clientFor(sessionUser, {
      upsertResults: [
        { data: [{ user_id: sessionUser.id }], error: null },
        { data: [], error: null },
      ],
      rpc(fn) {
        if (fn === 'get_notification_preferences') return Promise.resolve({ data: [triggerDefaults], error: null });
        if (fn === 'update_notification_preferences') return Promise.resolve({ data: 2, error: null });
        return Promise.resolve({ data: null, error: { message: `unexpected rpc ${fn}` } });
      },
    });
    await adapter.ensureOwnProfile();
    await adapter.ensureOwnProfile();
    assert.equal(writes.length, 2);
    assert.equal(rpcs.length, 2);
    assert.equal(rpcs[0].fn, 'get_notification_preferences');
    assert.equal(rpcs[1].fn, 'update_notification_preferences');
    const update = rpcs[1].args;
    assert.equal(update.p_p0_email_enabled, false);
    assert.equal(update.p_p1_digest_enabled, true);
    assert.equal(update.p_p2_digest_enabled, false);
    assert.equal(update.p_periodic_watch_summary_enabled, true);
    assert.equal(update.p_timezone, 'UTC');
    assert.equal(update.p_digest_time_local, '08:00:00');
    assert.equal(update.p_expected_row_version, 1);
    assert.match(update.p_idempotency_key, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    assert.equal(JSON.stringify(rpcs).includes(otherUserId), false);
  });
});

test('a failed email-preference update is reported and is not treated as success', async () => {
  await withEnv({
    MY_TRUSTHUB_ENABLED: 'true',
    MY_TRUSTHUB_ACCESS_MODE: 'internal',
    MY_TRUSTHUB_CANARY_USER_IDS: sessionUser.id,
  }, async () => {
    const { adapter, rpcs } = clientFor(sessionUser, {
      upsertResult: { data: [{ user_id: sessionUser.id }], error: null },
      rpc(fn) {
        if (fn === 'get_notification_preferences') return Promise.resolve({ data: [triggerDefaults], error: null });
        return Promise.resolve({ data: null, error: { code: '40001', message: 'PREFERENCES_STALE' } });
      },
    });
    await assert.rejects(() => adapter.ensureOwnProfile(), /PREFERENCES_STALE/);
    assert.equal(rpcs[1].fn, 'update_notification_preferences');
    assert.equal(rpcs[1].args.p_p0_email_enabled, false);
  });
});

test('a profile insert that returns another account does not change preferences', async () => {
  await withEnv({
    MY_TRUSTHUB_ENABLED: 'true',
    MY_TRUSTHUB_ACCESS_MODE: 'internal',
    MY_TRUSTHUB_CANARY_USER_IDS: sessionUser.id,
  }, async () => {
    const { adapter, rpcs } = clientFor(sessionUser, {
      upsertResult: { data: [{ user_id: otherUserId }], error: null },
    });
    await assert.rejects(() => adapter.ensureOwnProfile(), /unexpected account/);
    assert.equal(rpcs.length, 0);
  });
});

test('own profile insert refuses a missing session and surfaces a database refusal', async () => {
  await withEnv({
    MY_TRUSTHUB_ENABLED: 'true',
    MY_TRUSTHUB_ACCESS_MODE: 'internal',
    MY_TRUSTHUB_CANARY_USER_IDS: sessionUser.id,
  }, async () => {
    const signedOut = clientFor(null);
    await assert.rejects(() => signedOut.adapter.ensureOwnProfile(), /signed-in account/);
    assert.equal(signedOut.writes.length, 0);
    const refused = clientFor(sessionUser, { upsertResult: { data: null, error: { code: '42501', message: 'row-level security' } } });
    await assert.rejects(() => refused.adapter.ensureOwnProfile(), /42501/);
    assert.equal(refused.writes.length, 1);
    assert.equal(refused.writes[0].row.user_id, sessionUser.id);
  });
});

test('You page creates the profile before preferences and hides export, deletion, and internal wording', () => {
  const you = read('app/my/you/page.tsx');
  const ensureAt = you.indexOf('await adapter.ensureOwnProfile()');
  const preferencesAt = you.indexOf('adapter.getNotificationPreferences()');
  assert.ok(ensureAt > 0 && ensureAt < preferencesAt);
  assert.match(you, /isMyTrustHubFeatureEnabled\("MY_TRUSTHUB_EXPORT_ENABLED"\)/);
  assert.match(you, /isMyTrustHubFeatureEnabled\("MY_TRUSTHUB_DELETE_ENABLED"\)/);
  assert.match(you, /exportOn \? <div className="myth-form-row">/);
  assert.match(you, /deleteOn \? <div className="myth-danger-zone">/);
  assert.match(you, /mailto:\$\{BRAND\.email\}\?subject=/);
  assert.match(read('lib/brand.ts'), /email: 'hello@asktrusthub\.com'/);
  assert.match(you, /internalCanary \? <div><dt>Workspace access<\/dt><dd>Founder canary<\/dd><\/div> : null/);
  assert.match(you, /const emailOn = isMyTrustHubFeatureEnabled\("MY_TRUSTHUB_EMAIL_ENABLED"\)/);
  assert.match(you, /const preferences = emailOn \? await adapter\.getNotificationPreferences\(\) : null/);
  assert.match(you, /emailOn \? \(await Promise\.all\(\(await adapter\.listSavedEntities\(\)\)/);
  assert.match(you, /emailOn \? "Notification controls affect email delivery only; Watches and in-app Alerts remain separate\." : null/);
  assert.match(you, /internalCanary \? " Public signup is closed while this product is in its internal canary posture\." : ""/);
  const privacy = read('app/privacy/page.tsx');
  assert.match(privacy, /Last updated: December 13, 2026/);
  assert.match(privacy, /password or email-link sign-in records, session records, and security events\. Passwords are handled by our sign-in provider; we do not store them in readable form\./);
  assert.doesNotMatch(privacy, /passwordless authentication/);
  assert.match(privacy, /<h2>My TrustHub accounts<\/h2>/);
  assert.match(privacy, /stays in your browser on that device until you choose to add it to your account/);
  assert.match(privacy, /mailto:\$\{BRAND\.email\}/);
  const adapter = read('lib/my-trusthub/production-adapter.ts');
  const method = adapter.slice(adapter.indexOf('async ensureOwnProfile'), adapter.indexOf('async getNotificationPreferences'));
  assert.match(method, /from\("consumer_profiles"\)\.upsert/);
  assert.match(method, /\.select\("user_id"\)/);
  assert.match(method, /user_id: user\.id/);
  assert.match(method, /createdRows\.length === 0/);
  assert.match(method, /p0EmailEnabled: false/);
  assert.match(method, /updateNotificationPreferences/);
  assert.doesNotMatch(method, /process\.env|MY_TRUSTHUB_EMAIL_ENABLED\s*=/);
  const actions = read('app/my/actions.ts');
  assert.match(actions, /function requestExportAction\(\)[\s\S]{0,180}MY_TRUSTHUB_EXPORT_ENABLED/);
  assert.match(actions, /function requestDeletionConfirmationAction\(\)[\s\S]{0,180}MY_TRUSTHUB_DELETE_ENABLED/);
});

test('Saved and Project hide the internal canary form and wording outside internal mode', () => {
  const saved = read('app/my/saved/page.tsx');
  assert.match(saved, /const internalCanary = isMyTrustHubCanaryOnly\(\)/);
  assert.match(saved, /canSave && internalCanary \?/);
  assert.match(saved, /: canSave \? null :/);
  assert.match(saved, /Save the controlled canary entity\. Saving never starts a Watch\./);
  assert.match(saved, /Save a profile from its Trust Hub page\. Saving never starts a Watch\./);
  const project = read('app/my/projects/[projectId]/page.tsx');
  assert.match(project, /internalCanary \? "Add the controlled Saved entity below\." : "Save a profile from its Trust Hub page, then add it to this Project\."/);
  const home = read('app/my/page.tsx');
  assert.match(home, /canaryOnly\s*\?\s*"Internal canary access"/);
});

test('F-1 production proxy continues ordinary pages and does not answer 503', async () => {
  class NextResponse {
    constructor(_body, init) { this.status = init?.status ?? 200; this.kind = 'response'; }
    static next() { return { status: 200, kind: 'next' }; }
    static redirect(url, status) { return { status, kind: 'redirect', url: String(url) }; }
  }
  const proxy = compile('proxy.ts', {
    'next/server': { NextResponse },
    '@/lib/supabase/middleware': { refreshMyTrustHubSession: async () => ({ status: 200, kind: 'session' }) },
    '@/lib/network/published-state-path': { normalizedPublishedStatePath: () => null },
    '@/lib/my-trusthub/account-policy': accountPolicy,
  }).proxy;
  const request = (path, origin) => ({ nextUrl: { pathname: path, origin, search: '', clone() { return new URL(path, origin); } } });
  const production = {
    VERCEL_ENV: 'production',
    NEXT_PUBLIC_SITE_URL: 'https://www.asktrusthub.com',
    NEXT_PUBLIC_MY_TRUSTHUB_SUPABASE_URL: 'https://qvvxvbcdmbjzrgvwjatw.supabase.co',
    MY_TRUSTHUB_NONPRODUCTION_APPROVED: undefined,
    MY_TRUSTHUB_TEST_ORIGIN: undefined,
    MY_TRUSTHUB_TEST_SUPABASE_URL: undefined,
  };
  await withEnv(production, async () => {
    assert.ok(accountPolicy.accountRuntime(process.env));
    for (const path of ['/', '/my', '/my/sign-in', '/my/you', '/my/saved', '/contact']) {
      const result = await proxy(request(path, 'https://www.asktrusthub.com'));
      assert.notEqual(result.status, 503, path);
      assert.equal(result.kind, 'session', path);
    }
    const missingRuntime = { ...production, NEXT_PUBLIC_SITE_URL: undefined, NEXT_PUBLIC_MY_TRUSTHUB_SUPABASE_URL: undefined };
    await withEnv(missingRuntime, async () => {
      const result = await proxy(request('/my', 'https://www.asktrusthub.com'));
      assert.equal(result.kind, 'next');
      assert.notEqual(result.status, 503);
    });
    const redirected = await proxy(request('/my/sign-in', 'https://preview.example'));
    assert.equal(redirected.status, 308);
    assert.equal(redirected.kind, 'redirect');
  });
  await withEnv({
    VERCEL_ENV: 'preview',
    MY_TRUSTHUB_NONPRODUCTION_APPROVED: 'true',
    NEXT_PUBLIC_SITE_URL: 'https://ask-preview.example',
    NEXT_PUBLIC_MY_TRUSTHUB_SUPABASE_URL: 'https://preview-example.supabase.co',
    MY_TRUSTHUB_TEST_ORIGIN: 'https://ask-preview.example',
    MY_TRUSTHUB_TEST_SUPABASE_URL: 'https://preview-example.supabase.co',
  }, async () => {
    const blocked = await proxy(request('/my', 'https://other.example'));
    assert.equal(blocked.status, 503);
    const sameOrigin = await proxy(request('/', 'https://ask-preview.example'));
    assert.notEqual(sameOrigin.status, 503);
  });
});
