// House rules checked by code: no en or em dash anywhere in the repository,
// and no AI attribution line in any file.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './_helpers.js';

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === '.git' || e.name === 'node_modules') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

const files = walk(ROOT).filter((f) => !/\.(png|jpg|gif|ico)$/i.test(f));
const DASHES = new RegExp(['[\\u2013\\u2014]', '&' + 'mdash;', '&' + 'ndash;'].join('|'));
const ATTRIBUTION = new RegExp([['co', 'authored'].join('-'), ['generated', 'with'].join(' ')].join('|'), 'i');

test('no en dash or em dash in any file', () => {
  const bad = files.filter((f) => DASHES.test(fs.readFileSync(f, 'utf8')));
  assert.deepEqual(bad.map((f) => path.relative(ROOT, f)), []);
});

test('no AI attribution line in any file', () => {
  const bad = files.filter((f) => ATTRIBUTION.test(fs.readFileSync(f, 'utf8')));
  assert.deepEqual(bad.map((f) => path.relative(ROOT, f)), []);
});

test('package.json follows the shared rules', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.version, '0.1.0');
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.license, 'MIT');
  assert.equal(pkg.author, 'Kalmár Dániel');
  assert.equal(pkg.engines.node, '>=22.5');
  assert.equal(pkg.repository, 'github:kalmardani/codecage');
  assert.equal(pkg.dependencies, undefined);
  assert.equal(pkg.devDependencies, undefined);
  assert.match(fs.readFileSync(path.join(ROOT, 'LICENSE'), 'utf8'), /^MIT License\n\nCopyright \(c\) 2026 Kalmár Dániel\n/);
});
