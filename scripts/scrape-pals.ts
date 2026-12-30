// Builds the Pal data from paldb.cc: every Pal with its stats, work, skills,
// drops and breeding values, the active and passive skills, and the breeding
// rules. Writes pals.json, skills.json, passives.json, breeding.json and meta.json
// into src/data, with icons and art in public/pals (--no-images skips those).
// Run with `npm run scrape:pals`. The wiki on wiki.gg adds the one thing paldb has no
// place for: the category of each partner skill.
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  cardFacts,
  cardText,
  cdn,
  fetchedOn,
  gameVersion,
  headings,
  num,
  page,
  palSource,
  tidy,
  unmark,
  type Page,
} from './paldb.ts';
import { prune, save, skipImages, wanted } from './images.ts';
import {
  cargo,
  fandomArtNames,
  imageUrls,
  notFewer,
  root,
  sleep,
  slug,
} from './wiki.ts';
import type {
  ActiveSkill,
  BreedingRules,
  Drop,
  Element,
  Pal,
  PalStats,
  PassiveSkill,
  WorkType,
} from '../src/types.ts';

const dataDir = path.join(root, 'src/data');
const imgDir = path.join(root, 'public/pals');

const SIZES: Record<string, string> = {
  XS: 'Extra Small',
  S: 'Small',
  M: 'Medium',
  L: 'Large',
  XL: 'Extra Large',
};
/** The game's names for the elements */
const ELEMENT_CODES: Record<string, Element> = {
  Normal: 'Neutral',
  Fire: 'Fire',
  Water: 'Water',
  Leaf: 'Grass',
  Electricity: 'Electric',
  Ice: 'Ice',
  Earth: 'Ground',
  Dark: 'Dark',
  Dragon: 'Dragon',
};

/** A card's label and value rows; a page can have later cards for another form of the Pal */
function facts($: Page, heading: string) {
  const first = headings($, heading)[0];
  return first ? cardFacts($, first) : new Map<string, string>();
}

function stats($: Page): PalStats {
  const s = facts($, 'Stats');
  const m = facts($, 'Movement');
  const o = facts($, 'Others');
  return {
    hp: num(s.get('Health')),
    attack: num(s.get('Attack')),
    defense: num(s.get('Defense')),
    workSpeed: num(s.get('Work Speed')),
    stamina: num(m.get('Stamina')),
    slowWalk: num(m.get('SlowWalkSpeed')),
    walk: num(m.get('WalkSpeed')),
    run: num(m.get('RunSpeed')),
    rideSprint: num(m.get('RideSprintSpeed')),
    transport: num(m.get('TransportSpeed')),
    swim: num(m.get('SwimSpeed')),
    swimDash: num(m.get('SwimDashSpeed')),
    expRatio: num(o.get('ExpRatio')),
    captureRate: num(s.get('CaptureRateCorrect')),
  };
}

/** Rows of a Possible Drops table */
function drops($: Page, alpha: boolean): Drop[] {
  const out: Drop[] = [];
  const seen = new Set<string>();
  // only the first table of each kind: a later one belongs to another form
  const cards = $('h5.card-title')
    .toArray()
    .filter((h) => tidy($(h).text()).includes('Possible Drops'));
  const isAlpha = (h: (typeof cards)[number]) => $(h).text().includes('Alpha');
  const card = cards.find((h) => isAlpha(h) === alpha);
  const hasAlpha = cards.some(isAlpha);
  if (!card) return out;
  {
    $(card)
      .parent()
      .find('tbody tr')
      .each((_, tr) => {
        const cells = $(tr).children('td');
        // a raid boss's egg follows a link to the Pal itself
        const links = cells.eq(0).find('a');
        const thing = links.not('[data-pal-id]').first();
        const item = tidy((thing.length ? thing : links.first()).text());
        if (!item) return;
        const [min, max] = tidy(cells.eq(1).text()).split(/[–-]/);
        const level = num(tidy(cells.eq(2).text()));
        // Rows with a fifth cell come from other tables: with the cell filled in,
        // what a Pal drops at the World Tree; with it blank, what its Alpha adds.
        // Both kinds of Pal have both on their page.
        const from = cells.length > 4 ? tidy(cells.eq(3).text()) : undefined;
        if (from === '' && !alpha && hasAlpha) return;
        const worldTree = from === 'WorldTree';
        const firstDefeat = /First Defeat/.test($(tr).text());
        // the World Tree's are the same at every level
        const key = `${item}|${worldTree ? 'tree' : (level ?? '')}`;
        if (seen.has(key)) return;
        seen.add(key);
        out.push({
          item,
          chance: num(tidy(cells.last().text()).replace('%', '')),
          min: num(min),
          max: num(max ?? min),
          ...(level && !worldTree ? { minLevel: level } : {}),
          ...(worldTree ? { worldTree } : {}),
          ...(firstDefeat ? { firstDefeat } : {}),
        });
      });
  }
  return out;
}

const palName = ($: Page, a: Parameters<Page>[0]) => tidy($(a).text());

/** Parent, parent and child from a page's Unique Combo lines */
function uniqueCombos($: Page) {
  const out: { a: string; b: string; child: string; female?: string }[] = [];
  $('span:contains("Unique Combo")')
    .parent()
    .children('div')
    .each((_, row) => {
      const parts = $(row).find('a[data-pal-id]').toArray();
      if (parts.length !== 3) return;
      const [a, b, child] = parts.map((x) => palName($, x));
      if (!a || !b || !child) return;
      const female = parts
        .slice(0, 2)
        .find((x) =>
          ($(x).next('img').attr('src') ?? '').includes('Gender_Female')
        );
      out.push({ a, b, child, female: female && palName($, female) });
    });
  return out;
}

console.log('Reading the Pal list…');
const list = await page('Pals');
if (!list) throw new Error('paldb.cc has no Pals page');
const listed: { name: string; href: string; code: string; number: string }[] =
  [];
list('.col[data-filters]').each((_, col) => {
  const a = list(col).find('a.itemname[data-pal-id]').first();
  const no = tidy(list(col).find('span.text-white-50').first().text());
  const m = no.match(/#(\d+)([A-Z]?)/);
  if (!a.length || !m) return; // the list ends with Pals not in the Paldeck
  // another form of a listed Pal, such as the golden Chikipi, shares its page
  const href = a.attr('href') ?? '';
  if (listed.some((p) => p.href === href)) return;
  listed.push({
    name: tidy(a.text()),
    href,
    code: a.attr('data-pal-id') ?? '',
    number: `${(m[1] ?? '').padStart(3, '0')}${m[2] ?? ''}`,
  });
});
console.log(`${listed.length} Pals listed`);
await notFewer('Pals', listed.length, 'src/data/pals.json');

// the wiki sorts partner skills into categories
const wikiPartner = await cargo('PalPartnerSkill', ['palName', 'type']);
const partnerType = new Map(wikiPartner.map((r) => [r.palName, r.type]));

const pals: Pal[] = [];
const ignoreCombi = new Map<string, boolean>();
const combos: ReturnType<typeof uniqueCombos> = [];
const problems: string[] = [];

for (const entry of listed) {
  const $ = await page(entry.href);
  if (!$) throw new Error(`paldb.cc has no page for ${entry.name}`);
  const s = facts($, 'Stats');
  const o = facts($, 'Others');
  // the skill cards further down the page use the same element banner
  const elements = [
    ...new Set(
      $('.page-content div[style*="T_prt_palstatus_element"] > span')
        .filter((_, x) => $(x).closest('.activeSkill').length === 0)
        .first()
        .parent()
        .parent()
        .find('span')
        .toArray()
        .map((x) => tidy($(x).text()) as Element)
    ),
  ].slice(0, 2);
  if (!elements.length)
    for (const k of ['ElementType1', 'ElementType2']) {
      const e = ELEMENT_CODES[o.get(k) ?? ''];
      if (e) elements.push(e);
    }

  // the Alpha form has a page of its own, named with its title
  const bossLink = $('a[data-pal-id]')
    // Panthalus's own page is for the form you catch, itself marked as a boss
    .filter(
      (_, x) =>
        /^boss_/i.test($(x).attr('data-pal-id') ?? '') &&
        $(x).attr('href') !== entry.href
    )
    .first();
  const bossHref = bossLink.attr('href');
  const boss$ = bossHref ? await page(bossHref) : undefined;
  // the Tribes table names the Alpha in full, "The Cat's Pajamas Cattiva"
  const tribeName = $('td')
    .toArray()
    .map((td) => tidy($(td).text()))
    .find((t) => t.endsWith(` ${entry.name}`) && t !== entry.name);
  const fromHref =
    bossHref?.endsWith(`_${entry.href}`) === true
      ? decodeURIComponent(bossHref.slice(0, -entry.href.length - 1)).replace(
          /_/g,
          ' '
        )
      : undefined;
  // prefer the table's wording, which keeps apostrophes the address drops
  const tableTitle = tribeName?.slice(0, -entry.name.length - 1);
  const title =
    fromHref &&
    tableTitle &&
    tableTitle.replace(/[^\w]/g, '') === fromHref.replace(/[^\w]/g, '')
      ? tableTitle
      : fromHref;

  const work: Partial<Record<WorkType, number>> = {};
  // the first table; a later one belongs to another form of the Pal
  $('.workArray')
    .first()
    .find('a[href]')
    .each((_, a) => {
      const row = $(a).closest('.d-flex');
      const name = tidy(row.find('a').first().text()) as WorkType;
      const level = row.text().match(/Lv\s*(\d+)/)?.[1];
      if (name && level) work[name] = Number(level);
    });

  const partnerHead = tidy(
    $('a[href="Partner_Skill"]')
      .first()
      .closest('.mt-4')
      .next('div')
      .find('span')
      .first()
      .text()
  );
  // The text, with the item names, places and amounts paldb puts in links and
  // spans. Nested divs hold the saddle's technology level, so they're left out.
  const partnerBody = $('a[href="Partner_Skill"]')
    .first()
    .closest('.mt-4')
    .nextAll('.d-flex')
    .first()
    .find('.flex-grow-1')
    .first()
    .clone();
  partnerBody.find('div').remove();
  // an element's icon stands where the space before its name would be, and some
  // of the game's own lines have no space after a comma
  partnerBody.find('img').replaceWith(' ');
  const partnerText = unmark(tidy(partnerBody.text()))
    .replace(/,(?=[A-Za-z])/g, ', ')
    .replace(/ (?=[,.])/g, '');

  // the first Active Skills card; a second one belongs to another form
  const activeSkills: Pal['activeSkills'] = [];
  const skillCard = headings($, 'Active Skills')[0];
  $(skillCard ?? [])
    .parent()
    .find('.card.activeSkill')
    .each((_, card) => {
      const head = $(card).find('.itemHead').first();
      const level = head.text().match(/Lv\.?\s*(\d+)/)?.[1];
      const name = tidy(head.find('a').first().text());
      if (level && name) activeSkills.push({ name, level: Number(level) });
    });

  combos.push(...uniqueCombos($));
  ignoreCombi.set(slug(entry.name), o.get('IgnoreCombi') === '1');
  const rank = num(s.get('CombiRank'));
  if (rank === null) problems.push(`no breeding rank: ${entry.name}`);

  const summary = $('h5.card-title')
    .filter((_, h) => tidy($(h).text()) === 'Summary')
    .first() // a Pal with a trailer has it twice
    .parent()
    .clone();
  summary.find('h5').remove();

  // -1 for Astralym, which has no gender and can't be bred at all
  const genderless = (num(s.get('MaleProbability')) ?? 0) < 0;

  // one that can't be bred may still have an egg of its own, given by a mission
  const ownEgg = genderless && (await page(`${entry.href}_Egg`));
  const egg = s.get('Egg') ?? (ownEgg ? `${entry.name} Egg` : '');

  pals.push({
    id: slug(entry.name),
    name: entry.name,
    number: entry.number,
    code: entry.code,
    title: title || undefined,
    description: cardText(summary.text()) || undefined,
    elements,
    size: SIZES[s.get('Size') ?? ''] ?? s.get('Size') ?? '',
    work,
    hunger: num(o.get('FoodAmount')),
    nocturnal: o.get('Nocturnal') === '1',
    sellPrice: num(s.get('Gold Coin')),
    stats: stats($),
    alphaStats: boss$ && !genderless ? stats(boss$) : undefined,
    partnerSkill: partnerHead
      ? {
          name: partnerHead,
          type: partnerType.get(entry.name) ?? '',
          description: partnerText,
        }
      : undefined,
    activeSkills,
    passiveSkills: [
      ...new Set(
        $('.mt-4')
          .filter((_, x) => tidy($(x).text()) === 'Passive Skills')
          .first()
          .nextUntil('.mt-4')
          .find('[class*="passive-rank"]')
          .toArray()
          .map((x) => tidy($(x).text()).replace(/’/g, "'"))
      ),
    ],
    breeding: {
      rank: rank ?? 0,
      maleProbability: genderless ? null : num(s.get('MaleProbability')),
      egg,
      priority: num(o.get('CombiDuplicatePriority')),
      unique: false,
      ...(genderless ? { never: true } : {}),
    },
    drops: drops($, false),
    alphaDrops: drops(boss$ ?? $, !boss$),
  });
}

// ---- breeding rules
const idOf = new Map(pals.map((p) => [p.name, p.id]));
const crossed = combos.filter(
  (c) => c.a !== c.b && idOf.has(c.a) && idOf.has(c.b) && idOf.has(c.child)
);
const uniqueKids = new Set(crossed.map((c) => idOf.get(c.child)));
for (const p of pals) p.breeding.unique = uniqueKids.has(p.id);
const seen = new Set<string>();
const special: BreedingRules['special'] = [];
const byGender: BreedingRules['byGender'] = [];
for (const c of crossed) {
  const a = idOf.get(c.a) ?? '',
    b = idOf.get(c.b) ?? '',
    child = idOf.get(c.child) ?? '';
  const female = c.female ? idOf.get(c.female) : undefined;
  const row: [string, string, string] =
    female === b ? [b, a, child] : [a, b, child];
  const key = row.join('|');
  if (seen.has(key)) continue;
  seen.add(key);
  (female ? byGender : special).push(row);
}
// Subspecies (a letter on their number) with a recipe never come out of the rank
// lookup; a base species can have a recipe and still be reached by rank
const pool = Object.fromEntries(
  pals.map((p) => [
    p.id,
    !ignoreCombi.get(p.id) &&
      !(uniqueKids.has(p.id) && /[A-Z]$/.test(p.number)),
  ])
);
const sameOnly = pals.filter(
  (p) => ignoreCombi.get(p.id) && !uniqueKids.has(p.id) && !p.breeding.never
);
const breeding: BreedingRules = { pool, special, byGender };
console.log(
  `${Object.values(pool).filter(Boolean).length} Pals in the breeding pool, ${sameOnly.length} same-species only, ${special.length} fixed pairs, ${byGender.length} depending on gender`
);

// ---- skills
console.log('Reading skills…');
const skillPage = await page('Active_Skills');
if (!skillPage) throw new Error('paldb.cc has no Active_Skills page');
const skills = new Map<string, ActiveSkill>();
for (const tab of [
  'ActiveSkills',
  'BreedingOnlyActiveSkills',
  'BossActiveSkills',
]) {
  skillPage(`#${tab} .card.activeSkill`).each((_, card) => {
    const c = skillPage(card);
    const name = tidy(c.find('.itemHead a').first().text());
    // the boss tab also lists the game's internal names for raid boss moves
    if (!name || skills.has(name) || name.startsWith('Unique_')) return;
    const figures = c.find('span[style*="73ffff"]');
    const description = unmark(tidy(c.find('.card-body').text()));
    skills.set(name, {
      id: slug(name),
      name,
      description,
      element:
        (tidy(
          c.find('div[style*="T_prt_palstatus_element"] span').text()
        ) as Element) || undefined,
      cooldown: num(figures.eq(0).text()),
      power: num(figures.eq(1).text()),
      fruit: c.find('a[href^="Skill_Fruit"]').length > 0,
      boss: tab === 'BossActiveSkills',
      inheritable: c.find('[data-bs-title="Will not inherit"]').length === 0,
    });
  });
}
await notFewer('skills', skills.size, 'src/data/skills.json');
const skillList = [...skills.values()].sort((a, b) =>
  a.name.localeCompare(b.name)
);
for (const p of pals)
  for (const s of p.activeSkills)
    if (!skills.has(s.name))
      problems.push(`${p.name}: unknown skill ${s.name}`);

/** The game's own names for passive effects, in plain words */
const EFFECTS: Record<string, string> = {
  PalEggHatchingSpeed: 'Egg hatching speed',
  'BreedSpeed InBaseCamp': 'Breeding speed at the base',
  BreedSpeed: 'Breeding speed',
  ExplosionResist: 'Explosion resistance',
  AutoHPRegeneRate: 'Health regeneration',
  'ResistAdditionalEffect Burn': 'Burn resistance',
  'ResistAdditionalEffect Poison': 'Poison resistance',
  LifeSteal: 'Life steal',
  'RideJumpCount Increase': 'Extra jumps while ridden',
  'Sanity Decrease': 'Sanity loss',
  MoveSpeed: 'Movement speed',
  'FullStomatch Decrease': 'Hunger',
  'PalSP Increase': 'Stamina',
  SwimSpeed: 'Swimming speed',
  SelfDeathAddItemDrop: 'Items dropped when defeated',
  'WorkSuitabilityAddRank MonsterFarm': 'Ranching level',
  'ShopSellPrice Money Increase': 'Price when selling',
  'ShopBuyPrice Money Increase': 'Price when buying',
  ReloadSpeedUp: 'Reload speed',
  'ActiveSkillCoolTime Decrease': 'Active skill cooldown',
  'PlayerSP DecreaseRate': 'Stamina use',
};
const EFFECT_ELEMENTS: Record<string, string> = {
  Normal: 'Neutral',
  Leaf: 'Grass',
  Earth: 'Ground',
  Electricity: 'Electric',
};
/** Effects the site shows as a percentage though they are a plain number */
const COUNTED = /^(RideJumpCount|WorkSuitabilityAddRank)/;

/** "FullStomatch Decrease -15%" as "Hunger -15%" */
function plainEffect(line: string) {
  const m = line.match(/^(.+?) ([+-])([\d.]+)(%?)(.*)$/);
  if (!m) return line;
  const [, raw, sign, amount, percent, rest] = m;
  const element = raw.match(/^Element(Boost|Resist) (\w+)$/);
  const label = element
    ? `${EFFECT_ELEMENTS[element[2]] ?? element[2]} ${element[1] === 'Boost' ? 'damage' : 'resistance'}`
    : (EFFECTS[raw] ?? raw);
  if (/[a-z][A-Z]/.test(label) && amount !== '0')
    problems.push(`Unknown passive effect: ${raw}`);
  // a bigger "cooldown decrease" is a shorter cooldown
  const flip = raw === 'ActiveSkillCoolTime Decrease';
  const shown = flip ? (sign === '+' ? '-' : '+') : sign;
  return `${label} ${shown}${amount}${COUNTED.test(raw) ? '' : percent}${rest}`;
}

/** A passive's effects, one to a line of the site's markup, as a readable text */
function effects(html: string) {
  return html
    .split(/<\/div>|<br\s*\/?>/)
    .map((line) =>
      tidy(line.replace(/<[^>]+>/g, ' '))
        .replace(/_/g, ' ')
        .replace(/\(To(Self|BuildObject)\)/, '')
        .replace(/\(ToTrainer\)/, '(you)')
        .replace(/\(ToSelfAndTrainer\)/, '(it and you)')
        .replace(/\(ToBaseCampPal\)/, '(Pals at base)')
        .trim()
    )
    .map((line) =>
      line
        .replace(/(\d) ?%/, '$1%')
        .replace(/\.0%/, '%')
        .replace(/\.$/, '')
    )
    .filter((line) => line && !/^Weight\b/.test(line))
    .map(plainEffect)
    .join('. ');
}

console.log('Reading passives…');
const passivePage = await page('Passive_Skills');
if (!passivePage) throw new Error('paldb.cc has no Passive_Skills page');
const passiveList: PassiveSkill[] = [];
passivePage('#PalPassiveSkills [class*="passive_banner_rank"]').each((_, b) => {
  const banner = passivePage(b);
  const label = banner.find('[class*="passive-rank"]').first();
  const name = tidy(label.text()).replace(/’/g, "'");
  const rank = (label.attr('class') ?? '').match(/passive-rank(-?)(\d+)/);
  const tip = banner.find('img.passive_img_rank').attr('data-bs-title') ?? '';
  if (!name) return;
  // The tooltip has the figures, but shows an effect without one as "+0%" and
  // leaves some passives out. The card's own text has all of it.
  const inTip = effects(tip);
  const inCard = effects(banner.next().children('div').first().html() ?? '');
  passiveList.push({
    id: slug(name),
    name,
    rank: rank ? Number(rank[2]) * (rank[1] ? -1 : 1) : null,
    description: inTip && !/[+-]0%/.test(inTip) ? inTip : inCard,
  });
});
await notFewer('passives', passiveList.length, 'src/data/passives.json');

for (const p of problems.slice(0, 30)) console.log('  ', p);
if (problems.length > 30) console.log(`   …and ${problems.length - 30} more`);

await mkdir(dataDir, { recursive: true });
const write = (name: string, data: unknown) =>
  writeFile(path.join(dataDir, name), JSON.stringify(data, null, 1) + '\n');
const game = await gameVersion();
await Promise.all([
  write('pals.json', pals),
  write('skills.json', skillList),
  write('passives.json', passiveList),
  write('breeding.json', breeding),
  write('meta.json', {
    source: palSource,
    scrapedAt: await fetchedOn('Pals'),
    gameVersion: game.version,
    gameVersionDate: game.date,
  }),
]);

// ---- pictures: paldb has icons; full art comes from the wikis, wiki.gg first
if (!skipImages) {
  await mkdir(imgDir, { recursive: true });
  let icons = 0;
  for (const p of pals) {
    const file = path.join(imgDir, `${p.id}.png`);
    if (!(await wanted(file))) continue;
    const url = cdn(
      `image/Pal/Texture/PalIcon/Normal/T_${p.code}_icon_normal.webp`
    );
    if (await save(url, file, 256)) icons++;
    await sleep(300);
  }
  console.log(`Saved ${icons} new icons`);

  const needArt: Pal[] = [];
  for (const p of pals)
    if (await wanted(path.join(imgDir, `${p.id}-art.webp`))) needArt.push(p);
  console.log(`Finding art for ${needArt.length} Pals…`);
  const urls = await imageUrls(needArt.map((p) => `${p.name}.png`));
  const unnamed = needArt.filter((p) => !urls.has(`${p.name}.png`));
  const other = await fandomArtNames(unnamed.map((p) => p.name));
  const otherUrls = await imageUrls([...other.values()]);
  let art = 0;
  for (const p of needArt) {
    const url =
      urls.get(`${p.name}.png`) ?? otherUrls.get(other.get(p.name) ?? '');
    if (!url) continue;
    if (await save(url, path.join(imgDir, `${p.id}-art.webp`), 512)) art++;
    await sleep(150);
  }
  console.log(`Saved art for ${art} Pals; ${needArt.length - art} have none`);
  await prune(
    'pals',
    new Set(pals.flatMap((p) => [`${p.id}.png`, `${p.id}-art.webp`]))
  );
}
console.log('Done.');
