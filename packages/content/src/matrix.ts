/**
 * Decision matrices: courses of action scored against weighted criteria.
 *
 * Scores are the planners' judgments. Each can carry a range to show uncertainty, a reason, and links to the plan
 * items it rests on, so a reader can see why a course of action leads and how firmly.
 */
import * as Y from 'yjs';
import { newId } from './sheet.ts';

export const MAX_CRITERIA = 40;
export const MAX_OPTIONS = 12;
export const MAX_EVIDENCE = 20;
export const MAX_WEIGHT = 100;
export const SCALES = [5, 10] as const;

export interface Criterion {
  name: string;
  weight: number;
  /** How to score it, such as "Higher is less risk to the force". */
  description?: string;
  order: number;
}
/** A course of action being compared. */
export interface MatrixOption {
  object: string;
  order: number;
}
export interface Evidence {
  object: string;
  /** For a course of action: minutes from H-hour to open its playback at. */
  at?: number;
}
export interface Score {
  score: number;
  /** The range the score could reasonably fall in. Both default to the score. */
  low?: number;
  high?: number;
  reason?: string;
  evidence?: Evidence[];
}

export const matrixParts = (doc: Y.Doc) => ({
  criteria: doc.getMap<Criterion>('criteria'),
  options: doc.getMap<MatrixOption>('options'),
  /** Keyed `<criterion>:<option>`. */
  scores: doc.getMap<Score>('scores'),
  /** `scale` (5 or 10), `recommendation` (an option ID) and `rationale`. */
  settings: doc.getMap<unknown>('settings'),
});
export const scoreKey = (criterion: string, option: string) => `${criterion}:${option}`;

export interface Matrix {
  criteria: (Criterion & { id: string })[];
  options: (MatrixOption & { id: string })[];
  scores: Map<string, Required<Pick<Score, 'score' | 'low' | 'high'>> & Pick<Score, 'reason'> & { evidence: Evidence[] }>;
  scale: number;
  recommendation?: { option: string; rationale: string };
}

const text = (value: unknown, max = 300) => (typeof value === 'string' ? value.slice(0, max) : '');
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const byOrder = (a: { order: number; id: string }, b: { order: number; id: string }) => a.order - b.order || (a.id < b.id ? -1 : 1);

/** Any editor can write arbitrary data into shared content, so everything is checked when it is read. */
export function readMatrix(doc: Y.Doc): Matrix {
  const parts = matrixParts(doc);
  const stored = parts.settings.get('scale');
  const scale = SCALES.includes(stored as 5 | 10) ? (stored as number) : 5;
  const criteria: Matrix['criteria'] = [];
  parts.criteria.forEach((c, id) => {
    if (criteria.length >= MAX_CRITERIA || typeof c !== 'object' || c === null || id.includes(':')) return;
    criteria.push({
      id,
      name: text(c.name) || 'Criterion',
      weight: finite(c.weight) ? Math.max(0, Math.min(MAX_WEIGHT, c.weight)) : 1,
      ...(typeof c.description === 'string' && c.description ? { description: text(c.description, 1000) } : {}),
      order: finite(c.order) ? c.order : 0,
    });
  });
  criteria.sort(byOrder);
  const options: Matrix['options'] = [];
  const seen = new Set<string>();
  parts.options.forEach((o, id) => {
    if (options.length >= MAX_OPTIONS || typeof o !== 'object' || o === null || typeof o.object !== 'string' || id.includes(':')) return;
    // The same course of action twice would only confuse the comparison.
    if (seen.has(o.object)) return;
    seen.add(o.object);
    options.push({ id, object: o.object, order: finite(o.order) ? o.order : 0 });
  });
  options.sort(byOrder);

  const clamp = (n: number) => Math.max(1, Math.min(scale, Math.round(n)));
  const scores: Matrix['scores'] = new Map();
  for (const c of criteria) {
    for (const o of options) {
      const key = scoreKey(c.id, o.id);
      const s = parts.scores.get(key);
      if (typeof s !== 'object' || s === null || !finite(s.score)) continue;
      const score = clamp(s.score);
      const evidence = (Array.isArray(s.evidence) ? s.evidence : [])
        .filter((e): e is Evidence => typeof e === 'object' && e !== null && typeof e.object === 'string' && e.object.length > 0)
        .slice(0, MAX_EVIDENCE)
        .map((e) => ({ object: e.object, ...(finite(e.at) ? { at: Math.round(e.at) } : {}) }));
      scores.set(key, {
        score,
        low: finite(s.low) ? Math.min(score, clamp(s.low)) : score,
        high: finite(s.high) ? Math.max(score, clamp(s.high)) : score,
        ...(typeof s.reason === 'string' && s.reason ? { reason: text(s.reason, 2000) } : {}),
        evidence,
      });
    }
  }
  const recommended = parts.settings.get('recommendation');
  const rationale = text(parts.settings.get('rationale'), 4000);
  return {
    criteria,
    options,
    scores,
    scale,
    ...(typeof recommended === 'string' && options.some((o) => o.id === recommended) ? { recommendation: { option: recommended, rationale } } : {}),
  };
}

export interface MatrixTotal {
  option: string;
  total: number;
  /** Totals if every score were at the bottom or top of its range. */
  low: number;
  high: number;
  /** Share of the best possible total, 0 to 100. */
  percent: number;
  missing: number;
  rank: number;
}
export interface MatrixResult {
  totals: MatrixTotal[];
  /** Undefined while scores are missing or the top totals are tied. */
  leader?: string;
  /** The leader's lowest possible total beats every other option's highest. */
  clear: boolean;
  missing: number;
}

export function evaluate(m: Matrix): MatrixResult {
  const best = m.criteria.reduce((sum, c) => sum + c.weight * m.scale, 0);
  const totals: MatrixTotal[] = m.options.map((o) => {
    let [total, low, high, missing] = [0, 0, 0, 0];
    for (const c of m.criteria) {
      const s = m.scores.get(scoreKey(c.id, o.id));
      if (!s) {
        missing += 1;
        continue;
      }
      total += c.weight * s.score;
      low += c.weight * s.low;
      high += c.weight * s.high;
    }
    return { option: o.id, total, low, high, percent: best > 0 ? (total / best) * 100 : 0, missing, rank: 0 };
  });
  const order = [...totals].sort((a, b) => b.total - a.total);
  for (const t of totals) t.rank = 1 + order.filter((o) => o.total > t.total + 1e-9).length;
  const missing = totals.reduce((n, t) => n + t.missing, 0);
  const [first, second] = order;
  const leader = missing === 0 && first && (!second || first.total - second.total > 1e-9) ? first.option : undefined;
  const clear = leader !== undefined && order.slice(1).every((t) => first!.low > t.high + 1e-9);
  return { totals, ...(leader && { leader }), clear, missing };
}

export interface Sensitivity {
  criterion: string;
  /** The weight at which another option would draw level. Above or below it, that option leads. */
  weight?: number;
  direction?: 'above' | 'below';
  /** The option that would take the lead. */
  overtaker?: string;
}
/** For each criterion, how far its weight alone would have to move for the leader to change. */
export function sensitivity(m: Matrix, result: MatrixResult = evaluate(m)): Sensitivity[] {
  const leader = result.leader;
  if (!leader) return [];
  const total = (option: string) => result.totals.find((t) => t.option === option)!.total;
  return m.criteria.map((c) => {
    let found: Sensitivity = { criterion: c.id };
    let nearest = Infinity;
    for (const o of m.options) {
      if (o.id === leader) continue;
      const lead = total(leader) - total(o.id);
      const difference = m.scores.get(scoreKey(c.id, leader))!.score - m.scores.get(scoreKey(c.id, o.id))!.score;
      if (difference === 0) continue;
      const change = -lead / difference;
      const weight = c.weight + change;
      // Weights cannot go below zero, so drawing level only at zero changes nothing.
      if (weight <= 0 || weight >= MAX_WEIGHT || Math.abs(change) >= nearest) continue;
      nearest = Math.abs(change);
      found = { criterion: c.id, weight: Math.round(weight * 100) / 100, direction: change > 0 ? 'above' : 'below', overtaker: o.id };
    }
    return found;
  });
}

/** Plan items the matrix points to: the courses of action and the evidence. */
export function matrixReferences(doc: Y.Doc): string[] {
  const m = readMatrix(doc);
  return [...m.options.map((o) => o.object), ...[...m.scores.values()].flatMap((s) => s.evidence.map((e) => e.object))];
}

/** Criteria, reasons and the rationale. Course of action titles are never included. */
export function matrixText(doc: Y.Doc): string {
  const m = readMatrix(doc);
  const out = m.criteria.map((c) => `${c.name} (weight ${c.weight})${c.description ? `: ${c.description}` : ''}`);
  for (const s of m.scores.values()) if (s.reason) out.push(s.reason);
  if (m.recommendation?.rationale) out.push(m.recommendation.rationale);
  return out.join('\n');
}

export function addCriterion(doc: Y.Doc, id: string, name: string, weight = 1): void {
  const order = Math.max(-1, ...readMatrix(doc).criteria.map((c) => c.order)) + 1;
  matrixParts(doc).criteria.set(id, { name, weight, order });
}
export function addOption(doc: Y.Doc, id: string, object: string): void {
  const order = Math.max(-1, ...readMatrix(doc).options.map((o) => o.order)) + 1;
  matrixParts(doc).options.set(id, { object, order });
}
/** Adds each item that is not already an option, up to the limit. Returns how many were added. */
export function addOptions(doc: Y.Doc, objects: string[]): number {
  const present = new Set(readMatrix(doc).options.map((o) => o.object));
  const added = [...new Set(objects)].filter((o) => !present.has(o)).slice(0, Math.max(0, MAX_OPTIONS - present.size));
  doc.transact(() => {
    for (const object of added) addOption(doc, newId(), object);
  });
  return added.length;
}

/** Items that `addOptions` would add. */
export const missingOptions = (doc: Y.Doc, objects: string[]): string[] => {
  const present = new Set(readMatrix(doc).options.map((o) => o.object));
  return [...new Set(objects)].filter((o) => !present.has(o));
};

/** Removes a criterion or an option together with its scores. */
export function removeLine(doc: Y.Doc, kind: 'criterion' | 'option', id: string): void {
  const { criteria, options, scores, settings } = matrixParts(doc);
  doc.transact(() => {
    for (const key of [...scores.keys()]) {
      const [c, o] = key.split(':');
      if ((kind === 'criterion' ? c : o) === id) scores.delete(key);
    }
    if (kind === 'criterion') criteria.delete(id);
    else {
      options.delete(id);
      if (settings.get('recommendation') === id) settings.delete('recommendation');
    }
  });
}

/** A starting set of criteria from common planning practice. Planners are expected to change them. */
export function blankMatrix(doc: Y.Doc): void {
  doc.transact(() => {
    matrixParts(doc).settings.set('scale', 5);
    const start: [string, string, number, string][] = [
      ['c1', 'Risk to the force', 3, 'Higher means less risk'],
      ['c2', 'Speed', 2, 'Higher means the objective is reached sooner'],
      ['c3', 'Simplicity', 1, 'Higher means easier to understand and carry out'],
      ['c4', 'Flexibility', 2, 'Higher means more options if conditions change'],
    ];
    start.forEach(([id, name, weight, description], order) => matrixParts(doc).criteria.set(id, { name, weight, description, order }));
  });
}

const number = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 2 });
/** A score as text: "4", or "4 (3 to 5)" with its range. */
export const formatScore = (s: { score: number; low: number; high: number }) =>
  s.low === s.score && s.high === s.score ? String(s.score) : `${s.score} (${s.low} to ${s.high})`;
export const formatTotal = (t: MatrixTotal) => (t.low === t.total && t.high === t.total ? number(t.total) : `${number(t.total)} (${number(t.low)} to ${number(t.high)})`);

/** What the matrix shows, in words, without overstating it. */
export function resultSummary(m: Matrix, r: MatrixResult, name: (option: string) => string): string {
  if (m.options.length < 2) return 'Add at least two courses of action to compare.';
  if (m.criteria.length === 0) return 'Add criteria to compare the courses of action against.';
  if (r.missing > 0) return `${r.missing} ${r.missing === 1 ? 'score is' : 'scores are'} missing, so there is no result yet.`;
  if (!r.leader) return 'The highest weighted totals are tied.';
  const lead = r.totals.find((t) => t.option === r.leader)!;
  const best = m.criteria.reduce((sum, c) => sum + c.weight * m.scale, 0);
  return (
    `${name(r.leader)} has the highest weighted total, ${number(lead.total)} of a possible ${number(best)}. ` +
    (r.clear
      ? 'It stays ahead even if every score is at the edge of its range.'
      : 'Its lead is within the uncertainty of the scores: with scores elsewhere in their ranges, another course of action could come out ahead.')
  );
}
export function sensitivityText(m: Matrix, s: Sensitivity, name: (option: string) => string): string {
  const c = m.criteria.find((x) => x.id === s.criterion)!;
  if (s.weight === undefined) return `${c.name}: changing this weight alone does not change which course of action leads.`;
  return `${c.name}: ${name(s.overtaker!)} would lead if this weight went ${s.direction} ${number(s.weight)} (it is ${number(c.weight)}).`;
}
export const JUDGMENT_NOTE = 'Scores are the judgments of the planners who entered them, not measurements.';
