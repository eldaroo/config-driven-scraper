import { createHash, timingSafeEqual } from 'node:crypto';
import express from 'express';
import { z } from 'zod';
import { resolveOnSite } from './config.js';
import { QueueFullError } from './jobs.js';

const ScrapeRequest = z.strictObject({
  sites: z.array(z.string()).min(1).max(20),
  // Optional: scrape these pages instead of the ones the config would start from.
  urls: z.record(z.string(), z.array(z.string().max(2000)).min(1).max(500)).default({}),
});

export function createApp({ sites, jobs, apiKey, log = () => {} }) {
  const app = express();
  app.disable('x-powered-by');
  app.get('/health', (_request, response) => response.json({ ok: true }));
  app.use(requireApiKey(apiKey));
  app.use(express.json({ limit: '100kb' }));

  app.get('/sites', (_request, response) => {
    response.json(
      [...sites.values()].map((site) => ({
        id: site.id,
        name: site.name,
        base_url: site.base_url,
        requires_login: Boolean(site.auth),
      })),
    );
  });

  app.post('/scrape', (request, response) => {
    const parsed = ScrapeRequest.safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ error: z.prettifyError(parsed.error) });
    const { urls } = parsed.data;
    const ids = [...new Set(parsed.data.sites)];

    const unknown = ids.filter((id) => !sites.has(id));
    if (unknown.length > 0) return response.status(400).json({ error: `Unknown sites: ${unknown.join(', ')}` });
    const stray = Object.keys(urls).filter((id) => !ids.includes(id));
    if (stray.length > 0) return response.status(400).json({ error: `URLs for sites not requested: ${stray.join(', ')}` });

    let tasks;
    try {
      tasks = ids.map((id) => {
        const site = sites.get(id);
        const own = Object.hasOwn(urls, id) ? urls[id].map((url) => resolveOnSite(site, url)) : undefined;
        return { site, urls: own };
      });
    } catch (error) {
      return response.status(400).json({ error: error.message });
    }

    const job = jobs.add(tasks);
    response.status(202).location(`/status/${job.id}`).json({ id: job.id, status: job.status });
  });

  app.get('/jobs', (_request, response) => {
    response.json(jobs.list().map(({ results, ...summary }) => summary));
  });

  app.get('/status/:id', (request, response) => {
    const job = jobs.get(request.params.id);
    if (!job) return response.status(404).json({ error: 'Job not found' });
    response.json(job);
  });

  app.use((_request, response) => response.status(404).json({ error: 'Not found' }));
  // Express recognises error handlers by their four parameters.
  app.use((error, _request, response, _next) => {
    if (error instanceof QueueFullError) {
      return response.status(429).json({ error: error.message });
    }
    if (error.status >= 400 && error.status < 500) return response.status(error.status).json({ error: error.message });
    log(`request failed: ${error.stack}`);
    response.status(500).json({ error: 'Internal error' });
  });
  return app;
}

function requireApiKey(apiKey) {
  const digest = (value) => createHash('sha256').update(value).digest();
  const expected = digest(apiKey);
  return (request, response, next) => {
    if (timingSafeEqual(digest(request.get('x-api-key') ?? ''), expected)) return next();
    response.status(401).json({ error: 'Missing or wrong X-Api-Key header' });
  };
}
