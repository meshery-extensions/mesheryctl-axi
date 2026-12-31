import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { main } from '../src/cli.js';
import { componentCommand } from '../src/commands/component.js';
import { connectionCommand } from '../src/commands/connection.js';
import { designCommand } from '../src/commands/design.js';
import { modelCommand } from '../src/commands/model.js';
import { systemCommand } from '../src/commands/system.js';
import type { ResolvedMesheryAuth } from '../src/config.js';
import { AxiError, mapMesheryctlError } from '../src/errors.js';
import { setMesheryctlRunner, type ExecResult } from '../src/mesheryctl.js';
import { API } from '../src/paths.js';
import { setServerAuth, setServerFetcher } from '../src/server.js';

function ok(stdout: string): ExecResult {
  return { stdout, stderr: '', exitCode: 0 };
}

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

describe('connection list via Server API', () => {
  it('hits api/integrations/connections and never spawns list --output-format', async () => {
    setServerAuth(fakeAuth);
    let calledUrl = '';
    setServerFetcher(async (url) => {
      calledUrl = url;
      return jsonResponse({
        connections: [
          {
            id: 'c1',
            name: 'k8s',
            status: 'CONNECTED',
            kind: 'kubernetes',
            type: 'platform',
          },
        ],
        total_count: 1,
      });
    });
    setMesheryctlRunner(async () => {
      throw new Error('mesheryctl should not be called for connection list');
    });

    const out = await connectionCommand(['list']);
    expect(calledUrl).toContain(API.connections);
    expect(calledUrl).toContain('page=');
    expect(calledUrl).toContain('pagesize=');
    expect(out).toContain('connections');
    expect(out).toContain('c1');
    expect(out).toContain('count: 1');
    expect(out).toContain('total: 1');
    expect(out).toContain('status:');
    expect(out).toContain('connected: 1');
    expect(out).toMatch(/help\[\d+\]:/);
  });

  it('uses source status aggregates and supports current camelCase metadata', async () => {
    setServerAuth(fakeAuth);
    setServerFetcher(async () =>
      jsonResponse({
        connections: [
          { id: 'c1', name: 'one', status: 'CONNECTED' },
          { id: 'c2', name: 'two', status: 'DISCOVERED' },
        ],
        totalCount: 8,
        statusSummary: { connected: 6, discovered: 2 },
      }),
    );

    const out = await connectionCommand(['list']);
    expect(out).toContain('count: 2');
    expect(out).toContain('total: 8');
    expect(out).toContain('connected: 6');
    expect(out).toContain('discovered: 2');
  });

  it('falls back to row statuses when a source summary mixes valid and invalid entries', async () => {
    setServerAuth(fakeAuth);
    setServerFetcher(async () =>
      jsonResponse({
        connections: [
          { id: 'c1', status: 'CONNECTED' },
          { id: 'c2', status: 'CONNECTED' },
        ],
        statusSummary: { connected: 6, bogus: 'n/a' },
      }),
    );

    const out = await connectionCommand(['list']);
    expect(out).toContain('status:\n  connected: 2');
  });

  it('falls back to row statuses when a source summary has non-numeric counts', async () => {
    setServerAuth(fakeAuth);
    setServerFetcher(async () =>
      jsonResponse({
        connections: [
          { id: 'c1', status: 'CONNECTED' },
          { id: 'c2', status: 'DISCOVERED' },
        ],
        statusSummary: { connected: true, discovered: null },
      }),
    );

    const out = await connectionCommand(['list']);
    expect(out).toContain('status:\n  connected: 1\n  discovered: 1');
  });

  it('falls back to row statuses when a source summary has fractional counts', async () => {
    setServerAuth(fakeAuth);
    setServerFetcher(async () =>
      jsonResponse({
        connections: [{ id: 'c1', status: 'CONNECTED' }],
        statusSummary: { connected: 1.5 },
      }),
    );

    const out = await connectionCommand(['list']);
    expect(out).toContain('status:\n  connected: 1');
  });

  it('falls back to row statuses when a source summary is empty', async () => {
    setServerAuth(fakeAuth);
    setServerFetcher(async () =>
      jsonResponse({
        connections: [
          { id: 'c1', status: 'CONNECTED' },
          { id: 'c2', status: 'connected' },
        ],
        statusSummary: {},
      }),
    );

    const out = await connectionCommand(['list']);
    expect(out).toContain('status:\n  connected: 2');
  });

  it('limits columns with --fields and expands the known schema with --full', async () => {
    setServerAuth(fakeAuth);
    setServerFetcher(async () =>
      jsonResponse({
        connections: [
          {
            id: 'c1',
            name: 'k8s',
            status: 'connected',
            kind: 'kubernetes',
            type: 'platform',
            createdAt: '2026-09-18',
            updatedAt: '2026-09-19',
          },
        ],
        totalCount: 1,
      }),
    );

    const selected = await connectionCommand(['list', '--fields', 'id,name']);
    expect(selected).toContain('connections[1]{id,name}');
    expect(selected).not.toContain('{id,name,status,kind,type}');

    const full = await connectionCommand(['list', '--full']);
    expect(full).toContain('created');
    expect(full).toContain('updated');
  });

  it('rejects unknown fields before making a request and lists valid fields', async () => {
    let fetched = false;
    setServerFetcher(async () => {
      fetched = true;
      return jsonResponse({ connections: [] });
    });

    await expect(connectionCommand(['list', '--fields', 'bogus'])).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      suggestions: [expect.stringContaining('id, name, status, kind, type')],
    });
    expect(fetched).toBe(false);
  });

  it('forwards repeatable long and short connection filters', async () => {
    setServerAuth(fakeAuth);
    let calledUrl = '';
    setServerFetcher(async (url) => {
      calledUrl = url;
      return jsonResponse({ connections: [], totalCount: 0 });
    });

    await connectionCommand([
      'list',
      '--kind',
      'kubernetes',
      '-k=meshery',
      '-s',
      'connected,discovered',
    ]);

    const query = new URL(calledUrl).searchParams;
    expect(query.getAll('kind')).toEqual(['kubernetes', 'meshery']);
    expect(query.getAll('status')).toEqual(['connected', 'discovered']);
  });

  it.each([
    ['missing --kind value', ['--kind']],
    ['missing --status value', ['--status']],
    ['missing -k value', ['-k']],
    ['missing -s value', ['-s']],
    ['empty --kind= value', ['--kind=']],
    ['empty --status= value', ['--status=']],
    ['empty -k= value', ['-k=']],
    ['empty -s= value', ['-s=']],
    ['whitespace-only --kind value', ['--kind', '   ']],
    ['comma-only --status value', ['--status', ',,']],
    ['--kind followed by --status', ['--kind', '--status', 'connected']],
    ['--status followed by --kind', ['--status', '--kind', 'kubernetes']],
  ])('rejects %s before making an API request', async (_label, filterArgs) => {
    setServerAuth(fakeAuth);
    let called = false;
    setServerFetcher(async () => {
      called = true;
      return jsonResponse({ connections: [], totalCount: 0 });
    });

    await expect(connectionCommand(['list', ...filterArgs])).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    expect(called).toBe(false);
  });

  it('suggests the next page only when a full page has more results', async () => {
    setServerAuth(fakeAuth);
    setServerFetcher(async () =>
      jsonResponse({
        connections: Array.from({ length: 2 }, (_, index) => ({
          id: `c${index}`,
          name: `connection-${index}`,
        })),
        totalCount: 3,
      }),
    );

    const out = await connectionCommand(['list', '--pagesize', '2', '--kind', 'kubernetes']);
    expect(out).toContain('mesheryctl-axi connection list --page 2 --pagesize 2 --kind kubernetes');
  });

  it('definitive empty state', async () => {
    setServerAuth(fakeAuth);
    setServerFetcher(async () => jsonResponse({ connections: [], total_count: 0 }));
    const out = await connectionCommand(['list']);
    expect(out).toContain('connections: 0');
    expect(out).toMatch(/help\[\d+\]:/);
  });

  it('rejects unknown flags', async () => {
    await expect(connectionCommand(['list', '--nope'])).rejects.toBeInstanceOf(AxiError);
  });

  it.each(['missing-conn', '11111111-1111-4111-8111-111111111111'])(
    'view reports NOT_FOUND for missing connection %s',
    async (ref) => {
      const diagnostic = `No connection(s) found for the given name or ID: ${ref}`;
      setMesheryctlRunner(async () => ok(`${diagnostic}\n`));
      await expect(connectionCommand(['view', ref])).rejects.toMatchObject({
        message: diagnostic,
        code: 'NOT_FOUND',
        suggestions: ['mesheryctl-axi connection list'],
      });
    },
  );

  it('view keeps UNKNOWN for other non-JSON output', async () => {
    setMesheryctlRunner(async () => ok('something unexpected\n'));
    await expect(connectionCommand(['view', 'c1'])).rejects.toMatchObject({ code: 'UNKNOWN' });
  });

  it('view uses mesheryctl connection view --output-format json (not exp)', async () => {
    setMesheryctlRunner(async (_bin, args) => {
      expect(args).toEqual(['connection', 'view', 'c1', '--output-format', 'json']);
      expect(args).not.toContain('exp');
      return ok(
        JSON.stringify({
          id: 'c1',
          name: 'k8s',
          status: 'connected',
          kind: 'kubernetes',
        }),
      );
    });
    const out = await connectionCommand(['view', 'c1']);
    expect(out).toContain('connection');
    expect(out).toMatch(/help\[\d+\]:/);
  });

  it('applies --fields to view and accepts flags before the id', async () => {
    setMesheryctlRunner(async (_bin, args) => {
      expect(args).toEqual(['connection', 'view', 'c1', '--output-format', 'json']);
      return ok(JSON.stringify({ id: 'c1', name: 'k8s', kind: 'kubernetes' }));
    });

    const out = await connectionCommand(['view', '--fields', 'id,name', 'c1']);
    expect(out).toContain('connection:');
    expect(out).toContain('id: c1');
    expect(out).toContain('name: k8s');
    expect(out).not.toContain('kind: kubernetes');
  });
});

describe('list pagination validation', () => {
  it.each([
    ['connection', connectionCommand],
    ['design', designCommand],
    ['model', modelCommand],
    ['component', componentCommand],
  ] as const)('rejects invalid %s pagination before fetching', async (_name, command) => {
    let fetched = false;
    setServerFetcher(async () => {
      fetched = true;
      return jsonResponse({});
    });

    await expect(command(['list', '--page', '2oops'])).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    await expect(command(['list', '--pagesize='])).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    expect(fetched).toBe(false);
  });
});

describe('design view', () => {
  const id = '3817ec9a-1d83-4f6f-9154-0fd4408ba9f0';

  it.each([['--id', id], [`--id=${id}`], ['--id', id.replaceAll('-', '')]])(
    'fetches a design by ID without listing designs (case %#)',
    async (...args) => {
      const calls: string[][] = [];
      setServerAuth(fakeAuth);
      setServerFetcher(async (url) => {
        calls.push([url]);
        return jsonResponse({});
      });
      setMesheryctlRunner(async (_bin, argv) => {
        calls.push(argv);
        return ok(JSON.stringify({ id, name: 'my-app' }));
      });

      const out = await designCommand(['view', ...args, '--fields', 'name']);
      expect(calls).toEqual([['design', 'view', '--id', args[1] ?? id, '--output-format', 'json']]);
      expect(out).toContain('name: my-app');
      expect(out).not.toContain(id);
    },
  );

  it('recommends a compatible build when mesheryctl v1.0.88 rejects --id', async () => {
    setMesheryctlRunner(async () => ({
      stdout: '',
      stderr: 'Error: unknown flag: --id\n',
      exitCode: 1,
    }));

    await expect(designCommand(['view', '--id', id])).rejects.toMatchObject({
      code: 'MESHERYCTL_INCOMPATIBLE',
      suggestions: expect.arrayContaining([
        expect.stringContaining('v1.0.89'),
        expect.stringMatching(/MESHERYCTL_BIN.*design view --help.*--id/),
      ]),
    });
  });

  it.each([
    ['my-app', '--id', id],
    [`--id=${id}`, '--', 'my-app'],
    ['--id', id, '--id', id],
    ['--id'],
    ['--id='],
    ['--id', '3817ec9a'],
    ['--id', '00000000-0000-0000-0000-000000000000'],
  ])('rejects invalid design view arguments before any lookup (case %#)', async (...args) => {
    setServerAuth(fakeAuth);
    setMesheryctlRunner(async () => {
      throw new Error('unexpected mesheryctl call');
    });
    setServerFetcher(async () => {
      throw new Error('unexpected server request');
    });
    await expect(designCommand(['view', ...args])).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
  });

  it.each(['my-app', '3817ec9a', '--id'])('preserves positional lookup for %s', async (name) => {
    setMesheryctlRunner(async (_bin, argv) => {
      expect(argv).toEqual(
        name === '--id'
          ? ['design', 'view', '--output-format', 'json', '--', name]
          : ['design', 'view', name, '--output-format', 'json'],
      );
      return ok(JSON.stringify({ id, name }));
    });
    expect(await designCommand(['view', '--', name])).toContain(id);
  });
});

describe('design content', () => {
  const yaml =
    '# stored design\nname: inner\ndescription: |\n  first\n  second\ncomponents:\n  - displayName: web\nrelationships: []\n';
  const document = {
    name: 'inner',
    description: 'first\nsecond\n',
    components: [{ displayName: 'web' }],
    relationships: [],
  };

  it('returns the stored YAML verbatim by default', async () => {
    setMesheryctlRunner(async () => ok(JSON.stringify({ name: 'outer', patternFile: yaml })));
    expect(await designCommand(['content', 'outer'])).toBe(yaml);
  });

  it('converts a design stored as JSON to YAML by default', async () => {
    // Quoted scalars must keep their type for YAML 1.1 readers such as Go's.
    const stored = { ...document, version: '1.10', metadata: { enabled: 'on', port: 80 } };
    setMesheryctlRunner(async () =>
      ok(JSON.stringify({ name: 'outer', patternFile: JSON.stringify(stored) })),
    );
    for (const args of [
      ['content', 'outer'],
      ['content', 'outer', '--format', 'yaml'],
    ]) {
      const out = await designCommand(args);
      expect(() => JSON.parse(out)).toThrow();
      expect(out).toContain('name: inner\n');
      expect(parseYaml(out)).toEqual(stored);
      expect(parseYaml(out, { version: '1.1' })).toEqual(stored);
    }
  });

  it('keeps the default YAML for a literal --format=json design name', async () => {
    setMesheryctlRunner(async (_bin, args) => {
      expect(args).toEqual(['design', 'view', '--output-format', 'json', '--', '--format=json']);
      return ok(JSON.stringify({ name: '--format=json', patternFile: yaml }));
    });
    expect(await designCommand(['content', '--', '--format=json'])).toBe(yaml);
  });

  it('honors an explicit format before a literal design name', async () => {
    setMesheryctlRunner(async () =>
      ok(JSON.stringify({ name: '--format=yaml', patternFile: yaml })),
    );
    const out = await designCommand(['content', '--format', 'json', '--', '--format=yaml']);
    expect(JSON.parse(out)).toEqual(document);
  });

  it.each([
    ['stored YAML', { patternFile: yaml }],
    ['stored JSON under the legacy field name', { pattern_file: JSON.stringify(document) }],
  ] as const)('returns the complete document as JSON for %s', async (_label, fields) => {
    setMesheryctlRunner(async (_bin, args) => {
      expect(args).toEqual(['design', 'view', 'outer', '--output-format', 'json']);
      return ok(JSON.stringify({ name: 'outer', ...fields }));
    });
    const out = await designCommand(['content', 'outer', '--format', 'json']);
    expect(JSON.parse(out)).toEqual(document);
  });

  it.each([undefined, '', 42, 'name: [', '[]'])(
    'rejects unreadable patternFile %s',
    async (patternFile) => {
      setMesheryctlRunner(async () => ok(JSON.stringify({ name: 'outer', patternFile })));
      await expect(designCommand(['content', 'outer'])).rejects.toBeInstanceOf(AxiError);
    },
  );

  it.each(['{', '[null]'])('rejects an invalid design record %s', async (stdout) => {
    setMesheryctlRunner(async () => ok(stdout));
    await expect(designCommand(['content', 'outer'])).rejects.toBeInstanceOf(AxiError);
  });
});

describe('model content is never TOON', () => {
  it('preserves YAML when stderr contains a warning', async () => {
    const yaml = '# model\nname: kubernetes\ndescription: |\n  first\n  second\n';
    setMesheryctlRunner(async () => ({ ...ok(yaml), stderr: 'warning: update available' }));
    expect(await modelCommand(['content', 'kubernetes', '--format', 'yaml'])).toBe(yaml);
  });

  it.each(['view', 'content'])(
    'does not infer a missing model from blank %s output',
    async (action) => {
      setMesheryctlRunner(async () => ({ ...ok(' \n'), stderr: 'warning: update available' }));
      await expect(modelCommand([action, 'demo'])).rejects.toMatchObject({ code: 'UNKNOWN' });
    },
  );

  it('keeps the subprocess error when content fails with partial stdout', async () => {
    setMesheryctlRunner(async () => ({ stdout: '{', stderr: 'HTTP 401', exitCode: 1 }));
    await expect(modelCommand(['content', 'demo'])).rejects.toMatchObject({
      code: 'AUTH_REQUIRED',
    });
  });

  it('returns JSON content verbatim', async () => {
    const json = '{\n  "name": "kubernetes",\n  "version": "v1.0.0"\n}\n';
    setMesheryctlRunner(async (_bin, args) => {
      expect(args).toEqual(['model', 'view', 'kubernetes', '--output-format', 'json']);
      return ok(json);
    });
    const out = await modelCommand(['content', 'kubernetes', '--format', 'json']);
    expect(out).toBe(json);
  });
});

describe('list commands use Server API (no --output-format spawn)', () => {
  it('design list', async () => {
    setServerAuth(fakeAuth);
    setServerFetcher(async (url) => {
      expect(url).toContain(API.designs);
      expect(url).not.toContain('output-format');
      return jsonResponse({ patterns: [], total_count: 0 });
    });
    setMesheryctlRunner(async () => {
      throw new Error('should not spawn mesheryctl for design list');
    });
    const out = await designCommand(['list']);
    expect(out).toContain('count: 0');
    expect(out).toContain('total: 0');
    expect(out).toContain('designs: 0');
    expect(out).toMatch(/help\[\d+\]:/);
  });

  it('design list maps the server-canonical userId key', async () => {
    setServerAuth(fakeAuth);
    setServerFetcher(async () =>
      jsonResponse({
        patterns: [
          {
            id: 'd1',
            name: 'sock-shop',
            userId: 'owner-1',
            visibility: 'private',
            createdAt: '2026-09-10T14:22:01Z',
            updatedAt: '2026-09-17T09:11:44Z',
          },
        ],
        totalCount: 1,
      }),
    );
    const out = await designCommand(['list']);
    expect(out).toContain('sock-shop,owner-1,');
    expect(out).not.toContain(',null,');
  });

  it('model list', async () => {
    setServerAuth(fakeAuth);
    setServerFetcher(async (url) => {
      expect(url).toContain(API.models);
      return jsonResponse({ models: [], total_count: 0 });
    });
    const out = await modelCommand(['list']);
    expect(out).toContain('count: 0');
    expect(out).toContain('models: 0');
  });

  it('model list --count prints only the total', async () => {
    setServerAuth(fakeAuth);
    setServerFetcher(async (url) => {
      const query = new URL(url).searchParams;
      expect([query.get('page'), query.get('pagesize')]).toEqual(['0', '1']);
      return jsonResponse({ models: [{ name: 'kubernetes' }], total_count: 312 });
    });
    const out = await modelCommand(['list', '--count']);
    expect(out).toContain('total: 312');
    expect(out).not.toContain('kubernetes');
    expect(out).not.toContain('models[');
    expect(out).toContain('help[');
  });

  it('model list rejects --count with a value', async () => {
    let requests = 0;
    setServerFetcher(async () => {
      requests++;
      return jsonResponse({ models: [], total_count: 0 });
    });
    for (const flag of ['--count=true', '--count=false', '--count=']) {
      await expect(modelCommand(['list', flag])).rejects.toMatchObject({
        code: 'VALIDATION_ERROR',
      });
    }
    expect(requests).toBe(0);
  });

  it('model list --count fails when the server reports no total', async () => {
    setServerAuth(fakeAuth);
    setServerFetcher(async () => jsonResponse({ models: [] }));
    await expect(modelCommand(['list', '--count'])).rejects.toMatchObject({ code: 'UNKNOWN' });
  });

  it('model list reports the installed release version instead of the definition schema version', async () => {
    setServerAuth(fakeAuth);
    setServerFetcher(async () =>
      jsonResponse({
        models: [
          {
            name: 'infisical-operator',
            version: 'v1.0.0',
            model: { version: 'v0.11.12' },
          },
        ],
        totalCount: 1,
      }),
    );

    const out = await modelCommand(['list', '--fields', 'name,version']);
    expect(out).toContain('models[1]{name,version}');
    expect(out).toContain('infisical-operator,v0.11.12');
    expect(out).not.toContain('infisical-operator,v1.0.0');
  });

  it.each(['', '   '])(
    'model list falls back to the definition schema version when the release version is blank',
    async (releaseVersion) => {
      setServerAuth(fakeAuth);
      setServerFetcher(async () =>
        jsonResponse({
          models: [
            {
              name: 'infisical-operator',
              version: 'v1.0.0',
              model: { version: releaseVersion },
            },
          ],
          totalCount: 1,
        }),
      );

      const out = await modelCommand(['list', '--fields', 'name,version']);
      expect(out).toContain('infisical-operator,v1.0.0');
    },
  );

  it('model list uses a usable legacy-cased release version when version is blank', async () => {
    setServerAuth(fakeAuth);
    setServerFetcher(async () =>
      jsonResponse({
        models: [
          {
            name: 'infisical-operator',
            version: 'v1.0.0',
            model: { version: '', Version: ' v0.11.12 ' },
          },
        ],
        totalCount: 1,
      }),
    );

    const out = await modelCommand(['list', '--fields', 'name,version']);
    expect(out).toContain('infisical-operator,v0.11.12');
    expect(out).not.toContain('infisical-operator,v1.0.0');
  });

  it('model list trims a padded release version', async () => {
    setServerAuth(fakeAuth);
    setServerFetcher(async () =>
      jsonResponse({
        models: [
          {
            name: 'infisical-operator',
            version: 'v1.0.0',
            model: { version: ' v0.11.12 ' },
          },
        ],
        totalCount: 1,
      }),
    );

    const out = await modelCommand(['list', '--fields', 'name,version']);
    expect(out).toContain('infisical-operator,v0.11.12');
  });

  it('model list falls back to the definition schema version for a non-string release version', async () => {
    setServerAuth(fakeAuth);
    setServerFetcher(async () =>
      jsonResponse({
        models: [
          {
            name: 'infisical-operator',
            version: 'v1.0.0',
            model: { version: 11 },
          },
        ],
        totalCount: 1,
      }),
    );

    const out = await modelCommand(['list', '--fields', 'name,version']);
    expect(out).toContain('infisical-operator,v1.0.0');
  });

  it('model view shows who registered the model, not the whole registrant record', async () => {
    const registrant = {
      id: 'f5995382-6fb7-9cff-002a-4a471cbd0c7e',
      name: 'Artifact Hub',
      type: 'registry',
      kind: 'artifacthub',
      status: 'registered',
    };
    setMesheryctlRunner(async () => ok(JSON.stringify({ name: 'karpenter', registrant })));
    const out = await modelCommand(['view', 'karpenter']);
    expect(out).toContain('registrant: Artifact Hub');
    expect(out).not.toContain(registrant.id);
  });

  it.each([
    [{ name: '', kind: 'artifacthub' }, 'registrant: artifacthub'],
    ['Artifact Hub', 'registrant: Artifact Hub'],
  ])('model view reads the registrant %j', async (registrant, expected) => {
    setMesheryctlRunner(async () => ok(JSON.stringify({ name: 'karpenter', registrant })));
    expect(await modelCommand(['view', 'karpenter'])).toContain(expected);
  });

  it('model view reports the installed release version instead of the definition schema version', async () => {
    setMesheryctlRunner(async (_bin, args) => {
      expect(args).toEqual(['model', 'view', 'infisical-operator', '--output-format', 'json']);
      return ok(
        JSON.stringify({
          name: 'infisical-operator',
          version: 'v1.0.0',
          model: { version: 'v0.11.12' },
        }),
      );
    });

    const out = await modelCommand(['view', 'infisical-operator', '--fields', 'name,version']);
    expect(out).toContain('name: infisical-operator');
    expect(out).toContain('version: v0.11.12');
    expect(out).not.toContain('version: v1.0.0');
  });

  it.each(['', '   '])(
    'model view falls back to the definition schema version when the release version is blank',
    async (releaseVersion) => {
      setMesheryctlRunner(async (_bin, args) => {
        expect(args).toEqual(['model', 'view', 'infisical-operator', '--output-format', 'json']);
        return ok(
          JSON.stringify({
            name: 'infisical-operator',
            version: 'v1.0.0',
            model: { version: releaseVersion },
          }),
        );
      });

      const out = await modelCommand(['view', 'infisical-operator', '--fields', 'name,version']);
      expect(out).toContain('version: v1.0.0');
    },
  );

  it('model view uses a usable legacy-cased release version when version is blank', async () => {
    setMesheryctlRunner(async () =>
      ok(
        JSON.stringify({
          name: 'infisical-operator',
          version: 'v1.0.0',
          model: { version: '   ', Version: ' v0.11.12 ' },
        }),
      ),
    );

    const out = await modelCommand(['view', 'infisical-operator', '--fields', 'name,version']);
    expect(out).toContain('version: v0.11.12');
    expect(out).not.toContain('version: v1.0.0');
  });

  it('model view trims a padded release version', async () => {
    setMesheryctlRunner(async () =>
      ok(
        JSON.stringify({
          name: 'infisical-operator',
          version: 'v1.0.0',
          model: { version: ' v0.11.12 ' },
        }),
      ),
    );

    const out = await modelCommand(['view', 'infisical-operator', '--fields', 'name,version']);
    expect(out).toContain('version: v0.11.12');
  });

  it('model view falls back to the definition schema version for a non-string release version', async () => {
    setMesheryctlRunner(async () =>
      ok(
        JSON.stringify({
          name: 'infisical-operator',
          version: 'v1.0.0',
          model: { version: 11 },
        }),
      ),
    );

    const out = await modelCommand(['view', 'infisical-operator', '--fields', 'name,version']);
    expect(out).toContain('version: v1.0.0');
  });

  it('component list', async () => {
    setServerAuth(fakeAuth);
    setServerFetcher(async (url) => {
      expect(url).toContain(API.components);
      return jsonResponse({ components: [], total_count: 0 });
    });
    const out = await componentCommand(['list']);
    expect(out).toContain('count: 0');
    expect(out).toContain('components: 0');
  });

  it('component list normalizes kind, model, and version from component definitions', async () => {
    setServerAuth(fakeAuth);
    setServerFetcher(async () =>
      jsonResponse({
        components: [
          {
            displayName: 'Infisical Secret',
            model: {
              name: 'infisical-operator',
              version: 'v1.0.0',
              model: {
                version: 'v0.11.12',
              },
            },
            component: {
              kind: 'InfisicalSecret',
              version: 'secrets.infisical.com/v1alpha1',
            },
          },
        ],
        total_count: 1,
      }),
    );
    const out = await componentCommand(['list']);
    expect(out).toContain('count: 1');
    expect(out).toContain('Infisical Secret');
    expect(out).toContain('InfisicalSecret');
    expect(out).toContain('infisical-operator');
    expect(out).toContain('v0.11.12');
    expect(out).not.toContain(',null,');
  });

  it('component list --full explicitly populates api_version in expanded output', async () => {
    setServerAuth(fakeAuth);
    setServerFetcher(async () =>
      jsonResponse({
        components: [
          {
            displayName: 'Infisical Secret',
            model: {
              name: 'infisical-operator',
              version: 'v1.0.0',
              model: {
                version: 'v0.11.12',
              },
            },
            component: {
              kind: 'InfisicalSecret',
              version: 'secrets.infisical.com/v1alpha1',
            },
          },
        ],
        total_count: 1,
      }),
    );
    const out = await componentCommand(['list', '--full']);
    expect(out).toContain('count: 1');
    expect(out).toContain('components[1]{name,kind,model,version,api_version}:');
    expect(out).toContain(
      'Infisical Secret,InfisicalSecret,infisical-operator,v0.11.12,secrets.infisical.com/v1alpha1',
    );
    expect(out).not.toContain(',null');
  });

  it('component list falls back to top-level kind, api_version, and version for legacy schemas', async () => {
    setServerAuth(fakeAuth);
    setServerFetcher(async () =>
      jsonResponse({
        components: [
          {
            name: 'Pod',
            kind: 'Pod',
            model: 'kubernetes',
            version: 'v1.25.2',
            apiVersion: 'v1',
          },
        ],
        total_count: 1,
      }),
    );
    const out = await componentCommand(['list', '--full']);
    expect(out).toContain('count: 1');
    expect(out).toContain('components[1]{name,kind,model,version,api_version}:');
    expect(out).toContain('Pod,Pod,kubernetes,v1.25.2,v1');
    expect(out).not.toContain(',null');
  });
});

describe('component view', () => {
  it('normalizes kind, api_version, and version with --full', async () => {
    const rawComponent = JSON.stringify({
      id: 'fda1c4e7-14ae-4435-8236-adfb9cea0395',
      schemaVersion: 'components.meshery.io/v1beta1',
      version: 'v1.0.0',
      displayName: 'Infisical Secret',
      model: {
        name: 'infisical-operator',
        version: 'v1.0.0',
        model: {
          version: 'v0.11.12',
        },
      },
      component: {
        kind: 'InfisicalSecret',
        version: 'secrets.infisical.com/v1alpha1',
      },
    });

    setMesheryctlRunner(async (_bin, args) => {
      expect(args).toEqual(['component', 'view', 'Infisical Secret', '--output-format', 'json']);
      return ok(rawComponent);
    });

    const out = await componentCommand(['view', 'Infisical Secret', '--full']);
    expect(out).toContain('component:');
    expect(out).toContain('name: Infisical Secret');
    expect(out).toContain('kind: InfisicalSecret');
    expect(out).toContain('model: infisical-operator');
    expect(out).toContain('version: v0.11.12');
    expect(out).toContain('api_version: secrets.infisical.com/v1alpha1');
    expect(out).not.toContain('kind: null');
    expect(out).not.toContain('api_version: null');
  });

  it('falls back to top-level kind, api_version, and version for legacy schemas', async () => {
    const rawComponent = JSON.stringify({
      id: 'fda1c4e7-14ae-4435-8236-adfb9cea0395',
      name: 'Pod',
      kind: 'Pod',
      model: 'kubernetes',
      version: 'v1.25.2',
      api_version: 'v1',
    });

    setMesheryctlRunner(async (_bin, args) => {
      expect(args).toEqual(['component', 'view', 'Pod', '--output-format', 'json']);
      return ok(rawComponent);
    });

    const out = await componentCommand(['view', 'Pod', '--full']);
    expect(out).toContain('component:');
    expect(out).toContain('name: Pod');
    expect(out).toContain('kind: Pod');
    expect(out).toContain('model: kubernetes');
    expect(out).toContain('version: v1.25.2');
    expect(out).toContain('api_version: v1');
    expect(out).not.toContain('kind: null');
    expect(out).not.toContain('api_version: null');
  });
});

describe('system status/context', () => {
  async function withTempConfig(
    tokenContent: Record<string, unknown>,
    fn: () => Promise<void>,
  ): Promise<void> {
    const dir = await mkdtemp(join(tmpdir(), 'axi-'));
    const prevEnv = process.env['MESHERY_CONFIG'];
    try {
      const tokenPath = join(dir, 'auth.json');
      const configPath = join(dir, 'config.yaml');
      await writeFile(tokenPath, JSON.stringify(tokenContent), 'utf8');
      await writeFile(
        configPath,
        `current-context: local\ncontexts:\n  local:\n    endpoint: http://localhost:9081\n    token: default\ntokens:\n  - name: default\n    location: ${JSON.stringify(tokenPath)}\n`,
        'utf8',
      );
      process.env['MESHERY_CONFIG'] = configPath;
      await fn();
    } finally {
      if (prevEnv !== undefined) {
        process.env['MESHERY_CONFIG'] = prevEnv;
      } else {
        delete process.env['MESHERY_CONFIG'];
      }
      await rm(dir, { recursive: true, force: true });
    }
  }

  it('status probes /api/system/version without mesheryctl --output-format', async () => {
    setServerAuth(fakeAuth);
    setServerFetcher(async (url) => {
      expect(url).toContain(API.version);
      return jsonResponse({ build: 'v0.8.0' });
    });
    setMesheryctlRunner(async () => {
      throw new Error('system status must not spawn mesheryctl');
    });
    const out = await systemCommand(['status']);
    expect(out).toContain('system_status');
    expect(out).toContain('running');
    expect(out).toMatch(/help\[\d+\]:/);
  });

  it('status resolves provider directly from token file (Issue #73 Local provider)', async () => {
    await withTempConfig({ 'meshery-provider': 'Local', token: '' }, async () => {
      let providerEndpointCalled = false;
      setServerFetcher(async (url) => {
        if (url.includes(API.version)) {
          return jsonResponse({ build: 'v1.0.71' });
        }
        if (url.includes(API.provider)) {
          providerEndpointCalled = true;
          return jsonResponse({ provider: 'Remote' });
        }
        return jsonResponse({});
      });

      const out = await systemCommand(['status']);
      expect(out).toContain('system_status');
      expect(out).toContain('provider: Local');
      expect(out).not.toContain('provider: null');
      expect(providerEndpointCalled).toBe(false);
    });
  });

  it('status falls back to server probe and forwards auth cookie when token file has no provider', async () => {
    await withTempConfig({ token: 'valid-token' }, async () => {
      let providerCalled = false;
      let sentCookie: string | null = null;
      setServerFetcher(async (url, init) => {
        if (url.includes(API.version)) {
          return jsonResponse({ build: 'v1.0.71' });
        }
        if (url.includes(API.provider)) {
          providerCalled = true;
          sentCookie = ((init?.headers as Record<string, string>) ?? {})['Cookie'] ?? null;
          return jsonResponse({ provider: 'Local' });
        }
        return jsonResponse({});
      });

      const out = await systemCommand(['status']);
      expect(out).toContain('system_status');
      expect(out).toContain('provider: Local');
      expect(out).not.toContain('provider: null');
      expect(providerCalled).toBe(true);
      expect(sentCookie).toContain('token=valid-token');
    });
  });

  it('status falls back to explicit state rather than raw null when provider cannot be determined', async () => {
    await withTempConfig({ token: 'valid-token' }, async () => {
      let providerCalled = false;
      setServerFetcher(async (url) => {
        if (url.includes(API.version)) {
          return jsonResponse({ build: 'v1.0.71' });
        }
        if (url.includes(API.provider)) {
          providerCalled = true;
          throw new Error('provider endpoint unavailable');
        }
        return jsonResponse({});
      });

      const out = await systemCommand(['status']);
      expect(out).toContain('system_status');
      expect(out).toContain('provider: Unknown');
      expect(out).not.toContain('provider: null');
      expect(providerCalled).toBe(true);
    });
  });

  it('status falls back to Unknown when provider request exceeds timeout', async () => {
    await withTempConfig({ token: 'valid-token' }, async () => {
      setServerFetcher(async (url) => {
        if (url.includes(API.version)) {
          return jsonResponse({ build: 'v1.0.71' });
        }
        if (url.includes(API.provider)) {
          // Delay longer than 3000ms race timeout
          await new Promise((resolve) => setTimeout(resolve, 3100));
          return jsonResponse({ provider: 'Local' });
        }
        return jsonResponse({});
      });

      const out = await systemCommand(['status']);
      expect(out).toContain('system_status');
      expect(out).toContain('provider: Unknown');
      expect(out).not.toContain('provider: null');
    });
  }, 10000);

  it('context reads config auth (structured)', async () => {
    setServerAuth(fakeAuth);
    await expect(systemCommand(['context', '--bogus'])).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
  });
});

describe('MESHERYCTL_INCOMPATIBLE', () => {
  it('maps unknown flag to MESHERYCTL_INCOMPATIBLE', () => {
    const err = mapMesheryctlError('Error: unknown flag: --output-format', 1);
    expect(err).toBeInstanceOf(AxiError);
    expect(err.code).toBe('MESHERYCTL_INCOMPATIBLE');
    expect(err.suggestions.join(' ')).toMatch(/v1\.0\.69/);
  });

  it('maps unknown command similarly', () => {
    const err = mapMesheryctlError('Error: unknown command "exp"', 1);
    expect(err.code).toBe('MESHERYCTL_INCOMPATIBLE');
  });
});

describe('mapMesheryctlError deprecation warnings', () => {
  const warning =
    'DEPRECATION: provider "None" in ~/.meshery/config.yaml is the legacy alias for "Local"';

  it('reports the error that follows a deprecation warning', () => {
    const error =
      'Error: No component(s) found with the name or id: missing-comp | Short Description: Item Not Found';
    expect(mapMesheryctlError(`${warning}\n${error}\n`, 1)).toMatchObject({
      message: error,
      code: 'NOT_FOUND',
    });
  });

  it('falls back to the exit code when there is only a warning', () => {
    expect(mapMesheryctlError(`${warning}\n`, 1)).toMatchObject({
      message: 'mesheryctl exited with code 1',
      code: 'UNKNOWN',
    });
  });
});

describe('mapMesheryctlError authentication classification', () => {
  it.each([
    ['ErrUnauthenticated', 'Error: Unauthenticated User\nAccess to this resource is unauthorized.'],
    [
      'ErrInvalidToken',
      'Error: Invalid authentication Token\nThe authentication token has expired or is invalid.',
    ],
    [
      'ErrAttachAuthToken',
      'Error: Authentication token Not Found\nLog in with `mesheryctl system login`',
    ],
    ['a not-logged-in remedy', "Error: You haven't logged in to Meshery."],
    ['an HTTP 401 response', 'Error: request failed with status code 401'],
  ])('maps %s to AUTH_REQUIRED', (_label, stderr) => {
    const err = mapMesheryctlError(stderr, 1);
    expect(err.code).toBe('AUTH_REQUIRED');
    expect(err.suggestions.join(' ')).toMatch(/mesheryctl system login/);
  });

  it.each([
    ['a design named oauth2-proxy', 'Error: design "oauth2-proxy" not found'],
    [
      'a model named authentication-operator',
      'Error: model "authentication-operator" does not exist',
    ],
    ['a quoted name containing unauthorized', 'Error: design "unauthorized-access" not found'],
    [
      'a file whose name contains auth',
      'Error: open ./author-notes.yaml: no such file or directory',
    ],
  ])('maps %s to NOT_FOUND', (_label, stderr) => {
    expect(mapMesheryctlError(stderr, 1).code).toBe('NOT_FOUND');
  });

  it('does not treat a YAML parser "token" error as an authentication failure', () => {
    const err = mapMesheryctlError(
      'Error: yaml: line 1: found character that cannot start any token',
      1,
    );
    expect(err.code).toBe('UNKNOWN');
    expect(err.suggestions.join(' ')).not.toMatch(/system login/);
  });
});

describe('unknown flags non-zero path via commands', () => {
  it('design list unknown flag', async () => {
    await expect(designCommand(['list', '--bogus'])).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
  });

  it('model view unknown flag', async () => {
    await expect(modelCommand(['view', 'x', '--weird'])).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
  });

  it('component list unknown flag', async () => {
    await expect(componentCommand(['list', '--nope'])).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
  });
});

describe('view and content positional arguments', () => {
  const commands = [
    ['design', 'view', designCommand, '--fields', 'name'],
    ['design', 'content', designCommand, '--format', 'json'],
    ['model', 'view', modelCommand, '--fields', 'name'],
    ['model', 'content', modelCommand, '--format', 'json'],
    ['component', 'view', componentCommand, '--fields', 'name'],
    ['connection', 'view', connectionCommand, '--fields', 'name'],
  ] as const;

  it.each(commands)(
    '%s %s rejects extra positionals before invoking mesheryctl',
    async (domain, sub, command, flag, value) => {
      let invoked = false;
      setMesheryctlRunner(async () => {
        invoked = true;
        return ok('{}');
      });
      for (const args of [
        [sub, 'Pod', 'Liveness'],
        [sub, flag, value, 'Pod', 'Liveness'],
        [sub, 'Pod', `${flag}=${value}`, 'Liveness'],
        [sub, 'Pod', '--', 'Liveness'],
      ]) {
        await expect(command(args)).rejects.toMatchObject({
          code: 'VALIDATION_ERROR',
          suggestions: [expect.stringContaining(`mesheryctl-axi ${domain} ${sub} "Pod Liveness"`)],
        });
      }
      expect(invoked).toBe(false);
    },
  );

  it.each(commands)(
    '%s %s accepts one quoted name with flag values',
    async (_domain, sub, command, flag, value) => {
      let calledArgs: string[] = [];
      setMesheryctlRunner(async (_bin, args) => {
        calledArgs = args;
        return ok('{"name":"Pod Liveness","patternFile":"name: Pod Liveness"}');
      });
      await command([sub, flag, value, 'Pod Liveness']);
      expect(calledArgs).toContain('Pod Liveness');
    },
  );

  it.each(commands.filter(([, sub]) => sub === 'view'))(
    '%s %s forwards a flag-like name as a literal through the CLI',
    async (domain, sub) => {
      let calledArgs: string[] = [];
      setMesheryctlRunner(async (_bin, args) => {
        calledArgs = args;
        return ok('{"name":"--fields"}');
      });
      const previousExitCode = process.exitCode;
      try {
        await main({ argv: [domain, sub, '--', '--fields'], stdout: { write: () => true } });
      } finally {
        process.exitCode = previousExitCode;
      }
      expect(calledArgs).toEqual([domain, 'view', '--output-format', 'json', '--', '--fields']);
    },
  );
});

describe('no-positional commands reject unexpected positionals', () => {
  const noPositionalCommands: Array<
    [string, string, (args: string[]) => Promise<string>, string[]]
  > = [
    ['connection', 'list', connectionCommand, ['--kind', 'kubernetes']],
    ['design', 'list', designCommand, ['--page', '1']],
    ['model', 'list', modelCommand, ['--pagesize', '5']],
    ['component', 'list', componentCommand, ['--fields', 'name']],
    ['system', 'status', systemCommand, []],
    ['system', 'context', systemCommand, []],
  ];

  it.each(noPositionalCommands)(
    '%s %s rejects unexpected positionals before making API calls',
    async (domain, sub, command, validFlags) => {
      setServerAuth(fakeAuth);
      let fetched = false;
      setServerFetcher(async () => {
        fetched = true;
        return jsonResponse({});
      });

      const cases = [
        [sub, 'unexpected'],
        [sub, 'first', 'second'],
        [sub, ...validFlags, 'unexpected'],
        [sub, 'unexpected', ...validFlags],
        [sub, '--', 'unexpected'],
        [sub, '--', '--dash-arg'],
      ];

      for (const args of cases) {
        await expect(command(args)).rejects.toMatchObject({
          code: 'VALIDATION_ERROR',
          message: `mesheryctl-axi ${domain} ${sub} does not accept positional arguments`,
          suggestions: [`mesheryctl-axi ${domain} ${sub} --help`],
        });
      }
      expect(fetched).toBe(false);
    },
  );
});
