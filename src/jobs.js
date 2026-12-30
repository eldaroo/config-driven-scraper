import { randomUUID } from 'node:crypto';

const KEEP_FINISHED = 50;

export class QueueFullError extends Error {}

/** In-memory job queue. Jobs are lost on restart. */
export class JobQueue {
  #jobs = new Map();
  #waiting = [];
  #running = new Map();

  constructor({ run, maxConcurrent, maxQueued, timeoutMs, log = () => {} }) {
    Object.assign(this, { run, maxConcurrent, maxQueued, timeoutMs, log });
  }

  /** @param tasks list of { site, urls? } */
  add(tasks) {
    if (this.#running.size >= this.maxConcurrent && this.#waiting.length >= this.maxQueued) {
      throw new QueueFullError('Too many queued jobs');
    }
    const job = {
      id: randomUUID(),
      status: 'queued',
      sites: tasks.map((task) => task.site.id),
      created_at: new Date().toISOString(),
      started_at: null,
      finished_at: null,
      progress: {},
      results: {},
    };
    this.#jobs.set(job.id, job);
    this.#waiting.push({ job, tasks });
    this.#next();
    return job;
  }

  get(id) {
    return this.#jobs.get(id);
  }

  list() {
    return [...this.#jobs.values()];
  }

  /** Cancels everything and waits for the browsers to close. */
  async stop() {
    this.#waiting.length = 0;
    const running = [...this.#running.values()];
    for (const { controller } of running) controller.abort(new Error('Service is shutting down'));
    await Promise.all(running.map(({ done }) => done));
  }

  #next() {
    while (this.#running.size < this.maxConcurrent && this.#waiting.length > 0) {
      const { job, tasks } = this.#waiting.shift();
      const controller = new AbortController();
      const entry = { controller };
      this.#running.set(job.id, entry);
      entry.done = this.#execute(job, tasks, controller).finally(() => {
        this.#running.delete(job.id);
        this.#dropOld();
        this.#next();
      });
    }
  }

  async #execute(job, tasks, controller) {
    job.status = 'running';
    job.started_at = new Date().toISOString();
    this.log(`job ${job.id} started: ${job.sites.join(', ')}`);
    const timer = setTimeout(
      () => controller.abort(new Error(`Job timed out after ${this.timeoutMs} ms`)),
      this.timeoutMs,
    );
    for (const { site, urls } of tasks) {
      try {
        const result = await this.run(site, {
          urls,
          signal: controller.signal,
          onProgress: (progress) => (job.progress[site.id] = progress),
        });
        const failed = result.items.length === 0 && result.problems.length > 0;
        job.results[site.id] = { status: failed ? 'failed' : 'completed', ...result };
      } catch (error) {
        job.results[site.id] = { status: 'failed', error: error.message };
      }
    }
    clearTimeout(timer);
    const outcomes = Object.values(job.results).map((result) => result.status);
    job.status = outcomes.includes('completed') ? 'completed' : 'failed';
    job.finished_at = new Date().toISOString();
    this.log(`job ${job.id} ${job.status}`);
  }

  #dropOld() {
    const finished = this.list().filter((job) => job.finished_at);
    for (const job of finished.slice(0, Math.max(0, finished.length - KEEP_FINISHED))) this.#jobs.delete(job.id);
  }
}
