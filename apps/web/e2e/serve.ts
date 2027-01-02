/**
 * Starts an API server for the browser tests, on a new embedded database loaded by the seed script.
 * `node --conditions=@military/source e2e/serve.ts <port> [civil]`: with `civil`, it uses a non-military vocabulary.
 */
import { spawnSync, spawn } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MILITARY, type VocabularyDef } from '@military/domain';

const [port = '3210', terms] = process.argv.slice(2);
const directory = join(tmpdir(), `military-e2e-${port}`);
rmSync(directory, { recursive: true, force: true });
mkdirSync(directory, { recursive: true });

const env: NodeJS.ProcessEnv = { ...process.env, AUTH_MODE: 'dev', DATA_DIR: join(directory, 'pg'), PORT: port, RATE_LIMIT_PER_MINUTE: '100000' };
delete env.DATABASE_URL;
if (terms === 'civil') {
  const civil: VocabularyDef = {
    ...MILITARY.toJSON(),
    levels: [
      { name: 'OFFICIAL', background: '#1d70b8', color: '#ffffff' },
      { name: 'OFFICIAL-SENSITIVE', background: '#d4351c', color: '#ffffff' },
    ],
    workspaceKinds: [{ key: 'agency', label: 'Agency' }, { key: 'incident', label: 'Incident' }],
    dateTime: 'iso',
  };
  env.VOCABULARY_FILE = join(directory, 'vocabulary.json');
  writeFileSync(env.VOCABULARY_FILE, JSON.stringify(civil));
}

const server = new URL('../../server/src/', import.meta.url).pathname;
const node = [process.execPath, '--conditions=@military/source'] as const;
const seeded = spawnSync(node[0], [node[1], join(server, 'seed.ts')], { env, stdio: 'inherit' });
if (seeded.status !== 0) process.exit(seeded.status ?? 1);
const main = spawn(node[0], [node[1], join(server, 'main.ts')], { env, stdio: 'inherit' });
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => main.kill(signal));
main.once('exit', (code) => {
  rmSync(directory, { recursive: true, force: true });
  process.exit(code ?? 0);
});
