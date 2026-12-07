import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (file: string) => JSON.parse(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')) as Record<string, any>;

describe('package metadata', () => {
  it('is tree-shakeable and declares its Node floor', () => {
    const pkg = read('package.json');
    expect(pkg.sideEffects).toBe(false);
    expect(pkg.engines).toEqual({ node: '>=20' });
    expect(pkg.version).toBe('0.2.2');
  });

  it('exports every entry point with types', () => {
    const pkg = read('package.json');
    for (const entry of ['.', './react', './openfeature', './next', './testing']) {
      const name = entry === '.' ? 'index' : entry.slice(2);
      expect(pkg.exports[entry]).toEqual({ types: `./dist/${name}.d.ts`, default: `./dist/${name}.js` });
    }
  });

  it('does not emit source maps that point at unshipped sources', () => {
    const pkg = read('package.json');
    const build = read('tsconfig.build.json');
    const shipsSrc = (pkg.files as string[]).some((f) => f === 'src' || f.startsWith('src/'));
    if (!shipsSrc) {
      expect(build.compilerOptions.sourceMap).toBe(false);
      expect(build.compilerOptions.declarationMap).toBe(false);
    }
  });
});
