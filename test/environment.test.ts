import { afterEach, describe, expect, it } from 'vitest';
import { environmentCommand } from '../src/commands/environment.js';
import { setMesheryctlRunner, type ExecResult } from '../src/mesheryctl.js';
import { setServerFetcher } from '../src/server.js';

const ORG = '2d2c0b60-076a-4f0a-8a63-de538570a553';
const ENV_ID = '0dd47d1a-d1c9-47dc-897c-40bf4a71d96b';

// Shape copied from mesheryctl's own fixture
// (mesheryctl/internal/cli/root/environments/fixtures/list.environment.response.golden
// on meshery/meshery master).
function apiEnvironment(index: number, overrides: Record<string, unknown> = {}) {
  return {
    id: index === 0 ? ENV_ID : `e56542ee-e9a4-4b68-a599-e017532a934${index}`,
    name: `environment-${index}`,
    description: `environment number ${index}`,
    organization_id: ORG,
    created_at: '2025-03-23T02:34:18.001826Z',
    updated_at: '2025-03-23T02:34:18.001828Z',
    deleted_at: { Time: '0001-01-01T00:00:00Z', Valid: false },
    ...overrides,
  };
}

function page(totalCount: number, environments: Record<string, unknown>[]) {
  return JSON.stringify({ page: 0, page_size: 10, total_count: totalCount, environments });
}

function ok(stdout: string): ExecResult {
  return { stdout, stderr: '', exitCode: 0 };
}

afterEach(() => {
  setMesheryctlRunner(undefined);
  setServerFetcher(undefined);
});

describe('environment list wraps mesheryctl', () => {
  it('sends --orgId, 1-based --page, --pagesize and --output-format json, never the Server API', async () => {
    setServerFetcher(async () => {
      throw new Error('environment list must not call the Server API');
    });
    let argv: string[] = [];
    setMesheryctlRunner(async (_bin, args) => {
      argv = args;
      return ok(page(5, [apiEnvironment(0), apiEnvironment(1)]));
    });

    const out = await environmentCommand([
      'list',
      '--orgId',
      ORG,
      '--page',
      '2',
      '--pagesize',
      '2',
    ]);

    expect(argv).toEqual([
      'environment',
      'list',
      '--orgId',
      ORG,
      '--page',
      '2',
      '--pagesize',
      '2',
      '--output-format',
      'json',
    ]);
    expect(out).toContain('count: 2');
    expect(out).toContain('total: 5');
    expect(out).toContain('environments[2]{id,name,description}');
    expect(out).toContain(`${ENV_ID},environment-0`);
    expect(out).toContain(`mesheryctl-axi environment view <id> --orgId ${ORG}`);
    expect(out).toContain(`mesheryctl-axi environment list --page 3 --orgId ${ORG} --pagesize 2`);
  });

  it('shows orgId and timestamps only with --full, and honours --fields and --limit', async () => {
    const argvs: string[][] = [];
    setMesheryctlRunner(async (_bin, args) => {
      argvs.push(args);
      return ok(page(1, [apiEnvironment(0)]));
    });

    const full = await environmentCommand(['list', '--orgId', ORG, '--full']);
    expect(full).toContain('environments[1]{id,name,orgId,description,created,updated}');
    expect(full).toContain(ORG);

    const fields = await environmentCommand([
      'list',
      '--orgId',
      ORG,
      '--fields',
      'id,name',
      '--limit',
      '5',
    ]);
    expect(fields).toContain('environments[1]{id,name}');
    expect(argvs[1]).toContain('--pagesize');
    expect(argvs[1][argvs[1].indexOf('--pagesize') + 1]).toBe('5');
  });

  it('renders a definitive empty state', async () => {
    setMesheryctlRunner(async () => ok(page(0, [])));

    const out = await environmentCommand(['list', '--orgId', ORG]);
    expect(out).toContain('environments: 0');
    expect(out).toMatch(/help\[\d+\]:/);
  });

  it('reports a malformed page as an error, not an empty list', async () => {
    setMesheryctlRunner(async () => ok(JSON.stringify({ total_count: 3 })));

    await expect(environmentCommand(['list', '--orgId', ORG])).rejects.toMatchObject({
      code: 'UNKNOWN',
    });
  });

  it.each([
    ['missing --orgId', ['list']],
    ['empty --orgId', ['list', '--orgId', '']],
    ['--orgId without a value', ['list', '--orgId']],
    ['non-UUID --orgId', ['list', '--orgId', 'my-org']],
  ])('rejects %s before spawning mesheryctl', async (_label, args) => {
    let spawned = false;
    setMesheryctlRunner(async () => {
      spawned = true;
      return ok(page(0, []));
    });

    await expect(environmentCommand(args)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(spawned).toBe(false);
  });

  it('rejects unknown flags and positionals', async () => {
    await expect(environmentCommand(['list', '--orgId', ORG, '--bogus'])).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    await expect(environmentCommand(['list', 'extra', '--orgId', ORG])).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
  });
});

describe('environment view', () => {
  it('resolves an id from the wrapped list, never the interactive mesheryctl view', async () => {
    const argvs: string[][] = [];
    setMesheryctlRunner(async (_bin, args) => {
      argvs.push(args);
      return ok(page(2, [apiEnvironment(1), apiEnvironment(0, { description: 'prod' })]));
    });

    const out = await environmentCommand(['view', ENV_ID, '--orgId', ORG]);

    expect(argvs).toEqual([
      [
        'environment',
        'list',
        '--orgId',
        ORG,
        '--page',
        '1',
        '--pagesize',
        '100',
        '--output-format',
        'json',
      ],
    ]);
    expect(out).toContain('environment:');
    expect(out).toContain(`id: ${ENV_ID}`);
    expect(out).toContain('description: prod');
    expect(out).toContain(`orgId: ${ORG}`);
    expect(out).toContain(`mesheryctl-axi environment list --orgId ${ORG}`);
  });

  it('resolves an exact name, ignoring near-miss names', async () => {
    setMesheryctlRunner(async () =>
      ok(page(2, [apiEnvironment(0), apiEnvironment(1, { name: 'environment-0-archive' })])),
    );

    const out = await environmentCommand(['view', 'environment-0', '--orgId', ORG]);

    expect(out).toContain(`id: ${ENV_ID}`);
    expect(out).not.toContain('environment-0-archive');
  });

  it('refuses an ambiguous name and lists one view command per match', async () => {
    setMesheryctlRunner(async () =>
      ok(page(2, [apiEnvironment(0, { name: 'dup' }), apiEnvironment(1, { name: 'dup' })])),
    );

    await expect(environmentCommand(['view', 'dup', '--orgId', ORG])).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      suggestions: [
        `mesheryctl-axi environment view ${ENV_ID} --orgId ${ORG}`,
        `mesheryctl-axi environment view e56542ee-e9a4-4b68-a599-e017532a9341 --orgId ${ORG}`,
      ],
    });
  });

  it('reads every list page before deciding the name is unique', async () => {
    const pages: string[] = [];
    setMesheryctlRunner(async (_bin, args) => {
      const pageArg = args[args.indexOf('--page') + 1];
      pages.push(pageArg);
      // page 1 is full of near-miss names; the second exact match is on page 2
      const near = Array.from({ length: 100 }, (_, i) =>
        apiEnvironment(1, { id: `near-${i}`, name: `dup-${i}` }),
      );
      return ok(
        pageArg === '1'
          ? page(102, [apiEnvironment(0, { name: 'dup' }), ...near.slice(1)])
          : page(102, [apiEnvironment(2, { name: 'dup' }), near[0]]),
      );
    });

    await expect(environmentCommand(['view', 'dup', '--orgId', ORG])).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    expect(pages).toEqual(['1', '2']);
  });

  it('reports NOT_FOUND for an unknown id and an unknown name', async () => {
    setMesheryctlRunner(async () => ok(page(1, [apiEnvironment(1)])));

    await expect(environmentCommand(['view', ENV_ID, '--orgId', ORG])).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(environmentCommand(['view', 'missing', '--orgId', ORG])).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('requires an id or name and a UUID --orgId', async () => {
    await expect(environmentCommand(['view', '--orgId', ORG])).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    await expect(environmentCommand(['view', ENV_ID])).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    await expect(
      environmentCommand(['view', ENV_ID, '--orgId', ORG, '--bogus']),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('applies --fields to view', async () => {
    setMesheryctlRunner(async () => ok(page(1, [apiEnvironment(0)])));

    const out = await environmentCommand(['view', '--fields', 'id,name', ENV_ID, '--orgId', ORG]);
    expect(out).toContain('name: environment-0');
    expect(out).not.toContain('orgId:');
  });
});

describe('environment help', () => {
  it('prints help with no subcommand and rejects unknown subcommands', async () => {
    expect(await environmentCommand([])).toContain('usage: mesheryctl-axi environment');
    await expect(environmentCommand(['delete'])).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
  });
});
