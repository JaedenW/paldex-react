import React from 'react';
import { Link } from 'react-router';
import CategoryChips from './CategoryChips';
import LongList from './LongList';
import PalImage from './PalImage';
import { RecipeCard } from './gearUi';
import { Chip, Panel } from './ui';
import { palById, pals } from '../data';
import {
  buildings,
  items,
  palDrops,
  recipesFor,
  sources,
  techByName,
} from '../data/gear';
import { createLinker } from '../Utils/linkify';
import { groupRecipes } from '../Utils/crafting';
import { dropChance, formatNumber } from '../Utils/text';
import type { Drop, Item, ItemSources } from '../types';

// Pals, then buildings, then items: the first match for a name wins
const linkText = createLinker([
  ...pals.map((p) => ({ name: p.name, to: `/pal/${p.id}` })),
  ...buildings.map((b) => ({ name: b.name, to: `/building/${b.id}` })),
  ...items.map((i) => ({ name: i.name, to: `/item/${i.id}` })),
]);

const range = (min?: number | null, max?: number | null) =>
  min == null ? '' : min === max || max == null ? `×${min}` : `×${min}–${max}`;

function Sentence({ text, self }: { text: string; self: string }) {
  return (
    <>
      {linkText(text, self).map((seg, i) =>
        seg.to ? (
          <Link
            key={i}
            to={seg.to}
            className="font-semibold text-pw-link hover:underline"
          >
            {seg.text}
          </Link>
        ) : (
          <React.Fragment key={i}>{seg.text}</React.Fragment>
        )
      )}
    </>
  );
}

function Group({
  title,
  count,
  children,
}: {
  title: string;
  count?: number;
  children: React.ReactNode;
}) {
  return (
    <section>
      <h3 className="mb-2 flex items-baseline gap-2 text-lg text-pw-heading">
        {title}
        {count !== undefined && (
          <span className="text-sm font-normal text-pw-muted">{count}</span>
        )}
      </h3>
      {children}
    </section>
  );
}

const card = 'flex items-center justify-between gap-3 well px-3 py-2';

/** Tags for kinds of place whose name alone doesn't say enough */
const FOUND_TAGS: Record<string, string> = {
  Chest: 'Found in chests',
  Ranch: 'Produced at a ranch',
  Reward: 'Given as a reward',
  People: 'From people',
  Mission: 'Mission reward',
  'Enemy camp': 'In enemy camps',
  Dungeon: 'In dungeons',
};

/**
 * Every way to get an item in one place: crafting, gathering and the other
 * notes, Pal and enemy drops, merchants, and chests. A row of tags
 * at the top says which apply.
 */
export default function ItemAcquire({ item }: { item: Item }) {
  const recipes = groupRecipes(recipesFor(item.name));
  const where = sources[item.name];
  const palGroups = React.useMemo(
    () => groupByPal(palDrops.get(item.name) ?? []),
    [item.name]
  );
  const tech = item.tech ? techByName.get(item.tech) : undefined;

  const tags = [
    recipes.length > 0 && 'Craftable',
    where?.other && 'Gathered or found',
    palGroups.length > 0 && `Dropped by Pals (${palGroups.length})`,
    where?.dropped && `Enemy drop (${where.dropped.length})`,
    where?.shops && `Sold by merchants (${where.shops.length})`,
    ...new Set(
      (where?.found ?? []).map((f) => FOUND_TAGS[f.category] ?? f.category)
    ),
  ].filter(Boolean) as string[];

  const nothing = tags.length === 0;

  return (
    <Panel title="How to get it">
      {nothing ? (
        <p className="text-pw-muted">
          There’s no recorded way to get this item. It may be unused, internal,
          or come from something that isn’t in the data yet.
        </p>
      ) : (
        <ul className="mb-4 flex flex-wrap gap-2" aria-label="Ways to get it">
          {tags.map((t) => (
            <li
              key={t}
              className="rounded-full bg-pw-teal/15 px-3 py-1 text-sm font-semibold text-pw-link ring-1 ring-pw-teal/30"
            >
              {t}
            </li>
          ))}
        </ul>
      )}

      <div className="space-y-6">
        {recipes.length > 0 && (
          <Group title="Craft it" count={recipes.length}>
            {tech && (
              <p className="mb-2 text-sm text-pw-muted">
                Needs the{' '}
                <Link
                  to={`/technology#${tech.id}`}
                  className="font-semibold text-pw-link hover:underline"
                >
                  {tech.name}
                </Link>{' '}
                technology: level {tech.level}, {tech.cost}{' '}
                {tech.ancient ? 'ancient technology' : 'technology'} point
                {tech.cost === 1 ? '' : 's'}.
              </p>
            )}
            <div className="grid-fluid [--min:20rem]">
              {recipes.map((v, i) => (
                <RecipeCard key={i} recipe={v.recipe} stations={v.stations} />
              ))}
            </div>
          </Group>
        )}

        {where?.other && (
          <Group title="Gather or find">
            <ul className="grid-fluid [--min:20rem]">
              {where.other.map((line, i) => (
                <li key={i} className="well px-3 py-2 text-pw-ink">
                  <Sentence text={line} self={item.name} />
                </li>
              ))}
            </ul>
          </Group>
        )}

        {palGroups.length > 0 && (
          <Group title="Dropped by Pals" count={palGroups.length}>
            <PalDrops groups={palGroups} />
          </Group>
        )}

        {where?.dropped && (
          <Group title="Dropped by enemies" count={where.dropped.length}>
            <EnemyDrops drops={where.dropped} />
          </Group>
        )}

        {where?.shops && (
          <Group title="Sold by" count={where.shops.length}>
            <ul className="grid-fluid [--min:15rem]">
              {where.shops.map((s, i) => (
                <li key={i} className={card}>
                  <span className="font-semibold">{s.merchant}</span>
                  <span className="shrink-0 text-sm text-pw-muted">
                    {s.cost !== undefined && (
                      <>
                        <b className="text-pw-ink">{formatNumber(s.cost)}</b>{' '}
                        {s.currency}
                      </>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          </Group>
        )}

        {where?.found && (
          <Group title="Found in" count={where.found.length}>
            <FoundIn found={where.found} />
          </Group>
        )}

        {!recipes.length && tech && (
          <p className="text-sm text-pw-muted">
            It’s unlocked by the{' '}
            <Link
              to={`/technology#${tech.id}`}
              className="font-semibold text-pw-link hover:underline"
            >
              {tech.name}
            </Link>{' '}
            technology (level {tech.level}).
          </p>
        )}
      </div>
    </Panel>
  );
}

type PalDropRow = NonNullable<ReturnType<typeof palDrops.get>>[number];

interface PalDropGroup {
  palId: string;
  palName: string;
  normal?: PalDropRow;
  alpha?: PalDropRow;
}

/** How much has to be true for a drop to happen, for picking the simplest one */
const conditions = (d: Drop) => (d.worldTree ? 100 : 0) + (d.minLevel ?? 0);

/** A Pal's normal and Alpha drops of an item are one entry, not two */
function groupByPal(rows: PalDropRow[]): PalDropGroup[] {
  const groups = new Map<string, PalDropGroup>();
  for (const r of rows) {
    const g = groups.get(r.palId) ?? { palId: r.palId, palName: r.palName };
    // several rows are for higher levels or the World Tree; show the plainest
    const side = r.alpha ? 'alpha' : 'normal';
    const known = g[side];
    if (!known || conditions(r.drop) < conditions(known.drop)) g[side] = r;
    groups.set(r.palId, g);
  }
  // Pals that drop it normally and most reliably first
  return [...groups.values()].sort(
    (a, b) =>
      (b.normal?.drop.chance ?? -1) - (a.normal?.drop.chance ?? -1) ||
      (b.alpha?.drop.chance ?? -1) - (a.alpha?.drop.chance ?? -1) ||
      a.palName.localeCompare(b.palName)
  );
}

const dropLine = ({ drop: d }: PalDropRow) =>
  [
    range(d.min, d.max),
    dropChance(d),
    d.minLevel && `Lv. ${d.minLevel}+`,
    d.worldTree && 'World Tree',
  ]
    .filter(Boolean)
    .join(' · ');

function PalDrops({ groups }: { groups: PalDropGroup[] }) {
  const [kind, setKind] = React.useState<'all' | 'normal' | 'alpha'>('all');
  const normalCount = groups.filter((g) => g.normal).length;
  const alphaOnly = groups.filter((g) => !g.normal).length;
  const shown = groups.filter(
    (g) => kind === 'all' || (kind === 'normal' ? g.normal : !g.normal)
  );

  return (
    <LongList
      items={shown}
      itemKey={(g) => g.palId}
      text={(g) => g.palName}
      noun="Pals"
      min="16rem"
      resetKey={kind}
      toolbar={
        alphaOnly > 0 && normalCount > 0 ? (
          <>
            <Chip active={kind === 'all'} onClick={() => setKind('all')}>
              All ({groups.length})
            </Chip>
            <Chip active={kind === 'normal'} onClick={() => setKind('normal')}>
              Regular drop ({normalCount})
            </Chip>
            <Chip active={kind === 'alpha'} onClick={() => setKind('alpha')}>
              Alpha only ({alphaOnly})
            </Chip>
          </>
        ) : undefined
      }
      renderItem={(g) => {
        const pal = palById.get(g.palId);
        return (
          <Link
            to={`/pal/${g.palId}?tab=drops`}
            className={`${card} h-full transition hover:border-pw-teal`}
          >
            <span className="flex min-w-0 items-center gap-2">
              {pal && <PalImage pal={pal} className="size-9 shrink-0" />}
              <span className="block truncate font-semibold">{g.palName}</span>
            </span>
            <span className="shrink-0 text-right text-xs leading-snug text-pw-muted">
              {g.normal && <span className="block">{dropLine(g.normal)}</span>}
              {g.alpha && (
                <span className="block">
                  <b className="text-pw-ink">Alpha</b> {dropLine(g.alpha)}
                </span>
              )}
            </span>
          </Link>
        );
      }}
    />
  );
}

type Dropped = NonNullable<ItemSources['dropped']>;

function EnemyDrops({ drops }: { drops: Dropped }) {
  const [type, setType] = React.useState('');
  const shown = React.useMemo(
    () =>
      drops
        .filter((d) => !type || d.type === type)
        .sort(
          (a, b) =>
            (b.chance ?? 0) - (a.chance ?? 0) ||
            a.target.localeCompare(b.target)
        ),
    [drops, type]
  );
  return (
    <LongList
      items={shown}
      itemKey={(d) => `${d.target}|${d.variant ?? ''}|${d.type}`}
      text={(d) => `${d.target} ${d.variant ?? ''}`}
      noun="enemies"
      min="15rem"
      resetKey={type}
      toolbar={
        <CategoryChips
          items={drops}
          category={(d) => ({ key: d.type, label: d.type })}
          value={type}
          onChange={setType}
        />
      }
      renderItem={(d) => (
        <div className={`${card} h-full`}>
          <span className="min-w-0">
            <span className="block truncate font-semibold">
              {d.target}
              {d.variant ? ` (${d.variant})` : ''}
            </span>
            <span className="text-xs text-pw-muted">{d.type}</span>
          </span>
          <span className="shrink-0 text-right text-sm text-pw-muted">
            {range(d.min, d.max)}
            {d.chance !== undefined && (
              <>
                <br />
                <b className="text-pw-ink">{d.chance}%</b>
              </>
            )}
          </span>
        </div>
      )}
    />
  );
}

type Found = NonNullable<ItemSources['found']>;

function FoundIn({ found }: { found: Found }) {
  const [category, setCategory] = React.useState('');
  const shown = React.useMemo(
    () =>
      found
        .filter((f) => !category || f.category === category)
        .sort((a, b) => (b.chance ?? 0) - (a.chance ?? 0)),
    [found, category]
  );
  return (
    <LongList
      items={shown}
      itemKey={(f) => `${f.category}|${f.label}`}
      text={(f) => `${f.label} ${f.category}`}
      noun="places"
      min="17rem"
      resetKey={category}
      toolbar={
        <CategoryChips
          items={found}
          category={(f) => ({ key: f.category, label: f.category })}
          value={category}
          onChange={setCategory}
        />
      }
      renderItem={(f) => (
        <div className={`${card} h-full`}>
          <span className="min-w-0">
            <span className="block truncate font-semibold">{f.label}</span>
            <span className="text-xs text-pw-muted">{f.category}</span>
          </span>
          <span className="shrink-0 text-right text-sm text-pw-muted">
            {range(f.min, f.max)}
            {f.chance !== undefined && (
              <>
                <br />
                <b className="text-pw-ink">{f.chance}%</b>
              </>
            )}
          </span>
        </div>
      )}
    />
  );
}
