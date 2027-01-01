import { expect, test } from 'vitest';
import { lineDiff } from '../src/diff.ts';

const show = (a: string, b: string) => lineDiff(a, b).map((l) => `${{ same: ' ', added: '+', removed: '-' }[l.op]}${l.text}`);

test('lines are matched, with additions and removals between them', () => {
  expect(show('a\nb\nc\nd', 'a\nc\nx\nd')).toEqual([' a', '-b', ' c', '+x', ' d']);
  expect(show('', 'one')).toEqual(['-', '+one']);
  expect(show('same', 'same')).toEqual([' same']);
});
