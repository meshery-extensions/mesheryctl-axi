import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { componentCommand } from '../src/commands/component.js';
import { connectionCommand } from '../src/commands/connection.js';
import { designCommand } from '../src/commands/design.js';
import { modelCommand } from '../src/commands/model.js';
import type { ResolvedMesheryAuth } from '../src/config.js';
import { setMesheryctlRunner, type ExecResult } from '../src/mesheryctl.js';
import { setServerAuth, setServerFetcher } from '../src/server.js';

const fakeAuth: ResolvedMesheryAuth = {
  configPath: '/tmp/config.yaml',
  tokenPath: '/tmp/auth.json',
  tokenValue: 'tok',
  providerValue: 'Meshery',
  context: { name: 'local', endpoint: 'http://localhost:9081', tokenName: 'default' },
};

// Both copied from real `mesheryctl ... view <name>` runs without a terminal.
const AMBIGUOUS: ExecResult = {
  stdout: '',
  stderr:
    'Error: 7 items matched, which requires an interactive selection, but mesheryctl is not attached to a terminal | Short Description: Ambiguous match, and no terminal to resolve it on',
  exitCode: 1,
};
const DESIGN_PROMPT: ExecResult = {
  stdout: '',
  stderr:
    '\u001b[?25l\u001b[2K\r\u001b[2mUse the arrow keys to navigate:\u001b[0m\nError: Selection prompt has been cancelled',
  exitCode: 1,
};

const K8S_MODEL = {
  id: '56fbf08b-1b4d-f37e-fcb2-169d5f04cc32',
  name: 'kubernetes',
  displayName: 'Kubernetes',
  version: 'v1.0.0',
  model: { version: 'v1.38.0' },
};
const OTHER_MODEL = {
  id: '9741beff-5421-e67b-9cb9-e2009b6c64b7',
  name: 'kube-ui-server',
  displayName: 'Kubernetes UI Server',
  version: 'v1.0.0',
  model: { version: '2026.11.30' },
};

function component(id: string, displayName: string, model: string) {
  return {
    id,
    displayName,
    component: { kind: displayName, version: 'v1' },
    model: { name: model, model: { version: 'v1.38.0' } },
  };
}

let calls: string[][];
let urls: URL[];

/** mesheryctl that knows `byId` and answers every other reference with `ambiguous`. */
function mockMesheryctl(byId: Record<string, unknown>, ambiguous = AMBIGUOUS): void {
  setMesheryctlRunner(async (_bin, args) => {
    calls.push(args);
    const item = byId[args[2]];
    return item ? { stdout: JSON.stringify(item), stderr: '', exitCode: 0 } : ambiguous;
  });
}

/** Server list whose `search` matches a substring of the names, as Meshery's does. */
function mockServer(key: string, all: { name?: string; displayName?: string }[]): void {
  setServerFetcher(async (raw) => {
    const url = new URL(raw);
    urls.push(url);
    const page = Number(url.searchParams.get('page'));
    const size = Number(url.searchParams.get('pagesize'));
    const search = (url.searchParams.get('search') ?? '').toLowerCase();
    const items = all.filter((item) =>
      [item.name, item.displayName].some((name) => name?.toLowerCase().includes(search)),
    );
    return new Response(
      JSON.stringify({
        totalCount: items.length,
        [key]: items.slice(page * size, (page + 1) * size),
      }),
    );
  });
}

beforeEach(() => {
  calls = [];
  urls = [];
  setServerAuth(fakeAuth);
});

afterEach(() => {
  setMesheryctlRunner(undefined);
  setServerFetcher(undefined);
  setServerAuth(undefined);
});

describe('view and content with a name that matches several items', () => {
  it('views the one model with exactly that name', async () => {
    mockMesheryctl({ [K8S_MODEL.id]: K8S_MODEL });
    mockServer('models', [OTHER_MODEL, K8S_MODEL]);

    const out = await modelCommand(['view', 'kubernetes']);

    expect(out).toContain('name: kubernetes');
    expect(out).toContain('version: v1.38.0');
    expect(calls.map((args) => args[2])).toEqual(['kubernetes', K8S_MODEL.id]);
    expect(urls[0].searchParams.get('search')).toBe('kubernetes');
  });

  it('returns the content of the one model with exactly that name', async () => {
    mockMesheryctl({ [K8S_MODEL.id]: K8S_MODEL });
    mockServer('models', [OTHER_MODEL, K8S_MODEL]);

    expect(JSON.parse(await modelCommand(['content', 'kubernetes']))).toEqual(K8S_MODEL);
  });

  it('finds an exact match on a later page', async () => {
    const pod = component('123b6f21-db8c-4a51-8dec-2f4cf727fe51', 'Pod', 'kubernetes');
    const others = Array.from({ length: 100 }, (_, i) => component(`id-${i}`, `Pod ${i}`, 'other'));
    mockMesheryctl({ [pod.id]: pod });
    mockServer('components', [...others, pod]);

    expect(await componentCommand(['view', 'Pod'])).toContain('model: kubernetes');
    expect(urls).toHaveLength(2);
  });

  it('ignores letter case only when no name matches as written', async () => {
    const lower = component('id-lower', 'pod', 'one');
    const upper = component('id-upper', 'Pod', 'two');
    mockMesheryctl({ 'id-lower': lower, 'id-upper': upper });
    mockServer('components', [lower, upper]);

    expect(await componentCommand(['view', 'Pod'])).toContain('model: two');
    await expect(componentCommand(['view', 'POD'])).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
  });

  it('lists the IDs when several components have the name', async () => {
    mockMesheryctl({});
    mockServer('components', [
      component('id-aws', 'Deployment', 'aws-apigatewayv2-controller'),
      component('id-k8s', 'Deployment', 'kubernetes'),
      component('id-list', 'Deployment List', 'kubernetes'),
    ]);

    await expect(componentCommand(['view', 'Deployment'])).rejects.toMatchObject({
      message: "2 components are named 'Deployment'; pass the ID of one",
      code: 'VALIDATION_ERROR',
      suggestions: [
        'mesheryctl-axi component view id-aws  # Deployment, model aws-apigatewayv2-controller v1.38.0, API version v1',
        'mesheryctl-axi component view id-k8s  # Deployment, model kubernetes v1.38.0, API version v1',
      ],
    });
    expect(calls).toHaveLength(1);
  });

  it('lists at most 10 candidates when no name matches exactly', async () => {
    mockMesheryctl({});
    mockServer('components', [
      component('id-service', 'Service', 'm'),
      ...Array.from({ length: 12 }, (_, i) => component(`id-${i}`, `Pod ${i}`, 'm')),
    ]);

    const error = await componentCommand(['view', 'Po']).catch((e: unknown) => e);

    expect(error).toMatchObject({
      message: "No component is named exactly 'Po', but 12 names contain it",
      code: 'VALIDATION_ERROR',
    });
    const { suggestions } = error as { suggestions: string[] };
    expect(suggestions).toHaveLength(11);
    expect(suggestions[10]).toBe('2 more not shown; use a more specific name');
  });

  it.each(['view', 'content'])(
    'reports designs that share a name in design %s, not the selection prompt',
    async (sub) => {
      mockMesheryctl({}, DESIGN_PROMPT);
      mockServer('patterns', [
        { id: 'id-1', name: 'web', updatedAt: '2026-01-01' },
        { id: 'id-2', name: 'web', updatedAt: '2026-01-02' },
      ]);

      await expect(designCommand([sub, 'web'])).rejects.toMatchObject({
        message: "2 designs are named 'web'; pass the ID of one",
        code: 'VALIDATION_ERROR',
        suggestions: [
          `mesheryctl-axi design ${sub} id-1  # web, updated 2026-01-01`,
          `mesheryctl-axi design ${sub} id-2  # web, updated 2026-01-02`,
        ],
      });
    },
  );

  it('asks for the ID in connection view', async () => {
    mockMesheryctl({});

    await expect(connectionCommand(['view', 'minikube'])).rejects.toMatchObject({
      message: 'Several items match this name',
      code: 'VALIDATION_ERROR',
      suggestions: ['Pass the ID instead of the name'],
    });
  });

  it('does not take a quoted name in an error for a selection prompt', async () => {
    const name = 'Use the arrow keys to navigate';
    mockMesheryctl({}, { stdout: '', stderr: `Error: design "${name}" not found`, exitCode: 1 });
    mockServer('patterns', []);

    await expect(designCommand(['view', name])).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(urls).toHaveLength(0);
  });

  it('does not search when mesheryctl resolves the name or fails for another reason', async () => {
    mockMesheryctl({ kubernetes: K8S_MODEL }, { stdout: '', stderr: 'boom', exitCode: 1 });
    mockServer('models', []);

    expect(await modelCommand(['view', 'kubernetes'])).toContain('name: kubernetes');
    await expect(modelCommand(['view', 'other'])).rejects.toMatchObject({ code: 'UNKNOWN' });
    expect(urls).toHaveLength(0);
  });
});
