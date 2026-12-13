import { existsSync, readFileSync } from 'fs';
import { resolve } from 'path';

/** Minimal .env loader so we don't need dotenv. Existing env vars win. */
export function loadEnv(file = resolve(__dirname, '../../.env')): void {
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    const [, key, raw] = m;
    if (process.env[key] !== undefined) continue;
    process.env[key] = raw.replace(/^"(.*)"$/, '$1');
  }
}
