import { describe, expect, expectTypeOf, it } from 'vitest';
import { type PathParams, type ResponseOf, type RouteInput, bodies, params, pathOf, queries, returns, route, routes } from '../src/index.ts';
import type { PlanObject } from '../src/responses.ts';

describe('route table', () => {
  it('names every route by its key and gives each method and path once', () => {
    const seen = new Set<string>();
    for (const [key, r] of Object.entries(routes)) {
      expect(r.name).toBe(key);
      const where = `${r.method} ${r.path}`;
      expect(seen.has(where), where).toBe(false);
      seen.add(where);
    }
  });

  it('names only schemas that exist, and its path parameters match them', () => {
    for (const r of Object.values(routes)) {
      if (r.body) expect(bodies).toHaveProperty(r.body);
      if (r.query) expect(queries).toHaveProperty(r.query);
      const inPath = [...r.path.matchAll(/:([A-Za-z]+)/g)].map((m) => m[1]).sort();
      const schema = r.params ? Object.keys(params[r.params].shape).sort() : [];
      expect(inPath, r.name).toEqual(schema);
    }
  });

  it('fills in path parameters and the query string', () => {
    expect(pathOf(routes.runAction, { params: { id: 'p 1', step: 'coa', action: 'compare' } })).toBe('/plans/p%201/steps/coa/actions/compare');
    expect(pathOf(routes.objects, { query: { workspaceId: 'w', q: 'a&b', type: undefined } })).toBe('/objects?workspaceId=w&q=a%26b');
    expect(pathOf(routes.me)).toBe('/me');
    expect(() => pathOf(routes.object, { params: { id: '' } })).toThrow('object needs the path parameter id');
  });

  it('types what a client sends and gets', () => {
    expectTypeOf<PathParams<'/plans/:id/steps/:step'>>().toEqualTypeOf<'id' | 'step'>();
    expectTypeOf<ResponseOf<typeof routes.object>>().toEqualTypeOf<PlanObject>();
    expectTypeOf<RouteInput<typeof routes.object>>().toEqualTypeOf<{ params: { id: string } }>();
    // A body whose fields all have defaults may be left out; one with required fields may not.
    expectTypeOf<RouteInput<typeof routes.withdraw>>().toMatchTypeOf<{ params: { id: string }; body?: { reason?: string } }>();
    expectTypeOf<{ params: { id: string } }>().not.toMatchTypeOf<RouteInput<typeof routes.updateObject>>();
  });

  it('refuses at compile time a route whose path and params schema disagree', () => {
    // @ts-expect-error The path has :step but the schema has only id.
    route({ method: 'GET', path: '/plans/:id/steps/:step', params: 'id', returns: returns<PlanObject>() });
    // @ts-expect-error The path has a parameter and no schema is named.
    route({ method: 'GET', path: '/plans/:id', returns: returns<PlanObject>() });
    // @ts-expect-error The path has no parameters.
    route({ method: 'GET', path: '/plans', params: 'id', returns: returns<PlanObject>() });
    expect(route({ method: 'GET', path: '/plans/:id', params: 'id', returns: returns<PlanObject>() }).status).toBe(200);
  });
});
