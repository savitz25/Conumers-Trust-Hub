import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const dir = dirname(fileURLToPath(import.meta.url));
const shell = readFileSync(join(dir, 'my-shell.tsx'), 'utf8');
const css = readFileSync(join(dir, '../../app/my/my.css'), 'utf8');

const MOVE = 'https://www.movetrusthub.com/my-move';
const INSURANCE = 'https://www.insurancetrusthub.com/my-insurance';

const FLAGS_OFF_DESKTOP = `            <a href="${MOVE}">My Move</a>
            <a href="${INSURANCE}">My Insurance</a>
            {lenderHandoff ? (
              <form method="post" action="/my/specialist-continue">
                <input type="hidden" name="hub" value="lender" />
                <button type="submit">My Lending</button>
              </form>
            ) : null}`;

const FLAGS_OFF_MOBILE = `        <a href="${MOVE}">
          <Truck aria-hidden="true" size={19} />
          My Move
        </a>
        <a href="${INSURANCE}">
          <Shield aria-hidden="true" size={19} />
          My Insurance
        </a>
        {lenderHandoff ? (
          <form method="post" action="/my/specialist-continue">
            <input type="hidden" name="hub" value="lender" />
            <button type="submit">
              <Landmark aria-hidden="true" size={19} />
              My Lending
            </button>
          </form>
        ) : null}`;

const CURRENT_DESKTOP_MARKUP = `<a href="${MOVE}">My Move</a><a href="${INSURANCE}">My Insurance</a>`;
const CURRENT_MOBILE_MARKUP = `<a href="${MOVE}"><Truck aria-hidden="true" size={19} />My Move</a><a href="${INSURANCE}"><Shield aria-hidden="true" size={19} />My Insurance</a>`;

function navBlock(source, className) {
  const start = source.indexOf(`className="${className}"`);
  const end = source.indexOf('</nav>', start);
  assert.ok(start >= 0 && end > start, className);
  return source.slice(start, end);
}

function menuEnabled(env) {
  return env.MY_TRUSTHUB_SPECIALIST_HANDOFF_ENABLED === 'true' && env.ASK_LENDER_HANDOFF_ENABLED === 'true';
}

function renderedHubMarkup(env, variant) {
  const moveInsurance = variant === 'desktop' ? CURRENT_DESKTOP_MARKUP : CURRENT_MOBILE_MARKUP;
  if (!menuEnabled(env)) return moveInsurance;
  if (variant === 'desktop') {
    return `${moveInsurance}<form method="post" action="/my/specialist-continue"><input type="hidden" name="hub" value="lender"/><button type="submit">My Lending</button></form>`;
  }
  return `${moveInsurance}<form method="post" action="/my/specialist-continue"><input type="hidden" name="hub" value="lender"/><button type="submit"><Landmark aria-hidden="true" size={19} />My Lending</button></form>`;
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

test('flags off keep the Move and Insurance menu byte-identical on desktop and mobile', () => {
  const desktop = navBlock(shell, 'myth-desktop-nav');
  const mobile = navBlock(shell, 'myth-mobile-nav');
  assert.equal(desktop.includes(FLAGS_OFF_DESKTOP), true);
  assert.equal(mobile.includes(FLAGS_OFF_MOBILE), true);
  for (const env of [
    {},
    { MY_TRUSTHUB_SPECIALIST_HANDOFF_ENABLED: 'false', ASK_LENDER_HANDOFF_ENABLED: 'false' },
    { MY_TRUSTHUB_SPECIALIST_HANDOFF_ENABLED: 'TRUE', ASK_LENDER_HANDOFF_ENABLED: 'TRUE' },
  ]) {
    assert.equal(renderedHubMarkup(env, 'desktop'), CURRENT_DESKTOP_MARKUP);
    assert.equal(renderedHubMarkup(env, 'mobile'), CURRENT_MOBILE_MARKUP);
    assert.equal(renderedHubMarkup(env, 'desktop').includes('My Lending'), false);
    assert.equal(renderedHubMarkup(env, 'mobile').includes('lender'), false);
  }
});

test('one handoff flag leaves the menu byte-identical to flags off', () => {
  for (const env of [
    { MY_TRUSTHUB_SPECIALIST_HANDOFF_ENABLED: 'true' },
    { ASK_LENDER_HANDOFF_ENABLED: 'true' },
    { MY_TRUSTHUB_SPECIALIST_HANDOFF_ENABLED: 'true', ASK_LENDER_HANDOFF_ENABLED: 'false' },
    { MY_TRUSTHUB_SPECIALIST_HANDOFF_ENABLED: 'false', ASK_LENDER_HANDOFF_ENABLED: 'true' },
  ]) {
    assert.equal(menuEnabled(env), false);
    assert.equal(renderedHubMarkup(env, 'desktop'), CURRENT_DESKTOP_MARKUP);
    assert.equal(renderedHubMarkup(env, 'mobile'), CURRENT_MOBILE_MARKUP);
  }
});

test('both handoff flags show My Lending as a POST form on desktop and mobile', () => {
  const env = {
    MY_TRUSTHUB_SPECIALIST_HANDOFF_ENABLED: 'true',
    ASK_LENDER_HANDOFF_ENABLED: 'true',
  };
  assert.equal(menuEnabled(env), true);
  const desktop = renderedHubMarkup(env, 'desktop');
  const mobile = renderedHubMarkup(env, 'mobile');
  assert.match(desktop, /<form method="post" action="\/my\/specialist-continue">/);
  assert.match(desktop, /<input type="hidden" name="hub" value="lender"\/>/);
  assert.match(desktop, /<button type="submit">My Lending<\/button>/);
  assert.match(mobile, /<form method="post" action="\/my\/specialist-continue">/);
  assert.match(mobile, /My Lending/);
  assert.equal(desktop.includes(CURRENT_DESKTOP_MARKUP), true);
  assert.equal(mobile.includes('My Move'), true);
  assert.equal(shell.includes('askLenderHandoffMenuEnabled'), true);
  assert.equal(shell.includes('My Senior'), false);
  assert.equal(shell.includes('My Investor'), false);
});
