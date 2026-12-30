// Builds the data for the home page's world map from paldb.cc's own map data:
// fast-travel statues, towers, Alpha bosses, bounty targets, merchants, dungeons
// and enemy camps, for the main islands and the World Tree. Predator Pals and the
// map pictures come from the wiki on wiki.gg, which is where they are published.
// Writes src/data/worldmap.json and public/map.
// Run with `npm run scrape:worldmap` (needs src/data/pals.json).
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import {
  headings,
  mapData,
  num,
  page,
  place,
  text,
  tidy,
  TREE_BOUNDS,
} from './paldb.ts';
import {
  api,
  cargo,
  decodeEntities,
  notFewer,
  readJson,
  root,
  slug,
  stripMarkup,
  tryFetch,
  wikitext,
} from './wiki.ts';
import { skipImages, wanted } from './images.ts';
import type { Pal } from '../src/types.ts';
import type { MapMarker } from '../src/Utils/worldmap.ts';

const pals = await readJson<Pal[]>('src/data/pals.json');
const palIdByName = new Map(pals.map((p) => [p.name, p.id]));
const mapDir = path.join(root, 'public/map');
await mkdir(mapDir, { recursive: true });

// ---- images
async function download(name: string, file: string) {
  if (!(await wanted(file))) return;
  const json = await api({
    action: 'query',
    titles: `File:${name}`,
    prop: 'imageinfo',
    iiprop: 'url',
  });
  const url = Object.values(json.query.pages)[0].imageinfo?.[0]?.url;
  if (!url) throw new Error(`No image for ${name}`);
  const res = await tryFetch(url);
  if (!res.ok) throw new Error(`Download of ${name} failed: ${res.status}`);
  await writeFile(file, Buffer.from(await res.arrayBuffer()));
}
if (!skipImages) {
  await download('World_Map.webp', path.join(mapDir, 'world.webp'));
  await download('Tree_Map.webp', path.join(mapDir, 'tree.webp'));
}
// small versions load first; the full ones only when someone zooms in
for (const name of ['world', 'tree']) {
  const small = path.join(mapDir, `${name}-2048.webp`);
  if (skipImages || !(await wanted(small))) continue;
  await sharp(path.join(mapDir, `${name}.webp`))
    .resize(2048)
    .webp({ quality: 78 })
    .toFile(small);
}

// ---- markers
interface Entry {
  type: string;
  item: string;
  pos?: { X: number; Y: number };
  ipos?: { X: number; Y: number };
  id?: string;
  lv?: number;
  comment?: string;
  boss?: string;
}

/** A name without the element icons the site puts after it */
const clean = (s: string) => s.replace(/<[^>]+>/g, '').trim();

const scripts = await Promise.all([
  text('js/map_data_en.js'),
  text('js/treemap_data_en.js'),
]);
const [worldScript, treeScript] = scripts;
if (!worldScript || !treeScript) throw new Error('No map data on paldb.cc');
const entries = [
  ...mapData<Entry[]>(worldScript, 'fixedDungeon'),
  ...mapData<Entry[]>(treeScript, 'fixedDungeon'),
];
const regionRows = mapData<Entry[]>(worldScript, 'regionData');

type NewMarker = Omit<MapMarker, 'id'>;
const markers: NewMarker[] = [];

// named places, for saying roughly where each marker is
const regions = regionRows
  .filter((r) => r.ipos && !r.id?.startsWith('REGION_Oilrig'))
  .map((r) => ({
    name: clean(r.item).replace(/^Lv\.[\d-]+\s*/, ''),
    x: r.ipos?.X ?? 0,
    y: r.ipos?.Y ?? 0,
  }))
  .filter((r) => /\w/.test(r.name)); // some places are only named "-"
const treeStatues = entries
  .filter((e) => e.type === 'Fast Travel' && e.pos)
  .flatMap((e) => {
    const p = place(e.pos ?? { X: 0, Y: 0 });
    return p.map === 'tree' ? [{ name: e.item, x: p.x, y: p.y }] : [];
  });
function regionAt(map: MapMarker['map'], x: number, y: number) {
  let best: string | undefined;
  let bestDist = Infinity;
  for (const r of map === 'tree' ? treeStatues : regions) {
    const d = Math.hypot(r.x - x, r.y - y);
    if (d < bestDist) {
      bestDist = d;
      best = r.name;
    }
  }
  return best;
}

function add(
  layer: MapMarker['layer'],
  e: Entry,
  extra: Partial<NewMarker> & { name: string }
) {
  if (!e.pos) return;
  const p = place(e.pos);
  // the site lists each bounty target twice
  if (
    markers.some(
      (m) =>
        m.layer === layer &&
        m.map === p.map &&
        m.x === p.x &&
        m.y === p.y &&
        m.name === extra.name
    )
  )
    return;
  markers.push({
    layer,
    ...p,
    level: e.lv,
    region: regionAt(p.map, p.x, p.y),
    ...extra,
  });
}

/** Whose camp it is, from the game's internal name for it */
const CAMPS: [RegExp, string][] = [
  [/^Believer/, 'Free Pal Alliance camp'],
  [/^FireCult/, 'Eternal Pyre camp'],
  [/^Hunter_SeaBase/, 'Syndicate sea base'],
  [/^Hunter/, 'Syndicate camp'],
  [/^Ninja/, 'Moonflower camp'],
  [/^Scientist/, 'PAL Genetic Research Unit camp'],
];

for (const e of entries) {
  const name = clean(e.item);
  if (e.type === 'Fast Travel') add('statue', e, { name, level: undefined });
  else if (e.type === 'Tower') {
    const hasName = !!e.comment && !e.comment.includes('？');
    const at = e.pos && place(e.pos).map;
    add('tower', e, {
      name: hasName ? (e.comment ?? name) : name,
      boss: name,
      note:
        at === 'world'
          ? 'Win, then finish the side missions that follow to recruit its boss'
          : undefined,
    });
  } else if (e.type === 'Alpha Pal')
    add('alpha', e, {
      name,
      pal: palIdByName.get(name),
      note: e.comment === 'Dungeon Boss' ? 'Found in a dungeon' : undefined,
    });
  else if (e.type === 'Bounty') add('bounty', e, { name });
  else if (
    e.type === 'Wandering Merchant' ||
    e.type === 'Pal Merchant' ||
    e.type === 'Black Marketeer'
  )
    add('merchant', e, { name: e.type, level: undefined });
  else if (e.type === 'Dungeon')
    add('dungeon', e, { name: /\w/.test(name) ? name : 'Dungeon' });
  else if (e.type === 'Enemy Camp')
    add('camp', e, {
      name: CAMPS.find(([re]) => re.test(name))?.[1] ?? 'Enemy camp',
    });
}
for (const r of regionRows) {
  if (!r.id?.startsWith('REGION_Oilrig') || !r.ipos) continue;
  const level = r.item.match(/Lv\.(\d+)/)?.[1];
  markers.push({
    layer: 'oilrig',
    map: 'world',
    name: clean(r.item).replace(/^Lv\.\d+\s*/, ''),
    level: level ? Number(level) : undefined,
    x: r.ipos.X,
    y: r.ipos.Y,
  });
}

// Alphas the map data leaves out. Each Pal's page lists its Alpha spawners; one
// with a position the map doesn't have is added. A spawner the page lists with no
// position, and that no marker accounts for, takes the wiki's coordinates; the
// wiki's other positions are often from before 1.0, so they aren't used.
const wikiAlphas = await cargo(
  'LocationEntity',
  ['locationName', 'entityName', 'level', 'coords'],
  'variantType="Alpha" AND coords!=""'
);
const near = (m: NewMarker, x: number, y: number) =>
  Math.abs(m.x - x) <= 8 && Math.abs(m.y - y) <= 8;
const treeRegions = new Set(treeStatues.map((t) => t.name));
let fromPages = 0;
let fromWiki = 0;
for (const pal of pals) {
  const $ = await page(pal.name.replace(/ /g, '_'));
  if (!$) continue;
  const heading = headings($, 'Spawner')[0];
  const rows = $(heading ?? [])
    .parent()
    .find('tbody tr')
    .toArray()
    .map((tr) => $(tr).children('td'))
    .filter((td) =>
      /^boss_/i.test(td.eq(0).find('[data-pal-id]').attr('data-pal-id') ?? '')
    );
  if (!rows.length) continue;
  const levelOf = (td: (typeof rows)[number]) =>
    num(tidy(td.eq(1).text()).split(/[–-]/)[0]) ?? undefined;
  const own = () =>
    markers.filter((m) => m.layer === 'alpha' && m.pal === pal.id);
  for (const td of rows) {
    const where = tidy(td.eq(3).text());
    const c = where.match(/(-?\d+),\s*(-?\d+)$/);
    if (!c) continue;
    const x = Number(c[1]),
      y = Number(c[2]);
    if (own().some((m) => near(m, x, y))) continue;
    const map = treeRegions.has(tidy(where.slice(0, c.index)))
      ? 'tree'
      : 'world';
    markers.push({
      layer: 'alpha',
      map,
      name: pal.name,
      pal: pal.id,
      x,
      y,
      level: levelOf(td),
      region: regionAt(map, x, y),
    });
    fromPages++;
  }
  // Field-boss spawners the page lists without a position: the game's own ids
  // (with a map link) or a World Tree region. Dungeon and Sealed Realm bosses
  // also appear without one, and are left out.
  const unplaced = rows
    .filter((td) => {
      const where = tidy(td.eq(3).text());
      if (/-?\d+,\s*-?\d+$/.test(where)) return false;
      return tidy(td.eq(2).text()) === 'Map' || treeRegions.has(where);
    })
    .map(levelOf);
  for (const r of wikiAlphas) {
    if (decodeEntities(r.entityName) !== pal.name) continue;
    // the wiki also has bosses that have since moved, at their old level
    const level = num(r.level) ?? undefined;
    if (!unplaced.includes(level)) continue;
    const c = r.coords?.match(/(-?[\d.]+)\s*,\s*(-?[\d.]+)/);
    if (!c) continue;
    const x = Math.round(Number(c[1])),
      y = Math.round(Number(c[2]));
    if (own().some((m) => near(m, x, y))) continue;
    const onTree =
      x >= TREE_BOUNDS.left &&
      x <= TREE_BOUNDS.right &&
      y >= TREE_BOUNDS.bottom &&
      y <= TREE_BOUNDS.top;
    markers.push({
      layer: 'alpha',
      map: onTree ? 'tree' : 'world',
      name: pal.name,
      pal: pal.id,
      x,
      y,
      level,
      region: regionAt(onTree ? 'tree' : 'world', x, y),
      note: 'Position from the wiki',
    });
    fromWiki++;
    unplaced.splice(unplaced.indexOf(level), 1);
  }
}
console.log(
  `Added ${fromPages} Alphas from Pal pages and ${fromWiki} from the wiki`
);

// Predator Pals aren't in paldb's map data
const fragment = (await wikitext(['Map:Fragments/Predator Pals'])).get(
  'Map:Fragments/Predator Pals'
);
if (!fragment) throw new Error('Could not read the predator Pals map data');
const predators = (
  JSON.parse(fragment) as {
    markers: Record<
      string,
      {
        x: number;
        y: number;
        article?: string;
        name: string;
        description?: string[];
      }[]
    >;
  }
).markers.predator_pals;
for (const p of predators ?? []) {
  const name = stripMarkup(
    decodeEntities(p.article ?? p.name).replace(/\s*\(Predator\)$/, '')
  );
  const x = Math.round(p.x),
    y = Math.round(p.y);
  markers.push({
    layer: 'predator',
    map: 'world',
    name,
    pal: palIdByName.get(name),
    x,
    y,
    region: regionAt('world', x, y),
    note: stripMarkup((p.description ?? []).join(' ')) || undefined,
  });
}

const counts = new Map<string, number>();
for (const m of markers) {
  const k = `${m.map}/${m.layer}`;
  counts.set(k, (counts.get(k) ?? 0) + 1);
}
console.log(Object.fromEntries(counts));
const unknownPals = markers.filter(
  (m) => (m.layer === 'alpha' || m.layer === 'predator') && !m.pal
);
for (const m of unknownPals) console.log('  no such Pal:', m.layer, m.name);
await notFewer(
  'markers',
  markers.length,
  'src/data/worldmap.json',
  (d: { markers: unknown[] }) => d.markers.length
);

// ---- the landmass on the World Tree picture, so the map opens framed on it
const N = 1024;
const { data } = await sharp(path.join(mapDir, 'tree.webp'))
  .resize(N, N)
  .raw()
  .toBuffer({ resolveWithObject: true });
let l = N,
  r = -1,
  t = N,
  b = -1;
for (let y = 0; y < N; y++) {
  for (let x = 0; x < N; x++) {
    const i = (y * N + x) * 3;
    if (0.3 * data[i] + 0.59 * data[i + 1] + 0.11 * data[i + 2] > 55) {
      l = Math.min(l, x);
      r = Math.max(r, x);
      t = Math.min(t, y);
      b = Math.max(b, y);
    }
  }
}
const units = TREE_BOUNDS.right - TREE_BOUNDS.left;
const round3 = (n: number) => Math.round(n * 1000) / 1000;

const seen = new Set<string>();
const id = (m: NewMarker) => {
  const base = `${m.layer}/${slug(m.name) || 'x'}/${m.x},${m.y}`;
  let unique = base;
  for (let n = 2; seen.has(unique); n++) unique = `${base}-${n}`;
  seen.add(unique);
  return unique;
};
const out = {
  maps: {
    world: {
      id: 'world',
      name: 'Palpagos Islands',
      bounds: {
        left: -1923.226,
        top: 1032.799,
        right: 1234.833,
        bottom: -2125.261,
      },
      image: '/map/world-2048.webp',
      full: '/map/world.webp',
    },
    tree: {
      id: 'tree',
      name: 'World Tree',
      bounds: Object.fromEntries(
        Object.entries(TREE_BOUNDS).map(([k, v]) => [k, round3(v)])
      ),
      focus: {
        left: round3(TREE_BOUNDS.left + (l / N) * units),
        right: round3(TREE_BOUNDS.left + (r / N) * units),
        top: round3(TREE_BOUNDS.top - (t / N) * units),
        bottom: round3(TREE_BOUNDS.top - (b / N) * units),
      },
      image: '/map/tree-2048.webp',
      full: '/map/tree.webp',
    },
  },
  markers: markers
    .sort(
      (a, b) =>
        a.map.localeCompare(b.map) ||
        a.layer.localeCompare(b.layer) ||
        a.name.localeCompare(b.name)
    )
    .map((m) => ({ id: id(m), ...m })),
};
await writeFile(
  path.join(root, 'src/data/worldmap.json'),
  JSON.stringify(out) + '\n'
);
console.log(`Wrote ${out.markers.length} markers.`);
