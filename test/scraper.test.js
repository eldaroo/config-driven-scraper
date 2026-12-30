import assert from 'node:assert/strict';
import test from 'node:test';
import { exampleConfig, scrape, simpleConfig, withFixture } from './helpers.js';

const paths = (fixture) => fixture.requests.map((request) => request.path);

test('the example config: login, category discovery, pagination, fields', async (t) => {
  const { fixture, host } = await withFixture(t);
  const progress = [];
  const result = await scrape(exampleConfig(host), host, { onProgress: (update) => progress.push(update) });

  assert.deepEqual(result.problems, []);
  assert.equal(result.pages, 3);
  assert.equal(result.incomplete_items, 0);
  const items = result.items.toSorted((a, b) => a.sku.localeCompare(b.sku));
  assert.deepEqual(items.map(({ sku, price, category }) => [sku, price, category]), [
    ['L-1', 12500.5, 'lamps'],
    ['L-2', 39900, 'lamps'],
    ['L-3', 9990, 'lamps'],
    ['M-1', 1200, 'mugs'],
    ['M-2', 3450, 'mugs'],
  ]);
  const { scraped_at: scrapedAt, ...lamp } = items[2];
  assert.ok(Date.parse(scrapedAt));
  assert.deepEqual(lamp, {
    title: 'Wall lamp',
    price: 9990,
    sku: 'L-3',
    image: `http://${host}/img/L-3-900.webp`,
    url: `http://${host}/p/L-3`,
    category: 'lamps',
    currency: 'ARS',
    source_url: `http://${host}/category/lamps?page=2`,
  });
  assert.deepEqual(progress.at(-1), { listings_done: 2, listings_total: 2, pages: 3, items: 5 });
  assert.ok(!paths(fixture).some((path) => path.startsWith('/img/')), 'images are not downloaded');
});

test('without the login the required price is reported as missing', async (t) => {
  const { host } = await withFixture(t);
  const result = await scrape(exampleConfig(host, { auth: undefined }), host);
  assert.equal(result.items.length, 5);
  assert.equal(result.incomplete_items, 5);
});

test('a failed login stops the run and does not reveal the password', async (t) => {
  const { host } = await withFixture(t);
  const env = { FIXTURE_USERNAME: 'demo', FIXTURE_PASSWORD: 'wrong-value' };
  await assert.rejects(scrape(exampleConfig(host), host, { env, pageTimeoutMs: 1000 }), (error) => {
    assert.equal(error.message, 'Fixture Shop: login failed');
    assert.ok(!JSON.stringify([error.stack, error.cause ?? null]).includes('wrong-value'));
    return true;
  });
});

test('a missing credential is named before anything is fetched', async (t) => {
  const { fixture, host } = await withFixture(t);
  await assert.rejects(scrape(exampleConfig(host), host, { env: {} }), /FIXTURE_USERNAME/);
  assert.equal(fixture.requests.length, 0);
});

test('temporary errors are retried, permanent ones are not', async (t) => {
  const hits = { flaky: 0, forbidden: 0, down: 0 };
  const { host } = await withFixture(t, {
    routes: {
      '/flaky': (_request, _response, html) =>
        ++hits.flaky < 3 ? html(503, 'busy') : html(200, '<li class="product"><h2>Finally</h2></li>'),
      '/forbidden': (_request, _response, html) => (hits.forbidden++, html(403, 'no')),
      '/down': (_request, _response, html) => (hits.down++, html(500, 'broken')),
    },
  });
  const site = simpleConfig(host, { start: { urls: ['/flaky', '/forbidden', '/down', '/gone'] } });
  const result = await scrape(site, host);
  assert.deepEqual(hits, { flaky: 3, forbidden: 1, down: 3 });
  assert.deepEqual(result.items.map((item) => item.title), ['Finally']);
  assert.deepEqual(result.problems.map((problem) => problem.message), ['HTTP 403', 'HTTP 500', 'Page not found']);
});

test('Retry-After is honoured', async (t) => {
  const times = [];
  const { host } = await withFixture(t, {
    routes: {
      '/limited': (_request, _response, html) =>
        times.push(Date.now()) < 2
          ? html(429, 'slow down', { 'retry-after': '2' })
          : html(200, '<li class="product"><h2>Item</h2></li>'),
    },
  });
  const result = await scrape(simpleConfig(host, { start: { urls: ['/limited'] } }), host);
  assert.equal(result.items.length, 1);
  assert.ok(times[1] - times[0] >= 1950, `waited ${times[1] - times[0]} ms`);
});

test('a page that never answers times out', async (t) => {
  const { host } = await withFixture(t, { routes: { '/hang': () => {} } });
  const site = simpleConfig(host, { start: { urls: ['/hang'] }, limits: { delay_ms: 0, attempts: 1 } });
  const result = await scrape(site, host, { pageTimeoutMs: 500 });
  assert.match(result.problems[0].message, /Timeout 500ms/);
});

test('a selector that matches nothing is a problem, not an empty result', async (t) => {
  const { host } = await withFixture(t);
  const result = await scrape(simpleConfig(host, { item_selector: '.renamed' }), host, { pageTimeoutMs: 500 });
  assert.match(result.problems[0].message, /No items matched/);
});

test('a redirect or next link to another host ends the listing', async (t) => {
  const other = await withFixture(t);
  const elsewhere = `http://${other.host}/category/mugs`;
  const { host } = await withFixture(t, {
    routes: {
      '/moved': (_request, response) => response.writeHead(302, { location: elsewhere }).end(),
      '/next': (_request, _response, html) =>
        html(200, `<li class="product"><h2>Item</h2></li><a class="next" href="${elsewhere}">Next</a>`),
    },
  });
  const site = simpleConfig(host, {
    start: { urls: ['/moved', '/next'] },
    pagination: { next_selector: 'a.next', max_pages: 5 },
  });
  const result = await scrape(site, host, { allowPrivateHosts: [host, other.host] });
  assert.deepEqual(result.items.map((item) => item.title), ['Item']);
  assert.match(result.problems[0].message, /Redirected off the site/);
  assert.match(result.problems[1].message, /not part of Simple/);
});

test('pagination stops on loops and at max_pages', async (t) => {
  const pageWithNext = (next) => (_request, _response, html) =>
    html(200, `<li class="product"><h2>Item</h2></li><a class="next" href="${next}">Next</a>`);
  let endless = 0;
  const { host } = await withFixture(t, {
    routes: {
      '/a': pageWithNext('/b'),
      '/b': pageWithNext('/a'),
      '/endless': (request, response, html) => pageWithNext(`/endless?p=${++endless}`)(request, response, html),
    },
  });
  const site = simpleConfig(host, {
    start: { urls: ['/a', '/endless'] },
    pagination: { next_selector: 'a.next', max_pages: 4 },
  });
  const result = await scrape(site, host);
  assert.equal(result.pages, 2 + 4);
  assert.equal(endless, 4);
});

test('concurrency and delay limits hold', async (t) => {
  let open = 0;
  let most = 0;
  const { fixture, host } = await withFixture(t, {
    routes: {
      '/slow': (_request, _response, html) => {
        most = Math.max(most, ++open);
        setTimeout(() => (open--, html(200, '<li class="product"><h2>Item</h2></li>')), 600);
      },
    },
  });
  const urls = Array.from({ length: 6 }, (_, i) => `/slow?n=${i}`);
  const site = simpleConfig(host, { start: { urls }, limits: { concurrency: 2, delay_ms: 150 } });
  const result = await scrape(site, host);
  assert.equal(result.items.length, 6);
  assert.equal(most, 2);
  const times = fixture.requests.filter(({ path }) => path.startsWith('/slow')).map(({ at }) => at);
  // Total spread, because the gap between two arrivals also depends on browser start-up time.
  assert.ok(times.at(-1) - times[0] >= 5 * 150 - 100);
});

test('max_items caps the result', async (t) => {
  const { host } = await withFixture(t);
  const result = await scrape(simpleConfig(host, { limits: { delay_ms: 0, max_items: 1 } }), host);
  assert.equal(result.items.length, 1);
});

test('aborting ends the run with the given reason', async (t) => {
  const { host } = await withFixture(t, { routes: { '/hang': () => {} } });
  const site = simpleConfig(host, { start: { urls: ['/hang'] } });
  const signal = AbortSignal.any([AbortSignal.timeout(1500)]);
  const started = Date.now();
  await assert.rejects(scrape(site, host, { signal, pageTimeoutMs: 20_000 }), { name: 'TimeoutError' });
  assert.ok(Date.now() - started < 10_000);
});
