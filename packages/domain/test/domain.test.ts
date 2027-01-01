import { expect, test } from 'vitest';
import {
  type Position,
  BUILT_IN_PROCESSES,
  BUILT_IN_TYPES,
  DEFAULT_PROCESS,
  builtInProcess,
  processEvolutionProblems,
  processProblems,
  RELATIONSHIP_KINDS,
  builtInType,
  canAccess,
  combineMarkings,
  distance,
  formatDtg,
  formatMarking,
  formatMgrs,
  geometryOf,
  geometryProblem,
  isDowngrade,
  isMgrs,
  isSidc,
  measure,
  mgrsToPosition,
  polygonArea,
  positionToMgrs,
  schemaEvolutionProblems,
  validateData,
} from '../src/index.ts';

test('access needs a high enough level and every caveat', () => {
  const holder = { level: 'SECRET', caveats: ['NOFORN'] } as const;
  const h = { ...holder, caveats: [...holder.caveats] };
  expect(canAccess(h, { level: 'CUI', caveats: [] })).toBe(true);
  expect(canAccess(h, { level: 'SECRET', caveats: ['NOFORN'] })).toBe(true);
  expect(canAccess(h, { level: 'TOP SECRET', caveats: [] })).toBe(false);
  expect(canAccess(h, { level: 'UNCLASSIFIED', caveats: ['ORCON'] })).toBe(false);
});

test('dropping a caveat is a downgrade even when the level rises', () => {
  expect(isDowngrade({ level: 'CUI', caveats: ['NOFORN'] }, { level: 'SECRET', caveats: [] })).toBe(true);
  expect(isDowngrade({ level: 'CUI', caveats: [] }, { level: 'SECRET', caveats: ['NOFORN'] })).toBe(false);
});

test('a banner takes the highest level and all caveats', () => {
  const banner = combineMarkings([
    { level: 'CUI', caveats: ['NOFORN'] },
    { level: 'SECRET', caveats: [] },
  ]);
  expect(formatMarking(banner)).toBe('SECRET//NOFORN');
  expect(formatMarking(combineMarkings([]))).toBe('UNCLASSIFIED');
});

test('MGRS and symbol codes', () => {
  expect(isMgrs('18S UJ 23480 06470')).toBe(true);
  expect(isMgrs('18SUJ2306')).toBe(true);
  expect(isMgrs('18SUJ234')).toBe(false);
  expect(isMgrs('99SUJ2306')).toBe(false);
  expect(isMgrs('Washington')).toBe(false);
  expect(isSidc('10031000161211000000')).toBe(true);
  expect(isSidc('SFGPUCI----D---')).toBe(true);
  expect(isSidc('1003')).toBe(false);
});

test('validation reports missing, malformed and unknown values', () => {
  const fields = builtInType('milestone')!.fields;
  expect(validateData(fields, {}).issues).toEqual([{ field: 'due', message: 'is required' }]);
  expect(validateData(fields, { due: '2027-01-05T06:00' }).issues).toHaveLength(1);
  expect(validateData(fields, { due: '2027-01-05T06:00Z', extra: 1 }).issues[0]!.field).toBe('extra');
  expect(validateData(fields, { due: '2027-01-05T06:00Z', status: '' })).toEqual({
    data: { due: '2027-01-05T06:00Z' },
    issues: [],
  });
});

test('fields can be retired but not removed or repurposed', () => {
  const current = [{ key: 'a', label: 'A', kind: 'text' as const, required: true }];
  expect(schemaEvolutionProblems(current, [])).toHaveLength(1);
  expect(schemaEvolutionProblems(current, [{ ...current[0]!, kind: 'number' }])).toHaveLength(1);
  const retired = [{ ...current[0]!, retired: true }];
  expect(schemaEvolutionProblems(current, retired)).toEqual([]);
  expect(validateData(retired, {}).issues).toEqual([]);
  expect(validateData(retired, { a: 'kept' }).data).toEqual({ a: 'kept' });
});

test('a list of choices can grow, but not lose a choice items may hold', () => {
  const current = [{ key: 'band', label: 'Band', kind: 'enum' as const, options: ['HF', 'VHF'] }];
  expect(schemaEvolutionProblems(current, [{ ...current[0]!, options: ['HF', 'VHF', 'UHF'] }])).toEqual([]);
  expect(schemaEvolutionProblems(current, [{ ...current[0]!, options: ['VHF', 'HF'] }])).toEqual([]);
  expect(schemaEvolutionProblems(current, [{ ...current[0]!, options: ['VHF'] }])).toEqual([
    'Field "band" cannot drop the choice "HF", which items may hold; retire the field instead',
  ]);
  // A retired field keeps its values unchecked, so its choices no longer matter.
  expect(schemaEvolutionProblems(current, [{ ...current[0]!, options: ['VHF'], retired: true }])).toEqual([]);
});

test('the catalog is internally consistent', () => {
  const keys = BUILT_IN_TYPES.map((t) => t.key);
  expect(new Set(keys).size).toBe(keys.length);
  for (const kind of RELATIONSHIP_KINDS) {
    for (const key of [...(kind.from ?? []), ...(kind.to ?? [])]) expect(keys).toContain(key);
  }
});

test('date-time groups are in Zulu', () => {
  expect(formatDtg('2027-03-12T01:00:00-05:00')).toBe('120600ZMAR27');
});

test('grid references convert both ways', () => {
  const [lon, lat] = mgrsToPosition('18S UJ 23480 06470')!;
  expect(lon).toBeCloseTo(-77.0353, 3);
  expect(lat).toBeCloseTo(38.8895, 3);
  expect(formatMgrs(positionToMgrs([lon, lat])!)).toBe('18S UJ 23480 06470');
  expect(positionToMgrs([lon + 360, lat])).toBe(positionToMgrs([lon, lat]));
  expect(positionToMgrs([0, 88])).toBeUndefined();
  expect(mgrsToPosition('nowhere')).toBeUndefined();
});

test('shapes are validated', () => {
  const ring: Position[] = [[0, 0], [1, 0], [1, 1], [0, 0]];
  expect(geometryProblem({ type: 'Polygon', coordinates: [ring] })).toBeUndefined();
  expect(geometryProblem({ type: 'Polygon', coordinates: [ring.slice(0, 3)] })).toContain('closed area');
  expect(geometryProblem({ type: 'LineString', coordinates: [[0, 0]] })).toContain('two points');
  expect(geometryProblem({ type: 'Point', coordinates: [200, 0] })).toContain('outside the world');
  expect(geometryProblem({ type: 'Point', coordinates: [1, 1], extra: 1 })).toBeDefined();
  expect(geometryProblem({ type: 'LineString', coordinates: Array(3000).fill([0, 0]) })).toContain('more than');
  expect(geometryProblem('x')).toBeDefined();
});

test('sizes are measured on the globe', () => {
  // One degree of latitude is about 111.2 km.
  expect(distance([0, 0], [0, 1])).toBeCloseTo(111_195, -1);
  expect(polygonArea([[[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]]) / 1e6).toBeCloseTo(12_364, -1);
  expect(measure({ type: 'LineString', coordinates: [[0, 0], [0, 0.005]] })).toBe('556 m');
});

test('a drawn shape takes precedence over a grid reference', () => {
  const { fields } = builtInType('control_measure')!;
  const shape = { type: 'LineString', coordinates: [[0, 0], [1, 1]] };
  expect(geometryOf(fields, { location: '18SUJ2306', shape })).toEqual(shape);
  expect(geometryOf(fields, { location: '18SUJ2306' })!.type).toBe('Point');
  expect(geometryOf(fields, { location: 'bad' })).toBeUndefined();
});

test('built-in planning processes are consistent', () => {
  const types = new Set(BUILT_IN_TYPES.map((t) => t.key));
  for (const process of BUILT_IN_PROCESSES) expect(processProblems(process, (t) => types.has(t))).toEqual([]);
  expect(builtInProcess(DEFAULT_PROCESS)?.key).toBe('mdmp');
});

test('planning processes can grow and retire steps, but not drop or repurpose slots', () => {
  const one = { steps: [{ key: 'a', label: 'A', purpose: '', uses: [], outputs: [{ key: 'x', label: 'X', type: 'task', many: true }] }] };
  const retired = { steps: [{ ...one.steps[0]!, retired: true }, { key: 'b', label: 'B', purpose: '', uses: ['x'], outputs: [] }] };
  expect(processEvolutionProblems(one, retired)).toEqual([]);
  expect(processEvolutionProblems(one, { steps: [] })).toEqual([
    'Step "a" cannot be removed; mark it retired instead',
    'Slot "x" cannot be removed; mark it retired instead',
  ]);
  const narrowed = { steps: [{ ...one.steps[0]!, outputs: [{ key: 'x', label: 'X', type: 'task', many: false }] }] };
  expect(processEvolutionProblems(one, narrowed)).toEqual(['Slot "x" cannot change from several items to one']);
  const chooser = {
    steps: [
      { key: 'b', label: 'B', purpose: '', uses: [], outputs: [{ key: 'pick', label: 'Pick', type: 'risk', many: false, choose: 'x' }] },
      ...one.steps,
      { key: 'b', label: 'B', purpose: '', uses: [], outputs: [{ key: 'x', label: 'X', type: 'task', many: true }] },
    ],
  };
  expect(processProblems(chooser, () => true)).toEqual([
    'Slot "pick" chooses from "x", which no earlier step produces',
    'Step "b" appears more than once',
    'Slot "x" appears more than once',
  ]);
});

test('step actions name a matrix and options produced by then', () => {
  const steps = [
    { key: 'a', label: 'A', purpose: '', uses: [], outputs: [{ key: 'coas', label: 'COAs', type: 'course_of_action', many: true }] },
    {
      key: 'b', label: 'B', purpose: '', uses: [], outputs: [],
      actions: [
        { key: 'go', label: 'Go', kind: 'add_options' as const, matrix: 'coas', options: 'coas' },
        { key: 'go', label: 'Go', kind: 'add_options' as const, matrix: 'later', options: 'coas' },
      ],
    },
  ];
  expect(processProblems({ steps }, () => true)).toEqual([
    'Action "go" needs "coas" to hold a decision matrix',
    'Action "go" appears more than once in step "b"',
    'Action "go" uses "later", which this or an earlier step must produce',
  ]);
});
