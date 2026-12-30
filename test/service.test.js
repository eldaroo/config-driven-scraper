import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import test from 'node:test';
import { createApp } from '../src/app.js';
import { createPacer, forEachLimit } from '../src/flow.js';
import { JobQueue } from '../src/jobs.js';
import { exampleConfig, scrape, withFixture } from './helpers.js';

const API_KEY = 'test-key-test-key-test-key';

async function startService(t, { site = exampleConfig('shop.test'), run, ...limits }) {
  const jobs = new JobQueue({ run, maxConcurrent: 1, maxQueued: 1, timeoutMs: 30_000, ...limits });
  const app = createApp({ sites: new Map([[site.id, site]]), jobs, apiKey: API_KEY });
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  t.after(async () => {
    await jobs.stop();
    server.closeAllConnections();
    server.close();
  });
  const call = async (method, path, body, headers = { 'x-api-key': API_KEY }) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method,
      headers: { 'content-type': 'application/json', ...headers },
      body: body && (typeof body === 'string' ? body : JSON.stringify(body)),
    });
    return { status: response.status, body: await response.json() };
  };
  const finished = async (id) => {
    for (;;) {
      const { body } = await call('GET', `/status/${id}`);
      if (body.finished_at) return body;
      await sleep(50);
    }
  };
  return { call, finished, jobs };
}

const waitForAbort = (_site, { signal }) =>
  new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)));

test('every endpoint except /health needs the API key', async (t) => {
  const { call } = await startService(t, { run: waitForAbort });
  assert.equal((await call('GET', '/health', undefined, {})).status, 200);
  for (const [method, path] of [['GET', '/sites'], ['GET', '/jobs'], ['GET', '/status/x'], ['POST', '/scrape'], ['GET', '/nope']]) {
    assert.equal((await call(method, path, undefined, {})).status, 401, path);
    assert.equal((await call(method, path, undefined, { 'x-api-key': 'wrong' })).status, 401, path);
  }
  assert.equal((await call('GET', '/sites')).body[0].id, 'fixture-shop');
});

test('bad scrape requests are rejected', async (t) => {
  const { call, jobs } = await startService(t, { run: waitForAbort });
  const bad = [
    [{}, /sites/],
    ['{', /JSON/],
    [{ sites: [] }, /sites/],
    [{ sites: ['unknown'] }, /Unknown sites/],
    [{ sites: ['__proto__'] }, /Unknown sites/],
    [{ sites: ['fixture-shop'], urls: { 'fixture-shop': ['http://169.254.169.254/latest'] } }, /not part of/],
    [{ sites: ['fixture-shop'], urls: { 'fixture-shop': ['file:///etc/passwd'] } }, /not part of/],
    [{ sites: ['fixture-shop'], urls: { other: ['/a'] } }, /not requested/],
  ];
  for (const [body, expected] of bad) {
    const response = await call('POST', '/scrape', body);
    assert.equal(response.status, 400, JSON.stringify(body));
    assert.match(response.body.error, expected);
  }
  assert.equal(jobs.list().length, 0);
  assert.equal((await call('GET', '/status/unknown')).status, 404);
});

test('a job runs end to end over HTTP', async (t) => {
  const { host } = await withFixture(t);
  const site = exampleConfig(host);
  const { call, finished } = await startService(t, { site, run: (config, options) => scrape(config, host, options) });
  const created = await call('POST', '/scrape', { sites: [site.id], urls: { [site.id]: ['/category/mugs'] } });
  assert.equal(created.status, 202);
  const job = await finished(created.body.id);
  assert.equal(job.status, 'completed');
  assert.deepEqual(job.results[site.id].items.map((item) => item.sku), ['M-1', 'M-2']);
  const [summary] = (await call('GET', '/jobs')).body;
  assert.equal(summary.id, job.id);
  assert.equal(summary.results, undefined);
});

test('the queue is bounded and jobs time out', async (t) => {
  const { call, finished } = await startService(t, { run: waitForAbort, timeoutMs: 400 });
  const body = { sites: ['fixture-shop'] };
  const first = await call('POST', '/scrape', body);
  assert.equal(first.body.status, 'running');
  assert.equal((await call('POST', '/scrape', body)).body.status, 'queued');
  assert.equal((await call('POST', '/scrape', body)).status, 429);
  const job = await finished(first.body.id);
  assert.equal(job.status, 'failed');
  assert.match(job.results['fixture-shop'].error, /timed out after 400 ms/);
});

test('a run with problems and no items counts as failed', async (t) => {
  const run = async () => ({ items: [], problems: [{ url: 'x', message: 'HTTP 403' }] });
  const { call, finished } = await startService(t, { run });
  const { body } = await call('POST', '/scrape', { sites: ['fixture-shop'] });
  assert.equal((await finished(body.id)).status, 'failed');
});

test('forEachLimit and createPacer', async () => {
  let active = 0;
  let most = 0;
  await forEachLimit([1, 2, 3, 4, 5], 2, undefined, async () => {
    most = Math.max(most, ++active);
    await sleep(10);
    active--;
  });
  assert.equal(most, 2);

  const pace = createPacer(60);
  const started = Date.now();
  await Promise.all([pace(), pace(), pace()]);
  assert.ok(Date.now() - started >= 115);
});
