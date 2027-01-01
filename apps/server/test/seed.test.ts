import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { MILITARY } from '@military/domain';
import { expect, test } from 'vitest';

/** Runs under plain Node, which resolves some packages differently from the test runner. */
test('the seed script loads the exercise once', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'military-seed-'));
  const { DATABASE_URL: _, ...env } = process.env;
  const seed = () =>
    promisify(execFile)(process.execPath, ['--conditions=@military/source', new URL('../src/seed.ts', import.meta.url).pathname], {
      env: { ...env, NODE_ENV: 'development', AUTH_MODE: 'dev', DATA_DIR: directory },
    });
  try {
    expect((await seed()).stdout).toContain('Loaded Exercise Granite Ford');
    expect((await seed()).stdout).toContain('nothing was changed');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('with another vocabulary, the seed makes only an administrator and a workspace', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'military-seed-'));
  const file = join(directory, 'vocabulary.json');
  await writeFile(file, JSON.stringify({ ...MILITARY.toJSON(), levels: [{ name: 'OPEN', background: '#fff', color: '#000' }], workspaceKinds: [{ key: 'agency', label: 'Agency' }] }));
  const { DATABASE_URL: _, ...env } = process.env;
  try {
    const { stdout } = await promisify(execFile)(process.execPath, ['--conditions=@military/source', new URL('../src/seed.ts', import.meta.url).pathname], {
      env: { ...env, NODE_ENV: 'development', AUTH_MODE: 'dev', DATA_DIR: join(directory, 'pg'), VOCABULARY_FILE: file },
    });
    expect(stdout).toContain('Sign in as admin');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
