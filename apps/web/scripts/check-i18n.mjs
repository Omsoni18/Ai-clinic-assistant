// Every t('…') and tk('…') string in the web app must have a Hindi and a Gujarati translation with the same
// {placeholders}. Run: pnpm --filter web check:i18n
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('../src/', import.meta.url).pathname;
const files = [];
const walk = (d) =>
  readdirSync(d).forEach((f) => {
    const p = join(d, f);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.tsx?$/.test(f)) files.push(p);
  });
walk(root);

const unescape = (s) => s.replace(/\\(['"\\])/g, '$1');
const keys = new Map();
const re = /\b(?:t|tk)\(\s*(['"])((?:\\.|(?!\1).)*)\1/g;
for (const f of files) {
  if (f.includes('/lib/i18n/')) continue;
  for (const m of readFileSync(f, 'utf8').matchAll(re)) {
    const key = unescape(m[2]);
    if (!keys.has(key)) keys.set(key, f.replace(root, ''));
  }
}

const load = (lang) => {
  const src = readFileSync(join(root, 'lib/i18n', `${lang}.ts`), 'utf8');
  const out = new Map();
  for (const m of src.matchAll(/^\s*(['"])((?:\\.|(?!\1).)*)\1:\s*(['"])((?:\\.|(?!\3).)*)\3,?\s*$/gm)) {
    out.set(unescape(m[2]), unescape(m[4]));
  }
  return out;
};

const vars = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((x) => x[1]).sort().join(',');
let bad = 0;
for (const lang of ['hi', 'gu']) {
  const dict = load(lang);
  for (const [k, where] of keys) {
    if (!dict.has(k)) {
      console.log(`${lang}: missing "${k}" (${where})`);
      bad++;
    } else if (vars(k) !== vars(dict.get(k))) {
      console.log(`${lang}: placeholders differ for "${k}"`);
      bad++;
    }
  }
  for (const k of dict.keys()) if (!keys.has(k)) console.log(`${lang}: unused "${k}"`);
}
console.log(`${keys.size} strings checked in ${files.length} files, ${bad} problems`);
process.exit(bad ? 1 : 0);
