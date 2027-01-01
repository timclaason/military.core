/**
 * Builds the library packages into dist/ for publishing, in dependency order, so each compiles against the
 * published output of the ones before it. The workspace itself runs from source and needs no build.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, globSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
export const PACKAGES = ['domain', 'content', 'api', 'client', 'core', 'fastify', 'react'];
/** Files tsc does not emit but the packages load at run time. */
const ASSETS = ['**/*.css', '**/*.sql'];
const tsc = join(root, 'node_modules/.bin/tsc');

for (const name of PACKAGES) {
  const dir = join(root, 'packages', name);
  rmSync(join(dir, 'dist'), { recursive: true, force: true });
  execFileSync(tsc, ['-p', join(dir, 'tsconfig.build.json')], { stdio: 'inherit' });
  for (const file of ASSETS.flatMap((pattern) => globSync(pattern, { cwd: join(dir, 'src') }))) {
    mkdirSync(dirname(join(dir, 'dist', file)), { recursive: true });
    cpSync(join(dir, 'src', file), join(dir, 'dist', file));
  }
  // Stylesheet imports matter to bundlers, not to types, and would fail type-checking where CSS has no declarations.
  for (const file of globSync('**/*.d.ts', { cwd: join(dir, 'dist') })) {
    const path = join(dir, 'dist', file);
    const text = readFileSync(path, 'utf8');
    const stripped = text.replace(/^import '[^']+\.css';\n/gm, '');
    if (stripped !== text) writeFileSync(path, stripped);
  }
  // The Apache License asks that the license and notice travel with every copy.
  for (const file of ['LICENSE', 'NOTICE']) cpSync(join(root, file), join(dir, file));
  console.log(`built @military/${name}`);
}
