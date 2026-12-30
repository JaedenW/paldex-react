// Saves the pictures the scrapers fetch. Ones already there are kept, unless the
// scraper is run with --refresh-images.
import { access, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { root, tryFetch } from './wiki.ts';

export const skipImages = process.argv.includes('--no-images');
const again = process.argv.includes('--refresh-images');

/** Whether a picture still has to be fetched */
export const wanted = (file: string) =>
  again ||
  access(file).then(
    () => false,
    () => true
  );

/** Fetches a picture and shrinks it to fit a square; false if it isn't there */
export async function save(url: string, file: string, size: number) {
  const res = await tryFetch(url);
  if (!res.ok) return false;
  const image = sharp(Buffer.from(await res.arrayBuffer())).resize(size, size, {
    fit: 'inside',
  });
  await (
    file.endsWith('.png') ? image.png() : image.webp({ quality: 82 })
  ).toFile(file);
  return true;
}

/** Removes the pictures in a folder of public/ that nothing uses any more */
export async function prune(folder: string, keep: Set<string>) {
  const dir = path.join(root, 'public', folder);
  const old = (await readdir(dir)).filter((f) => !keep.has(f));
  for (const f of old) await rm(path.join(dir, f));
  if (old.length) console.log(`Removed ${old.length} old files from ${folder}`);
}
