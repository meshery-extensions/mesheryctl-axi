import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mesheryctlExec, mesheryctlJson, setMesheryctlRunner } from '../src/mesheryctl.js';

// These tests spawn real paths through the default runner, so no runner override.
describe.skipIf(process.platform === 'win32')('MESHERYCTL_BIN that cannot be executed', () => {
  let dir: string;
  const originalBin = process.env['MESHERYCTL_BIN'];

  beforeEach(() => {
    setMesheryctlRunner(undefined);
    dir = mkdtempSync(join(tmpdir(), 'mesheryctl-axi-bin-'));
  });

  afterEach(() => {
    if (originalBin === undefined) delete process.env['MESHERYCTL_BIN'];
    else process.env['MESHERYCTL_BIN'] = originalBin;
    rmSync(dir, { recursive: true, force: true });
  });

  function nonExecutableFile(): string {
    const file = join(dir, 'mesheryctl');
    writeFileSync(file, '#!/bin/sh\necho should-not-run\n');
    chmodSync(file, 0o644);
    return file;
  }

  it.each([
    ['a file without the execute bit', () => nonExecutableFile()],
    ['a directory', () => dir],
  ])('reports MESHERYCTL_NOT_INSTALLED for %s', async (_label, target) => {
    const bin = target();
    process.env['MESHERYCTL_BIN'] = bin;

    for (const call of [() => mesheryctlJson(['version']), () => mesheryctlExec(['version'])]) {
      await expect(call()).rejects.toMatchObject({
        code: 'MESHERYCTL_NOT_INSTALLED',
        message: `MESHERYCTL_BIN is not an executable mesheryctl binary: ${bin}`,
      });
    }
  });

  it('still reports MESHERYCTL_NOT_INSTALLED for a path that does not exist', async () => {
    const bin = join(dir, 'missing-mesheryctl');
    process.env['MESHERYCTL_BIN'] = bin;
    await expect(mesheryctlJson(['version'])).rejects.toMatchObject({
      code: 'MESHERYCTL_NOT_INSTALLED',
    });
  });
});
