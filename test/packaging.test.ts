import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

interface PackageJson {
  bin?: Record<string, string>;
  files?: string[];
  scripts?: Record<string, string>;
}

const packageJson = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
) as PackageJson;

// npm always ships these, whatever `files` says.
const ALWAYS_INCLUDED = ['package.json', 'README.md', 'LICENSE'];

function isPackaged(path: string): boolean {
  const normalized = path.replace(/^\.\//, '');
  if (ALWAYS_INCLUDED.includes(normalized)) {
    return true;
  }
  return (packageJson.files ?? []).some((entry) => {
    const included = entry.replace(/^\.\//, '').replace(/\/$/, '');
    return normalized === included || normalized.startsWith(`${included}/`);
  });
}

describe('npm packaging', () => {
  // Regression test for #154: v0.4.0 ran `postinstall: node
  // ./scripts/link-tsc.cjs` while `files` left `scripts/` out of the
  // tarball, so every consumer install failed with MODULE_NOT_FOUND.
  // Lifecycle scripts that run for consumers must only reference files
  // that actually ship; dev-only scripts belong in `prepare`, which npm
  // does not run for registry/tarball installs.
  it('consumer lifecycle scripts only reference packaged files', () => {
    for (const name of ['preinstall', 'install', 'postinstall']) {
      const script = packageJson.scripts?.[name];
      if (!script) {
        continue;
      }
      // Relative paths with or without a leading `./`, e.g.
      // `node ./scripts/x.cjs` and `node scripts/x.cjs`.
      const referenced = script.match(/(?:\.\/)?[\w.-]+(?:\/[\w.-]+)+/g) ?? [];
      for (const path of referenced) {
        expect(isPackaged(path), `${name} references unpackaged ${path}`).toBe(true);
      }
    }
  });

  it('ships the bin entry point', () => {
    for (const target of Object.values(packageJson.bin ?? {})) {
      expect(isPackaged(target), `bin target ${target} is not packaged`).toBe(true);
      // The allowlist alone would accept a typo under `dist/`; the target
      // must exist, either built or as the TypeScript source it builds
      // from (so the suite also passes before `npm run build`).
      const built = existsSync(new URL(`../${target}`, import.meta.url));
      const source = target.replace(/^dist\//, '').replace(/\.js$/, '.ts');
      const hasSource = existsSync(new URL(`../${source}`, import.meta.url));
      expect(built || hasSource, `bin target ${target} does not exist`).toBe(true);
    }
  });
});
