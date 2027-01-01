/**
 * Keeps the layers usable on their own. Each package may import only what its package.json declares (so it
 * installs and runs without the rest of the repo), and a workspace package may depend only on the layers above it.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/** Top to bottom. A package may use those listed before it. */
const LAYERS = [
  '@military/domain', '@military/content', '@military/api', '@military/client', '@military/core', '@military/fastify',
  '@military/react', '@military/server', '@military/web',
];
/** Packages that must not reach for a framework or driver, so they stay usable in any host. */
const FORBIDDEN: Record<string, string[]> = {
  '@military/domain': ['yjs', 'zod', 'react'],
  '@military/api': ['yjs', 'react', 'fastify', 'pg'],
  '@military/core': ['fastify', 'ws', 'react', 'jose', 'openid-client'],
  '@military/fastify': ['react'],
  '@military/client': ['react', 'fastify', 'pg', 'zod'],
};

const root = new URL('..', import.meta.url).pathname;
const packages = ['packages', 'apps'].flatMap((group) =>
  readdirSync(join(root, group)).map((name) => {
    const dir = join(root, group, name);
    const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    return {
      dir,
      name: manifest.name as string,
      // Peers, such as yjs and react, are installed once by the app so every package shares the same copy.
      deps: [...Object.keys(manifest.dependencies ?? {}), ...Object.keys(manifest.peerDependencies ?? {})],
      dev: Object.keys(manifest.devDependencies ?? {}),
    };
  }),
);
const rootDev = Object.keys(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).devDependencies ?? {});

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return e.name === 'node_modules' || e.name === 'dist' ? [] : sources(path);
    return /\.(ts|tsx)$/.test(e.name) && !e.name.endsWith('.d.ts') ? [path] : [];
  });
}
const packageOf = (specifier: string) =>
  specifier.startsWith('@') ? specifier.split('/').slice(0, 2).join('/') : specifier.split('/')[0]!;
function imports(file: string): string[] {
  const text = readFileSync(file, 'utf8');
  return [...text.matchAll(/(?:^|\n)\s*(?:import|export)\s[^;]*?from\s+'([^']+)'|import\(\s*'([^']+)'\s*\)/g)]
    .map((m) => (m[1] ?? m[2])!)
    .filter((s) => !s.startsWith('.') && !s.startsWith('node:') && !builtinModules.includes(s) && !s.startsWith('virtual:'));
}

describe.each(packages)('$name', ({ dir, name, deps, dev }) => {
  it('imports only what it declares', () => {
    const undeclared = sources(dir).flatMap((file) => {
      const isTest = file.includes('/test/') || file.includes('/e2e/') || /(vite|playwright)\.config\.ts$/.test(file);
      const allowed = new Set([name, ...deps, ...(isTest ? [...dev, ...rootDev] : []), ...(isTest || name === '@military/web' ? ['vitest', 'vite', '@vitejs/plugin-react'] : [])]);
      // Type-only packages such as @types/geojson are named by their module.
      for (const d of [...deps, ...dev]) if (d.startsWith('@types/')) allowed.add(d.slice('@types/'.length));
      return imports(file)
        .map(packageOf)
        .filter((p) => !allowed.has(p))
        .map((p) => `${file.slice(root.length)} imports ${p}`);
    });
    expect(undeclared).toEqual([]);
  });

  it('depends only on the layers above it', () => {
    const rank = LAYERS.indexOf(name);
    const below = deps.filter((d) => d.startsWith('@military/') && LAYERS.indexOf(d) >= rank);
    expect(below).toEqual([]);
    expect(deps.filter((d) => FORBIDDEN[name]?.includes(d))).toEqual([]);
  });
});
