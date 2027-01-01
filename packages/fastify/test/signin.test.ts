import { expect, test } from 'vitest';
import { safeReturn } from '../src/signin.ts';

const PUBLIC = 'http://127.0.0.1:3999';

test('sign-in can only return to a page in the app', () => {
  expect(safeReturn('/#/a/plan/b', PUBLIC)).toBe('/#/a/plan/b');
  for (const bad of ['https://evil.example/', '//evil.example/', '/\\evil.example', 'javascript:alert(1)', '', undefined]) {
    expect(safeReturn(bad, PUBLIC)).toBe('/');
  }
});
