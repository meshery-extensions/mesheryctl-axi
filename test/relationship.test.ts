import { afterEach, describe, expect, it } from 'vitest';
import { main } from '../src/cli.js';
import { relationshipCommand } from '../src/commands/relationship.js';
import type { ResolvedMesheryAuth } from '../src/config.js';
import { setMesheryctlRunner } from '../src/mesheryctl.js';
import { API } from '../src/paths.js';
import { setServerAuth, setServerFetcher } from '../src/server.js';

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

const EDGE_ID = '3ed7e33c-9a8b-4f63-9c1b-5d2f0a9b6c11';
const HIER_ID = '9b0e1a52-4c2d-4e8f-8f3a-2b6c7d8e9f10';

function relationship(
  id: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id,
    kind: 'edge',
    type: 'non-binding',
    subType: 'network',
    version: 'v1.0.0',
    schemaVersion: 'relationships.meshery.io/v1alpha3',
    status: 'enabled',
    evaluationQuery: 'edge_network_relationship',
    model: { id: 'm1', name: 'kubernetes', displayName: 'Kubernetes', version: 'v1.31.0' },
    metadata: { description: 'A network edge between a Service and a Deployment.' },
    selectors: [{ allow: { from: [], to: [] } }],
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** Serve `body` for every Server API call and record the requested URLs. */
function serve(body: unknown): URL[] {
  const urls: URL[] = [];
  setServerAuth(fakeAuth);
  setMesheryctlRunner(async () => {
    throw new Error('relationship commands must not spawn mesheryctl');
  });
  setServerFetcher(async (url) => {
    urls.push(new URL(url));
    return jsonResponse(body);
  });
  return urls;
}

afterEach(() => {
  setMesheryctlRunner(undefined);
  setServerFetcher(undefined);
  setServerAuth(undefined);
});

describe('relationship list', () => {
  it('lists every relationship from the Server API as TOON rows', async () => {
    const urls = serve({
      page: 0,
      page_size: 10,
      total_count: 2,
      relationships: [
        relationship(EDGE_ID),
        relationship(HIER_ID, { kind: 'hierarchical', type: 'parent', subType: 'inventory' }),
      ],
    });

    const out = await relationshipCommand(['list']);

    expect(urls).toHaveLength(1);
    expect(urls[0].pathname).toBe(`/${API.relationships}`);
    expect(urls[0].searchParams.get('page')).toBe('0');
    expect(urls[0].searchParams.get('pagesize')).toBe('10');
    expect(out).toContain('count: 2');
    expect(out).toContain('total: 2');
    expect(out).toContain('relationships[2]{id,kind,type,subType,model,version}:');
    expect(out).toContain(`${EDGE_ID},edge,non-binding,network,kubernetes,v1.0.0`);
    expect(out).toContain(`${HIER_ID},hierarchical,parent,inventory,kubernetes,v1.0.0`);
    expect(out).toContain('mesheryctl-axi relationship view <id>');
    expect(out).not.toContain('selectors');
  });

  it('reads one model through the model route and passes kind, type and subType filters', async () => {
    const urls = serve({ total_count: 1, relationships: [relationship(EDGE_ID)] });

    await relationshipCommand([
      'list',
      '--model',
      'aws-ec2-controller',
      '--kind',
      'edge',
      '--type=non-binding',
      '--subtype',
      'network',
    ]);

    expect(urls[0].pathname).toBe(`/${API.models}/aws-ec2-controller/relationships`);
    expect(urls[0].searchParams.get('kind')).toBe('edge');
    expect(urls[0].searchParams.get('type')).toBe('non-binding');
    expect(urls[0].searchParams.get('subType')).toBe('network');
  });

  it('escapes a model name in the path', async () => {
    const urls = serve({ total_count: 0, relationships: [] });

    await relationshipCommand(['list', '--model', 'my model/v2']);

    expect(urls[0].pathname).toBe(`/${API.models}/my%20model%2Fv2/relationships`);
  });

  it('keeps the filters and page size in the next-page suggestion', async () => {
    serve({
      total_count: 7,
      relationships: [relationship(EDGE_ID), relationship(HIER_ID)],
    });

    const out = await relationshipCommand([
      'list',
      '--model',
      'kubernetes',
      '--kind',
      'edge',
      '--pagesize',
      '2',
    ]);

    expect(out).toContain(
      'mesheryctl-axi relationship list --page 2 --model kubernetes --kind edge --pagesize 2',
    );
  });

  it('reports an empty list as a definitive zero', async () => {
    serve({ page: 0, page_size: 10, total_count: 0, relationships: [] });

    const out = await relationshipCommand(['list', '--model', 'nothing-here']);

    expect(out).toContain('count: 0');
    expect(out).toContain('relationships: 0');
    expect(out).toContain('No relationship resources found');
  });

  it('shows the detail fields with --full', async () => {
    serve({ total_count: 1, relationships: [relationship(EDGE_ID)] });

    const out = await relationshipCommand(['list', '--full']);

    expect(out).toContain('status');
    expect(out).toContain('edge_network_relationship');
    expect(out).toContain('A network edge between a Service and a Deployment.');
  });

  it('reports a response with no relationships list instead of an empty list', async () => {
    serve({ total_count: 3 });

    await expect(relationshipCommand(['list'])).rejects.toMatchObject({
      code: 'UNKNOWN',
      message: 'Meshery Server returned no relationships list',
    });
  });

  it('reports a malformed row', async () => {
    serve({ total_count: 1, relationships: ['edge'] });

    await expect(relationshipCommand(['list'])).rejects.toMatchObject({
      code: 'UNKNOWN',
      message: 'Meshery Server returned a malformed relationship',
    });
  });

  it.each([['--model'], ['--kind'], ['--type'], ['--subtype'], ['--kind=']])(
    'rejects %s without a value',
    async (flag) => {
      const urls = serve({ total_count: 0, relationships: [] });

      await expect(relationshipCommand(['list', flag])).rejects.toMatchObject({
        code: 'VALIDATION_ERROR',
        message: `${flag.replace('=', '')} requires a value`,
      });
      expect(urls).toHaveLength(0);
    },
  );

  it('rejects an unknown flag and an unexpected positional', async () => {
    const urls = serve({ total_count: 0, relationships: [] });

    await expect(relationshipCommand(['list', '--nope'])).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    await expect(relationshipCommand(['list', 'kubernetes'])).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    expect(urls).toHaveLength(0);
  });
});

describe('relationship view', () => {
  it('shows one relationship by ID', async () => {
    const urls = serve({ total_count: 1, relationships: [relationship(EDGE_ID)] });

    const out = await relationshipCommand(['view', EDGE_ID]);

    expect(urls[0].pathname).toBe(`/${API.relationships}`);
    expect(urls[0].searchParams.get('id')).toBe(EDGE_ID);
    expect(out).toContain(`id: ${EDGE_ID}`);
    expect(out).toContain('kind: edge');
    expect(out).toContain('model: kubernetes');
    expect(out).toContain('evaluationQuery: edge_network_relationship');
    expect(out).toContain('description: A network edge between a Service and a Deployment.');
    expect(out).toContain('mesheryctl-axi relationship list');
  });

  it('limits the detail to --fields', async () => {
    serve({ total_count: 1, relationships: [relationship(EDGE_ID)] });

    const out = await relationshipCommand(['view', EDGE_ID, '--fields', 'kind,subType']);

    expect(out).toContain('kind: edge');
    expect(out).toContain('subType: network');
    expect(out).not.toContain('model: kubernetes');
  });

  it('reports NOT_FOUND when nothing matches', async () => {
    serve({ total_count: 0, relationships: [] });

    await expect(relationshipCommand(['view', EDGE_ID])).rejects.toMatchObject({
      code: 'NOT_FOUND',
      message: `Relationship not found: ${EDGE_ID}`,
    });
  });

  it('does not show a different relationship when the server ignores the ID filter', async () => {
    serve({ total_count: 2, relationships: [relationship(HIER_ID)] });

    await expect(relationshipCommand(['view', EDGE_ID])).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('requires an ID without calling the server', async () => {
    const urls = serve({ total_count: 0, relationships: [] });

    await expect(relationshipCommand(['view'])).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      message: 'Relationship ID is required: mesheryctl-axi relationship view <id>',
    });
    await expect(relationshipCommand(['view', EDGE_ID, HIER_ID])).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    await expect(relationshipCommand(['view', EDGE_ID, '--page', '2'])).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    expect(urls).toHaveLength(0);
  });
});

describe('relationship command', () => {
  it('rejects an unknown subcommand', async () => {
    await expect(relationshipCommand(['search'])).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      message: 'Unknown subcommand: search',
    });
  });

  it('is listed in the top-level help', async () => {
    let written = '';
    await main({
      argv: ['--help'],
      stdout: { write: (chunk: string) => ((written += chunk), true) },
    });
    expect(written).toContain('relationship');
  });
});
