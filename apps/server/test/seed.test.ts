import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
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
