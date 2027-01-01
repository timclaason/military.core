import { type DateTimeStyle, type FieldDef, DATE_TIME_STYLES, formatDateTime, formatField } from './fields.ts';
import { type Level, type LevelDef, type Marking, type MarkingRules, LEVEL_NAME, US_LEVELS, markingRules } from './marking.ts';
import { type ProcessDef, MILITARY_PROCESSES, processProblems, slotTemplateProblems } from './process.ts';
import { type RelationshipKind, MILITARY_RELATIONSHIPS } from './relationships.ts';
import { type DocumentTemplate, type Outline, BLANK_TEMPLATE, MILITARY_TEMPLATES } from './templates.ts';
import { type ObjectType, MILITARY_TYPES } from './types.ts';
import { type WorkspaceKindDef, MILITARY_WORKSPACE_KINDS } from './workspace.ts';

/** Item types the application's own code works with: plans, and the five kinds of content with editors. */
export const REQUIRED_TYPES = ['plan', 'document', 'spreadsheet', 'map', 'decision_matrix', 'course_of_action'] as const;
/** Relationships the application keeps up to date itself. */
export const REQUIRED_RELATIONSHIPS = ['in_plan', 'references'] as const;

/** A built-in item type as a vocabulary gives it. `version` defaults to 1. */
export type TypeDef = Omit<ObjectType, 'builtIn' | 'version'> & { version?: number };
/** A built-in process as a vocabulary gives it. `version` defaults to 1. */
export type ProcessSpec = Omit<ProcessDef, 'builtIn' | 'version'> & { version?: number };

/**
 * The terms an installation uses: its classification levels, built-in item types and relationships, planning
 * processes, workspace kinds and document templates. Workspaces add their own types and processes on top.
 * Plain data, so it can be written as JSON and sent to browsers.
 */
export interface VocabularyDef {
  /** Lowest to highest. */
  levels: LevelDef[];
  /** Must include every key in REQUIRED_TYPES. */
  types: TypeDef[];
  /** Must include every key in REQUIRED_RELATIONSHIPS. */
  relationships: RelationshipKind[];
  processes: ProcessSpec[];
  /** The process new plans follow unless another is chosen. Defaults to the first. */
  defaultProcess?: string;
  workspaceKinds: WorkspaceKindDef[];
  /** Must include `blank`, which defaults to an empty paragraph. */
  documentTemplates?: DocumentTemplate[];
  /** Defaults to `dtg`. */
  dateTime?: DateTimeStyle;
}

/** A vocabulary as plain data, with every default filled in: what `GET /vocabulary` returns. */
export type VocabularyData = Required<VocabularyDef>;

/** A checked vocabulary with its lookups. Build one with `defineVocabulary`. */
export interface Vocabulary extends MarkingRules {
  readonly levels: readonly LevelDef[];
  readonly types: readonly ObjectType[];
  readonly relationships: readonly RelationshipKind[];
  readonly processes: readonly ProcessDef[];
  readonly defaultProcess: string;
  readonly workspaceKinds: readonly WorkspaceKindDef[];
  readonly documentTemplates: readonly DocumentTemplate[];
  readonly dateTime: DateTimeStyle;
  /** The lowest level with no caveats, as a new object each time: what new people hold, and the usual marking for new items. */
  readonly lowestMarking: Marking;
  level(name: Level): LevelDef | undefined;
  type(key: string): ObjectType | undefined;
  relationship(key: string): RelationshipKind | undefined;
  process(key: string): ProcessDef | undefined;
  workspaceKind(key: string): WorkspaceKindDef | undefined;
  template(key: string): DocumentTemplate | undefined;
  formatDateTime(value: string): string;
  formatField(field: FieldDef | undefined, value: unknown): string;
  /** The definition alone, without lookups: what `GET /vocabulary` returns. */
  toJSON(): VocabularyData;
}

export class VocabularyError extends Error {
  readonly problems: string[];
  constructor(problems: string[]) {
    super(`The vocabulary is not valid:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    this.name = 'VocabularyError';
    this.problems = problems;
  }
}

const KEY = /^[a-z][a-z0-9_]{0,39}$/;
const BLANK: DocumentTemplate = { key: BLANK_TEMPLATE, label: 'Blank document', outline: [{ type: 'paragraph' }] };

function* outlineNodes(nodes: (Outline | string)[]): Generator<Outline> {
  for (const node of nodes) {
    if (typeof node === 'string') continue;
    yield node;
    yield* outlineNodes(node.content ?? []);
  }
}

const duplicates = (keys: string[]) => [...new Set(keys.filter((k, i) => keys.indexOf(k) !== i))];

/** Everything wrong with a vocabulary, or an empty list. */
export function vocabularyProblems(def: VocabularyDef): string[] {
  const problems: string[] = [];
  const list = <T>(value: T[] | undefined, name: string): T[] => {
    if (Array.isArray(value)) return value;
    problems.push(`${name} must be a list`);
    return [];
  };
  const levels = list(def.levels, 'levels');
  const types = list(def.types, 'types');
  const relationships = list(def.relationships, 'relationships');
  const processes = list(def.processes, 'processes');
  const kinds = list(def.workspaceKinds, 'workspaceKinds');
  const templates = list(def.documentTemplates ?? [BLANK], 'documentTemplates');

  if (levels.length === 0) problems.push('There must be at least one level');
  for (const l of levels) if (!LEVEL_NAME.test(l.name)) problems.push(`Level "${l.name}" must be letters, digits, spaces and hyphens`);
  for (const d of duplicates(levels.map((l) => l.name))) problems.push(`Level "${d}" appears more than once`);

  const typeKeys = new Set(types.map((t) => t.key));
  for (const t of types) if (!KEY.test(t.key)) problems.push(`Type key "${t.key}" must be lowercase letters, digits and underscores`);
  for (const d of duplicates(types.map((t) => t.key))) problems.push(`Type "${d}" appears more than once`);
  for (const key of REQUIRED_TYPES) if (!typeKeys.has(key)) problems.push(`Type "${key}" is required; change its label or fields instead`);

  const relationshipKeys = new Set(relationships.map((r) => r.key));
  for (const d of duplicates(relationships.map((r) => r.key))) problems.push(`Relationship "${d}" appears more than once`);
  for (const key of REQUIRED_RELATIONSHIPS) if (!relationshipKeys.has(key)) problems.push(`Relationship "${key}" is required`);
  for (const r of relationships) {
    if (!KEY.test(r.key)) problems.push(`Relationship key "${r.key}" must be lowercase letters, digits and underscores`);
    for (const t of [...(r.from ?? []), ...(r.to ?? [])]) {
      if (!typeKeys.has(t)) problems.push(`Relationship "${r.key}" names unknown type "${t}"`);
    }
  }

  const templateKeys = new Set(templates.map((t) => t.key));
  for (const d of duplicates(templates.map((t) => t.key))) problems.push(`Document template "${d}" appears more than once`);
  if (!templateKeys.has(BLANK_TEMPLATE)) problems.push(`Document template "${BLANK_TEMPLATE}" is required`);
  for (const t of templates) {
    for (const node of outlineNodes(t.outline ?? [])) {
      const typeKey = node.type === 'planTable' ? node.attrs?.['typeKey'] : undefined;
      if (typeof typeKey === 'string' && !typeKeys.has(typeKey)) {
        problems.push(`Document template "${t.key}" lists unknown type "${typeKey}"`);
      }
    }
  }

  if (processes.length === 0) problems.push('There must be at least one process');
  for (const d of duplicates(processes.map((p) => p.key))) problems.push(`Process "${d}" appears more than once`);
  for (const p of processes) {
    const own = [...processProblems(p, (t) => typeKeys.has(t)), ...slotTemplateProblems(p, (t) => templateKeys.has(t))];
    for (const problem of own) problems.push(`Process "${p.key}": ${problem}`);
  }
  if (def.defaultProcess !== undefined && !processes.some((p) => p.key === def.defaultProcess)) {
    problems.push(`The default process "${def.defaultProcess}" is not one of the processes`);
  }

  if (kinds.length === 0) problems.push('There must be at least one workspace kind');
  for (const k of kinds) if (!KEY.test(k.key)) problems.push(`Workspace kind "${k.key}" must be lowercase letters, digits and underscores`);
  for (const d of duplicates(kinds.map((k) => k.key))) problems.push(`Workspace kind "${d}" appears more than once`);

  if (def.dateTime !== undefined && !DATE_TIME_STYLES.includes(def.dateTime)) {
    problems.push(`dateTime must be one of: ${DATE_TIME_STYLES.join(', ')}`);
  }
  return problems;
}

/**
 * Checks a vocabulary and returns it with its lookups. Throws a VocabularyError listing every problem.
 * Start from MILITARY to change only part of it: `defineVocabulary({ ...MILITARY, levels: NATO_LEVELS })`.
 */
export function defineVocabulary(def: VocabularyDef): Vocabulary {
  const problems = vocabularyProblems(def);
  if (problems.length > 0) throw new VocabularyError(problems);
  const levels = def.levels.map((l) => ({ ...l }));
  const types: ObjectType[] = def.types.map((t) => ({ ...t, version: t.version ?? 1, builtIn: true }));
  const processes: ProcessDef[] = def.processes.map((p) => ({ ...p, version: p.version ?? 1, builtIn: true }));
  const relationships = def.relationships.map((r) => ({ ...r }));
  const workspaceKinds = def.workspaceKinds.map((k) => ({ ...k }));
  const documentTemplates = def.documentTemplates ?? [BLANK];
  const dateTime = def.dateTime ?? 'dtg';
  const defaultProcess = def.defaultProcess ?? processes[0]!.key;
  const index = <T extends { key: string }>(items: T[]) => {
    const map = new Map(items.map((i) => [i.key, i]));
    return (key: string) => map.get(key);
  };
  const json: VocabularyData = { levels, types, relationships, processes, defaultProcess, workspaceKinds, documentTemplates, dateTime };
  return Object.freeze({
    ...markingRules(levels.map((l) => l.name)),
    levels,
    types,
    relationships,
    processes,
    defaultProcess,
    workspaceKinds,
    documentTemplates,
    dateTime,
    get lowestMarking(): Marking {
      return { level: levels[0]!.name, caveats: [] };
    },
    level: (name: Level) => levels.find((l) => l.name === name),
    type: index(types),
    relationship: index(relationships),
    process: index(processes),
    workspaceKind: index(workspaceKinds),
    template: index(documentTemplates),
    formatDateTime: (value: string) => formatDateTime(value, dateTime),
    formatField: (field: FieldDef | undefined, value: unknown) => formatField(field, value, dateTime),
    toJSON: () => json,
  });
}

/** The default vocabulary: United States levels, doctrinal item types, MDMP and the five-paragraph order. */
export const MILITARY: Vocabulary = defineVocabulary({
  levels: US_LEVELS,
  types: MILITARY_TYPES,
  relationships: MILITARY_RELATIONSHIPS,
  processes: MILITARY_PROCESSES,
  defaultProcess: 'mdmp',
  workspaceKinds: MILITARY_WORKSPACE_KINDS,
  documentTemplates: MILITARY_TEMPLATES,
  dateTime: 'dtg',
});
