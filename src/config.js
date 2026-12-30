import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

const text = z.string().min(1);
const envName = z.string().regex(/^[A-Z][A-Z0-9_]*$/, 'must be the name of an environment variable');
const pattern = text.refine((value) => {
  try {
    return Boolean(new RegExp(value));
  } catch {
    return false;
  }
}, 'must be a valid regular expression');

const Transform = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('lowercase') }),
  z.strictObject({ type: z.literal('number'), decimal: z.enum(['.', ',']) }),
  z.strictObject({ type: z.literal('match'), pattern }),
  z.strictObject({ type: z.literal('replace'), pattern, with: z.string() }),
  z.strictObject({ type: z.literal('largest_srcset') }),
  z.strictObject({ type: z.literal('absolute_url') }),
]);

const common = { transform: z.array(Transform).default([]), required: z.boolean().default(false) };

const Field = z.discriminatedUnion('from', [
  z.strictObject({ from: z.literal('text'), selector: text, ...common }),
  z.strictObject({ from: z.literal('attribute'), selector: text, attributes: z.array(text).min(1), ...common }),
  z.strictObject({ from: z.literal('page_url'), ...common }),
  z.strictObject({ from: z.literal('constant'), value: z.union([z.string(), z.number(), z.boolean()]) }),
]);

const SiteConfig = z
  .strictObject({
    name: text,
    base_url: z.url({ protocol: /^https?$/ }),
    // Extra hostnames the site may use, for example a "www" variant.
    allowed_hosts: z.array(text).default([]),
    user_agent: text.optional(),
    start: z.union([
      z.strictObject({ urls: z.array(text).min(1) }),
      z.strictObject({
        discover: z.strictObject({ selector: text, exclude: z.array(text).default([]) }),
      }),
    ]),
    auth: z
      .strictObject({
        login_url: text,
        open_selector: text.optional(),
        username_selector: text.optional(),
        username_env: envName.optional(),
        password_selector: text,
        password_env: envName,
        submit_selector: text,
        success_selector: text,
      })
      .refine((auth) => Boolean(auth.username_selector) === Boolean(auth.username_env), {
        message: 'username_selector and username_env go together',
      })
      .optional(),
    item_selector: text,
    // Number of screens to scroll before reading, for pages that load items lazily.
    scroll_screens: z.int().min(0).max(100).default(0),
    fields: z.record(z.string().regex(/^[a-z][a-z0-9_]*$/), Field).refine(
      (fields) => Object.keys(fields).length > 0,
      'needs at least one field',
    ),
    pagination: z
      .strictObject({ next_selector: text, max_pages: z.int().min(1).max(500) })
      .optional(),
    limits: z
      .strictObject({
        concurrency: z.int().min(1).max(5).default(1),
        delay_ms: z.int().min(0).max(60_000).default(1000),
        max_items: z.int().min(1).max(100_000).default(10_000),
        attempts: z.int().min(1).max(5).default(3),
      })
      .prefault({}),
  });

export function parseSiteConfig(id, raw) {
  const parsed = SiteConfig.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`Invalid config "${id}":\n${z.prettifyError(parsed.error)}`);
  }
  return { id, ...parsed.data };
}

/** Reads every *.json file in a directory. One bad file stops the service from starting. */
export function loadSiteConfigs(directory) {
  const sites = new Map();
  for (const file of readdirSync(directory).filter((name) => name.endsWith('.json')).sort()) {
    const id = path.basename(file, '.json');
    let raw;
    try {
      raw = JSON.parse(readFileSync(path.join(directory, file), 'utf8'));
    } catch (error) {
      throw new Error(`Invalid config "${id}": ${error.message}`, { cause: error });
    }
    sites.set(id, parseSiteConfig(id, raw));
  }
  return sites;
}

/** Resolves a link against the site and rejects anything that leaves it. */
export function resolveOnSite(site, link, from = site.base_url) {
  const url = new URL(link, from);
  const allowed = [new URL(site.base_url).host, ...site.allowed_hosts];
  if (!['http:', 'https:'].includes(url.protocol) || !allowed.includes(url.host)) {
    throw new Error(`${url.origin} is not part of ${site.name}`);
  }
  url.hash = '';
  return url.href;
}
