// Runs a host server and a script using only the installed packages. See scripts/check-packages.ts.
import { bodies, FRAME } from '@military/api';
import { LiveClient, RequestError, collaborators, createClient, loadVocabulary, routes } from '@military/client';
import { ARTIFACT_KINDS } from '@military/content/kinds';
import { connect, migrate, findUser, undefinedTerms, workspaces } from '@military/core';
import { MILITARY, defineVocabulary, mgrsToPosition, positionToMgrs } from '@military/domain';
import { militaryApi } from '@military/fastify';
import Fastify from 'fastify';

const check = (ok, what) => { if (!ok) throw new Error(`FAILED: ${what}`); console.log(`ok - ${what}`); };

check(positionToMgrs(mgrsToPosition('33UXP0500444996')) === '33UXP0500444996', 'domain: MGRS round trip under Node');
check(bodies.createObject.safeParse({}).success === false && ARTIFACT_KINDS.includes('map'), 'api and content/kinds load');
check(FRAME.update === 1, 'api protocol constants');

const db = await connect({});                   // embedded Postgres, in memory
await migrate(db);                              // migrations ship in dist/
await db.query("insert into users (subject, display_name, level, caveats, is_system_admin) values ('ada', 'Ada', 'SECRET', '{}', true)");
const ada = await findUser(db, 'ada');
const ws = await workspaces.createWorkspace(db, ada, { name: 'Consumer', kind: 'exercise' });
check(ws.role === 'admin', 'core services work directly');
check((await undefinedTerms(db)).length === 0, 'the stored terms are all in the vocabulary');

const app = Fastify();
app.get('/mine', async () => 'host route');
await app.register(militaryApi, { db, auth: { mode: 'dev' } });
const baseUrl = await app.listen({ port: 0, host: '127.0.0.1' });

const client = createClient({ baseUrl, credentials: { kind: 'dev', user: () => 'ada' } });
check((await client.request('GET', '/me')).displayName === 'Ada', 'client talks to the plugin');
check((await fetch(`${baseUrl}/mine`).then((r) => r.text())) === 'host route', 'host routes still served');
check((await loadVocabulary(client)).defaultProcess === 'mdmp', 'the client loads the vocabulary');
check((await client.call(routes.members, { params: { id: ws.id } }))[0]?.subject === 'ada', 'the client calls routes from the table');
const refused = await client.request('POST', '/objects', {}).catch((e) => e);
check(refused instanceof RequestError && refused.issues.length > 0, 'refusals carry field problems');

const sheet = await client.request('POST', '/artifacts', { workspaceId: ws.id, type: 'spreadsheet', title: 'Loads', marking: { level: 'UNCLASSIFIED', caveats: [] } });
const [a, b] = [new LiveClient({ client }), new LiveClient({ client })];
a.start(); b.start();
const [left, right] = [a.open(sheet.id), b.open(sheet.id)];
const until = async (test, what) => { for (let i = 0; i < 100 && !test(); i += 1) await new Promise((r) => setTimeout(r, 50)); check(test(), what); };
await until(() => left.ready && left.canEdit && right.ready, 'live editing opens over the socket');
left.doc.getMap('cells').set('A1', 7);
await until(() => right.doc.getMap('cells').get('A1') === 7, 'an edit reaches the other client');
right.awareness.setLocalStateField('cell', 'A1');
await until(() => collaborators(left).some((c) => c.name === 'Ada' && c.cell === 'A1'), 'presence reaches the other client');
await until(() => !a.unsaved, 'the server stores the edit');
a.close(left); b.close(right);
a.stop(); b.stop();
await app.close();
await db.close();

const civil = defineVocabulary({ ...MILITARY.toJSON(), levels: [{ name: 'OFFICIAL', background: '#1d70b8', color: '#fff' }], workspaceKinds: [{ key: 'agency', label: 'Agency' }] });
const own = await connect({ vocabulary: civil });
await migrate(own);
await own.query("insert into users (subject, display_name, level, is_system_admin) values ('bo', 'Bo', 'OFFICIAL', true)");
const agency = await workspaces.createWorkspace(own, await findUser(own, 'bo'), { name: 'Agency', kind: 'agency' });
check(agency.kind === 'agency', 'core runs on a vocabulary of its own');
await own.close();
console.log('all runtime checks passed');
