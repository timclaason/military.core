import type { ObjectData } from './fields.ts';

/** A place in a planning step for the items it produces. */
export interface SlotDef {
  /** Unique within the process, so later steps can name it in `uses`. */
  key: string;
  label: string;
  /** The item type the slot holds. */
  type: string;
  /** Holds several items rather than one. */
  many: boolean;
  /** Template for new content, for document, spreadsheet, map, course of action and decision matrix slots. */
  template?: string;
  /** Field values for new items, such as a category. */
  data?: ObjectData;
  /** Filled by picking an item already in this other slot rather than creating one, such as the selected course of action. */
  choose?: string;
  /** Its item needs the plan approver's approval, such as the commander's decision on a course of action. */
  approval?: boolean;
  retired?: boolean;
}

/** Something a step can do with what earlier steps produced. */
export interface StepAction {
  key: string;
  label: string;
  /** `add_options` adds the items in the `options` slot to the decision matrix in the `matrix` slot. */
  kind: 'add_options';
  matrix: string;
  options: string;
}
export const STEP_ACTION_KINDS = ['add_options'] as const;

export interface StepDef {
  key: string;
  label: string;
  /** One line saying what the step is for. */
  purpose: string;
  outputs: SlotDef[];
  /** Slots from earlier steps that this step works on. */
  uses: string[];
  actions?: StepAction[];
  retired?: boolean;
}

export interface ProcessDef {
  key: string;
  label: string;
  description: string;
  steps: StepDef[];
  version: number;
  builtIn: boolean;
}

export const STEP_STATUSES = ['Not started', 'In progress', 'Done'] as const;
export type StepStatus = (typeof STEP_STATUSES)[number];

const slot = (key: string, label: string, type: string, many = false, extra: Partial<SlotDef> = {}): SlotDef => ({
  key,
  label,
  type,
  many,
  ...extra,
});
const step = (key: string, label: string, purpose: string, outputs: SlotDef[], uses: string[] = [], actions?: StepAction[]): StepDef => ({
  key,
  label,
  purpose,
  outputs,
  uses,
  ...(actions && { actions }),
});
const compare = (matrix: string, options: string): StepAction => ({
  key: 'compare',
  label: 'Compare the courses of action',
  kind: 'add_options',
  matrix,
  options,
});

/** The military decision-making process, with step names and outputs from the publicly available FM 5-0. */
export const MDMP: ProcessDef = {
  key: 'mdmp',
  label: 'Military decision-making process (MDMP)',
  description: 'The seven steps of FM 5-0, from receipt of mission to orders production.',
  version: 1,
  builtIn: true,
  steps: [
    step('receipt', 'Receipt of mission', 'Alert the staff, gather the tools, and issue initial guidance.', [
      slot('higher_order', 'Higher order', 'document'),
      slot('initial_timeline', 'Initial timeline', 'spreadsheet'),
      slot('warno1', 'Warning order 1', 'document', false, { template: 'warno' }),
    ]),
    step(
      'mission_analysis',
      'Mission analysis',
      'Understand the problem, the operational environment and what the commander needs to decide.',
      [
        slot('mission', 'Restated mission and initial intent', 'mission'),
        slot('tasks', 'Specified, implied and essential tasks', 'task', true),
        slot('assumptions', 'Assumptions', 'assumption', true),
        slot('limitations', 'Constraints and restraints', 'limitation', true),
        slot('risks', 'Risks', 'risk', true),
        slot('information_requirements', 'Information requirements (CCIR and EEFI)', 'information_requirement', true),
        slot('evaluation_criteria', 'Evaluation criteria', 'decision_matrix', false, { template: 'blank' }),
        slot('environment', 'Operational environment', 'map', false, { template: 'blank' }),
        slot('mission_analysis_brief', 'Mission analysis brief', 'document'),
        slot('warno2', 'Warning order 2', 'document', false, { template: 'warno' }),
      ],
      ['higher_order'],
    ),
    step(
      'coa_development',
      'COA development',
      'Develop feasible, acceptable, suitable, distinguishable and complete options.',
      [slot('courses_of_action', 'Courses of action', 'course_of_action', true, { template: 'blank' })],
      ['mission', 'tasks', 'environment'],
    ),
    step(
      'coa_analysis',
      'COA analysis (war game)',
      'Play each course of action against the enemy to refine it and find decision points.',
      [
        slot('decision_points', 'Decision points', 'decision_point', true),
        slot('war_game_record', 'War game record', 'document'),
      ],
      ['courses_of_action', 'risks'],
    ),
    step(
      'coa_comparison',
      'COA comparison',
      'Compare the courses of action against the evaluation criteria.',
      [],
      ['evaluation_criteria', 'courses_of_action'],
      [compare('evaluation_criteria', 'courses_of_action')],
    ),
    step(
      'coa_approval',
      'COA approval',
      'The commander selects a course of action and refines the intent.',
      [
        slot('selected_coa', 'Selected course of action', 'course_of_action', false, { choose: 'courses_of_action', approval: true }),
        slot('warno3', 'Warning order 3', 'document', false, { template: 'warno' }),
      ],
      ['evaluation_criteria'],
    ),
    step(
      'orders',
      'Orders production, dissemination and transition',
      'Turn the selected course of action into an order and hand it over for execution.',
      [slot('order', 'Operation order', 'document', false, { template: 'opord', approval: true })],
      ['mission', 'selected_coa'],
    ),
  ],
};

/** A short process for teams that do not follow MDMP. */
export const BASIC_PROCESS: ProcessDef = {
  key: 'basic',
  label: 'Basic',
  description: 'Four general steps: understand, develop options, decide and direct.',
  version: 1,
  builtIn: true,
  steps: [
    step('understand', 'Understand', 'Work out what is being asked and what limits apply.', [
      slot('mission', 'Mission', 'mission'),
      slot('assumptions', 'Assumptions', 'assumption', true),
      slot('limitations', 'Limitations', 'limitation', true),
      slot('notes', 'Analysis', 'document'),
    ]),
    step(
      'develop',
      'Develop options',
      'Develop the ways the mission could be done.',
      [slot('courses_of_action', 'Options', 'course_of_action', true, { template: 'blank' })],
      ['mission'],
    ),
    step(
      'decide',
      'Decide',
      'Compare the options and choose one.',
      [
        slot('comparison', 'Comparison', 'decision_matrix', false, { template: 'blank' }),
        // Same key as in MDMP, so the order template finds it.
        slot('selected_coa', 'Chosen option', 'course_of_action', false, { choose: 'courses_of_action', approval: true }),
      ],
      ['courses_of_action'],
      [{ ...compare('comparison', 'courses_of_action'), label: 'Compare the options' }],
    ),
    step('direct', 'Direct', 'Tell the people who will carry it out.', [slot('order', 'Order', 'document', false, { template: 'opord', approval: true })], [
      'selected_coa',
    ]),
  ],
};

/** The processes of the military vocabulary, default first; see vocabulary.ts. */
export const MILITARY_PROCESSES: ProcessDef[] = [MDMP, BASIC_PROCESS];

export const processSlots = (process: Pick<ProcessDef, 'steps'>): SlotDef[] => process.steps.flatMap((s) => s.outputs);
export const findSlot = (process: Pick<ProcessDef, 'steps'>, key: string): SlotDef | undefined =>
  processSlots(process).find((s) => s.key === key);

/** Problems with a definition on its own. `typeExists` says whether an item type is known. */
export function processProblems(process: Pick<ProcessDef, 'steps'>, typeExists: (type: string) => boolean): string[] {
  const problems: string[] = [];
  if (process.steps.length === 0) problems.push('A process needs at least one step');
  const stepKeys = new Set<string>();
  const seen = new Map<string, SlotDef>();
  for (const s of process.steps) {
    if (stepKeys.has(s.key)) problems.push(`Step "${s.key}" appears more than once`);
    stepKeys.add(s.key);
    for (const used of s.uses) {
      if (!seen.has(used)) problems.push(`Step "${s.key}" uses "${used}", which no earlier step produces`);
    }
    for (const o of s.outputs) {
      if (seen.has(o.key) || s.outputs.filter((x) => x.key === o.key).length > 1) {
        problems.push(`Slot "${o.key}" appears more than once`);
      }
      if (!typeExists(o.type)) problems.push(`Slot "${o.key}" holds unknown type "${o.type}"`);
      if (o.choose !== undefined) {
        const source = seen.get(o.choose);
        if (!source) problems.push(`Slot "${o.key}" chooses from "${o.choose}", which no earlier step produces`);
        else if (source.type !== o.type) problems.push(`Slot "${o.key}" must hold the same type as "${o.choose}"`);
        if (o.template !== undefined || o.data !== undefined) {
          problems.push(`Slot "${o.key}" is chosen from another slot, so it cannot have a template or field values`);
        }
      }
    }
    for (const o of s.outputs) seen.set(o.key, o);
    const actionKeys = new Set<string>();
    for (const a of s.actions ?? []) {
      if (actionKeys.has(a.key)) problems.push(`Action "${a.key}" appears more than once in step "${s.key}"`);
      actionKeys.add(a.key);
      const matrix = seen.get(a.matrix);
      if (!matrix) problems.push(`Action "${a.key}" uses "${a.matrix}", which this or an earlier step must produce`);
      else if (matrix.type !== 'decision_matrix') problems.push(`Action "${a.key}" needs "${a.matrix}" to hold a decision matrix`);
      if (!seen.has(a.options)) problems.push(`Action "${a.key}" uses "${a.options}", which this or an earlier step must produce`);
    }
  }
  return problems;
}

/**
 * Slots that name a template the installation does not have. Documents use document templates; other content
 * can only start blank.
 */
export function slotTemplateProblems(process: Pick<ProcessDef, 'steps'>, documentTemplate: (key: string) => boolean): string[] {
  return processSlots(process)
    .filter((o) => o.template !== undefined && (o.type === 'document' ? !documentTemplate(o.template) : o.template !== 'blank'))
    .map((o) => `Slot "${o.key}" uses unknown template "${o.template}"`);
}

/**
 * Plans keep the definition they were made with, but a definition must stay compatible so plans can move to a
 * newer version: steps and slots can be added or retired, not removed, and a slot keeps its type and capacity.
 */
export function processEvolutionProblems(current: Pick<ProcessDef, 'steps'>, next: Pick<ProcessDef, 'steps'>): string[] {
  const problems: string[] = [];
  for (const old of current.steps) {
    if (!next.steps.some((s) => s.key === old.key)) problems.push(`Step "${old.key}" cannot be removed; mark it retired instead`);
  }
  for (const old of processSlots(current)) {
    const now = findSlot(next, old.key);
    if (!now) problems.push(`Slot "${old.key}" cannot be removed; mark it retired instead`);
    else if (now.type !== old.type) problems.push(`Slot "${old.key}" cannot change from ${old.type} to ${now.type}`);
    else if (old.many && !now.many) problems.push(`Slot "${old.key}" cannot change from several items to one`);
  }
  return problems;
}

/** People named in a plan; see docs/review-and-approval.md. */
export const PLAN_ROLES = ['owner', 'reviewer', 'approver'] as const;
export type PlanRole = (typeof PLAN_ROLES)[number];
export const REVIEW_STATES = ['in_review', 'changes_requested', 'approved', 'superseded', 'withdrawn', 'revoked'] as const;
export type ReviewState = (typeof REVIEW_STATES)[number];
export const OPINIONS = ['concur', 'non_concur'] as const;
export type Opinion = (typeof OPINIONS)[number];
