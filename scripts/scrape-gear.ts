// Builds items, equipment stats, recipes, buildings, technologies and where
// items come from out of paldb.cc's item, building and technology pages. The wiki
// on wiki.gg adds its notes on gathering. Writes JSON into src/data/gear, with
// small WebP icons in public/items and public/buildings (--no-images skips those).
// Run with `npm run scrape:gear` (needs src/data/pals.json).
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  cardFacts,
  cardText,
  headings,
  num,
  page,
  tidy,
  type Page,
} from './paldb.ts';
import { prune, save, skipImages, wanted } from './images.ts';
import {
  imageUrls,
  notFewer,
  readJson,
  root,
  slug,
  sleep,
  stripMarkup,
  unusedNames,
  wikitext,
} from './wiki.ts';
import type {
  Building,
  GearStats,
  Item,
  ItemSources,
  Pal,
  Rarity,
  Recipe,
  Tech,
} from '../src/types.ts';

const outDir = path.join(root, 'src/data/gear');

const LISTS = [
  'Weapon',
  'Sphere',
  'Sphere_Module',
  'Armor',
  'Accessory',
  'Material',
  'Consumable',
  'Ammo',
  'Ingredient',
  'Key_Items',
  'Glider',
  'Schematic',
  'Schematics',
  'Skill_Fruit',
  'Legendary',
  'Production',
  'Pal',
  'Storage',
  'Food',
  'Infrastructure',
  'Lighting',
  'Foundations',
  'Defenses',
  'Furniture',
  'Other',
];

/** paldb's building types, in the words the app uses */
const BUILDING_TYPES: Record<string, string> = {
  Production: 'Production',
  Storage: 'Storage',
  Infrastructure: 'Infrastructure',
  Pal: 'Pal',
  Lighting: 'Lighting',
  Defenses: 'Defense',
  Other: 'Other Structures',
  Food: 'Food',
  Furniture: 'Furniture',
  Foundations: 'Foundation',
};
const ITEM_TYPES: Record<string, string> = { 'Key Items': 'Key Item' };

const SUBTYPES: [RegExp, string][] = [
  [/^WeaponMelee/, 'Melee'],
  [/^Weapon(Bow|Crossbow)/, 'Bow'],
  [/^WeaponThrow/, 'Thrown'],
  [/^WeaponFishingRod/, 'Fishing rod'],
  [/^WeaponGrapplingGun/, 'Grappling gun'],
  [/^Weapon/, 'Gun'],
  [/^ArmorHead/, 'Headgear'],
  [/^ArmorBody/, 'Body armor'],
  [/^Shield/, 'Shield'],
  [/^ConsumeWazaMachine/, 'Skill fruit'],
  [/^ConsumeBullet/, 'Ammo'],
  [/^Food/, 'Food'],
  [/^Drug|^Medicine|^ConsumeBandage/, 'Medicine'],
  [/^MaterialPalEgg/, 'Pal egg'],
  [/^MaterialMonster/, 'Pal material'],
  [/^Material/, 'Material'],
  [/^Essential_PalGear/, 'Pal gear'],
  [/^Prod_Craft/, 'Crafting'],
  [/^Prod_Furnace/, 'Furnace'],
  [/^Prod_Resource/, 'Resources'],
  [/^Prod_Medicine/, 'Medicine'],
];

/** A paldb file name as words */
const words = (s: string) => tidy(s.replace(/_/g, ' '));

function range(text: string) {
  const [min, max] = tidy(text).split(/[–-]/);
  return { min: num(min) ?? undefined, max: num(max ?? min) ?? undefined };
}
const percent = (s: string) => num(tidy(s).replace('%', '')) ?? undefined;

/** Drop undefined fields so the JSON stays small */
const compact = <T extends object>(o: T): T =>
  Object.fromEntries(
    Object.entries(o).filter(
      ([, v]) => v !== undefined && !(Array.isArray(v) && v.length === 0)
    )
  ) as T;

console.log('Reading the item lists…');
const hrefs = new Set<string>();
for (const list of LISTS) {
  const $ = await page(list);
  $?.('a.itemname[href]').each((_, a) => {
    const href = $(a).attr('href') ?? '';
    if (href && !/[?#/]/.test(href)) hrefs.add(href);
  });
}
console.log(`${hrefs.size} pages to read`);

const pals = await readJson<Pal[]>('src/data/pals.json');
const palNames = new Set(pals.map((p) => p.name));
const unused = await unusedNames();
/** The Pal a row of drops is for, if it is one or its Alpha */
const palOf = (name: string, code: string) =>
  pals.find((p) => p.name === name) ??
  (/^boss_/i.test(code)
    ? // not a tower boss, "Zoe & Grizzbolt"
      pals.find(
        (p) => name.endsWith(` ${p.name}`) && !name.endsWith(` & ${p.name}`)
      )
    : undefined);
/** Whether a Pal's own page already says it drops this */
const drops = (pal: Pal, item: string) =>
  [...pal.drops, ...pal.alphaDrops].some((d) => d.item === item);
const humanPage = await page('Humans');
const humans = new Set(
  humanPage?.('a.itemname[data-pal-id]')
    .toArray()
    .map((a) => tidy(humanPage(a).text()))
);

const items = new Map<string, Item>();
const buildings = new Map<string, Building>();
const recipes: Recipe[] = [];
const sources: Record<string, ItemSources> = {};
const icons = new Map<string, { file: string; url: string; name: string }>();

/** Qualities of items that nothing can make, as "name|quality" */
const unusable = new Set<string>();

const source = (
  name: string
): ItemSources & Required<Pick<ItemSources, 'shops' | 'found' | 'dropped'>> =>
  (sources[name] ??= { shops: [], found: [], dropped: [] }) as never;

/** Recipes in a Production card; a card with stations lists one recipe per bench */
function readRecipes(
  $: Page,
  heading: Parameters<Page>[0],
  kind: Recipe['kind'],
  quality: Rarity | undefined,
  product: string
) {
  const card = $(heading).parent();
  const stations = card
    .find('.row a.itemname')
    .toArray()
    .map((a) => tidy($(a).text()));
  card.find('tbody tr').each((_, tr) => {
    const cells = $(tr).children('td');
    const materials = cells.eq(0);
    const ingredients = materials
      .find('a.itemname')
      .toArray()
      .map((a) => ({
        name: tidy($(a).text()),
        qty: num(tidy($(a).nextAll('small.itemQuantity').first().text())) ?? 1,
      }));
    if (ingredients.length === 0) return;
    const workload = num(
      tidy(
        materials
          .find('img[src*="T_icon_status_05"]')
          .parent()
          .find('small')
          .text()
      )
    );
    const made = cells.eq(1);
    const name = tidy(made.find('a').first().text()) || product;
    if (name !== product) return; // a workbench's page also lists all it makes
    const schematic = tidy(cells.eq(2).find('a').first().text());
    const base = {
      product: name,
      kind,
      qty: num(tidy(made.find('small.itemQuantity').first().text())) ?? 1,
      workload: workload ?? undefined,
      quality: quality && quality !== 'Common' ? quality : undefined,
      ingredients: ingredients.sort((a, b) => a.name.localeCompare(b.name)),
      schematic: schematic || undefined,
    };
    if (schematic.startsWith('Blueprint_')) {
      // only the game's internal name, for a schematic that isn't in the game;
      // the basic version can still be made
      if (base.quality) {
        unusable.add(`${name}|${base.quality}`);
        return;
      }
      base.schematic = undefined;
    }
    if (kind === 'building' || stations.length === 0)
      recipes.push(compact(base));
    else
      for (const station of stations)
        recipes.push(compact({ ...base, station }));
  });
}

/** An item's text, then the effects the site lists below it: "… Aerial Dash +1." */
function describe($: Page, popup: Parameters<Page>[0]) {
  const body = $(popup).find('.card-body').first().clone();
  const effects = body
    .find('.item_skill_bar')
    .toArray()
    .map((x) => tidy($(x).text()));
  body.find('.item_skill_bar').remove();
  const text = cardText(body.text());
  return effects.length ? tidy(`${text} ${effects.join(', ')}.`) : text;
}

/** Shops that take something other than Gold Coins */
const OTHER_CURRENCY = /Bounty|Medal|Arena/;
const SHOPS: [RegExp, string][] = [
  [/^Wander/, 'Wandering Merchant'],
  [/^Vagrant/, 'Vagrant Trader'],
  [/^Caravan/, 'Caravan Merchant'],
  [/^Dungeon/, 'Dungeon Merchant'],
  [/^Bounty/, 'Bounty Merchant'],
  [/^Medal/, 'Medal Merchant'],
  [/^Arena/, 'Arena Merchant'],
];

/** The regions in the game's internal names */
const REGIONS: [RegExp, string][] = [
  [/^Grass/, 'Grassland'],
  [/^Forest/, 'Forest'],
  [/^Dess?ert/, 'Desert'],
  [/^Volcano/, 'Volcano'],
  [/^Snow/, 'Snowfield'],
  [/^Sakura/, 'Sakurajima'],
  [/^(Feybreak|Viking|Yamijima)/, 'Feybreak'],
  [/^(Sunreach|Skyland)/, 'Sunreach'],
  [/^Yakushima/, 'Yakushima'],
  [/^WorldTree/, 'World Tree'],
];
/** What follows the region in a loot table's name, such as Forest02_Fishing */
const REGION_LOOT: [RegExp, string, string][] = [
  [/Fish_?pond$/i, 'fishing pond', 'Fishing'],
  [/Fishing$/i, 'fishing', 'Fishing'],
  [/NPC$/, 'people', 'People'],
  [/Supply$/, 'supply drop', 'Supply drop'],
  [/Dungeon_\w+$/, 'dungeon', 'Dungeon'],
  [/WaterTreasure$/, 'water chest', 'Chest'],
  [/FireTreasure$/, 'fire chest', 'Chest'],
  [/ElectricTreasure$/, 'electric chest', 'Chest'],
  [/Drop(_\w+)?$/, 'ground loot', 'Ground loot'],
  [/^(Treasure)?$/, 'chest', 'Chest'],
];
/** Groups that attack bases, whose raids have rewards */
const RAIDERS =
  /^(Herd of|Syndicate|Free Pal Alliance|(Brothers of the )?Eternal Pyre|PAL Genetic|Moonflower|(Rampaging |Roaming )?Feybreak \w+|Test of the Covenant|Counterfeit)/;
/** Tables the game keeps for testing, or that only hold one thing */
const NOT_LOOT =
  /^(DevTest|Salvage_Test|AssaultRifle|CharacterSpawnItem|PalSphere|PalCapturedCage|Arrow$|Fruits$|Wood$|Stone$|CopperOre$)/;

/** Where a chest or reward table is, from its internal name, in plain words */
function lootPlace(
  raw: string
): { label: string; category: string } | undefined {
  if (!raw || NOT_LOOT.test(raw)) return undefined;
  const regionOf = (s: string) => REGIONS.find(([re]) => re.test(s))?.[1];
  let m = raw.match(/^TreasureMap0?(\d+)$/);
  if (m)
    return { label: `Treasure Map (tier ${m[1]})`, category: 'Treasure map' };
  m = raw.match(/^EnemyCamp_(.+)$/);
  if (m) {
    const kind = /Sea[Bb]ase/.test(m[1]) ? 'sea base' : 'enemy camp';
    const chest = /Goal/.test(m[1]) ? ', main chest' : '';
    return {
      label: `${regionOf(m[1]) ?? 'Any'} ${kind}${chest}`,
      category: 'Enemy camp',
    };
  }
  m = raw.match(/^Salvage_Rank(\d+)$/);
  if (m) return { label: `Salvaging (rank ${m[1]})`, category: 'Fishing' };
  if (raw === 'Expedition_Training')
    return { label: 'Forbidden Laboratory expedition', category: 'Expedition' };
  m = raw.match(/^Expedition_([A-Za-z]+?)(_Hard)?$/);
  if (m)
    return {
      label: `${regionOf(m[1]) ?? m[1]} expedition${m[2] ? ' (hard)' : ''}`,
      category: 'Expedition',
    };
  m = raw.match(/^Junk_(.+)$/);
  if (m)
    return {
      label: `${regionOf(m[1]) ?? m[1]} junk pile`,
      category: 'Junk pile',
    };
  m = raw.match(/^Fruits_(\w+?)_\d+$/);
  if (m)
    return {
      label: `${regionOf(m[1]) ?? m[1]} skill fruit tree`,
      category: 'Fruit tree',
    };
  m = raw.match(/^Treasure_(\w+)_Grade_0?(\d+)$/);
  if (m)
    return {
      label: `${regionOf(m[1]) ?? m[1]} chest (grade ${m[2]})`,
      category: 'Chest',
    };
  m = raw.match(/^Lv(\d+) Oilrig (\w+) Chest$/);
  if (m)
    return {
      label: `Lv. ${m[1]} oil rig, ${m[2].toLowerCase()} chest`,
      category: 'Chest',
    };
  if (raw.startsWith('SmallIsland'))
    return { label: 'Small island chest', category: 'Chest' };
  const region = regionOf(raw);
  if (region && !/\s/.test(raw)) {
    const rest = raw.replace(/^[A-Z][a-z]+(Tree|jima)?\d*_?/, '');
    // "Sunreach_Treasure_Fishing" is fishing all the same
    const loot = REGION_LOOT.find(([re]) => re.test(rest));
    if (loot) return { label: `${region} ${loot[1]}`, category: loot[2] };
  }
  m = raw.match(/^(\w+)_Drop$/);
  const dropper = m && pals.find((p) => p.code === m?.[1])?.name;
  if (dropper) return { label: `${dropper}’s loot`, category: 'Ground loot' };
  // what's left without a space is an internal name we don't know
  if (!/\s/.test(raw)) {
    unknownLoot.add(raw);
    return undefined;
  }
  return {
    label: words(raw),
    category: raw.startsWith('Mission')
      ? 'Mission'
      : RAIDERS.test(raw)
        ? 'Base raid'
        : /^Ancient Ruin| Relic$/.test(raw)
          ? 'Chest'
          : 'Reward',
  };
}
const unknownLoot = new Set<string>();

function readSources($: Page, name: string, cost: number | undefined) {
  const shops = new Set<string>();
  for (const h of headings($, 'Wandering Merchant')) {
    $(h)
      .parent()
      .find('tbody tr')
      .each((_, tr) => {
        const raw = words(tidy($(tr).children('td').eq(1).text())).replace(
          /\s*\d+(\s+\d+)*$/,
          ''
        );
        const merchant =
          SHOPS.find(([re]) => re.test(raw))?.[1] ??
          (raw ? `${raw} merchant` : '');
        if (!merchant || shops.has(merchant)) return;
        shops.add(merchant);
        source(name).shops.push(
          compact(
            OTHER_CURRENCY.test(merchant)
              ? { merchant }
              : { merchant, cost, currency: cost ? 'Gold Coin' : undefined }
          )
        );
      });
  }
  const found = new Map<string, NonNullable<ItemSources['found']>[number]>();
  for (const h of headings($, 'Treasure Box')) {
    $(h)
      .parent()
      .find('tbody tr')
      .each((_, tr) => {
        const cells = $(tr).children('td');
        const raw = tidy(cells.eq(0).text());
        const ranch = raw.match(/^(.+?) Ranch(?:Gold|Rank|Caramel)?_?\s*\d*$/);
        if (ranch) {
          const row = {
            category: 'Ranch',
            // only the golden one lays them
            label: `Produced by ${name === 'Golden Egg' ? 'golden ' : ''}${ranch[1]}`,
            ...range(cells.eq(2).text()),
          };
          found.set(`Ranch|${row.label}`, compact(row));
          return;
        }
        const place = lootPlace(raw);
        if (!place) return;
        const { label, category } = place;
        const row = compact({
          category,
          label,
          // the site rounds the rarest to 0%
          chance: percent(cells.eq(3).text()) || undefined,
          ...range(cells.eq(2).text()),
        });
        const known = found.get(`${category}|${label}`);
        if (!known || (row.chance ?? 0) > (known.chance ?? 0))
          found.set(`${category}|${label}`, row);
      });
  }
  if (found.size) source(name).found.push(...found.values());
  const targets = new Map<
    string,
    NonNullable<ItemSources['dropped']>[number]
  >();
  for (const h of headings($, 'Dropped By')) {
    $(h)
      .parent()
      .find('tbody tr')
      .each((_, tr) => {
        const cells = $(tr).children('td');
        const link = cells.eq(0).find('a[data-pal-id]').first();
        if (/Skillfruit Orchard/.test(cells.eq(0).text())) {
          const chance = cells
            .eq(2)
            .text()
            .match(/([\d.]+)%/)?.[1];
          source(name).found.push(
            compact({
              category: 'Orchard',
              label: 'Skillfruit Orchard, from fruit of the same element',
              chance: num(chance) ?? undefined,
              ...range(cells.eq(1).text().replace('x', '')),
            })
          );
          return;
        }
        const target = tidy(link.text());
        const code = link.attr('data-pal-id') ?? '';
        // what follows the name: "Lv.80", "WorldTree", "(Raid)", "Lv.76 (Tower Hard)"
        const when = tidy(cells.eq(0).clone().find('a').remove().end().text());
        if (!target || target.startsWith('Test')) return;
        const pal = palOf(target, code);
        if (pal && !/Raid|Tower/.test(when) && drops(pal, name)) return;
        // some of the game's leftovers have only an internal name
        if (/^BOSS_NAME|^[A-Z][a-z]+[A-Z]\S*$/.test(target)) return;
        const type =
          /Raid|Tower/.test(when) || /^boss_/i.test(code)
            ? 'Boss'
            : /^PREDATOR_/i.test(code)
              ? 'Predator Pal'
              : pal
                ? 'Special Pal'
                : humans.has(target)
                  ? 'Human'
                  : 'Other enemy';
        const variant =
          when
            .replace(/\((?:Tower )?(\w+)\)/, '$1')
            .replace(/^(Lv)\.(\d+) (\w+)$/, '$3, $1. $2')
            .replace(/^Lv\./, 'Lv. ')
            .replace('WorldTree', 'World Tree') ||
          (/First Defeat/.test(cells.eq(2).text())
            ? 'First defeat'
            : code.endsWith('_Gold')
              ? 'Golden'
              : code.endsWith('_Flower')
                ? 'With a flower'
                : undefined);
        const row = compact({
          target,
          type,
          variant,
          chance: percent(cells.eq(2).text()) || undefined,
          ...range(cells.eq(1).text()),
        });
        const key = `${target}|${variant ?? ''}`;
        const known = targets.get(key);
        if (!known || (row.chance ?? 0) > (known.chance ?? 0))
          targets.set(key, row);
      });
  }
  if (targets.size) source(name).dropped.push(...targets.values());
}

for (const href of hrefs) {
  const $ = await page(href);
  if (!$) continue;
  const popups = $('.col-lg-4 .card.itemPopup').toArray();
  const stats = headings($, 'Stats');
  const others = headings($, 'Others');
  if (!popups.length || !stats.length || !stats[0]) continue;
  const first = $(popups[0]);
  const pageName = tidy(first.find('.hover_banner a.itemname').first().text());
  if (!pageName || palNames.has(pageName)) continue;
  const facts = cardFacts($, stats[0]);
  const rawType = facts.get('Type') ?? '';
  const isBuilding = rawType in BUILDING_TYPES || !facts.has('MaxStackCount');

  if (isBuilding) {
    if (buildings.has(pageName) || unused.has(pageName)) continue;
    const other = others[0] ? cardFacts($, others[0]) : new Map();
    const id = slug(pageName);
    buildings.set(
      pageName,
      compact({
        id,
        name: pageName,
        type: BUILDING_TYPES[rawType] ?? 'Other Structures',
        subtype: SUBTYPES.find(([re]) =>
          re.test(other.get('TypeB') ?? '')
        )?.[1],
        description: describe($, popups[0]) || undefined,
        hp: num(other.get('Hp')) ?? undefined,
        capacity: num(facts.get('Slots')) ?? undefined,
      })
    );
    const icon = first.find('.hover_icon_bg img').attr('src');
    if (icon)
      icons.set(`buildings/${id}`, {
        file: `buildings/${id}.webp`,
        url: icon,
        name: pageName,
      });
    for (const h of headings($, 'Production'))
      readRecipes($, h, 'building', undefined, pageName);
    continue;
  }

  // Each block of stats is one quality of an item, or one named tier of it:
  // a page can hold Attack Pendant, +1 and +2, or five qualities of Advanced Bow.
  const blocks: {
    name: string;
    quality: Rarity | undefined;
    gear: GearStats;
    buy?: number;
    weight?: number;
    other: Map<string, string>;
    type: string;
    food?: Map<string, string>;
    description: string;
    icon?: string;
  }[] = [];
  let block = -1;
  for (const h of $('h5.card-title').toArray()) {
    const title = tidy($(h).text());
    if (title === 'Stats') {
      block++;
      const popup = $(popups[block]);
      const name = tidy(popup.find('.hover_banner a.itemname').first().text());
      const s = cardFacts($, h);
      const coinRow = $(h)
        .parent()
        .children('div')
        .filter(
          (_, r) => tidy($(r).children('div').first().text()) === 'Gold Coin'
        );
      const tip = coinRow.find('[data-bs-title]').attr('data-bs-title') ?? '';
      const quality = (s.get('Rarity') ?? undefined) as Rarity | undefined;
      blocks.push({
        name: name || pageName,
        quality,
        type: s.get('Type') ?? rawType,
        buy: num(s.get('Gold Coin')) ?? undefined,
        weight: num(s.get('Weight')) ?? undefined,
        description: describe($, popups[block]),
        icon: popup.find('.hover_icon_bg img').attr('src'),
        other: new Map(),
        gear: compact({
          quality,
          sell: num(tip.match(/Sell:\s*([\d.]+)/)?.[1]) ?? undefined,
          durability: num(s.get('Durability')) ?? undefined,
          attack: num(s.get('Attack')) ?? undefined,
          defense: num(s.get('Defense')) ?? undefined,
          health: num(s.get('Health')) ?? undefined,
          shield: num(s.get('Shield')) ?? undefined,
          capture:
            num(
              tidy(popup.find('.hover_icon_bg').text()).match(
                /Capture Power\s*(\d+)/
              )?.[1]
            ) ?? undefined,
        }),
      });
    }
    const current = blocks[block];
    if (!current) continue;
    if (title === 'Others') current.other = cardFacts($, h);
    else if (title === 'Foods') current.food = cardFacts($, h);
    else if (title === 'Production') {
      // only a later tier of the same item is an upgrade; a saddle's Legendary
      // is simply its rarity
      const upgrade = blocks.findIndex((x) => x.name === current.name) < block;
      readRecipes(
        $,
        h,
        'item',
        upgrade ? current.quality : undefined,
        current.name
      );
    }
  }

  const byName = new Map<string, typeof blocks>();
  for (const b of blocks)
    byName.set(b.name, [...(byName.get(b.name) ?? []), b]);
  for (const [name, all] of byName) {
    // a block still showing the game's "en Text" stand-in is an unfinished
    // variant, such as a second Pal Sphere with no quality
    const finished = all.filter((g) => g.description);
    const group = finished.length ? finished : all;
    const b = group[0];
    if (!b || items.has(name) || unused.has(name)) continue;
    if (/^Test|^Debug|^NewItem/i.test(name)) continue;
    const typeB = b.other.get('TypeB') ?? '';
    // not in the game, unless something actually gives it
    const given =
      headings($, 'Production').length +
        headings($, 'Treasure Box').length +
        headings($, 'Dropped By').length >
      0;
    const egg = typeB === 'MaterialPalEgg'; // laid or given, never looted
    if (!b.other.has('bLegalInGame') && !given && !egg) continue;
    const id = slug(name);
    const gear = group.map((g) =>
      compact({
        ...g.gear,
        effect:
          g.description && g.description !== b.description
            ? g.description
            : undefined,
      })
    );
    const hasStats = gear.some(
      (g) =>
        g.durability ??
        g.attack ??
        g.defense ??
        g.health ??
        g.shield ??
        g.capture
    );
    const type =
      typeB.includes('PassiveSkillChange') && b.type === 'Key Items'
        ? 'Implant'
        : (ITEM_TYPES[b.type] ?? (b.type || 'Other Item'));
    items.set(
      name,
      compact({
        id,
        name,
        type,
        subtype: SUBTYPES.find(([re]) => re.test(typeB))?.[1],
        description: b.description || undefined,
        rarity: b.quality,
        sell: b.gear.sell,
        weight: b.weight,
        food: b.food && {
          nutrition: num(b.food.get('Nutrition')) ?? undefined,
          sanity: num(b.food.get('SAN')) ?? undefined,
        },
        gear: hasStats ? gear : undefined,
      })
    );
    if (name === pageName) readSources($, name, b.buy);
    if (b.icon && type !== 'Schematic')
      icons.set(`items/${id}`, { file: `items/${id}.webp`, url: b.icon, name });
  }
}

if (unknownLoot.size)
  console.log('  unknown loot tables:', [...unknownLoot].join(', '));

// ---- wild eggs, from the table of what hatches where
const eggPage = await page('Eggs');
if (eggPage) {
  const eggPlaces = new Map<string, Set<string>>();
  eggPage('table')
    .first()
    .find('tbody tr')
    .each((_, tr) => {
      const cells = eggPage(tr).children('td');
      const where = words(tidy(cells.eq(0).text()))
        .replace(/ grade 0?(\d+)$/i, ' (grade $1)')
        .replace(/^tenraku/i, 'Feybreak') // its Japanese name
        .replace(/^skyisland/i, 'Sunreach')
        .replace(/^worldtree/i, 'World Tree')
        .replace(/^glacier/i, 'Frozen')
        .replace(/^volcanic/i, 'Volcanic')
        .replace(/^grass/i, 'Grassland')
        .replace(/^desert/i, 'Desert');
      const egg = tidy(cells.eq(3).text());
      if (!egg || !where) return;
      eggPlaces.set(egg, (eggPlaces.get(egg) ?? new Set()).add(where));
    });
  for (const [egg, places] of eggPlaces)
    if (items.has(egg))
      source(egg).found.push(
        ...[...places].map((label) => ({ category: 'Wild egg', label }))
      );
}

// ---- technology
console.log('Reading technologies…');
const techPage = await page('Technologies');
if (!techPage) throw new Error('paldb.cc has no Technologies page');
const techList: Tech[] = [];
const techIds = new Set<string>();
const techCards = techPage('.hoverTech').toArray();
// what each one unlocks is in the tooltip the site loads for it
const unlockNames = await Promise.all(
  techCards.map(async (el) => {
    const query = techPage(el).attr('data-hover') ?? '';
    const tip = query && (await page(`hover${query}`));
    if (!tip) return [];
    // the last block; the text before it can link ingredients and workbenches
    return tip('.card-body')
      .children('div')
      .last()
      .find('a.itemname')
      .toArray()
      .map((a) => tidy(tip(a).text()));
  })
);
techCards.forEach((el, i) => {
  const t = techPage(el);
  const name = tidy(t.find('.hoverTechFooter').text());
  const level = num(
    tidy(t.parent().find('.justify-content-center').first().text())
  );
  if (!name) return;
  const ancient =
    /ancient|boss/i.test(t.attr('class') ?? '') ||
    t.closest('[id*="ncient"]').length > 0;
  let id = slug(name);
  for (let n = 2; techIds.has(id); n++) id = `${slug(name)}-${n}`;
  techIds.add(id);
  const unlocks = (unlockNames[i] ?? []).flatMap((n) => {
    const kind = items.has(n) ? 'item' : buildings.has(n) ? 'building' : null;
    return kind ? [{ kind, name: n } as const] : [];
  });
  const listed = new Set<string>();
  techList.push(
    compact({
      id,
      name,
      level: level ?? 0,
      cost: num(tidy(t.find('.hoverTechCost').text())) ?? 0,
      ancient: ancient ? true : undefined,
      unlocks: unlocks.filter((u) => !listed.has(u.name) && listed.add(u.name)),
    })
  );
  for (const u of unlocks) {
    const thing = (u.kind === 'item' ? items : buildings).get(u.name);
    if (thing) thing.tech ??= name;
  }
});
// leftovers: no text, nothing unlocks them, and at most a stand-in recipe
const BASICS = new Set(['Wood', 'Stone', 'Hardwood']);
const buildable = new Set(
  recipes
    .filter(
      (r) =>
        r.kind === 'building' && r.ingredients.some((x) => !BASICS.has(x.name))
    )
    .map((r) => r.product)
);
for (const [name, b] of buildings)
  if (!b.description && !b.tech && !buildable.has(name)) {
    console.log(`  left out: ${name}`);
    buildings.delete(name);
    icons.delete(`buildings/${b.id}`);
  }
techList.sort((a, b) => a.level - b.level || a.name.localeCompare(b.name));

// ---- notes from the wiki on what can't be crafted, bought or looted
const itemList = [...items.values()].sort((a, b) =>
  a.name.localeCompare(b.name)
);
const buildingList = [...buildings.values()].sort((a, b) =>
  a.name.localeCompare(b.name)
);
console.log('Fetching the wiki’s notes on gathering…');
const itemPages = await wikitext(itemList.map((i) => i.name));
for (const item of itemList) {
  const text = itemPages.get(item.name);
  if (!text) continue;
  const section =
    text.match(/===\s*Other Drops\s*===([\s\S]*?)(?=\n==|$)/)?.[1] ?? '';
  const other = [...section.matchAll(/^\*+\s*(.+)$/gm)]
    .map((m) => stripMarkup(m[1]))
    .filter(Boolean);
  if (other.length) source(item.name).other = other;
}
// ways to get something that neither site records, from the game's patch notes
const RADIANT =
  'A rare result of breeding Pals in the Ancient Hatchery. More powerful Pals may hatch from it.';
const NOTES: Record<string, string> = {
  'Astralym Egg':
    'The reward for the side mission The End of the World, which starts once you’ve beaten the World Tree boss',
  'Radiant Mutated Egg': RADIANT,
  'Large Radiant Mutated Egg': RADIANT,
  'Huge Radiant Mutated Egg': RADIANT,
};
for (const [name, note] of Object.entries(NOTES)) {
  if (!items.has(name)) throw new Error(`No item to add a note to: ${name}`);
  (source(name).other ??= []).push(note);
}
for (const entry of Object.values(sources)) {
  for (const k of ['shops', 'found', 'dropped'] as const)
    if (entry[k]?.length === 0) delete entry[k];
}

// paldb lists plantations as what the Mill "uses" for crops; nothing is crafted
// from them. Recipes for things the wiki flags as unused go the way of the things.
// So do upgrades whose schematic can't be had, and what's made from something
// that isn't in the game.
for (const r of recipes)
  if (
    r.quality &&
    r.schematic &&
    (unused.has(r.schematic) || !items.has(r.schematic))
  )
    unusable.add(`${r.product}|${r.quality}`);
const craftable = recipes.filter(
  (r) =>
    !unused.has(r.product) &&
    !unusable.has(`${r.product}|${r.quality ?? ''}`) &&
    (r.kind !== 'building' || buildings.has(r.product)) &&
    r.ingredients.every((i) => items.has(i.name))
);
for (const item of itemList) {
  if (!item.gear) continue;
  item.gear = item.gear.filter(
    (g) => !unusable.has(`${item.name}|${g.quality ?? ''}`)
  );
}
console.log(`${unusable.size} qualities left out: nothing can make them`);
recipes.length = 0;
recipes.push(...craftable);
recipes.sort(
  (a, b) =>
    a.product.localeCompare(b.product) ||
    (a.quality ?? '').localeCompare(b.quality ?? '') ||
    (a.station ?? '').localeCompare(b.station ?? '')
);

const itemNames = new Set(items.keys());
const unknownIngredients = [
  ...new Set(
    recipes
      .flatMap((r) => r.ingredients)
      .filter((i) => !itemNames.has(i.name))
      .map((i) => i.name)
  ),
];
console.log(
  `${itemList.length} items, ${buildingList.length} buildings, ${recipes.length} recipes, ${techList.length} technologies, ${unknownIngredients.length} unlisted ingredients`
);
if (unknownIngredients.length)
  console.log('  e.g.', unknownIngredients.slice(0, 10).join(', '));
for (const [what, list, file] of [
  ['items', itemList, 'items'],
  ['buildings', buildingList, 'buildings'],
  ['recipes', recipes, 'recipes'],
  ['technologies', techList, 'tech'],
] as const)
  await notFewer(what, list.length, `src/data/gear/${file}.json`);

// Pal drops that have an item page, so the Paldex pages can link them without loading the item data
const dropNames = new Set(
  pals.flatMap((p) => [...p.drops, ...p.alphaDrops].map((d) => d.item))
);
const linkableDrops = [...dropNames].filter((n) => itemNames.has(n)).sort();

await mkdir(outDir, { recursive: true });
await writeFile(
  path.join(root, 'src/data/unused.json'),
  JSON.stringify([...unused].sort()) + '\n'
);
await writeFile(
  path.join(root, 'src/data/dropItems.json'),
  JSON.stringify(linkableDrops) + '\n'
);
const write = (name: string, data: unknown) =>
  writeFile(path.join(outDir, name), JSON.stringify(data) + '\n');
await Promise.all([
  write('items.json', itemList),
  write('buildings.json', buildingList),
  write('recipes.json', recipes),
  write('tech.json', techList),
  write('sources.json', sources),
]);

// ---- icons
if (!skipImages) {
  await mkdir(path.join(root, 'public/items'), { recursive: true });
  await mkdir(path.join(root, 'public/buildings'), { recursive: true });
  const todo: { file: string; url: string; name: string }[] = [];
  for (const icon of icons.values())
    if (await wanted(path.join(root, 'public', icon.file))) todo.push(icon);
  console.log(`Fetching ${todo.length} icons…`);
  const inPublic = (f: string) => path.join(root, 'public', f);
  const failed: typeof todo = [];
  for (let i = 0; i < todo.length; i += 4) {
    await Promise.all(
      todo.slice(i, i + 4).map(async (icon) => {
        if (!(await save(icon.url, inPublic(icon.file), 96))) failed.push(icon);
      })
    );
    await sleep(100);
  }
  // some of paldb's files aren't served; the wikis have most of those
  const titles = failed.map((f) => `${f.name} icon.png`);
  const fromWikis = await imageUrls(titles);
  let saved = todo.length - failed.length;
  for (const f of failed) {
    const url = fromWikis.get(`${f.name} icon.png`);
    if (url && (await save(url, inPublic(f.file), 96))) saved++;
    await sleep(100);
  }
  console.log(`Saved ${saved} of ${todo.length} icons`);
  const files = [...icons.values()].map((i) => i.file);
  for (const folder of ['items', 'buildings'])
    await prune(
      folder,
      new Set(
        files
          .filter((f) => f.startsWith(`${folder}/`))
          .map((f) => path.basename(f))
      )
    );
}
console.log('Done.');
