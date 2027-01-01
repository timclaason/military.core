/** A classification level's name. Which names exist, and their order, come from the vocabulary; see vocabulary.ts. */
export type Level = string;

/** A level as a vocabulary defines it, with the colours of its banner. */
export interface LevelDef {
  name: Level;
  background: string;
  color: string;
}

/** Level names appear in markings such as SECRET//NOFORN, so they cannot contain a slash. */
export const LEVEL_NAME = /^[A-Za-z0-9][A-Za-z0-9 -]{0,39}$/;

/** Caveat names are labels such as NOFORN or REL TO USA, GBR. The same rule applies to markings on items. */
export const CAVEAT_NAME = /^[A-Z0-9][A-Z0-9 ,-]{0,60}$/;

/** Caveats are opaque labels, such as NOFORN. A reader must hold every caveat on an item. */
export interface Marking {
  level: Level;
  caveats: string[];
}

/** The United States scheme, lowest to highest. */
export const US_LEVELS: LevelDef[] = [
  { name: 'UNCLASSIFIED', background: '#007a33', color: '#fff' },
  { name: 'CUI', background: '#502b85', color: '#fff' },
  { name: 'CONFIDENTIAL', background: '#0033a0', color: '#fff' },
  { name: 'SECRET', background: '#c8102e', color: '#fff' },
  { name: 'TOP SECRET', background: '#ff8c00', color: '#000' },
];

/** What a set of levels, lowest to highest, means for access. */
export interface MarkingRules {
  readonly levelNames: readonly Level[];
  isLevel(name: string): boolean;
  /** Levels a holder of `level` may read, for filters such as `level = any($1)`. */
  levelsUpTo(level: Level): Level[];
  canAccess(holder: Marking, item: Marking): boolean;
  /** True when `to` is readable by anyone that `from` excluded: a lower level or a dropped caveat. */
  isDowngrade(from: Marking, to: Marking): boolean;
  /** The highest level and every caveat of the markings, for content that combines them. */
  combineMarkings(markings: Marking[]): Marking;
}

/**
 * Levels outside the list fail closed: an item with an unknown level ranks above every level, so nobody can read
 * it, and a holder with an unknown level ranks below every level, so they can read nothing.
 */
export function markingRules(levels: readonly Level[]): MarkingRules {
  const names = Object.freeze([...levels]);
  const itemRank = (level: Level) => {
    const at = names.indexOf(level);
    return at === -1 ? names.length : at;
  };
  const holderRank = (level: Level) => names.indexOf(level);
  return {
    levelNames: names,
    isLevel: (name) => names.includes(name),
    levelsUpTo: (level) => names.slice(0, holderRank(level) + 1),
    canAccess: (holder, item) =>
      holderRank(holder.level) >= itemRank(item.level) && item.caveats.every((c) => holder.caveats.includes(c)),
    isDowngrade: (from, to) => itemRank(to.level) < itemRank(from.level) || from.caveats.some((c) => !to.caveats.includes(c)),
    combineMarkings(markings) {
      const top = markings.reduce<Marking | undefined>((max, m) => (!max || itemRank(m.level) > itemRank(max.level) ? m : max), undefined);
      return { level: top?.level ?? names[0]!, caveats: [...new Set(markings.flatMap((m) => m.caveats))].sort() };
    },
  };
}

export const formatMarking = (m: Marking): string => [m.level, ...m.caveats].join('//');
