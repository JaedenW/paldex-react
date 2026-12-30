// Runs the scrapers in the order they depend on each other, then formats the JSON
// they wrote so a fresh scrape only shows what changed. Everything runs in one
// process, so --refresh fetches each page once however many scrapers read it.
//   npm run scrape                     everything
//   npm run scrape -- --refresh        everything, downloaded afresh
//   npm run scrape:gear -- --no-images one part, with its flags
//   npm run scrape -- --refresh-images fetches pictures we already have again
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import * as prettier from 'prettier';
import { root } from './wiki.ts';

const PARTS = {
  pals: () => import('./scrape-pals.ts'),
  worldmap: () => import('./scrape-worldmap.ts'),
  gear: () => import('./scrape-gear.ts'),
  obtain: () => import('./scrape-obtain.ts'),
};
type Part = keyof typeof PARTS;
const order = Object.keys(PARTS) as Part[];

const args = process.argv.slice(2);
const FLAGS = ['--refresh', '--no-images', '--refresh-images'];
const unknown = args.filter(
  (a) => !FLAGS.includes(a) && !order.includes(a as Part)
);
if (unknown.length)
  throw new Error(
    `Unknown: ${unknown.join(' ')}. Parts: ${order.join(', ')}. Flags: ${FLAGS.join(', ')}`
  );
const asked = order.filter((p) => args.includes(p));
for (const part of asked.length ? asked : order) {
  console.log(`\n== ${part}`);
  await PARTS[part]();
}

const dir = path.join(root, 'src/data');
for (const name of await readdir(dir)) {
  if (!name.endsWith('.json')) continue;
  const file = path.join(dir, name);
  const before = await readFile(file, 'utf8');
  const options = await prettier.resolveConfig(file);
  const after = await prettier.format(before, { ...options, filepath: file });
  if (after !== before) await writeFile(file, after);
}
