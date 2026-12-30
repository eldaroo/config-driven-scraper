import { readFileSync } from 'node:fs';
import { parseSiteConfig } from '../src/config.js';
import { scrapeSite } from '../src/scraper.js';
import { createFixtureSite } from '../fixture/site.js';

export const LOGIN = { FIXTURE_USERNAME: 'demo', FIXTURE_PASSWORD: 'demo' };

const example = JSON.parse(readFileSync(new URL('../configs/fixture-shop.json', import.meta.url), 'utf8'));

/** The example config from configs/, pointed at a fixture on a random port. */
export function exampleConfig(host, overrides = {}) {
  return parseSiteConfig('fixture-shop', { ...structuredClone(example), base_url: `http://${host}`, ...overrides });
}

/** A one-page config without login, for tests about a single behaviour. */
export function simpleConfig(host, overrides = {}) {
  return parseSiteConfig('simple', {
    name: 'Simple',
    base_url: `http://${host}`,
    start: { urls: ['/category/mugs'] },
    item_selector: 'li.product',
    fields: { title: { from: 'text', selector: 'h2', required: true } },
    limits: { delay_ms: 0, attempts: 3 },
    ...overrides,
  });
}

export async function withFixture(t, options) {
  const fixture = createFixtureSite(options);
  const host = await fixture.listen();
  t.after(() => fixture.close());
  return { fixture, host };
}

export const scrape = (site, host, options = {}) =>
  scrapeSite(site, { env: LOGIN, pageTimeoutMs: 3000, allowPrivateHosts: [host], ...options });
