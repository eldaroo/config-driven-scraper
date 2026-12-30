import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { loadSiteConfigs } from './config.js';
import { JobQueue } from './jobs.js';
import { scrapeSite } from './scraper.js';
import { loadSettings } from './settings.js';

const log = (message) => console.log(`${new Date().toISOString()} ${message}`);

function start() {
  const settings = loadSettings();
  const sites = loadSiteConfigs(fileURLToPath(new URL('../configs', import.meta.url)));
  const jobs = new JobQueue({
    run: (site, options) =>
      scrapeSite(site, {
        ...options,
        pageTimeoutMs: settings.PAGE_TIMEOUT_MS,
        allowPrivateHosts: settings.ALLOW_PRIVATE_HOSTS,
      }),
    maxConcurrent: settings.MAX_CONCURRENT_JOBS,
    maxQueued: settings.MAX_QUEUED_JOBS,
    timeoutMs: settings.JOB_TIMEOUT_MS,
    log,
  });

  const app = createApp({ sites, jobs, apiKey: settings.API_KEY, log });
  const server = app.listen(settings.PORT, settings.HOST, (error) => {
    if (error) throw error;
    log(`listening on ${settings.HOST}:${server.address().port}, ${sites.size} site config(s)`);
  });

  for (const event of ['SIGINT', 'SIGTERM']) {
    process.once(event, async () => {
      server.close();
      await jobs.stop();
      process.exit(0);
    });
  }
}

try {
  start();
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
