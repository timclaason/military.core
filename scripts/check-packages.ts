/**
 * Checks the library packages the way someone outside this repo would get them: builds and packs them, installs
 * the tarballs into a new project in a temporary folder, then runs a server and a script from them, type-checks
 * code that uses every package (with library checking on), and bundles the React editors with Vite.
 *
 * Run with `npm run check:packages`. Installing needs the npm registry, or its cache.
 */
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PACKAGES } from './build-packages.ts';

const root = new URL('..', import.meta.url).pathname;
const work = mkdtempSync(join(tmpdir(), 'military-packages-'));
const packs = join(work, 'packs');
const project = join(work, 'project');
const run = (command: string, args: string[], cwd: string) => execFileSync(command, args, { cwd, stdio: 'inherit' });
const version = (name: string) => JSON.parse(readFileSync(join(root, 'node_modules', name, 'package.json'), 'utf8')).version as string;

try {
  run('node', ['scripts/build-packages.ts'], root);
  mkdirSync(packs);
  cpSync(join(root, 'scripts/package-check'), project, { recursive: true });
  const tarballs = Object.fromEntries(
    PACKAGES.map((name) => {
      execFileSync('npm', ['pack', '--silent', '--pack-destination', packs], { cwd: join(root, 'packages', name) });
      return [`@military/${name}`, `file:${join(packs, `military-${name}-0.1.0.tgz`)}`];
    }),
  );
  // The same versions of the peers and tools as this repo, so a failure here is about the packages.
  const pinned = (names: string[]) => Object.fromEntries(names.map((n) => [n, version(n)]));
  writeFileSync(
    join(project, 'package.json'),
    JSON.stringify({
      name: 'package-check',
      private: true,
      type: 'module',
      dependencies: { ...tarballs, ...pinned(['fastify', 'yjs', 'react', 'react-dom', 'maplibre-gl']) },
      devDependencies: pinned(['typescript', '@types/node', '@types/react', '@types/react-dom', 'vite', '@vitejs/plugin-react']),
    }, null, 2),
  );
  run('npm', ['install', '--prefer-offline', '--no-audit', '--no-fund', '--loglevel=error'], project);

  console.log('\n# A server and a script, in Node');
  await new Promise<void>((resolve, reject) => {
    const child = spawn('node', ['run.mjs'], { cwd: project, stdio: 'inherit' });
    // Also fails if something keeps the process alive after everything is closed.
    const limit = setTimeout(() => {
      child.kill();
      reject(new Error('run.mjs did not exit within 60 seconds'));
    }, 60_000);
    child.on('exit', (code) => {
      clearTimeout(limit);
      if (code === 0) resolve();
      else reject(new Error(`run.mjs exited with ${code}`));
    });
  });

  console.log('\n# Types, with library checking on');
  run('npx', ['tsc', '-p', 'tsconfig.json'], project);
  run('npx', ['tsc', '-p', 'tsconfig.react.json'], project);

  console.log('\n# The React editors in a Vite build');
  run('npx', ['vite', 'build'], project);
  console.log('\nThe packages work when installed from their tarballs.');
} finally {
  rmSync(work, { recursive: true, force: true });
}
