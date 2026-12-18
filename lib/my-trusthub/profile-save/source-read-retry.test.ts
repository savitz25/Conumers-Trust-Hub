import assert from 'node:assert/strict';
import test from 'node:test';
import { generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { RuntimeError } from './runtime.ts';
import { SourceChannel } from './source-channel.ts';
import { profileSaveDiagnostic, retryBusyRead, SourceBusyError } from './source-read-retry.ts';

const options = (now = () => 0, deadline = 100_000) => {
  const waits: number[] = [];
  return { waits, sleep: async (ms: number) => { waits.push(ms); }, jitter: () => 50, now, deadline };
};

test('a busy read waits, then succeeds, and a refusal is not retried', async () => {
  let reads = 0;
  const clock = options();
  const value = await retryBusyRead(async () => { reads++; if (reads < 3) throw new SourceBusyError(); return 'snapshot'; }, clock);
  assert.equal(value, 'snapshot');
  assert.equal(reads, 3);
  assert.deepEqual(clock.waits, [350, 650]);
  let refused = 0;
  await assert.rejects(retryBusyRead(async () => { refused++; throw new RuntimeError('unauthorized'); }, options()), (error: unknown) => error instanceof RuntimeError && error.code === 'unauthorized');
  assert.equal(refused, 1);
});

test('three busy reads stop, and a read does not wait past the continuation deadline', async () => {
  let reads = 0;
  await assert.rejects(retryBusyRead(async () => { reads++; throw new SourceBusyError(); }, options()), (error: unknown) => error instanceof SourceBusyError);
  assert.equal(reads, 3);
  let late = 0;
  await assert.rejects(retryBusyRead(async () => { late++; throw new SourceBusyError(); }, options(() => 0, 200)), (error: unknown) => error instanceof SourceBusyError);
  assert.equal(late, 1);
});

test('the confirmation diagnostic records only the closed fields', () => {
  const lines: string[] = [];
  const warn = console.warn;
  console.warn = (line?: unknown) => { lines.push(String(line)); };
  try {
    const secret = 'person@example.com caraway-moving-inc ' + 'c'.repeat(43);
    profileSaveDiagnostic(new Request('https://www.asktrusthub.com/my/profile-save', {
      headers: { 'x-vercel-id': 'busy-read-0001' },
    }), 'source', new SourceBusyError());
    profileSaveDiagnostic(new Request('https://www.asktrusthub.com/my/profile-save', {
      headers: { 'x-vercel-id': secret },
    }), 'source', new Error(secret));
    const busy = JSON.parse(lines[0]);
    assert.deepEqual(Object.keys(busy).sort(), ['action', 'code', 'event', 'requestId']);
    assert.equal(busy.code, 'busy');
    assert.equal(busy.requestId, 'busy-read-0001');
    const hidden = JSON.parse(lines[1]);
    assert.equal(hidden.requestId, 'none');
    assert.equal(hidden.code, 'unknown');
    assert.doesNotMatch(lines.join('\n'), /@|caraway/);
  } finally { console.warn = warn; }
});

test('only the continuation read is retried, and a busy Move response is not fetched again by the channel', async () => {
  const browser = readFileSync(new URL('./browser.ts', import.meta.url), 'utf8');
  assert.equal(browser.split('retryBusyRead(').length - 1, 1);
  assert.match(browser, /retryBusyRead\(\(\)=>b\.source\(request,continuationRef\)/);
  const pair = generateKeyPairSync('ed25519');
  const key = { kid: 'fixture-only', pem: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() };
  let calls = 0;
  const channel = new SourceChannel(key, undefined, async () => { calls++; return Response.json({ ok: false, error: 'busy' }, { status: 503 }); });
  await assert.rejects(channel.call({ action: 'source', continuationRef: 'c'.repeat(43) }, 'source:read', 'b'.repeat(43)), (error: unknown) => error instanceof SourceBusyError);
  assert.equal(calls, 1);
  const denied = new SourceChannel(key, undefined, async () => { calls++; return Response.json({ ok: false, error: 'unauthorized' }, { status: 403 }); });
  await assert.rejects(denied.call({ action: 'source', continuationRef: 'c'.repeat(43) }, 'source:read', 'b'.repeat(43)), (error: unknown) => error instanceof RuntimeError && error.code === 'unavailable');
  assert.equal(calls, 2);
});
