import { z } from 'zod';

const integer = (fallback, min, max) => z.coerce.number().int().min(min).max(max).default(fallback);

const Settings = z.object({
  API_KEY: z.string({ error: 'is required' }).min(24, 'must be at least 24 characters'),
  PORT: integer(3000, 0, 65535),
  HOST: z.string().default('127.0.0.1'),
  MAX_CONCURRENT_JOBS: integer(1, 1, 8),
  MAX_QUEUED_JOBS: integer(20, 0, 1000),
  JOB_TIMEOUT_MS: integer(900_000, 1000, 86_400_000),
  PAGE_TIMEOUT_MS: integer(30_000, 100, 300_000),
  ALLOW_PRIVATE_HOSTS: z
    .string()
    .default('')
    .transform((list) => list.split(',').map((entry) => entry.trim()).filter(Boolean)),
});

export function loadSettings(env = process.env) {
  const parsed = Settings.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((issue) => `${issue.path.join('.')} ${issue.message}`);
    throw new Error(`Invalid environment: ${problems.join('; ')}`);
  }
  return parsed.data;
}
