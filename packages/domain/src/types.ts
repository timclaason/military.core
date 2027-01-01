import type { FieldDef } from './fields.ts';

export interface ObjectType {
  key: string;
  label: string;
  fields: FieldDef[];
  version: number;
  builtIn: boolean;
}

const text = (key: string, label: string): FieldDef => ({ key, label, kind: 'text' });
const long = (key: string, label: string): FieldDef => ({ key, label, kind: 'longtext' });
const number = (key: string, label: string): FieldDef => ({ key, label, kind: 'number' });
const time = (key: string, label: string): FieldDef => ({ key, label, kind: 'datetime' });
const mgrs = (key: string, label: string): FieldDef => ({ key, label, kind: 'mgrs' });
const shape: FieldDef = { key: 'shape', label: 'Shape on the map', kind: 'geometry' };
const choice = (key: string, label: string, ...options: string[]): FieldDef => ({ key, label, kind: 'enum', options });
const required = (field: FieldDef): FieldDef => ({ ...field, required: true });

const type = (key: string, label: string, ...fields: FieldDef[]): ObjectType => ({
  key,
  label,
  fields,
  version: 1,
  builtIn: true,
});

const progress = choice('status', 'Status', 'Not started', 'In progress', 'Complete', 'Blocked');

export const BUILT_IN_TYPES: ObjectType[] = [
  // Their content is edited live and stored separately; see @military/content.
  type('document', 'Document', long('summary', 'Summary')),
  type('spreadsheet', 'Spreadsheet', long('summary', 'Summary')),
  type('map', 'Map', long('summary', 'Summary')),
  type('decision_matrix', 'Decision matrix', long('summary', 'Summary')),
  // Its process, step status and contents are kept with the plan; see process.ts.
  type(
    'plan',
    'Plan',
    required(choice('kind', 'Kind', 'Operation plan', 'Operation order', 'Concept plan', 'Fragmentary order', 'Other')),
    // A plan's status now follows its reviews. Kept so stored values stay readable.
    { ...choice('status', 'Status', 'Draft', 'In review', 'Approved', 'Superseded'), retired: true },
    time('hHour', 'H-hour'),
    time('dDay', 'D-day'),
    long('summary', 'Summary'),
  ),
  type(
    'mission',
    'Mission',
    required(long('statement', 'Mission statement')),
    long('intentPurpose', "Commander's intent: purpose"),
    long('intentKeyTasks', "Commander's intent: key tasks"),
    long('intentEndState', "Commander's intent: end state"),
  ),
  type(
    'objective',
    'Objective',
    long('description', 'Description'),
    choice('focus', 'Focus', 'Terrain', 'Force', 'Effect'),
    long('successCriteria', 'Success criteria'),
    mgrs('location', 'Location (MGRS)'),
    shape,
    progress,
  ),
  type(
    'task',
    'Task',
    long('description', 'Description'),
    choice('category', 'Category', 'Specified', 'Implied', 'Essential'),
    long('purpose', 'Purpose'),
    time('start', 'Start'),
    time('end', 'End'),
    mgrs('location', 'Location (MGRS)'),
    progress,
  ),
  type(
    'unit',
    'Unit',
    text('designation', 'Designation'),
    { key: 'sidc', label: 'Symbol code (MIL-STD-2525)', kind: 'sidc' },
    choice('affiliation', 'Affiliation', 'Friendly', 'Hostile', 'Neutral', 'Unknown'),
    choice(
      'echelon',
      'Echelon',
      'Team',
      'Squad',
      'Section',
      'Platoon',
      'Company',
      'Battalion',
      'Regiment',
      'Brigade',
      'Division',
      'Corps',
      'Army',
      'Theater',
    ),
    choice(
      'commandRelationship',
      'Command relationship',
      'Organic',
      'Assigned',
      'Attached',
      'OPCON',
      'TACON',
      'ADCON',
    ),
    number('strength', 'Personnel strength'),
    mgrs('location', 'Location (MGRS)'),
  ),
  type(
    'course_of_action',
    'Course of action',
    long('concept', 'Concept of operations'),
    long('advantages', 'Advantages'),
    long('disadvantages', 'Disadvantages'),
    choice('status', 'Status', 'Developing', 'Analyzing', 'Selected', 'Rejected'),
  ),
  type('phase', 'Phase', number('order', 'Order'), long('description', 'Description'), time('start', 'Start'), time('end', 'End')),
  type('milestone', 'Milestone', required(time('due', 'Due')), progress),
  type(
    'decision_point',
    'Decision point',
    long('decision', 'Decision to be made'),
    time('neededBy', 'Decision needed by'),
    long('outcome', 'Decision made'),
    long('rationale', 'Rationale'),
  ),
  type(
    'information_requirement',
    'Information requirement',
    required(choice('category', 'Category', 'PIR', 'FFIR', 'EEFI')),
    long('question', 'Requirement'),
    time('latestTimeOfValue', 'Latest time information is of value'),
    long('answer', 'Answer'),
  ),
  type(
    'control_measure',
    'Control measure',
    required(
      choice(
        'category',
        'Category',
        'Phase line',
        'Boundary',
        'Area of operations',
        'Assembly area',
        'Axis of advance',
        'Checkpoint',
        'Named area of interest',
        'Target area of interest',
      ),
    ),
    mgrs('location', 'Reference point (MGRS)'),
    shape,
    long('description', 'Description'),
  ),
  type(
    'assumption',
    'Assumption',
    long('basis', 'Basis'),
    choice('status', 'Status', 'Unverified', 'Validated', 'Invalidated'),
  ),
  type(
    'limitation',
    'Limitation',
    required(choice('category', 'Category', 'Constraint (must do)', 'Restraint (must not do)')),
    long('description', 'Description'),
    text('source', 'Source'),
  ),
  type(
    'risk',
    'Risk',
    long('hazard', 'Hazard'),
    choice('probability', 'Probability', 'Unlikely', 'Seldom', 'Occasional', 'Likely', 'Frequent'),
    choice('severity', 'Severity', 'Negligible', 'Moderate', 'Critical', 'Catastrophic'),
    long('controls', 'Controls'),
    choice('residual', 'Residual risk', 'Low', 'Medium', 'High', 'Extremely high'),
  ),
  type(
    'resource',
    'Resource',
    choice('supplyClass', 'Class of supply', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'),
    number('quantity', 'Quantity'),
    text('unitOfIssue', 'Unit of issue'),
    time('availableFrom', 'Available from'),
  ),
];

export const builtInType = (key: string): ObjectType | undefined => BUILT_IN_TYPES.find((t) => t.key === key);

/**
 * Stored data must stay readable, so fields can be added or retired but not removed or repurposed, and a list of
 * choices can grow but not lose a choice that items may hold.
 */
export function schemaEvolutionProblems(current: FieldDef[], next: FieldDef[]): string[] {
  return current.flatMap((old) => {
    const now = next.find((f) => f.key === old.key);
    if (!now) return [`Field "${old.key}" cannot be removed; mark it retired instead`];
    if (now.kind !== old.kind) return [`Field "${old.key}" cannot change kind from ${old.kind} to ${now.kind}`];
    const dropped = (old.options ?? []).filter((o) => !(now.options ?? []).includes(o));
    if (dropped.length > 0 && !now.retired) {
      return [`Field "${old.key}" cannot drop the choice ${dropped.map((o) => `"${o}"`).join(', ')}, which items may hold; retire the field instead`];
    }
    return [];
  });
}
