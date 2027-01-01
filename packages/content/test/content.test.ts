import { describe, expect, test } from 'vitest';
import * as Y from 'yjs';
import {
  BODY, MAX_OPTIONS, addOptions, documentText, missingOptions, scopeDocument, walk,
  type Value, BASE, coaParts, coaProblems, decisionGroups, deleteBranch, dtgAt, effectiveSteps, formatHour, legsOf, parseHour, readCoa, stateAt,
  addOption, evaluate, matrixParts, matrixReferences, readMatrix, removeLine, resultSummary, scoreKey, sensitivity, sensitivityText,
  addLayer, deleteLayer, importGeoJson, mapParts, readMap, FormulaError, cellKey, columnName, deleteLines, evaluateSheet, formatResult, initialContent,
  insertLines, isPortable, plainText, readSheet, referencedIds, replaceContent, sheetParts, shiftFormula, toDisplayer, toStored,
} from '../src/index.ts';
import { MILITARY_TEMPLATES } from '@military/domain';

function sheet(cells: Record<string, string>) {
  const doc = new Y.Doc();
  insertLines(doc, 'columns', 0, 6);
  insertLines(doc, 'rows', 0, 20);
  const at = (ref: string) => {
    const s = readSheet(doc);
    return cellKey(s.columns[ref.charCodeAt(0) - 65]!, s.rows[Number(ref.slice(1)) - 1]!);
  };
  const set = (ref: string, input: string) => sheetParts(doc).cells.set(at(ref), toStored(input, readSheet(doc)));
  for (const [ref, input] of Object.entries(cells)) set(ref, input);
  const get = (ref: string, plan?: (id: string, field: string) => Value | undefined) => {
    const r = evaluateSheet(readSheet(doc), plan).get(at(ref)) ?? null;
    return r instanceof FormulaError ? r.code : r;
  };
  const shown = (ref: string) => toDisplayer(readSheet(doc))(readSheet(doc).cells.get(at(ref)) ?? '');
  return { doc, at, set, get, shown };
}
const calc = (formula: string, cells: Record<string, string> = {}) => sheet({ ...cells, F20: formula }).get('F20');

test.each([
  ['=1+2*3', 7], ['=(1+2)*3', 9], ['=2^3^2', 64], ['=-2^2', 4], ['=10%', 0.1], ['=7-2-1', 4], ['=1.5e3', 1500],
  ['="a"&"b"&1', 'ab1'], ['="say ""hi"""', 'say "hi"'], ['="A"="a"', true], ['=1<2', true], ['=3<>3', false],
  ['=SUM(A1:A3)', 6], ['=SUM(A1:A3, 4)', 10], ['=AVERAGE(A1:A3)', 2], ['=MIN(A1:A3)', 1], ['=MAX(A1:B3)', 3],
  ['=COUNT(A1:B3)', 3], ['=COUNTA(A1:B3)', 5], ['=COUNTIF(A1:A3, ">=2")', 2], ['=COUNTIF(B1:B3, "ready")', 1],
  ['=SUMIF(A1:A3, ">1", A1:A3)', 5], ['=IF(A1>5, "big", "small")', 'small'], ['=IFERROR(1/0, "none")', 'none'],
  ['=ROUND(1.005, 2)', 1.01], ['=ROUND(-2.5)', -3], ['=MOD(-3, 5)', 2], ['=LEFT("alpha", 2)', 'al'], ['=RIGHT("alpha", 2)', 'ha'],
  ['=FIND_VALUE("hold", B1:B3, A1:A3)', 2], ['=FIND_VALUE("x", B1:B3, A1:A3, "?")', '?'],
  ['=HOURS_BETWEEN("2027-03-12T02:00Z", "2027-03-12T05:30Z")', 3.5], ['=ADD_HOURS("2027-03-12T22:00Z", 4)', '2027-03-13T02:00Z'],
  ['=C1+1', 1], ['=1/0', '#DIV/0!'], ['="a"+1', '#VALUE!'], ['=NOPE(1)', '#NAME?'], ['=constructor(1)', '#NAME?'],
  ['=Z99', '#REF!'], ['=1+', '#ERROR!'], ['=(1', '#ERROR!'], ['=SQRT(-1)', '#VALUE!'], ['=FIND_VALUE("x", B1:B3, A1:A3)', '#N/A'],
])('%s', (formula, expected) => {
  expect(calc(formula, { A1: '1', A2: '2', A3: '3', B1: 'Ready', B2: 'Hold' })).toBe(expected);
});

const opening = (key: string) => MILITARY_TEMPLATES.find((t) => t.key === key)!.outline;
const loaded = (update: Uint8Array) => {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, update);
  return doc;
};

test('cycles are reported instead of looping', () => {
  const s = sheet({ A1: '=B1', B1: '=C1+1', C1: '=A1', D1: '=A1', E1: '=E1' });
  for (const ref of ['A1', 'B1', 'C1', 'D1', 'E1']) expect(s.get(ref)).toBe('#CYCLE!');
});

test('a very long chain of formulas does not overflow the stack', () => {
  const rows = Array.from({ length: 10_000 }, (_, i) => `r${i}`);
  const cells = new Map(rows.map((r, i) => [`a:${r}`, i === 9999 ? '1' : `=#[a:r${i + 1}]+1`]));
  expect(evaluateSheet({ columns: ['a'], rows, cells }).get('a:r0')).toBe(10_000);
});

test('oversized work ends with an error', () => {
  const rows = Array.from({ length: 10_000 }, (_, i) => `r${i}`);
  const cells = new Map(rows.map((r) => [`b:${r}`, '=SUM(#[a:r0]:#[a:r9999])']));
  const started = Date.now();
  const last = evaluateSheet({ columns: ['a', 'b'], rows, cells }).get('b:r9999');
  expect((last as FormulaError).code).toBe('#LIMIT!');
  expect(Date.now() - started).toBeLessThan(5000);
  expect(calc(`=${'('.repeat(5000)}1${')'.repeat(5000)}`)).toBe('#LIMIT!');
  expect(calc(`=${'('.repeat(500)}1${')'.repeat(500)}`)).toBe('#ERROR!');
});

test('formulas follow their cells when rows and columns move', () => {
  const s = sheet({ A1: '10', A2: '20', A3: '=SUM(A1:A2)', B3: '=$A$2' });
  insertLines(s.doc, 'rows', 1, 1);
  insertLines(s.doc, 'columns', 0, 1);
  expect(s.shown('B4')).toBe('=SUM(B1:B3)');
  expect(s.shown('C4')).toBe('=$B$3');
  s.set('B2', '5');
  expect(s.get('B4')).toBe(35);
  deleteLines(s.doc, 'rows', 2, 1);
  expect(s.get('C3')).toBe('#REF!');
});

test('people inserting rows at the same time keep correct formulas', () => {
  const s = sheet({ A1: '1', A2: '2', A3: '=A1+A2' });
  const other = new Y.Doc();
  Y.applyUpdate(other, Y.encodeStateAsUpdate(s.doc));
  insertLines(s.doc, 'rows', 0, 1);
  insertLines(other, 'rows', 1, 1);
  Y.applyUpdate(s.doc, Y.encodeStateAsUpdate(other));
  Y.applyUpdate(other, Y.encodeStateAsUpdate(s.doc));
  expect(s.shown('A5')).toBe('=A2+A4');
  expect(s.get('A5')).toBe(3);
  expect(readSheet(other)).toEqual(readSheet(s.doc));
});

test('filling moves relative references only', () => {
  const s = sheet({ B1: '=A1*$A$1&"A1"' });
  const grid = readSheet(s.doc);
  expect(toDisplayer(grid)(shiftFormula(grid.cells.get(s.at('B1'))!, grid, 0, 1))).toBe('=A2*$A$1&"A1"');
  expect(toDisplayer(grid)(shiftFormula(grid.cells.get(s.at('B1'))!, grid, -1, 0))).toBe('=#REF!*$A$1&"A1"');
});

test('PLAN reads plan values and reports items the reader cannot see', () => {
  const id = '11111111-1111-4111-8111-111111111111';
  const s = sheet({ A1: `=PLAN("${id}", "quantity")*2` });
  expect(s.get('A1', (i, f) => (i === id && f === 'quantity' ? 21 : undefined))).toBe(42);
  expect(s.get('A1')).toBe('#N/A');
  expect(referencedIds('spreadsheet', s.doc)).toEqual([id]);
  expect(isPortable('=SUM(1,2)')).toBe(true);
  expect(isPortable(`=PLAN("${id}","quantity")`)).toBe(false);
});

test('number display', () => {
  expect(formatResult(0.1 + 0.2)).toBe('0.3');
  expect(formatResult(1234.5, { number: 'decimal' })).toBe('1,234.50');
  expect(formatResult(0.125, { number: 'percent' })).toBe('12.5%');
  expect([0, 25, 26, 701, 702].map(columnName)).toEqual(['A', 'Z', 'AA', 'ZZ', 'AAA']);
});

test('templates build, and restoring makes content match', () => {
  for (const t of MILITARY_TEMPLATES) expect(loaded(initialContent('document', t.outline)).getXmlFragment(BODY).length).toBe(t.outline.length);
  const load = (template: string) => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, initialContent('document', opening(template)));
    return doc;
  };
  const [target, source] = [load('warno'), load('opord')];
  replaceContent('document', target, source);
  expect(plainText('document', target)).toBe(plainText('document', source));

  const a = sheet({ A1: '1', B2: 'gone' }).doc;
  const b = sheet({ A1: '=1+1' }).doc;
  replaceContent('spreadsheet', a, b);
  expect(readSheet(a)).toEqual(readSheet(b));
});

test('maps drop invalid shared data, and layers take their shapes with them', () => {
  const doc = new Y.Doc();
  const layer = addLayer(doc, 'Routes');
  const point = { type: 'Point' as const, coordinates: [1, 2] as [number, number] };
  const { features } = mapParts(doc);
  features.set('good', { layer, geometry: point, label: 'Bridge', color: 'url(evil)' });
  features.set('lost', { layer: 'nope', geometry: point, label: '', color: '#000000' });
  features.set('bad', { layer, geometry: { type: 'Point', coordinates: [999, 0] }, label: '', color: '#000000' });
  const map = readMap(doc);
  expect([...map.features.keys()]).toEqual(['good']);
  expect(map.features.get('good')!.color).toBe('#1f6feb');
  expect(plainText('map', doc)).toBe('Routes\n  Bridge');

  const copy = new Y.Doc();
  replaceContent('map', copy, doc);
  expect(readMap(copy)).toEqual(map);
  deleteLayer(doc, layer);
  expect(readMap(doc)).toMatchObject({ layers: [], features: new Map() });
});

test('GeoJSON import splits collections, drops elevation and reports problems', () => {
  const r = importGeoJson({
    type: 'FeatureCollection',
    features: [
      { type: 'Feature', properties: { name: 'Two points' }, geometry: { type: 'MultiPoint', coordinates: [[1, 2, 30], [3, 4]] } },
      { type: 'Feature', properties: null, geometry: { type: 'LineString', coordinates: [[1, 2], [500000, 4000000]] } },
      { type: 'Feature', properties: { name: 'Empty' }, geometry: null },
    ],
  });
  expect(r.shapes).toEqual([
    { label: 'Two points', geometry: { type: 'Point', coordinates: [1, 2] } },
    { label: 'Two points', geometry: { type: 'Point', coordinates: [3, 4] } },
  ]);
  expect(r.problems).toEqual(['Item 2 has a position outside the world', 'Item 3 (Empty) has no shape']);
  const projected = importGeoJson({ type: 'FeatureCollection', crs: { properties: { name: 'urn:ogc:def:crs:EPSG::3857' } }, features: [] });
  expect(projected.problems[0]).toContain('WGS 84');
  expect(importGeoJson(null).problems).toEqual(['The file has no shapes']);
  const many = importGeoJson({ type: 'FeatureCollection', features: Array.from({ length: 5200 }, () => ({ type: 'Point', coordinates: [1, 1] })) });
  expect(many.shapes).toHaveLength(5000);
  expect(many.problems).toEqual(['200 shapes did not fit; a map can hold 5000']);
});

describe('course of action timelines', () => {
  const unit = 'unit-1';
  function timeline() {
    const doc = new Y.Doc();
    const { steps, branches, settings } = coaParts(doc);
    settings.set('hHour', '2027-03-12T02:00:00Z');
    steps.set('m1', { line: BASE, object: unit, kind: 'move', start: 0, end: 120, route: [[0, 0.02]] });
    steps.set('m2', { line: BASE, object: unit, kind: 'move', start: 180, end: 240, route: [[0.02, 0.02]] });
    steps.set('show', { line: BASE, object: 'pl', kind: 'show', start: 60, end: 300 });
    branches.set('a', { name: 'Branch A', parent: BASE, at: 60, decision: 'dp', trigger: 'Bridge is down' });
    branches.set('b', { name: 'Branch B', parent: BASE, at: 60, decision: 'dp' });
    steps.set('a1', { line: 'a', object: unit, kind: 'move', start: 60, end: 120, route: [[-0.01, 0.01]] });
    return doc;
  }

  test('times read and write relative to H-hour', () => {
    expect([formatHour(150), formatHour(-15), formatHour(0)]).toEqual(['H+2:30', 'H-0:15', 'H+0:00']);
    expect([parseHour('H+2:30'), parseHour('-0:15'), parseHour('3'), parseHour('H+90m'), parseHour('soon')]).toEqual([150, -15, 180, 90, undefined]);
    expect(dtgAt(readCoa(timeline()), 90)).toBe('120330ZMAR27');
  });

  test('moves start from where the item is and follow the route by distance', () => {
    const coa = readCoa(timeline());
    const steps = effectiveSteps(coa, {});
    const legs = legsOf(steps, () => [0, 0]);
    expect(stateAt(steps, legs, unit, [0, 0], -10).position).toEqual([0, 0]);
    expect(stateAt(steps, legs, unit, [0, 0], 60).position![1]).toBeCloseTo(0.01, 6);
    expect(stateAt(steps, legs, unit, [0, 0], 150)).toEqual({ position: [0, 0.02], visible: true });
    expect(stateAt(steps, legs, unit, [0, 0], 210).position![0]).toBeCloseTo(0.01, 6);
    expect(stateAt(steps, legs, 'pl', undefined, 30).visible).toBe(false);
    expect(stateAt(steps, legs, 'pl', undefined, 60).visible).toBe(true);
  });

  test('a branch replaces its parent from the moment it begins, only for the items it moves', () => {
    const coa = readCoa(timeline());
    const [group] = decisionGroups(coa);
    expect(group).toMatchObject({ key: '|dp', at: 60, options: ['a', 'b'] });
    const steps = effectiveSteps(coa, { [group!.key]: 'a' });
    expect(steps.map((s) => [s.id, s.until])).toEqual([['m1', 60], ['a1', undefined], ['show', undefined]]);
    const legs = legsOf(steps, () => [0, 0]);
    // Halfway along the first move, then on to the branch's waypoint.
    expect(legs.get(unit)![1]!.path[0]![1]).toBeCloseTo(0.01, 6);
    expect(stateAt(steps, legs, unit, [0, 0], 200).position).toEqual([-0.01, 0.01]);
    // Branch B has no steps, so the base plan carries on.
    expect(effectiveSteps(coa, { [group!.key]: 'b' }).map((s) => s.id)).toEqual(['m1', 'show', 'm2']);
  });

  test('bad content is dropped, and deleting a branch removes what is under it', () => {
    const doc = timeline();
    const { steps, branches } = coaParts(doc);
    branches.set('loop1', { name: 'x', parent: 'loop2', at: 0 });
    branches.set('loop2', { name: 'y', parent: 'loop1', at: 0 });
    branches.set('c', { name: 'Sequel', parent: 'a', at: 120 });
    steps.set('bad1', { line: BASE, object: unit, kind: 'move', start: 10, end: 5, route: [[0, 0]] });
    steps.set('bad2', { line: 'nowhere', object: unit, kind: 'show', start: 0, end: 5 });
    steps.set('bad3', { line: BASE, object: unit, kind: 'move', start: 0, end: 5, route: [[999, 0]] });
    steps.set('c1', { line: 'c', object: unit, kind: 'show', start: 100, end: 130 });
    const coa = readCoa(doc);
    expect([...coa.branches.keys()].sort()).toEqual(['a', 'b', 'c']);
    expect(coa.steps.has('bad1') || coa.steps.has('bad2') || coa.steps.has('bad3')).toBe(false);
    expect(coaProblems(coa).get('c1')).toBe('Starts before its branch can begin at H+2:00');
    deleteBranch(doc, 'a');
    expect([...readCoa(doc).branches.keys()]).toEqual(['b']);
    expect(readCoa(doc).steps.has('c1')).toBe(false);
  });

  test('timelines point to plan items, copy whole, and keep titles out of their text', () => {
    const doc = timeline();
    expect(referencedIds('course_of_action', doc)).toEqual([]);
    const id = '7d2f5f7e-5b0e-4c3a-9a51-0b8e3f1e8a10';
    coaParts(doc).steps.set('x', { line: BASE, object: id, kind: 'show', start: 0, end: 1, note: 'Cross LD' });
    expect(referencedIds('course_of_action', doc)).toEqual([id]);
    expect(plainText('course_of_action', doc)).toBe('Base plan\n  H+0:00 Cross LD\nBranch A (H+1:00): Bridge is down\nBranch B (H+1:00)');
    const copy = new Y.Doc();
    Y.applyUpdate(copy, initialContent('course_of_action')!);
    replaceContent('course_of_action', copy, doc);
    expect(readCoa(copy)).toEqual(readCoa(doc));
  });
});

describe('decision matrices', () => {
  function matrix() {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, initialContent('decision_matrix')!);
    addOption(doc, 'o1', 'coa-1');
    addOption(doc, 'o2', 'coa-2');
    const set = (c: string, o: string, score: number, low?: number, high?: number) =>
      matrixParts(doc).scores.set(scoreKey(c, o), { score, ...(low !== undefined && { low }), ...(high !== undefined && { high }) });
    // Weights from the starting criteria: 3, 2, 1, 2.
    set('c1', 'o1', 3); set('c2', 'o1', 4, 3); set('c3', 'o1', 4); set('c4', 'o1', 4);
    set('c1', 'o2', 4, 2); set('c2', 'o2', 3); set('c3', 'o2', 3); set('c4', 'o2', 2);
    return doc;
  }
  const name = (o: string) => (o === 'o1' ? 'COA 1' : 'COA 2');

  test('weighted totals carry the range of each score', () => {
    const m = readMatrix(matrix());
    const r = evaluate(m);
    expect(r.totals.map((t) => [t.total, t.low, t.high, t.rank])).toEqual([[29, 27, 29, 1], [25, 19, 25, 2]]);
    expect(r).toMatchObject({ leader: 'o1', clear: true, missing: 0 });
    expect(resultSummary(m, r, name)).toBe('COA 1 has the highest weighted total, 29 of a possible 40. It stays ahead even if every score is at the edge of its range.');
  });

  test('a lead within the uncertainty is not presented as clear', () => {
    const doc = matrix();
    matrixParts(doc).scores.set(scoreKey('c1', 'o2'), { score: 4, low: 2, high: 5 });
    matrixParts(doc).scores.set(scoreKey('c4', 'o2'), { score: 2, high: 4 });
    const r = evaluate(readMatrix(doc));
    expect([r.leader, r.clear, r.totals[1]!.high]).toEqual(['o1', false, 32]);
  });

  test('sensitivity finds the weight at which the leader changes', () => {
    const m = readMatrix(matrix());
    const s = sensitivity(m);
    expect(s.map((x) => [x.criterion, x.weight, x.direction])).toEqual([['c1', 7, 'above'], ['c2', undefined, undefined], ['c3', undefined, undefined], ['c4', undefined, undefined]]);
    expect(sensitivityText(m, s[0]!, name)).toBe('Risk to the force: COA 2 would lead if this weight went above 7 (it is 3).');
    expect(sensitivityText(m, s[1]!, name)).toBe('Speed: changing this weight alone does not change which course of action leads.');
  });

  test('missing scores and ties give no leader', () => {
    const doc = matrix();
    matrixParts(doc).scores.delete(scoreKey('c1', 'o1'));
    const m = readMatrix(doc);
    expect(resultSummary(m, evaluate(m), name)).toBe('1 score is missing, so there is no result yet.');
    expect(sensitivity(m)).toEqual([]);
    matrixParts(doc).scores.set(scoreKey('c1', 'o1'), { score: 3 });
    matrixParts(doc).scores.set(scoreKey('c4', 'o2'), { score: 4 });
    expect(evaluate(readMatrix(doc)).leader).toBeUndefined();
  });

  test('bad content is cleaned up, and removing a course of action removes its scores', () => {
    const doc = matrix();
    const { criteria, options, scores, settings } = matrixParts(doc);
    criteria.set('c1', { name: 'Risk', weight: 1e9, order: 0 });
    options.set('dup', { object: 'coa-1', order: 9 });
    scores.set(scoreKey('c2', 'o1'), { score: 99, low: -4, evidence: [{ object: 'r1', at: 90.4 }, { bad: 1 } as never] });
    settings.set('recommendation', 'o2');
    settings.set('rationale', 'Keeps the bridge site safe');
    let m = readMatrix(doc);
    expect([m.criteria[0]!.weight, m.options.length, m.scores.get(scoreKey('c2', 'o1'))]).toEqual([100, 2, { score: 5, low: 1, high: 5, evidence: [{ object: 'r1', at: 90 }] }]);
    expect(matrixReferences(doc).sort()).toEqual(['coa-1', 'coa-2', 'r1']);
    expect(plainText('decision_matrix', doc)).toContain('Keeps the bridge site safe');
    removeLine(doc, 'option', 'o2');
    m = readMatrix(doc);
    expect([m.options.length, m.recommendation, [...m.scores.keys()].some((k) => k.endsWith(':o2'))]).toEqual([1, undefined, false]);
    const copy = new Y.Doc();
    replaceContent('decision_matrix', copy, doc);
    expect(readMatrix(copy)).toEqual(m);
  });
});

describe('documents in a plan', () => {
  const order = () => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, initialContent('document', opening('opord')));
    return doc;
  };
  const nodes = (doc: Y.Doc, name: string) => [...walk(doc.getXmlFragment(BODY))].filter((n) => n.nodeName === name);

  test('tables and slot values point at the plan', () => {
    const doc = order();
    scopeDocument(doc, 'plan-1');
    expect(nodes(doc, 'planTable').every((n) => n.getAttribute('planId') === 'plan-1')).toBe(true);
    expect(nodes(doc, 'planSlotValue').map((n) => [n.getAttribute('slot'), n.getAttribute('field'), n.getAttribute('planId')])).toEqual([
      ['selected_coa', 'concept', 'plan-1'],
    ]);
    expect(documentText(doc)).toContain('[plan value]');
  });

  test('outside a plan, slot values are removed and tables list the workspace', () => {
    const doc = order();
    scopeDocument(doc, undefined);
    expect(nodes(doc, 'planSlotValue')).toEqual([]);
    expect(nodes(doc, 'planTable').some((n) => n.getAttribute('planId'))).toBe(false);
    expect(documentText(doc)).toContain('Concept of operations');
  });

  test('a matrix gains each course of action once, up to its limit', () => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, initialContent('decision_matrix')!);
    expect(addOptions(doc, ['a', 'b', 'a'])).toBe(2);
    expect(addOptions(doc, ['b', 'c'])).toBe(1);
    expect(missingOptions(doc, ['a', 'd'])).toEqual(['d']);
    expect(readMatrix(doc).options.map((o) => o.object)).toEqual(['a', 'b', 'c']);
    expect(addOptions(doc, Array.from({ length: 20 }, (_, i) => `x${i}`))).toBe(MAX_OPTIONS - 3);
  });
});
