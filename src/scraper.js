import { chromium } from 'playwright';
import { resolveOnSite } from './config.js';
import { buildItem, readItems } from './extract.js';
import { createPacer, forEachLimit, PermanentError, retry } from './flow.js';
import { startGuardProxy } from './proxy.js';

const HEAVY_RESOURCES = new Set(['image', 'media', 'font', 'stylesheet']);

/**
 * Scrapes one site. Returns the items plus a list of problems, so a page that
 * failed is reported and never mistaken for an empty one.
 */
export async function scrapeSite(site, options) {
  const { urls, env = process.env, pageTimeoutMs, allowPrivateHosts = [], signal, onProgress = () => {} } = options;
  const credentials = readCredentials(site, env);
  const run = {
    site,
    signal,
    pageTimeoutMs,
    pace: createPacer(site.limits.delay_ms, signal),
    items: [],
    problems: [],
    incomplete: 0,
    pages: 0,
    visited: new Set(),
    onProgress,
  };

  signal?.throwIfAborted();
  const proxy = await startGuardProxy(allowPrivateHosts);
  let browser;
  const stop = () => browser?.close().catch(() => {});
  try {
    browser = await chromium.launch({
      proxy: { server: proxy.url },
      args: ['--force-webrtc-ip-handling-policy=disable_non_proxied_udp'],
    });
    signal?.addEventListener('abort', stop, { once: true });
    signal?.throwIfAborted();

    const context = await browser.newContext({ userAgent: site.user_agent, serviceWorkers: 'block' });
    context.setDefaultTimeout(pageTimeoutMs);
    await context.route('**/*', (route) =>
      HEAVY_RESOURCES.has(route.request().resourceType()) ? route.abort() : route.continue(),
    );

    if (credentials) await withPage(context, (page) => logIn(run, page, credentials));
    const startUrls = urls ?? (await withPage(context, (page) => findStartUrls(run, page)));
    run.total = startUrls.length;
    await forEachLimit(startUrls, site.limits.concurrency, signal, (url) =>
      withPage(context, (page) => scrapeListing(run, page, url)),
    );
    signal?.throwIfAborted();
  } catch (error) {
    // Closing the browser makes pending calls fail with noise; report the real reason.
    signal?.throwIfAborted();
    throw error;
  } finally {
    signal?.removeEventListener('abort', stop);
    await browser?.close().catch(() => {});
    await proxy.close();
  }
  return { items: run.items, problems: run.problems, pages: run.pages, incomplete_items: run.incomplete };
}

function readCredentials({ auth, name }, env) {
  if (!auth) return null;
  const read = (variable) => {
    if (!env[variable]) throw new Error(`${name} needs the environment variable ${variable}`);
    return env[variable];
  };
  return { username: auth.username_env && read(auth.username_env), password: read(auth.password_env) };
}

async function withPage(context, fn) {
  const page = await context.newPage();
  try {
    return await fn(page);
  } finally {
    await page.close().catch(() => {});
  }
}

/** Opens a URL with pacing and retries. Resolves to false on 404 or 410. */
async function open(run, page, link, from) {
  const { site, pageTimeoutMs, signal } = run;
  let url;
  try {
    url = resolveOnSite(site, link, from);
  } catch (error) {
    throw new PermanentError(error.message);
  }
  return retry(
    async () => {
      await run.pace();
      const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: pageTimeoutMs });
      const status = response?.status() ?? 0;
      if (status === 404 || status === 410) return false;
      if (status === 429 || status >= 500) {
        const error = new Error(`HTTP ${status}`);
        error.retryAfterMs = Number(response.headers()['retry-after']) * 1000 || 0;
        throw error;
      }
      if (status >= 400) throw new PermanentError(`HTTP ${status}`);
      try {
        resolveOnSite(site, page.url());
      } catch (error) {
        throw new PermanentError(`Redirected off the site: ${error.message}`);
      }
      return true;
    },
    { attempts: site.limits.attempts, signal },
  );
}

async function logIn(run, page, credentials) {
  const { auth, name } = run.site;
  if (!(await open(run, page, auth.login_url))) throw new Error(`${name}: login page not found`);
  try {
    if (auth.open_selector) await page.click(auth.open_selector);
    if (auth.username_selector) await page.fill(auth.username_selector, credentials.username);
    await page.fill(auth.password_selector, credentials.password);
    await page.click(auth.submit_selector);
    await page.waitForSelector(auth.success_selector);
  } catch {
    // Playwright errors can quote the value being typed, so the original is dropped on purpose.
    throw new Error(`${name}: login failed`);
  }
}

async function findStartUrls(run, page) {
  const { site } = run;
  if (site.start.urls) return site.start.urls;
  const { selector, exclude } = site.start.discover;
  if (!(await open(run, page, site.base_url))) throw new Error(`${site.name}: start page not found`);
  await page.waitForSelector(selector, { state: 'attached' });
  const links = await page.$$eval(selector, (elements) => elements.map((element) => element.getAttribute('href')));
  const found = new Set();
  for (const link of links) {
    if (!link || exclude.some((part) => link.includes(part))) continue;
    try {
      found.add(resolveOnSite(site, link, page.url()));
    } catch {
      // Menus often link to social networks; those are not categories.
    }
  }
  if (found.size === 0) throw new Error(`${site.name}: no category links matched "${selector}"`);
  return [...found];
}

/** Walks one listing page by page. A failure ends this listing, not the whole run. */
async function scrapeListing(run, page, startUrl) {
  const { site, visited } = run;
  const maxPages = site.pagination?.max_pages ?? 1;
  let url = startUrl;
  try {
    url = resolveOnSite(site, startUrl);
    for (let pageNumber = 1; url && pageNumber <= maxPages; pageNumber++) {
      if (visited.has(url) || run.items.length >= site.limits.max_items) break;
      visited.add(url);
      if (!(await open(run, page, url))) {
        // Some shops link to one page past the end, so only a missing first page is a problem.
        if (pageNumber === 1) throw new Error('Page not found');
        break;
      }
      await collect(run, page);
      url = await nextLink(site, page);
    }
  } catch (error) {
    if (run.signal?.aborted) throw error;
    run.problems.push({ url, message: error.message.split('\n')[0] });
  }
  run.listingsDone = (run.listingsDone ?? 0) + 1;
  report(run);
}

async function collect(run, page) {
  const { site } = run;
  for (let i = 0; i < site.scroll_screens; i++) {
    await page.evaluate('window.scrollBy(0, window.innerHeight)');
    await page.waitForTimeout(250);
  }
  await page.waitForSelector(site.item_selector, { state: 'attached' }).catch(() => {
    throw new Error(`No items matched "${site.item_selector}"`);
  });
  const pageUrl = page.url();
  const limit = site.limits.max_items;
  const rows = await page.$$eval(site.item_selector, readItems, { fields: site.fields, limit });
  const scrapedAt = new Date().toISOString();
  for (const raw of rows.slice(0, Math.max(0, limit - run.items.length))) {
    const { item, missing } = buildItem(raw, site.fields, pageUrl);
    if (missing.length > 0) run.incomplete++;
    run.items.push({ ...item, source_url: pageUrl, scraped_at: scrapedAt });
  }
  run.pages++;
  report(run);
}

async function nextLink(site, page) {
  if (!site.pagination) return null;
  const next = await page.$(site.pagination.next_selector);
  const href = await next?.getAttribute('href');
  return href ? resolveOnSite(site, href, page.url()) : null;
}

function report(run) {
  run.onProgress({
    listings_done: run.listingsDone ?? 0,
    listings_total: run.total,
    pages: run.pages,
    items: run.items.length,
  });
}
