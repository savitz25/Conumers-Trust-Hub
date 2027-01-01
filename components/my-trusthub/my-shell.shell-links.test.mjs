import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import ts from 'typescript';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const dir = dirname(fileURLToPath(import.meta.url));
const root = resolve(dir, '../..');
const nodeRequire = createRequire(import.meta.url);
const shell = readFileSync(join(dir, 'my-shell.tsx'), 'utf8');
const css = readFileSync(join(dir, '../../app/my/my.css'), 'utf8');

const MOVE = 'https://www.movetrusthub.com/my-move';
const INSURANCE = 'https://www.insurancetrusthub.com/my-insurance';

function navBlock(source, className) {
  const start = source.indexOf(`className="${className}"`);
  const end = source.indexOf('</nav>', start);
  assert.ok(start >= 0 && end > start, className);
  return source.slice(start, end);
}

function navHtml(markup, className) {
  const start = markup.indexOf(`class="${className}"`);
  const end = markup.indexOf('</nav>', start);
  assert.ok(start >= 0 && end > start, className);
  return markup.slice(start, end);
}

function compileTsx(source, filename, mocks) {
  const output = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
    },
    fileName: filename,
  }).outputText;
  const compiled = { exports: {} };
  const context = vm.createContext({
    module: compiled,
    exports: compiled.exports,
    process,
    require: (name) => {
      if (Object.prototype.hasOwnProperty.call(mocks, name)) return mocks[name];
      if (name.startsWith('node:') || name === 'react' || name === 'react/jsx-runtime' || name === 'lucide-react') {
        return nodeRequire(name);
      }
      assert.fail(`unexpected import ${name} from ${filename}`);
    },
  });
  vm.runInContext(output, context, { filename });
  return compiled.exports;
}

function featureFlags(env) {
  const enabled = (value) => value?.trim().toLowerCase() === 'true';
  return {
    isMyTrustHubFeatureEnabled(key) {
      const master = enabled(env.MY_TRUSTHUB_ENABLED);
      if (key === 'MY_TRUSTHUB_ENABLED') return master;
      return master && enabled(env[key]);
    },
  };
}

function loadShell(source, filename, env) {
  const staticHtml = compileTsx(
    readFileSync(join(root, 'lib/my-trusthub/specialist-continue-static-html.ts'), 'utf8'),
    'lib/my-trusthub/specialist-continue-static-html.ts',
    { 'node:crypto': nodeRequire('node:crypto') },
  );
  const continueModule = compileTsx(
    readFileSync(join(root, 'lib/my-trusthub/specialist-continue.ts'), 'utf8'),
    'lib/my-trusthub/specialist-continue.ts',
    {
      'node:crypto': nodeRequire('node:crypto'),
      './specialist-continue-static-html.ts': staticHtml,
    },
  );
  return compileTsx(source, filename, {
    'next/link': {
      __esModule: true,
      default: function Link({ href, children, ...rest }) {
        return React.createElement('a', { href, ...rest }, children);
      },
    },
    '@/app/my/actions': { signOutAction: async () => {} },
    '@/lib/my-trusthub/feature-flags': featureFlags(env),
    '@/lib/my-trusthub/specialist-continue': continueModule,
  });
}

function renderShell(source, filename, env) {
  const previous = { ...process.env };
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('MY_TRUSTHUB_') || key.startsWith('ASK_')) delete process.env[key];
  }
  Object.assign(process.env, env);
  try {
    const loaded = loadShell(source, filename, env);
    return renderToStaticMarkup(
      React.createElement(loaded.MyTrustHubShell, { active: 'Home', email: 'person@example.com' }, 'content'),
    );
  } finally {
    for (const key of Object.keys(process.env)) {
      if (!(key in previous)) delete process.env[key];
    }
    Object.assign(process.env, previous);
  }
}

function mainShellSource() {
  const fixture = readFileSync(join(dir, 'my-shell.main.fixture.txt'), 'utf8');
  try {
    const live = execFileSync('git', ['show', 'origin/main:components/my-trusthub/my-shell.tsx'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    assert.equal(live, fixture, 'main shell fixture must match origin/main');
    return live;
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ERR_ASSERTION') throw error;
    return fixture;
  }
}

test('MyTrustHubShell renders static My Move and My Insurance links in both navs', () => {
  for (const className of ['myth-desktop-nav', 'myth-mobile-nav']) {
    const block = navBlock(shell, className);
    const mapAt = block.indexOf('visibleNav.map');
    const afterMap = block.slice(block.indexOf('))}', mapAt));
    assert.ok(mapAt >= 0);
    assert.match(afterMap, new RegExp(`<a href="${MOVE}">`));
    assert.match(afterMap, new RegExp(`<a href="${INSURANCE}">`));
    assert.equal(afterMap.includes('<Link'), false);
  }

  const mobile = navBlock(shell, 'myth-mobile-nav');
  assert.match(mobile, /<Truck aria-hidden="true" size=\{19\} \/>\s*My Move/);
  assert.match(mobile, /<Shield aria-hidden="true" size=\{19\} \/>\s*My Insurance/);

  const mobileRule = css.slice(css.indexOf('.myth-mobile-nav { position: fixed'));
  assert.match(mobileRule, /flex-wrap:\s*wrap/);
  assert.match(mobileRule, /overflow-x:\s*clip/);
  assert.match(mobileRule, /max-width:\s*25%/);
});

test('flags off render desktop and mobile menu HTML byte-identical to current main', () => {
  const mainSource = mainShellSource();
  const flagSets = [
    {},
    { MY_TRUSTHUB_ENABLED: 'true' },
    { MY_TRUSTHUB_SPECIALIST_HANDOFF_ENABLED: 'true', ASK_LENDER_HANDOFF_ENABLED: 'true' },
    { MY_TRUSTHUB_ENABLED: 'true', MY_TRUSTHUB_SPECIALIST_HANDOFF_ENABLED: 'true' },
    { MY_TRUSTHUB_ENABLED: 'true', ASK_LENDER_HANDOFF_ENABLED: 'true' },
    { MY_TRUSTHUB_ENABLED: 'false', MY_TRUSTHUB_SPECIALIST_HANDOFF_ENABLED: 'true', ASK_LENDER_HANDOFF_ENABLED: 'true' },
    { MY_TRUSTHUB_ENABLED: 'TRUE', MY_TRUSTHUB_SPECIALIST_HANDOFF_ENABLED: 'TRUE', ASK_LENDER_HANDOFF_ENABLED: 'TRUE' },
    { MY_TRUSTHUB_SPECIALIST_HANDOFF_ENABLED: 'true', ASK_SENIOR_HANDOFF_ENABLED: 'true' },
    { MY_TRUSTHUB_ENABLED: 'true', ASK_SENIOR_HANDOFF_ENABLED: 'true' },
    { MY_TRUSTHUB_ENABLED: 'false', MY_TRUSTHUB_SPECIALIST_HANDOFF_ENABLED: 'true', ASK_SENIOR_HANDOFF_ENABLED: 'true' },
    { MY_TRUSTHUB_ENABLED: 'TRUE', MY_TRUSTHUB_SPECIALIST_HANDOFF_ENABLED: 'TRUE', ASK_SENIOR_HANDOFF_ENABLED: 'TRUE' },
    { MY_TRUSTHUB_SPECIALIST_HANDOFF_ENABLED: 'true', ASK_INVESTOR_HANDOFF_ENABLED: 'true' },
    { MY_TRUSTHUB_ENABLED: 'true', ASK_INVESTOR_HANDOFF_ENABLED: 'true' },
    { MY_TRUSTHUB_ENABLED: 'false', MY_TRUSTHUB_SPECIALIST_HANDOFF_ENABLED: 'true', ASK_INVESTOR_HANDOFF_ENABLED: 'true' },
    { MY_TRUSTHUB_ENABLED: 'TRUE', MY_TRUSTHUB_SPECIALIST_HANDOFF_ENABLED: 'TRUE', ASK_INVESTOR_HANDOFF_ENABLED: 'TRUE' },
    { MY_TRUSTHUB_ENABLED: 'true', MY_TRUSTHUB_SPECIALIST_HANDOFF_ENABLED: 'true', ASK_SENIOR_HANDOFF_ENABLED: 'TRUE' },
    { MY_TRUSTHUB_ENABLED: 'true', MY_TRUSTHUB_SPECIALIST_HANDOFF_ENABLED: 'true', ASK_INVESTOR_HANDOFF_ENABLED: 'TRUE' },
  ];
  for (const env of flagSets) {
    const current = renderShell(shell, 'components/my-trusthub/my-shell.tsx', env);
    const main = renderShell(mainSource, 'origin-main-my-shell.tsx', env);
    assert.equal(navHtml(current, 'myth-desktop-nav'), navHtml(main, 'myth-desktop-nav'));
    assert.equal(navHtml(current, 'myth-mobile-nav'), navHtml(main, 'myth-mobile-nav'));
    assert.equal(current.includes('My Lending'), false);
    assert.equal(current.includes('My Senior'), false);
    assert.equal(current.includes('My Investor'), false);
    assert.equal(current.includes('/my/specialist-continue'), false);
  }
});

test('lender flags on keep desktop and mobile menu HTML byte-identical to current main', () => {
  const env = {
    MY_TRUSTHUB_ENABLED: 'true',
    MY_TRUSTHUB_SPECIALIST_HANDOFF_ENABLED: 'true',
    ASK_LENDER_HANDOFF_ENABLED: 'true',
  };
  const current = renderShell(shell, 'components/my-trusthub/my-shell.tsx', env);
  const main = renderShell(mainShellSource(), 'origin-main-my-shell.tsx', env);
  assert.equal(navHtml(current, 'myth-desktop-nav'), navHtml(main, 'myth-desktop-nav'));
  assert.equal(navHtml(current, 'myth-mobile-nav'), navHtml(main, 'myth-mobile-nav'));
});

test('all three flags on show My Lending as a POST form on desktop and mobile', () => {
  const env = {
    MY_TRUSTHUB_ENABLED: 'true',
    MY_TRUSTHUB_SPECIALIST_HANDOFF_ENABLED: 'true',
    ASK_LENDER_HANDOFF_ENABLED: 'true',
  };
  const markup = renderShell(shell, 'components/my-trusthub/my-shell.tsx', env);
  const desktop = navHtml(markup, 'myth-desktop-nav');
  const mobile = navHtml(markup, 'myth-mobile-nav');
  assert.match(desktop, /<form action="\/my\/specialist-continue" method="post">/);
  assert.match(desktop, /<input type="hidden" name="hub" value="lender"\/>/);
  assert.match(desktop, /My Lending/);
  assert.match(mobile, /<form action="\/my\/specialist-continue" method="post">/);
  assert.match(mobile, /My Lending/);
  assert.equal(markup.includes('My Senior'), false);
  assert.equal(markup.includes('My Investor'), false);
});

test('Senior and Investor flags independently show their POST forms on desktop and mobile', () => {
  const cases = [
    { flag: 'ASK_SENIOR_HANDOFF_ENABLED', hub: 'senior', label: 'My Senior', hidden: ['My Lending', 'My Investor'] },
    { flag: 'ASK_INVESTOR_HANDOFF_ENABLED', hub: 'investor', label: 'My Investor', hidden: ['My Lending', 'My Senior'] },
  ];
  for (const item of cases) {
    const env = {
      MY_TRUSTHUB_ENABLED: 'true',
      MY_TRUSTHUB_SPECIALIST_HANDOFF_ENABLED: 'true',
      [item.flag]: 'true',
    };
    const markup = renderShell(shell, 'components/my-trusthub/my-shell.tsx', env);
    const desktop = navHtml(markup, 'myth-desktop-nav');
    const mobile = navHtml(markup, 'myth-mobile-nav');
    assert.match(desktop, /<form action="\/my\/specialist-continue" method="post">/);
    assert.match(desktop, new RegExp(`<input type="hidden" name="hub" value="${item.hub}"\\/>`));
    assert.match(desktop, new RegExp(item.label));
    assert.match(mobile, /<form action="\/my\/specialist-continue" method="post">/);
    assert.match(mobile, new RegExp(item.label));
    for (const hidden of item.hidden) assert.equal(markup.includes(hidden), false, hidden);
  }
});

test('each hub flag on together shows My Lending, My Senior, and My Investor', () => {
  const env = {
    MY_TRUSTHUB_ENABLED: 'true',
    MY_TRUSTHUB_SPECIALIST_HANDOFF_ENABLED: 'true',
    ASK_LENDER_HANDOFF_ENABLED: 'true',
    ASK_SENIOR_HANDOFF_ENABLED: 'true',
    ASK_INVESTOR_HANDOFF_ENABLED: 'true',
  };
  const markup = renderShell(shell, 'components/my-trusthub/my-shell.tsx', env);
  const desktop = navHtml(markup, 'myth-desktop-nav');
  const mobile = navHtml(markup, 'myth-mobile-nav');
  for (const [hub, label] of [['lender', 'My Lending'], ['senior', 'My Senior'], ['investor', 'My Investor']]) {
    assert.match(desktop, new RegExp(`<input type="hidden" name="hub" value="${hub}"\\/>`));
    assert.match(desktop, new RegExp(label));
    assert.match(mobile, new RegExp(label));
  }
});
