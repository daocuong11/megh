import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';

/** What the root view needs from the Vite build. */
export type Assets = { js: string; css: string[]; version: string };

const MANIFEST = path.join(process.cwd(), 'public', 'build', '.vite', 'manifest.json');

/**
 * Read the Vite manifest once at startup. Its hash is the Inertia asset
 * version: a new frontend build changes it, and open tabs reload on their
 * next visit instead of running stale JavaScript.
 */
export function loadAssets(): Assets | null {
  if (!fs.existsSync(MANIFEST)) return null;
  const raw = fs.readFileSync(MANIFEST, 'utf8');
  const entry = JSON.parse(raw)['client/app.ts'];
  return {
    js: `/build/${entry.file}`,
    css: (entry.css ?? []).map((f: string) => `/build/${f}`),
    version: createHash('sha256').update(raw).digest('hex').slice(0, 16),
  };
}
