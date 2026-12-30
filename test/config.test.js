import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadSiteConfigs, resolveOnSite } from '../src/config.js';
import { loadSettings } from '../src/settings.js';
import { exampleConfig, simpleConfig } from './helpers.js';

test('the shipped configs are valid', () => {
  const sites = loadSiteConfigs(fileURLToPath(new URL('../configs', import.meta.url)));
  assert.deepEqual([...sites.keys()], ['fixture-shop']);
});

test('defaults are filled in', () => {
  const { limits } = simpleConfig('shop.test', { limits: undefined });
  assert.deepEqual(limits, { concurrency: 1, delay_ms: 1000, max_items: 10_000, attempts: 3 });
});

test('invalid configs are rejected with the path of the mistake', () => {
  const title = { from: 'text', selector: 'h2' };
  const cases = [
    [{ item_selector: undefined }, /item_selector/],
    [{ typo: true }, /typo/],
    [{ base_url: 'file:///etc/passwd' }, /base_url/],
    [{ fields: {} }, /at least one field/],
    [{ fields: { title: { ...title, transform: [{ type: 'match', pattern: '(' }] } } }, /valid regular expression/],
    [{ fields: { title: { ...title, transform: [{ type: 'eval', code: '1' }] } } }, /transform/],
    [{ limits: { concurrency: 50 } }, /concurrency/],
  ];
  for (const [change, expected] of cases) assert.throws(() => simpleConfig('shop.test', change), expected);
});

test('a login is given as variable names, never as a literal value', () => {
  const auth = {
    login_url: '/login',
    password_selector: '#p',
    submit_selector: 'button',
    success_selector: '.ok',
  };
  assert.throws(() => exampleConfig('shop.test', { auth: { ...auth, password: 'x' } }), /password/);
  assert.throws(() => exampleConfig('shop.test', { auth: { ...auth, password_env: 'not a name' } }), /environment variable/);
  assert.throws(
    () => exampleConfig('shop.test', { auth: { ...auth, password_env: 'P', username_selector: '#u' } }),
    /go together/,
  );
});

test('a broken file stops loading and is named', (t) => {
  const directory = mkdtempSync(path.join(tmpdir(), 'configs-'));
  t.after(() => rmSync(directory, { recursive: true }));
  writeFileSync(path.join(directory, 'broken.json'), '{');
  assert.throws(() => loadSiteConfigs(directory), /"broken"/);
});

test('links are resolved and kept on the site', () => {
  const site = simpleConfig('shop.test', { allowed_hosts: ['www.shop.test'] });
  assert.equal(resolveOnSite(site, '?page=2', 'http://shop.test/a'), 'http://shop.test/a?page=2');
  assert.equal(resolveOnSite(site, 'http://www.shop.test/b#top'), 'http://www.shop.test/b');
  for (const link of ['http://other.test/', '//other.test/x', 'http://shop.test:81/', 'http://shop.test@other.test/', 'file:///etc/passwd', 'javascript:alert(1)']) {
    assert.throws(() => resolveOnSite(site, link), /not part of/, link);
  }
});

test('settings need an API key and check their ranges', () => {
  const key = 'k'.repeat(24);
  assert.throws(() => loadSettings({}), /API_KEY is required/);
  assert.throws(() => loadSettings({ API_KEY: 'short' }), /24 characters/);
  assert.throws(() => loadSettings({ API_KEY: key, MAX_CONCURRENT_JOBS: '99' }), /MAX_CONCURRENT_JOBS/);
  const settings = loadSettings({ API_KEY: key, ALLOW_PRIVATE_HOSTS: 'a:1, b:2' });
  assert.deepEqual(settings.ALLOW_PRIVATE_HOSTS, ['a:1', 'b:2']);
  assert.equal(settings.HOST, '127.0.0.1');
});
