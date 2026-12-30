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

function navBlock(source, className) {
  const start = source.indexOf(`className="${className}"`);
  const end = source.indexOf('</nav>', start);
  assert.ok(start >= 0 && end > start, className);
  return source.slice(start, end);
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
