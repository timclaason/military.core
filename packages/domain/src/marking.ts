/** Lowest to highest. Change this list to adopt another scheme (for example, NATO levels). */
export const LEVELS = ['UNCLASSIFIED', 'CUI', 'CONFIDENTIAL', 'SECRET', 'TOP SECRET'] as const;
export type Level = (typeof LEVELS)[number];

/** Caveat names are labels such as NOFORN or REL TO USA, GBR. The same rule applies to markings on items. */
export const CAVEAT_NAME = /^[A-Z0-9][A-Z0-9 ,-]{0,60}$/;

/** Caveats are opaque labels, such as NOFORN. A reader must hold every caveat on an item. */
export interface Marking {
  level: Level;
  caveats: string[];
}

const rank = (level: Level) => LEVELS.indexOf(level);

export const levelsUpTo = (level: Level): Level[] => LEVELS.slice(0, rank(level) + 1);

export const canAccess = (holder: Marking, item: Marking): boolean =>
  rank(holder.level) >= rank(item.level) && item.caveats.every((c) => holder.caveats.includes(c));

/** True when `to` is readable by anyone that `from` excluded: a lower level or a dropped caveat. */
export const isDowngrade = (from: Marking, to: Marking): boolean =>
  rank(to.level) < rank(from.level) || from.caveats.some((c) => !to.caveats.includes(c));

export function combineMarkings(markings: Marking[]): Marking {
  const top = markings.reduce((max, m) => Math.max(max, rank(m.level)), 0);
  return { level: LEVELS[top]!, caveats: [...new Set(markings.flatMap((m) => m.caveats))].sort() };
}

export const formatMarking = (m: Marking): string => [m.level, ...m.caveats].join('//');
