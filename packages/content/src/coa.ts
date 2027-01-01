/**
 * Course of action timelines: what each plan item does over time, relative to H-hour, with contingency branches.
 *
 * A timeline points to plan items by ID and never copies them, so it never changes where an item is in the plan.
 * Steps on the base plan use the line ''. Every other line is a branch, which starts at a moment on its parent line,
 * usually at a decision point. Choosing a branch replaces its parent's steps, from that moment, for the items the
 * branch has steps for; everything else carries on as planned.
 */
import { type DateTimeStyle, type Position, distance, formatDateTime, geometryProblem } from '@military/domain';
import * as Y from 'yjs';

export const BASE = '';
export const MAX_STEPS = 2000;
export const MAX_BRANCHES = 100;
export const MAX_WAYPOINTS = 500;
/** Minutes either side of H-hour that a timeline may cover: thirty days. */
export const TIME_LIMIT = 30 * 24 * 60;

export type StepKind = 'move' | 'show';
export interface CoaStep {
  line: string;
  /** The plan item this step is about. */
  object: string;
  /** A move takes the item from wherever it is along the route. A show step limits when it appears. */
  kind: StepKind;
  /** Minutes from H-hour. */
  start: number;
  end: number;
  route?: Position[];
  note?: string;
}
export interface CoaBranch {
  name: string;
  parent: string;
  /** Minutes from H-hour at which the branch can begin. */
  at: number;
  /** The decision point that chooses between this branch and the others started at the same decision. */
  decision?: string;
  trigger?: string;
}

export const coaParts = (doc: Y.Doc) => ({
  steps: doc.getMap<CoaStep>('steps'),
  branches: doc.getMap<CoaBranch>('branches'),
  /** `hHour` (an ISO 8601 time) and the opening map view (`lon`, `lat`, `zoom`). */
  settings: doc.getMap<unknown>('settings'),
});

export interface Coa {
  steps: Map<string, CoaStep>;
  branches: Map<string, CoaBranch>;
  hHour?: string;
  view?: { center: Position; zoom: number };
}

const text = (value: unknown, max = 300) => (typeof value === 'string' ? value.slice(0, max) : '');
const minutes = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) ? Math.round(Math.max(-TIME_LIMIT, Math.min(TIME_LIMIT, value))) : undefined;
const isPosition = (p: unknown): p is Position => geometryProblem({ type: 'Point', coordinates: p }) === undefined;
const note = (value: unknown) => (typeof value === 'string' && value ? { note: text(value, 1000) } : {});
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?Z$/;

/** Any editor can write arbitrary data into shared content, so everything is checked when it is read. */
export function readCoa(doc: Y.Doc): Coa {
  const parts = coaParts(doc);
  const candidates = new Map<string, CoaBranch>();
  parts.branches.forEach((b, id) => {
    const at = minutes(b?.at);
    if (candidates.size >= MAX_BRANCHES || typeof b !== 'object' || b === null || at === undefined || id === BASE) return;
    candidates.set(id, {
      name: text(b.name) || 'Branch',
      parent: typeof b.parent === 'string' ? b.parent : BASE,
      at,
      ...(typeof b.decision === 'string' && b.decision ? { decision: b.decision } : {}),
      ...(typeof b.trigger === 'string' && b.trigger ? { trigger: text(b.trigger, 1000) } : {}),
    });
  });
  // A branch whose parents do not lead back to the base plan cannot be reached, so it is left out.
  const branches = new Map<string, CoaBranch>();
  for (const [id, b] of candidates) {
    let at: string = b.parent;
    for (let hops = 0; at !== BASE && hops <= MAX_BRANCHES; hops += 1) at = candidates.get(at)?.parent ?? '\0';
    if (at === BASE) branches.set(id, b);
  }

  const steps = new Map<string, CoaStep>();
  parts.steps.forEach((s, id) => {
    if (steps.size >= MAX_STEPS || typeof s !== 'object' || s === null) return;
    const [start, end] = [minutes(s.start), minutes(s.end)];
    if (start === undefined || end === undefined || end < start || typeof s.object !== 'string' || !s.object) return;
    const line = typeof s.line === 'string' ? s.line : BASE;
    if (line !== BASE && !branches.has(line)) return;
    if (s.kind === 'move') {
      const route = Array.isArray(s.route) ? s.route.slice(0, MAX_WAYPOINTS).filter(isPosition) : [];
      if (route.length === 0) return;
      steps.set(id, { line, object: s.object, kind: 'move', start, end, route: route.map(([x, y]): Position => [x, y]), ...note(s.note) });
    } else if (s.kind === 'show') {
      steps.set(id, { line, object: s.object, kind: 'show', start, end, ...note(s.note) });
    }
  });

  const hHour = parts.settings.get('hHour');
  const [lon, lat, zoom] = ['lon', 'lat', 'zoom'].map((k) => parts.settings.get(k));
  const center: Position = [lon as number, lat as number];
  return {
    steps,
    branches,
    ...(typeof hHour === 'string' && ISO.test(hHour) && !Number.isNaN(Date.parse(hHour)) && { hHour }),
    ...(isPosition(center) && typeof zoom === 'number' && Number.isFinite(zoom) && { view: { center, zoom: Math.min(22, Math.max(0, zoom)) } }),
  };
}

/** Writes "H+2:30", "H-0:15" or "H+0:00". */
export function formatHour(value: number): string {
  const sign = value < 0 ? '-' : '+';
  const total = Math.abs(Math.round(value));
  return `H${sign}${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}
/** Reads "H+2:30", "+2:30", "2:30", "-1" (hours) or "H+90m". */
export function parseHour(input: string): number | undefined {
  const m = /^\s*(?:H\s*)?([+-])?\s*(\d{1,3})(?::([0-5]\d)|(m))?\s*$/i.exec(input);
  if (!m) return undefined;
  const value = m[4] ? Number(m[2]) : Number(m[2]) * 60 + Number(m[3] ?? 0);
  const signed = m[1] === '-' ? -value : value;
  return Math.abs(signed) <= TIME_LIMIT ? signed : undefined;
}
/** The date and time of a moment, if the timeline has an H-hour: a date-time group unless another style is given. */
export const dtgAt = (coa: Coa, value: number, style: DateTimeStyle = 'dtg'): string | undefined =>
  coa.hHour ? formatDateTime(new Date(Date.parse(coa.hHour) + value * 60_000).toISOString(), style) : undefined;

/** Branches that start at the same decision (or, without one, at the same moment) are alternatives to each other. */
export interface DecisionGroup {
  key: string;
  parent: string;
  at: number;
  decision?: string;
  options: string[];
}
export function decisionGroups(coa: Coa): DecisionGroup[] {
  const groups = new Map<string, DecisionGroup>();
  for (const [id, b] of coa.branches) {
    const key = `${b.parent}|${b.decision ?? `@${b.at}`}`;
    const group = groups.get(key);
    if (group) {
      group.options.push(id);
      group.at = Math.min(group.at, b.at);
    } else groups.set(key, { key, parent: b.parent, at: b.at, ...(b.decision ? { decision: b.decision } : {}), options: [id] });
  }
  return [...groups.values()].sort((a, b) => a.at - b.at || (a.key < b.key ? -1 : 1));
}

/** Which branch to follow at each decision, by group key. A missing entry means carrying on with the parent line. */
export type CoaPath = Record<string, string>;

/** The lines followed for a path, parents before their branches. */
export function activeLines(coa: Coa, path: CoaPath): string[] {
  const groups = decisionGroups(coa);
  const lines = [BASE];
  for (let i = 0; i < lines.length; i += 1) {
    for (const g of groups) {
      const chosen = path[g.key];
      if (g.parent === lines[i] && chosen && g.options.includes(chosen)) lines.push(chosen);
    }
  }
  return lines;
}

export interface EffectiveStep extends CoaStep {
  id: string;
  /** A branch taken part way through this step stops it here. */
  until?: number;
}
/** The steps that happen when following a path, in order of start. */
export function effectiveSteps(coa: Coa, path: CoaPath): EffectiveStep[] {
  const byLine = new Map<string, EffectiveStep[]>();
  for (const [id, s] of coa.steps) byLine.set(s.line, [...(byLine.get(s.line) ?? []), { id, ...s }]);
  let result: EffectiveStep[] = [];
  const lines = activeLines(coa, path);
  // Branches taken later override earlier ones, whatever their depth.
  const ordered = [BASE, ...lines.slice(1).sort((a, b) => coa.branches.get(a)!.at - coa.branches.get(b)!.at)];
  for (const line of ordered) {
    const own = byLine.get(line) ?? [];
    const branch = coa.branches.get(line);
    if (branch) {
      const touched = new Set(own.map((s) => s.object));
      result = result.flatMap((s) => {
        if (!touched.has(s.object)) return [s];
        if (s.start >= branch.at) return [];
        const stop = Math.min(s.until ?? s.end, branch.at);
        return [stop < s.end ? { ...s, until: stop } : s];
      });
    }
    result.push(...own);
  }
  return result.sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : 1));
}

/** The point a fraction of the way along a route, measured by distance. */
export function along(route: Position[], fraction: number): Position {
  if (route.length < 2 || fraction <= 0) return route[0]!;
  const lengths = route.slice(1).map((p, i) => distance(route[i]!, p));
  let remaining = Math.min(1, fraction) * lengths.reduce((a, b) => a + b, 0);
  for (let i = 0; i < lengths.length; i += 1) {
    const length = lengths[i]!;
    if (remaining <= length && length > 0) {
      const f = remaining / length;
      const [a, b] = [route[i]!, route[i + 1]!];
      return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
    }
    remaining -= length;
  }
  return route.at(-1)!;
}

/** A move with its actual starting point, which is wherever the item was when it began. */
export interface Leg {
  step: string;
  object: string;
  start: number;
  end: number;
  stop: number;
  path: Position[];
}
const fractionAt = (leg: { start: number; end: number }, t: number) => (leg.end <= leg.start ? 1 : (t - leg.start) / (leg.end - leg.start));

/** Every move in order, starting each from where the item ended up after the one before. */
export function legsOf(steps: EffectiveStep[], origin: (object: string) => Position | undefined): Map<string, Leg[]> {
  const legs = new Map<string, Leg[]>();
  const at = new Map<string, Position | undefined>();
  for (const s of steps) {
    if (s.kind !== 'move' || !s.route) continue;
    const from = at.has(s.object) ? at.get(s.object) : origin(s.object);
    const path = from ? [from, ...s.route] : s.route;
    const stop = Math.min(s.until ?? s.end, s.end);
    at.set(s.object, along(path, fractionAt(s, stop)));
    legs.set(s.object, [...(legs.get(s.object) ?? []), { step: s.id, object: s.object, start: s.start, end: s.end, stop, path }]);
  }
  return legs;
}

export interface ItemState {
  /** Undefined if the item has no location yet. */
  position?: Position;
  visible: boolean;
  /** The leg being followed at this moment. */
  moving?: Leg;
}
/** Where an item is and whether it is shown at a moment. */
export function stateAt(steps: EffectiveStep[], legs: Map<string, Leg[]>, object: string, origin: Position | undefined, t: number): ItemState {
  let position = origin;
  let moving: Leg | undefined;
  for (const leg of legs.get(object) ?? []) {
    // An item without a location of its own appears once its first move begins.
    if (t < leg.start) break;
    position = along(leg.path, fractionAt(leg, Math.min(t, leg.stop)));
    if (t < leg.stop) moving = leg;
  }
  const windows = steps.filter((s) => s.kind === 'show' && s.object === object);
  const visible = windows.length === 0 || windows.some((s) => t >= s.start && t <= (s.until ?? s.end));
  return { ...(position && { position }), visible, ...(moving && { moving }) };
}

/** The first and last moments worth showing, with at least an hour between them. */
export function timeRange(coa: Coa): [number, number] {
  const times = [0, ...[...coa.steps.values()].flatMap((s) => [s.start, s.end]), ...[...coa.branches.values()].map((b) => b.at)];
  const [first, last] = [Math.min(...times), Math.max(...times)];
  return [first, Math.max(last, first + 60)];
}

/** Things a planner probably did not intend, by step ID. */
export function coaProblems(coa: Coa): Map<string, string> {
  const problems = new Map<string, string>();
  const moves = [...coa.steps].filter(([, s]) => s.kind === 'move');
  for (const [id, s] of moves) {
    const clash = moves.find(([other, o]) => other !== id && o.line === s.line && o.object === s.object && o.start < s.end && s.start < o.end);
    if (clash) problems.set(id, `Overlaps another move of the same item, ${formatHour(clash[1].start)} to ${formatHour(clash[1].end)}`);
  }
  for (const [id, s] of coa.steps) {
    const branch = coa.branches.get(s.line);
    if (branch && s.start < branch.at) problems.set(id, `Starts before its branch can begin at ${formatHour(branch.at)}`);
  }
  return problems;
}

/** Removes a branch, the branches under it, and their steps. */
export function deleteBranch(doc: Y.Doc, id: string): void {
  const { steps, branches } = coaParts(doc);
  const gone = new Set([id]);
  for (let grew = true; grew; ) {
    grew = false;
    branches.forEach((b, key) => {
      if (!gone.has(key) && gone.has(b?.parent)) {
        gone.add(key);
        grew = true;
      }
    });
  }
  doc.transact(() => {
    steps.forEach((s, key) => {
      if (gone.has(s?.line)) steps.delete(key);
    });
    for (const key of gone) branches.delete(key);
  });
}

/** Plan items the timeline points to. */
export function coaReferences(doc: Y.Doc): string[] {
  const coa = readCoa(doc);
  return [...[...coa.steps.values()].map((s) => s.object), ...[...coa.branches.values()].flatMap((b) => (b.decision ? [b.decision] : []))];
}

/** Branch names, triggers and notes. Plan item titles are never included. */
export function coaText(doc: Y.Doc): string {
  const coa = readCoa(doc);
  const lines = (line: string): string[] =>
    [...coa.steps.values()].filter((s) => s.line === line && s.note).map((s) => `  ${formatHour(s.start)} ${s.note}`);
  const out = ['Base plan', ...lines(BASE)];
  for (const [id, b] of coa.branches) out.push(`${b.name} (${formatHour(b.at)})${b.trigger ? `: ${b.trigger}` : ''}`, ...lines(id));
  return out.join('\n');
}
