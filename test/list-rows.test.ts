import { afterEach, describe, expect, it } from 'vitest';
import { componentCommand } from '../src/commands/component.js';
import { connectionCommand } from '../src/commands/connection.js';
import { designCommand } from '../src/commands/design.js';
import { modelCommand } from '../src/commands/model.js';
import { workspaceCommand } from '../src/commands/workspace.js';
import type { ResolvedMesheryAuth } from '../src/config.js';
import { isRecord, listRows } from '../src/list-rows.js';
import { setMesheryctlRunner } from '../src/mesheryctl.js';
import { setServerAuth, setServerFetcher } from '../src/server.js';

const ORG_ID = 'd475eb6c-e26c-4eb6-b110-22653de9b2fd';

const fakeAuth: ResolvedMesheryAuth = {
  configPath: '/tmp/config.yaml',
  tokenPath: '/tmp/auth.json',
  tokenValue: 'tok',
  providerValue: 'Meshery',
  context: {
    name: 'local',
    endpoint: 'http://localhost:9081',
    tokenName: 'default',
    platform: 'docker',
    channel: 'stable',
    provider: 'Meshery',
  },
};

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

afterEach(() => {
  setMesheryctlRunner(undefined);
  setServerFetcher(undefined);
  setServerAuth(undefined);
});

describe('isRecord', () => {
  it.each([
    [{}, true],
    [{ id: 'a' }, true],
    [null, false],
    [[], false],
    [[{ id: 'a' }], false],
    ['x', false],
    [3, false],
    [undefined, false],
  ])('isRecord(%j) is %s', (value, expected) => {
    expect(isRecord(value)).toBe(expected);
  });
});

describe('listRows', () => {
  const options = {
    keys: ['patterns', 'designs'],
    plural: 'designs',
    singular: 'design',
    retry: 'mesheryctl-axi design list',
  };

  it('returns the rows of the first key that holds an array', () => {
    expect(listRows({ designs: [{ id: 'b' }] }, options)).toEqual([{ id: 'b' }]);
    expect(listRows({ patterns: [{ id: 'a' }], designs: [{ id: 'b' }] }, options)).toEqual([
      { id: 'a' },
    ]);
  });

  it('returns an empty list for an empty array, whatever the total', () => {
    expect(listRows({ patterns: [], total_count: 40 }, options)).toEqual([]);
  });

  it.each([
    ['omitted', { total_count: 0 }],
    ['null', { patterns: null, totalCount: 0 }],
  ])('treats an %s list with a total of 0 as empty', (_label, body) => {
    expect(listRows(body, options)).toEqual([]);
  });

  it.each([
    ['a null body', null],
    ['an array body', [{ id: 'a' }]],
    ['a number body', 3],
    ['no list and no total', {}],
    ['no list with a positive total', { total_count: 3 }],
    ['a non-array list', { patterns: { id: 'a' }, total_count: 1 }],
  ])('rejects %s with the retry hint', (_label, body) => {
    expect(() => listRows(body, options)).toThrow(
      expect.objectContaining({
        code: 'UNKNOWN',
        message: 'Meshery Server returned no designs list',
        suggestions: ['mesheryctl-axi design list'],
      }),
    );
  });

  it.each([
    ['a null row', [null]],
    ['a string row', ['x']],
    ['an array row', [[{ id: 'a' }]]],
    ['a bad row after a good one', [{ id: 'a' }, 7]],
  ])('rejects %s as malformed', (_label, patterns) => {
    expect(() => listRows({ patterns, total_count: 1 }, options)).toThrow(
      expect.objectContaining({
        code: 'UNKNOWN',
        message: 'Meshery Server returned a malformed design',
        suggestions: ['mesheryctl-axi design list'],
      }),
    );
  });

  it('accepts a bare array only when allowed', () => {
    const bare = [{ id: 'a' }];
    expect(listRows(bare, { ...options, allowBareArray: true })).toEqual(bare);
    expect(() => listRows([null], { ...options, allowBareArray: true })).toThrow(
      'Meshery Server returned a malformed design',
    );
    expect(() => listRows(bare, options)).toThrow('Meshery Server returned no designs list');
  });
});

const commands = [
  {
    name: 'component',
    run: componentCommand,
    args: ['list'],
    key: 'components',
    retry: 'mesheryctl-axi component list',
  },
  {
    name: 'model',
    run: modelCommand,
    args: ['list'],
    key: 'models',
    retry: 'mesheryctl-axi model list',
  },
  {
    name: 'connection',
    run: connectionCommand,
    args: ['list'],
    key: 'connections',
    retry: 'mesheryctl-axi connection list',
  },
  {
    name: 'design',
    run: designCommand,
    args: ['list'],
    key: 'patterns',
    retry: 'mesheryctl-axi design list',
  },
  {
    name: 'workspace',
    run: workspaceCommand,
    args: ['list', '--orgId', ORG_ID],
    key: 'workspaces',
    retry: `mesheryctl-axi workspace list --orgId ${ORG_ID}`,
  },
];

describe.each(commands)('$name list with a malformed Server response', (cmd) => {
  const plural = `${cmd.name}s`;

  function serve(body: unknown) {
    setServerAuth(fakeAuth);
    setMesheryctlRunner(async () => {
      throw new Error(`${cmd.name} list must not spawn mesheryctl`);
    });
    setServerFetcher(async () => jsonResponse(body));
  }

  it('reports a missing list with a positive total as an error, not as empty', async () => {
    serve({ total_count: 3 });
    await expect(cmd.run(cmd.args)).rejects.toMatchObject({
      code: 'UNKNOWN',
      message: `Meshery Server returned no ${plural} list`,
      suggestions: [cmd.retry],
    });
  });

  it('reports a null body as an error', async () => {
    serve(null);
    await expect(cmd.run(cmd.args)).rejects.toMatchObject({
      code: 'UNKNOWN',
      message: `Meshery Server returned no ${plural} list`,
    });
  });

  it.each([
    ['null', null],
    ['string', 'x'],
  ])('reports a %s row as malformed instead of crashing or counting it', async (_l, row) => {
    serve({ [cmd.key]: [row], total_count: 1 });
    await expect(cmd.run(cmd.args)).rejects.toMatchObject({
      code: 'UNKNOWN',
      message: `Meshery Server returned a malformed ${cmd.name}`,
      suggestions: [cmd.retry],
    });
  });

  it('still treats a missing list with a total of 0 as definitively empty', async () => {
    serve({ total_count: 0 });
    const out = await cmd.run(cmd.args);
    expect(out).toContain(`${plural}: 0`);
  });

  it('still lists well-formed rows', async () => {
    serve({ [cmd.key]: [{ id: 'row-1', name: 'row-one' }], total_count: 1 });
    const out = await cmd.run(cmd.args);
    expect(out).toContain('count: 1');
    expect(out).toContain('row-one');
  });
});

describe('list keeps the response shapes it already accepted', () => {
  it('connection list accepts a bare array body', async () => {
    setServerAuth(fakeAuth);
    setServerFetcher(async () => jsonResponse([{ id: 'c-1', name: 'conn-one' }]));
    const out = await connectionCommand(['list']);
    expect(out).toContain('conn-one');
  });

  it('design list accepts a designs key', async () => {
    setServerAuth(fakeAuth);
    setServerFetcher(async () =>
      jsonResponse({ designs: [{ id: 'd-1', name: 'design-one' }], total_count: 1 }),
    );
    const out = await designCommand(['list']);
    expect(out).toContain('design-one');
  });
});
