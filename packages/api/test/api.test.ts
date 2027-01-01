import { describe, expect, it } from 'vitest';
import { type Body, FRAME, bodies, queries } from '../src/index.ts';

describe('request schemas', () => {
  it('fills defaults and normalizes caveats the way the server stores them', () => {
    const input: Body<'createObject'> = {
      workspaceId: '7d1f1c4e-6a52-4d4c-9d0e-3b8f1b7c2a10',
      type: 'unit',
      title: ' 1st Battalion ',
      marking: { level: 'CUI', caveats: ['noforn', 'FVEY', 'NOFORN'] },
    };
    expect(bodies.createObject.parse(input)).toEqual({
      workspaceId: input.workspaceId,
      type: 'unit',
      title: '1st Battalion',
      data: {},
      marking: { level: 'CUI', caveats: ['FVEY', 'NOFORN'] },
    });
  });

  it('reads query strings, which arrive as text', () => {
    expect(queries.objects.parse({ limit: '25' })).toEqual({ limit: 25, offset: 0 });
    expect(queries.objects.safeParse({ limit: '501' }).success).toBe(false);
  });

  it('refuses enum fields without options', () => {
    const type = { label: 'Site', expectedVersion: 0, fields: [{ key: 'kind', label: 'Kind', kind: 'enum' }] };
    expect(bodies.type.safeParse(type).success).toBe(false);
  });
});

describe('live protocol', () => {
  it('gives each frame type its own byte', () => {
    const codes = Object.values(FRAME);
    expect(new Set(codes).size).toBe(codes.length);
  });
});
