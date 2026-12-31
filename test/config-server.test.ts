import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { systemCommand } from '../src/commands/system.js';
import { loadMesheryAuth } from '../src/config.js';
import { setMesheryctlRunner } from '../src/mesheryctl.js';
import { setServerAuth, setServerFetcher } from '../src/server.js';

const originalHome = process.env['HOME'];
const originalUserProfile = process.env['USERPROFILE'];

/** Point homedir() at a temp dir (HOME on POSIX, USERPROFILE on Windows). */
function setHome(dir: string): void {
  process.env['HOME'] = dir;
  process.env['USERPROFILE'] = dir;
}

function restoreEnv(name: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[name];
  } else {
    process.env[name] = value;
  }
}

afterEach(() => {
  setServerAuth(undefined);
  setServerFetcher(undefined);
  setMesheryctlRunner(undefined);
  delete process.env['MESHERY_CONFIG'];
  restoreEnv('HOME', originalHome);
  restoreEnv('USERPROFILE', originalUserProfile);
});

describe('config + system context', () => {
  it('loadMesheryAuth reads endpoint and token cookies source', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mesheryctl-axi-'));
    const tokenPath = join(dir, 'auth.json');
    const configPath = join(dir, 'config.yaml');
    await writeFile(tokenPath, JSON.stringify({ token: 'abc', 'meshery-provider': 'Meshery' }));
    await writeFile(
      configPath,
      [
        'current-context: local',
        'contexts:',
        '  local:',
        '    endpoint: http://127.0.0.1:9081',
        '    token: default',
        '    platform: kubernetes',
        '    channel: stable',
        'tokens:',
        '  - name: default',
        `    location: ${tokenPath}`,
        '',
      ].join('\n'),
    );

    const auth = await loadMesheryAuth(configPath);
    expect(auth.context.endpoint).toBe('http://127.0.0.1:9081');
    expect(auth.tokenValue).toBe('abc');
    expect(auth.context.platform).toBe('kubernetes');
  });

  it('system context renders TOON from config file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mesheryctl-axi-'));
    const tokenPath = join(dir, 'auth.json');
    const configPath = join(dir, 'config.yaml');
    await writeFile(tokenPath, JSON.stringify({ token: 'abc', 'meshery-provider': 'Meshery' }));
    await writeFile(
      configPath,
      [
        'current-context: local',
        'contexts:',
        '  local:',
        '    endpoint: http://127.0.0.1:9081',
        '    token: default',
        '    platform: docker',
        '    channel: stable',
        'tokens:',
        '  - name: default',
        `    location: ${tokenPath}`,
        '',
      ].join('\n'),
    );
    process.env['MESHERY_CONFIG'] = configPath;
    setMesheryctlRunner(async () => {
      throw new Error('context must not spawn mesheryctl');
    });

    const out = await systemCommand(['context']);
    expect(out).toContain('system_context');
    expect(out).toContain('http://127.0.0.1:9081');
    expect(out).toContain('docker');
    expect(out).toMatch(/help\[\d+\]:/);
  });
});

/** Writes a config.yaml pointing at an auth.json with the given contents. */
async function writeConfigWithToken(tokenFile: object): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'mesheryctl-axi-'));
  const tokenPath = join(dir, 'auth.json');
  const configPath = join(dir, 'config.yaml');
  await writeFile(tokenPath, JSON.stringify(tokenFile));
  await writeFile(
    configPath,
    [
      'current-context: local',
      'contexts:',
      '  local:',
      '    endpoint: http://127.0.0.1:9081',
      '    token: default',
      'tokens:',
      '  - name: default',
      `    location: ${tokenPath}`,
      '',
    ].join('\n'),
  );
  return configPath;
}

describe('loadMesheryAuth token requirements', () => {
  // mesheryctl writes an empty token for the Local provider; "None" is the
  // legacy name Meshery Server still accepts, matched case-insensitively.
  it.each(['Local', 'None', 'local', 'NONE'])(
    'accepts an empty token for the %s provider',
    async (provider) => {
      const configPath = await writeConfigWithToken({
        token: '',
        'meshery-provider': provider,
      });

      const auth = await loadMesheryAuth(configPath);
      expect(auth.tokenValue).toBe('');
      expect(auth.providerValue).toBe(provider);
    },
  );

  it.each([
    ['an empty token', { token: '', 'meshery-provider': 'Meshery' }],
    ['no token field', { 'meshery-provider': 'Meshery' }],
    ['no provider and an empty token', { token: '' }],
  ])('rejects a remote provider with %s', async (_label, tokenFile) => {
    const configPath = await writeConfigWithToken(tokenFile);

    await expect(loadMesheryAuth(configPath)).rejects.toMatchObject({
      code: 'AUTH_REQUIRED',
    });
  });

  it('keeps a non-empty token for the Local provider', async () => {
    const configPath = await writeConfigWithToken({
      token: 'abc',
      'meshery-provider': 'Local',
    });

    const auth = await loadMesheryAuth(configPath);
    expect(auth.tokenValue).toBe('abc');
    expect(auth.providerValue).toBe('Local');
  });

  it.each([
    ['empty config.yaml', ''],
    ['comments-only config.yaml', '# just a comment\n'],
    ['YAML null', 'null\n'],
    ['non-object YAML scalar', '"just a string"\n'],
    ['non-object YAML array', '- item1\n- item2\n'],
  ])('rejects %s with AUTH_REQUIRED', async (_label, content) => {
    const dir = await mkdtemp(join(tmpdir(), 'mesheryctl-axi-'));
    const configPath = join(dir, 'config.yaml');
    await writeFile(configPath, content);

    await expect(loadMesheryAuth(configPath)).rejects.toMatchObject({
      code: 'AUTH_REQUIRED',
    });
  });

  it.each([
    ['JSON null', 'null'],
    ['non-object JSON array', '[]'],
    ['non-object JSON string', '"token"'],
  ])('rejects auth.json containing %s with AUTH_REQUIRED', async (_label, rawTokenJson) => {
    const dir = await mkdtemp(join(tmpdir(), 'mesheryctl-axi-'));
    const tokenPath = join(dir, 'auth.json');
    const configPath = join(dir, 'config.yaml');
    await writeFile(tokenPath, rawTokenJson);
    await writeFile(
      configPath,
      [
        'current-context: local',
        'contexts:',
        '  local:',
        '    endpoint: http://127.0.0.1:9081',
        '    token: default',
        'tokens:',
        '  - name: default',
        `    location: ${tokenPath}`,
        '',
      ].join('\n'),
    );

    await expect(loadMesheryAuth(configPath)).rejects.toMatchObject({
      code: 'AUTH_REQUIRED',
    });
  });
});

/** Writes a config.yaml in dir with the given token location and provider. */
async function writeTokenConfig(
  dir: string,
  options: { location: string; provider?: string },
): Promise<string> {
  const configPath = join(dir, 'config.yaml');
  await writeFile(
    configPath,
    [
      'current-context: local',
      'contexts:',
      '  local:',
      '    endpoint: http://127.0.0.1:9081',
      '    token: default',
      ...(options.provider ? [`    provider: ${options.provider}`] : []),
      'tokens:',
      '  - name: default',
      `    location: ${options.location}`,
      '',
    ].join('\n'),
  );
  return configPath;
}

describe('loadMesheryAuth token file resolution', () => {
  it('expands a "~/..." token location under the home directory', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mesheryctl-axi-'));
    setHome(dir);
    await mkdir(join(dir, 'tokens'), { recursive: true });
    await writeFile(
      join(dir, 'tokens', 'remote.json'),
      JSON.stringify({ token: 'abc', 'meshery-provider': 'Meshery' }),
    );
    const configPath = await writeTokenConfig(dir, { location: '~/tokens/remote.json' });

    const auth = await loadMesheryAuth(configPath);
    expect(auth.tokenPath).toBe(join(dir, 'tokens', 'remote.json'));
    expect(auth.tokenValue).toBe('abc');
  });

  it('resolves a relative token location under ~/.meshery', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mesheryctl-axi-'));
    setHome(dir);
    await mkdir(join(dir, '.meshery'), { recursive: true });
    await writeFile(
      join(dir, '.meshery', 'auth.json'),
      JSON.stringify({ token: 'abc', 'meshery-provider': 'Meshery' }),
    );
    const configPath = await writeTokenConfig(dir, { location: 'auth.json' });

    const auth = await loadMesheryAuth(configPath);
    expect(auth.tokenPath).toBe(join(dir, '.meshery', 'auth.json'));
    expect(auth.tokenValue).toBe('abc');
  });

  // mesheryctl reads a blank token file as an empty Local token when the
  // current context's provider is Local or its legacy alias None.
  it.each(['Local', 'None', 'local', 'NONE'])(
    'accepts a blank token file for the %s provider',
    async (provider) => {
      const dir = await mkdtemp(join(tmpdir(), 'mesheryctl-axi-'));
      const tokenPath = join(dir, 'auth.json');
      await writeFile(tokenPath, ' \n\t');
      const configPath = await writeTokenConfig(dir, { location: tokenPath, provider });

      const auth = await loadMesheryAuth(configPath);
      expect(auth.tokenValue).toBe('');
      expect(auth.providerValue).toBe('Local');
    },
  );

  it.each([
    ['a remote provider', 'Meshery'],
    ['no provider', undefined],
  ])('rejects a blank token file with %s', async (_label, provider) => {
    const dir = await mkdtemp(join(tmpdir(), 'mesheryctl-axi-'));
    const tokenPath = join(dir, 'auth.json');
    await writeFile(tokenPath, '');
    const configPath = await writeTokenConfig(dir, { location: tokenPath, provider });

    await expect(loadMesheryAuth(configPath)).rejects.toMatchObject({
      code: 'AUTH_REQUIRED',
    });
  });
});
