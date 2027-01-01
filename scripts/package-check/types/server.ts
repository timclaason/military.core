import type { Body, PlanObject, Review } from '@military/api';
import { bodies } from '@military/api/schemas';
import { type ApiClient, LiveClient, createClient, routes } from '@military/client';
import { type ArtifactKind, readCoa } from '@military/content';
import { type Actor, type Db, objects, reviews } from '@military/core';
import { type Marking, type VocabularyDef, MILITARY, defineVocabulary } from '@military/domain';
import { type MilitaryApiOptions, handle, militaryApi } from '@military/fastify';
import Fastify from 'fastify';
import * as Y from 'yjs';

// Request bodies are typed from the schemas; a wrong field is a compile error.
const create: Body<'createObject'> = { workspaceId: 'w', type: 'unit', title: 'A', marking: { level: 'SECRET', caveats: [] } };
// @ts-expect-error a title is text
const bad: Body<'createObject'> = { workspaceId: 'w', type: 'unit', title: 1, marking: { level: 'SECRET' } };
void bad;
void bodies.createObject.parse(create);

export async function host(db: Db, actor: Actor): Promise<PlanObject> {
  const app = Fastify();
  const options: MilitaryApiOptions = { db, auth: { mode: 'dev' }, rateLimit: false };
  await app.register(militaryApi, options);
  // A host can serve a route from the table with its own handler; the response type is checked.
  await app.register(async (api) => handle(api, routes.mapSettings, async () => ({ tiles: null })), { prefix: '/api/v2' });
  // @ts-expect-error the handler must return the route's response
  handle(app, routes.mapSettings, async () => ({ tile: null }));
  const review: Review[] = await reviews.listReviews(db, actor, undefined as never, 'plan').catch(() => []) as Review[];
  void review;
  const item = await objects.getObject(db, actor, 'id');
  const createdAt: Date = item.createdAt; // the service returns Dates; the wire type has strings
  void createdAt;
  return { ...item, createdAt: item.createdAt.toISOString(), updatedAt: item.updatedAt.toISOString() };
}

export async function script(client: ApiClient = createClient({ baseUrl: 'https://plans.example.org' })) {
  const items: PlanObject[] = await client.call(routes.objects, { query: { limit: 10 } });
  // @ts-expect-error the route needs its path parameter
  void client.call(routes.object);
  const live = new LiveClient({ client });
  const kind: ArtifactKind = 'course_of_action';
  const coa = readCoa(new Y.Doc());
  const open: Marking = { level: 'UNCLASSIFIED', caveats: [] };
  // A vocabulary of one's own, starting from the military one.
  const terms: VocabularyDef = { ...MILITARY.toJSON(), levels: [{ name: 'OPEN', background: '#fff', color: '#000' }] };
  const vocabulary = defineVocabulary(terms);
  return { items, live, kind, steps: coa.steps.size, types: MILITARY.types.length, ok: vocabulary.canAccess(open, open) };
}
