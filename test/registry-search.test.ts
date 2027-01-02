import { afterEach, describe, expect, it } from 'vitest';
import { componentCommand } from '../src/commands/component.js';
import { modelCommand } from '../src/commands/model.js';
import type { ResolvedMesheryAuth } from '../src/config.js';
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

const pod = {
  id: 'c1',
  displayName: 'Pod',
  component: { kind: 'Pod', version: 'v1' },
  model: { name: 'kubernetes', model: { version: 'v1.32.0' } },
};
const kubernetes = { id: 'm1', name: 'kubernetes', displayName: 'Kubernetes' };

/** Serve `body` for every Server API call and record the requested URLs. */
function serve(body: unknown): URL[] {
  const urls: URL[] = [];
  setServerAuth(fakeAuth);
  setServerFetcher(async (url) => {
    urls.push(new URL(url));
    return new Response(JSON.stringify(body), { status: 200 });
  });
  return urls;
}

afterEach(() => {
  setServerFetcher(undefined);
  setServerAuth(undefined);
});

describe('component list filters', () => {
  it('sends no filter when none is given', async () => {
    const urls = serve({ totalCount: 1, components: [pod] });
    await componentCommand(['list']);
    expect(urls[0].pathname).toBe('/api/registry/components');
    expect([...urls[0].searchParams.keys()]).toEqual(['page', 'pagesize']);
  });

  it('searches every model', async () => {
    const urls = serve({ totalCount: 1, components: [pod] });
    const out = await componentCommand(['list', '--search', ' Pod ']);
    expect(urls[0].pathname).toBe('/api/registry/components');
    expect(urls[0].searchParams.get('search')).toBe('Pod');
    expect(out).toContain('Pod,Pod,kubernetes,v1.32.0');
  });

  it('searches one model, with its name kept inside the path', async () => {
    const urls = serve({ totalCount: 1, components: [pod] });
    await componentCommand(['list', '--model', 'a/b c', '--search=Pod']);
    expect(urls[0].pathname).toBe('/api/registry/models/a%2Fb%20c/components');
    expect(urls[0].searchParams.get('search')).toBe('Pod');
  });

  it('keeps the filters in the next-page command', async () => {
    serve({ totalCount: 40, components: Array.from({ length: 5 }, () => pod) });
    const out = await componentCommand([
      'list',
      '--search',
      'Pod Security',
      '--model',
      'kubernetes',
      '--pagesize',
      '5',
    ]);
    expect(out).toContain(
      "mesheryctl-axi component list --page 2 --model kubernetes --search 'Pod Security' --pagesize 5",
    );
  });

  it('does not tell an agent to create a component when a filter matches nothing', async () => {
    serve({ totalCount: 0, components: [] });
    const out = await componentCommand(['list', '--search', 'nope']);
    expect(out).toContain('components: 0');
    expect(out).toContain('No component matches these filters');
    expect(out).not.toContain('create one');
  });

  it('does not claim that nothing matches past the last page', async () => {
    serve({ totalCount: 3, components: [] });
    const out = await componentCommand(['list', '--search', 'Pod', '--page', '9']);
    expect(out).not.toContain('No component matches');
    expect(out).not.toContain('create one');
  });

  it('suggests a command that still parses when the search starts with a dash', async () => {
    const urls = serve({ totalCount: 40, components: Array.from({ length: 10 }, () => pod) });
    const out = await componentCommand(['list', '--search=-x']);
    expect(urls[0].searchParams.get('search')).toBe('-x');
    expect(out).toContain('mesheryctl-axi component list --page 2 --search=-x');
  });

  it('still suggests creating one when the registry is empty', async () => {
    serve({ totalCount: 0, components: [] });
    expect(await componentCommand(['list'])).toContain('create one');
  });
});

describe('model list --search', () => {
  it('searches and keeps the search in the next-page command', async () => {
    const urls = serve({ totalCount: 12, models: Array.from({ length: 10 }, () => kubernetes) });
    const out = await modelCommand(['list', '--search', 'kube']);
    expect(urls[0].searchParams.get('search')).toBe('kube');
    expect(out).toContain('mesheryctl-axi model list --page 2 --search kube');
  });

  it('counts only the models that match', async () => {
    const urls = serve({ totalCount: 3, models: [kubernetes] });
    const out = await modelCommand(['list', '--count', '--search', 'kube']);
    expect(urls[0].searchParams.get('search')).toBe('kube');
    expect(out).toContain('total: 3');
  });

  it.each([[['list', '--search', 'nope']], [['list', '--count', '--search', 'nope']]])(
    'does not tell an agent to create a model when nothing matches: %j',
    async (args) => {
      serve({ totalCount: 0, models: [] });
      const out = await modelCommand(args);
      expect(out).toContain('No model matches these filters');
      expect(out).not.toContain('create one');
    },
  );
});

describe('filter validation', () => {
  it.each([
    ['component', componentCommand, ['list', '--search']],
    ['component', componentCommand, ['list', '--search', '  ']],
    ['component', componentCommand, ['list', '--search', '--model', 'kubernetes']],
    ['component', componentCommand, ['list', '--model=']],
    ['component', componentCommand, ['list', 'Pod']],
    ['component', componentCommand, ['view', 'Pod', '--search', 'x']],
    ['model', modelCommand, ['list', '--search=']],
    ['model', modelCommand, ['list', '--count', '--search']],
    ['model', modelCommand, ['list', '--model', 'kubernetes']],
  ])('%s %#: rejects bad input before calling the server', async (_name, command, args) => {
    const urls = serve({ totalCount: 0 });
    await expect(command(args)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(urls).toEqual([]);
  });
});
