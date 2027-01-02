import { afterEach, describe, expect, it } from 'vitest';
import { workspaceCommand } from '../src/commands/workspace.js';
import type { ResolvedMesheryAuth } from '../src/config.js';
import { setMesheryctlRunner, type ExecResult } from '../src/mesheryctl.js';
import { API } from '../src/paths.js';
import { setServerAuth, setServerFetcher } from '../src/server.js';

const ORG = '2d2c0b60-076a-4f0a-8a63-de538570a553';
const WS_ID = '0dd47d1a-d1c9-47dc-897c-40bf4a71d96b';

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

// Shapes copied from mesheryctl's own fixtures
// (mesheryctl/internal/cli/root/workspaces/fixtures/*.golden on meshery/meshery master).
function apiWorkspace(index: number, overrides: Record<string, unknown> = {}) {
  return {
    id: index === 0 ? WS_ID : `e56542ee-e9a4-4b68-a599-e017532a934${index}`,
    name: `workspace-${index}`,
    owner: 'owner',
    organizationId: ORG,
    description: `workspace number ${index}`,
    createdAt: '2024-05-01T14:24:26.84361Z',
    updatedAt: '2024-05-01T14:24:26.84362Z',
    deletedAt: { Time: '0001-01-01T00:00:00Z', Valid: false },
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function ok(stdout: string): ExecResult {
  return { stdout, stderr: '', exitCode: 0 };
}

afterEach(() => {
  setMesheryctlRunner(undefined);
  setServerFetcher(undefined);
  setServerAuth(undefined);
});

describe('workspace list via Server API', () => {
  it('calls api/workspaces with orgId and zero-based paging, never spawning mesheryctl', async () => {
    setServerAuth(fakeAuth);
    setMesheryctlRunner(async () => {
      throw new Error('workspace list must not spawn mesheryctl');
    });
    let calledUrl = '';
    setServerFetcher(async (url) => {
      calledUrl = url;
      return jsonResponse({
        page: 1,
        pageSize: 2,
        totalCount: 5,
        workspaces: [apiWorkspace(0), apiWorkspace(1)],
      });
    });

    const out = await workspaceCommand(['list', '--orgId', ORG, '--page', '2', '--pagesize', '2']);

    const url = new URL(calledUrl);
    expect(url.pathname).toBe(`/${API.workspaces}`);
    expect(url.searchParams.get('orgId')).toBe(ORG);
    expect(url.searchParams.get('page')).toBe('1');
    expect(url.searchParams.get('pagesize')).toBe('2');
    expect(out).toContain('count: 2');
    expect(out).toContain('total: 5');
    expect(out).toContain('workspaces[2]{id,name,description}');
    expect(out).toContain(`${WS_ID},workspace-0`);
    expect(out).toContain(`mesheryctl-axi workspace view <id> --orgId ${ORG}`);
    expect(out).toContain(`mesheryctl-axi workspace list --page 3 --orgId ${ORG} --pagesize 2`);
  });

  it('shows orgId and timestamps only with --full', async () => {
    setServerAuth(fakeAuth);
    setServerFetcher(async () => jsonResponse({ totalCount: 1, workspaces: [apiWorkspace(0)] }));

    const full = await workspaceCommand(['list', '--orgId', ORG, '--full']);
    expect(full).toContain('workspaces[1]{id,name,orgId,description,created,updated}');
    expect(full).toContain(ORG);
  });

  it('renders a definitive empty state', async () => {
    setServerAuth(fakeAuth);
    setServerFetcher(async () =>
      jsonResponse({ page: 0, pageSize: 10, totalCount: 0, workspaces: [] }),
    );

    const out = await workspaceCommand(['list', '--orgId', ORG]);
    expect(out).toContain('workspaces: 0');
    expect(out).toMatch(/help\[\d+\]:/);
  });

  it.each([
    ['missing --orgId', ['list']],
    ['empty --orgId', ['list', '--orgId', '']],
    ['--orgId without a value', ['list', '--orgId']],
    ['non-UUID --orgId', ['list', '--orgId', 'my-org']],
  ])('rejects %s before any request', async (_label, args) => {
    let fetched = false;
    setServerFetcher(async () => {
      fetched = true;
      return jsonResponse({ workspaces: [] });
    });

    await expect(workspaceCommand(args)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(fetched).toBe(false);
  });

  it('rejects unknown flags and positionals', async () => {
    await expect(workspaceCommand(['list', '--orgId', ORG, '--bogus'])).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    await expect(workspaceCommand(['list', 'extra', '--orgId', ORG])).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
  });
});

describe('workspace view', () => {
  it('wraps mesheryctl workspace view --orgId --output-format json for an id', async () => {
    let argv: string[] = [];
    setMesheryctlRunner(async (_bin, args) => {
      argv = args;
      return ok(JSON.stringify(apiWorkspace(0, { description: 'test workspace' })));
    });

    const out = await workspaceCommand(['view', WS_ID, '--orgId', ORG]);

    expect(argv).toEqual(['workspace', 'view', WS_ID, '--orgId', ORG, '--output-format', 'json']);
    expect(out).toContain('workspace:');
    expect(out).toContain(`id: ${WS_ID}`);
    expect(out).toContain('description: test workspace');
    expect(out).toContain(`orgId: ${ORG}`);
    expect(out).toContain(`mesheryctl-axi workspace list --orgId ${ORG}`);
  });

  it('maps the mesheryctl "No workspace(s) found" exit-0 message to NOT_FOUND', async () => {
    setMesheryctlRunner(async () =>
      ok(`No workspace(s) found for the given name or ID: ${WS_ID}\n`),
    );

    await expect(workspaceCommand(['view', WS_ID, '--orgId', ORG])).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('maps the zero-value workspace mesheryctl prints for an unknown id to NOT_FOUND', async () => {
    // Go's zero-value Workspace: what mesheryctl marshals when the server
    // answers HTTP 200 with a null or error body for an unknown id.
    setMesheryctlRunner(async () =>
      ok(
        JSON.stringify({
          id: '00000000-0000-0000-0000-000000000000',
          name: '',
          description: '',
          organizationId: '00000000-0000-0000-0000-000000000000',
          createdAt: '0001-01-01T00:00:00Z',
          updatedAt: '0001-01-01T00:00:00Z',
          deletedAt: { Time: '0001-01-01T00:00:00Z', Valid: false },
        }),
      ),
    );

    await expect(workspaceCommand(['view', WS_ID, '--orgId', ORG])).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('resolves a name through the Server API instead of the interactive picker', async () => {
    setServerAuth(fakeAuth);
    setMesheryctlRunner(async () => {
      throw new Error('a name must not reach the mesheryctl prompt');
    });
    let calledUrl = '';
    setServerFetcher(async (url) => {
      calledUrl = url;
      // search is a substring match server-side, so a near-miss name comes back too
      return jsonResponse({
        totalCount: 2,
        workspaces: [apiWorkspace(0), apiWorkspace(1, { name: 'workspace-0-archive' })],
      });
    });

    const out = await workspaceCommand(['view', 'workspace-0', '--orgId', ORG]);

    const query = new URL(calledUrl).searchParams;
    expect(query.get('search')).toBe('workspace-0');
    expect(query.get('orgId')).toBe(ORG);
    expect(out).toContain(`id: ${WS_ID}`);
    expect(out).not.toContain('workspace-0-archive');
  });

  it('refuses an ambiguous name and lists one view command per match', async () => {
    setServerAuth(fakeAuth);
    setServerFetcher(async () =>
      jsonResponse({
        workspaces: [apiWorkspace(0, { name: 'dup' }), apiWorkspace(1, { name: 'dup' })],
      }),
    );

    await expect(workspaceCommand(['view', 'dup', '--orgId', ORG])).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      suggestions: [
        `mesheryctl-axi workspace view ${WS_ID} --orgId ${ORG}`,
        `mesheryctl-axi workspace view e56542ee-e9a4-4b68-a599-e017532a9341 --orgId ${ORG}`,
      ],
    });
  });

  it('reads every search page before deciding the name is unique', async () => {
    setServerAuth(fakeAuth);
    const pages: string[] = [];
    setServerFetcher(async (url) => {
      const page = new URL(url).searchParams.get('page') ?? '';
      pages.push(page);
      // page 0 is full of near-miss names; the second exact match is on page 1
      const near = Array.from({ length: 100 }, (_, i) =>
        apiWorkspace(1, { id: `near-${i}`, name: `dup-${i}` }),
      );
      return jsonResponse(
        page === '0'
          ? { totalCount: 102, workspaces: [apiWorkspace(0, { name: 'dup' }), ...near.slice(1)] }
          : { totalCount: 102, workspaces: [apiWorkspace(2, { name: 'dup' }), near[0]] },
      );
    });

    await expect(workspaceCommand(['view', 'dup', '--orgId', ORG])).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    expect(pages).toEqual(['0', '1']);
  });

  it('reports NOT_FOUND when no workspace has that exact name', async () => {
    setServerAuth(fakeAuth);
    setServerFetcher(async () => jsonResponse({ workspaces: [apiWorkspace(1)] }));

    await expect(workspaceCommand(['view', 'missing', '--orgId', ORG])).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it.each([
    ['a body with no workspaces array', { totalCount: 3 }],
    ['a null workspaces array', { workspaces: null, total_count: 5 }],
    ['an object instead of a list with a zero total', { totalCount: 0, workspaces: {} }],
    ['a false value instead of a list with a zero total', { total_count: 0, workspaces: false }],
    ['an error body', { error: 'internal error' }],
    ['a non-object body', 'internal error'],
  ])('reports %s from the name search as UNKNOWN, not NOT_FOUND', async (_label, body) => {
    setServerAuth(fakeAuth);
    setServerFetcher(async () => jsonResponse(body));

    await expect(workspaceCommand(['view', 'workspace-0', '--orgId', ORG])).rejects.toMatchObject({
      code: 'UNKNOWN',
      message: 'Meshery Server returned no workspaces list',
      suggestions: [`mesheryctl-axi workspace list --orgId ${ORG}`],
    });
  });

  it('reports a null row in the name search as a malformed workspace, not a TypeError', async () => {
    setServerAuth(fakeAuth);
    setServerFetcher(async () =>
      jsonResponse({ totalCount: 2, workspaces: [null, apiWorkspace(0)] }),
    );

    await expect(workspaceCommand(['view', 'workspace-0', '--orgId', ORG])).rejects.toMatchObject({
      code: 'UNKNOWN',
      message: 'Meshery Server returned a malformed workspace',
      suggestions: [`mesheryctl-axi workspace list --orgId ${ORG}`],
    });
  });

  it('rejects a malformed second page even after finding an exact match', async () => {
    setServerAuth(fakeAuth);
    const firstPage = Array.from({ length: 100 }, (_, i) => apiWorkspace(i));
    setServerFetcher(async (url) =>
      jsonResponse(
        new URL(url).searchParams.get('page') === '0'
          ? { totalCount: 101, workspaces: firstPage }
          : { totalCount: 0, workspaces: {} },
      ),
    );

    await expect(workspaceCommand(['view', 'workspace-0', '--orgId', ORG])).rejects.toMatchObject({
      code: 'UNKNOWN',
      suggestions: [`mesheryctl-axi workspace list --orgId ${ORG}`],
    });
  });

  it.each([
    ['missing', { totalCount: 0 }],
    ['null', { totalCount: 0, workspaces: null }],
    ['empty', { workspaces: [] }],
  ])('reports NOT_FOUND for a %s list in an empty result', async (_label, body) => {
    setServerAuth(fakeAuth);
    setServerFetcher(async () => jsonResponse(body));

    await expect(workspaceCommand(['view', 'missing', '--orgId', ORG])).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('requires an id or name and a UUID --orgId', async () => {
    await expect(workspaceCommand(['view', '--orgId', ORG])).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    await expect(workspaceCommand(['view', WS_ID])).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
  });

  it('applies --fields to view', async () => {
    setMesheryctlRunner(async () => ok(JSON.stringify(apiWorkspace(0))));

    const out = await workspaceCommand(['view', '--fields', 'id,name', WS_ID, '--orgId', ORG]);
    expect(out).toContain('name: workspace-0');
    expect(out).not.toContain('orgId:');
  });
});

describe('workspace help', () => {
  it('prints help with no subcommand and rejects unknown subcommands', async () => {
    expect(await workspaceCommand([])).toContain('usage: mesheryctl-axi workspace');
    await expect(workspaceCommand(['delete'])).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });
});
