import { afterEach, describe, expect, it } from 'vitest';
import { organizationCommand } from '../src/commands/organization.js';
import type { ResolvedMesheryAuth } from '../src/config.js';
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

// Shape copied from mesheryctl's own fixture
// (mesheryctl/internal/cli/root/organizations/fixtures/list.organization.response.golden
// on meshery/meshery master).
function apiOrganization(index: number, overrides: Record<string, unknown> = {}) {
  return {
    id: index === 0 ? ORG_ID : `e56542ee-e9a4-4b68-a599-e017532a934${index}`,
    name: `org-${index}`,
    country: 'country',
    region: '(UTC-04:00) Atlantic Time (Canada)',
    owner: ORG_ID,
    description: `organization number ${index}`,
    createdAt: '2024-03-16T01:39:35.179176Z',
    updatedAt: '2024-05-01T14:25:36.491489Z',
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

afterEach(() => {
  setMesheryctlRunner(undefined);
  setServerFetcher(undefined);
  setServerAuth(undefined);
});

describe('organization list via Server API', () => {
  it('calls api/identity/orgs with zero-based paging, never spawning mesheryctl', async () => {
    setServerAuth(fakeAuth);
    setMesheryctlRunner(async () => {
      throw new Error('organization list must not spawn mesheryctl');
    });
    let calledUrl = '';
    setServerFetcher(async (url) => {
      calledUrl = url;
      return jsonResponse({
        page: 1,
        pageSize: 2,
        totalCount: 5,
        organizations: [apiOrganization(0), apiOrganization(1)],
      });
    });

    const out = await organizationCommand(['list', '--page', '2', '--pagesize', '2']);

    const url = new URL(calledUrl);
    // The literal path mesheryctl organization list calls, not the shared constant.
    expect(url.pathname).toBe('/api/identity/orgs');
    expect(url.searchParams.get('page')).toBe('1');
    expect(url.searchParams.get('pagesize')).toBe('2');
    expect(out).toContain('count: 2');
    expect(out).toContain('total: 5');
    expect(out).toContain('organizations[2]{id,name,description}');
    expect(out).toContain(`${ORG_ID},org-0`);
    // Several organizations: the agent picks one, so the hint keeps a placeholder.
    expect(out).toContain('mesheryctl-axi workspace list --orgId <id>');
    expect(out).toContain('mesheryctl-axi organization list --page 3 --pagesize 2');
  });

  it('names the only organization in the workspace hint', async () => {
    setServerAuth(fakeAuth);
    setServerFetcher(async () =>
      jsonResponse({ page: 0, pageSize: 10, totalCount: 1, organizations: [apiOrganization(0)] }),
    );

    const out = await organizationCommand(['list']);
    expect(out).toContain(`mesheryctl-axi workspace list --orgId ${ORG_ID}`);
    expect(out).not.toContain('--orgId <id>');
    expect(out).not.toContain('--page 2');
  });

  it('keeps the placeholder when the one row is not the only organization', async () => {
    setServerAuth(fakeAuth);
    setServerFetcher(async () =>
      jsonResponse({ page: 2, pageSize: 2, totalCount: 5, organizations: [apiOrganization(4)] }),
    );

    const out = await organizationCommand(['list', '--page', '3', '--pagesize', '2']);
    expect(out).toContain('mesheryctl-axi workspace list --orgId <id>');
  });

  it('shows timestamps only with --full', async () => {
    setServerAuth(fakeAuth);
    setServerFetcher(async () =>
      jsonResponse({ totalCount: 1, organizations: [apiOrganization(0)] }),
    );

    const full = await organizationCommand(['list', '--full']);
    expect(full).toContain('organizations[1]{id,name,description,created,updated}');
    expect(full).toContain('2024-03-16');
  });

  it('renders a definitive empty state without a workspace hint', async () => {
    setServerAuth(fakeAuth);
    setServerFetcher(async () =>
      jsonResponse({ page: 0, pageSize: 10, totalCount: 0, organizations: [] }),
    );

    const out = await organizationCommand(['list']);
    expect(out).toContain('organizations: 0');
    expect(out).toMatch(/help\[\d+\]:/);
    expect(out).not.toContain('workspace list');
  });

  it('treats an empty page with a positive total as past the end, not as no organizations', async () => {
    setServerAuth(fakeAuth);
    setServerFetcher(async () =>
      jsonResponse({ page: 1, pageSize: 10, totalCount: 1, organizations: [] }),
    );

    const out = await organizationCommand(['list', '--page', '2']);
    expect(out).toContain('count: 0');
    expect(out).toContain('total: 1');
    expect(out).toContain('organizations: 0');
    expect(out).toContain('No organizations on this page - 1 in total');
    expect(out).toMatch(/help\[2\]:\n.*\n {2}mesheryctl-axi organization list$/);
    expect(out).not.toContain('No organization resources found');
    expect(out).not.toContain('workspace list');
  });

  it('keeps --pagesize in the first-page hint', async () => {
    setServerAuth(fakeAuth);
    setServerFetcher(async () =>
      jsonResponse({ page: 4, pageSize: 2, totalCount: 3, organizations: [] }),
    );

    const out = await organizationCommand(['list', '--page', '5', '--pagesize', '2']);
    expect(out).toMatch(/ {2}mesheryctl-axi organization list --pagesize 2$/);
  });

  it.each([
    ['no organizations field and no total', {}],
    ['no organizations field with a positive total', { totalCount: 3 }],
    ['a non-array organizations field', { totalCount: 3, organizations: { id: ORG_ID } }],
    ['a null body', null],
  ])('reports %s as an error, not an empty list', async (_label, body) => {
    setServerAuth(fakeAuth);
    setServerFetcher(async () => jsonResponse(body));

    await expect(organizationCommand(['list'])).rejects.toMatchObject({
      code: 'UNKNOWN',
      message: 'Meshery Server returned no organizations list',
    });
  });

  it.each([
    ['omitted', { page: 0, pageSize: 10, totalCount: 0 }],
    ['null', { page: 0, pageSize: 10, totalCount: 0, organizations: null }],
  ])(
    'treats an %s organizations field with a total of 0 as definitively empty',
    async (_l, body) => {
      setServerAuth(fakeAuth);
      setServerFetcher(async () => jsonResponse(body));

      const out = await organizationCommand(['list']);
      expect(out).toContain('organizations: 0');
      expect(out).toContain('No organization resources found');
    },
  );

  it.each([
    ['a null row', { totalCount: 1, organizations: [null] }],
    ['an array row', { totalCount: 2, organizations: [[null], apiOrganization(0)] }],
    ['a string row', { totalCount: 1, organizations: ['org-0'] }],
  ])('reports %s as a malformed organization, not a blank one', async (_label, body) => {
    setServerAuth(fakeAuth);
    setServerFetcher(async () => jsonResponse(body));

    await expect(organizationCommand(['list'])).rejects.toMatchObject({
      code: 'UNKNOWN',
      message: 'Meshery Server returned a malformed organization',
    });
  });

  it.each([
    ['an array body', [{ totalCount: 0 }]],
    ['a number body', 3],
  ])('reports %s as an error, not an empty list', async (_label, body) => {
    setServerAuth(fakeAuth);
    setServerFetcher(async () => jsonResponse(body));

    await expect(organizationCommand(['list'])).rejects.toMatchObject({
      code: 'UNKNOWN',
      message: 'Meshery Server returned no organizations list',
    });
  });

  it('rejects unknown flags, positionals and subcommands before any request', async () => {
    let fetched = false;
    setServerFetcher(async () => {
      fetched = true;
      return jsonResponse({ organizations: [] });
    });

    for (const args of [
      ['list', '--bogus'],
      ['list', 'extra'],
      ['view', ORG_ID],
    ]) {
      await expect(organizationCommand(args)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    }
    expect(fetched).toBe(false);
  });

  it('prints help with no subcommand', async () => {
    const out = await organizationCommand([]);
    expect(out).toContain('usage: mesheryctl-axi organization <subcommand>');
  });
});
