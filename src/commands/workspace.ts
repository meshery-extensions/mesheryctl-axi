import {
  getFlag,
  getSinglePositional,
  hasHelpFlag,
  rejectPositionals,
  rejectUnknownFlags,
} from '../args.js';
import { AxiError } from '../errors.js';
import { selectFields } from '../fields.js';
import { listRows } from '../list-rows.js';
import { asObject, mesheryctlExec } from '../mesheryctl.js';
import { API } from '../paths.js';
import { listQueryFromFlags, listTotal, nextPage, serverGetJson } from '../server.js';
import { getSuggestions } from '../suggestions.js';
import {
  emptyState,
  field,
  renderDetail,
  renderHelp,
  renderList,
  renderListCounts,
  renderOutput,
  type FieldDef,
} from '../toon.js';

export const WORKSPACE_FLAGS: Record<string, readonly string[]> = {
  list: ['--orgId', '--page', '--pagesize', '--limit', '--fields', '--full'],
  view: ['--orgId', '--fields', '--full'],
};

export const WORKSPACE_HELP = `usage: mesheryctl-axi workspace <subcommand>
subcommands[2]:
  list, view
flags{list}:
  --orgId (required), --page, --pagesize, --limit, --fields, --full
flags{view}:
  --orgId (required), --fields, --full
examples:
  mesheryctl-axi workspace list --orgId <org-id>
  mesheryctl-axi workspace view <id|name> --orgId <org-id>
`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Every row of a list shares the requested orgId, so it is left out of the default list view.
const listSchema: FieldDef[] = [field('id'), field('name'), field('description')];

const viewSchema: FieldDef[] = [
  field('id'),
  field('name'),
  field('orgId'),
  field('description'),
  field('created_at', 'created'),
  field('updated_at', 'updated'),
];

/**
 * argv the wrapper sends to `mesheryctl workspace view` for an id.
 * Exported so the mesheryctl contract suite can check it against a real binary.
 */
export function workspaceViewArgv(id: string, orgId: string, format: string): string[] {
  return ['workspace', 'view', id, '--orgId', orgId, '--output-format', format];
}

function normalizeWorkspace(item: Record<string, unknown>): Record<string, unknown> {
  return {
    id: item['id'] ?? item['ID'],
    name: item['name'] ?? item['Name'],
    orgId: item['organizationId'] ?? item['organization_id'] ?? item['orgId'],
    description: item['description'] ?? item['Description'],
    created_at: item['createdAt'] ?? item['created_at'],
    updated_at: item['updatedAt'] ?? item['updated_at'],
  };
}

/** mesheryctl requires a UUID --orgId for both workspace commands; check it before any call. */
function requireOrgId(args: string[], command: string): string {
  const orgId = getFlag(args, '--orgId')?.trim();
  if (!orgId) {
    throw new AxiError(`--orgId is required for mesheryctl-axi ${command}`, 'VALIDATION_ERROR', [
      `mesheryctl-axi ${command} --orgId <org-id>`,
    ]);
  }
  if (!UUID.test(orgId)) {
    throw new AxiError(`--orgId must be a UUID, got: ${orgId}`, 'VALIDATION_ERROR', [
      `mesheryctl-axi ${command} --orgId <org-id>`,
    ]);
  }
  return orgId;
}

async function listWorkspaces(args: string[]): Promise<string> {
  const schema = selectFields(args, listSchema, viewSchema, 'workspace list');
  const orgId = requireOrgId(args, 'workspace list');
  // mesheryctl workspace list has no --output-format; use the same Server API
  // path it calls (api/workspaces). Never scrape its table.
  const q = listQueryFromFlags(args);
  const payload = await serverGetJson<Record<string, unknown>>({
    path: API.workspaces,
    query: { orgId, page: q.page, pagesize: q.pagesize },
  });
  const rows = listRows(payload, {
    keys: ['workspaces'],
    plural: 'workspaces',
    singular: 'workspace',
    retry: `mesheryctl-axi workspace list --orgId ${orgId}`,
  });
  const items = rows.map(normalizeWorkspace);
  const isEmpty = items.length === 0;
  const total = listTotal(payload);
  return renderOutput([
    renderListCounts(items.length, total),
    isEmpty ? emptyState('workspaces') : renderList('workspaces', items, schema),
    renderHelp(
      getSuggestions({
        domain: 'workspace',
        action: 'list',
        isEmpty,
        orgId,
        nextPage: nextPage(q.page, q.pagesize, items.length, total),
        nextPageFlags: [
          '--orgId',
          orgId,
          ...(q.pagesize === 10 ? [] : ['--pagesize', String(q.pagesize)]),
        ],
      }),
    ),
  ]);
}

async function viewById(id: string, orgId: string): Promise<Record<string, unknown>> {
  const text = (await mesheryctlExec(workspaceViewArgv(id, orgId, 'json'))).trim();
  const notFound = () =>
    new AxiError(`No workspace found with id: ${id}`, 'NOT_FOUND', [
      `mesheryctl-axi workspace list --orgId ${orgId}`,
    ]);
  // mesheryctl prints this line and exits 0 when the id does not exist.
  if (text.startsWith('No workspace(s) found')) throw notFound();
  let parsed: Record<string, unknown>;
  try {
    parsed = asObject(JSON.parse(text));
  } catch {
    throw new AxiError(`Unexpected mesheryctl output: ${text.slice(0, 200)}`, 'UNKNOWN');
  }
  // When the server answers 200 with a null/error body, mesheryctl exits 0
  // and prints Go's zero-value workspace (nil UUID id).
  if (!UUID.test(String(parsed['id'] ?? '')) || /^[0-]+$/.test(String(parsed['id']))) {
    throw notFound();
  }
  return parsed;
}

/**
 * mesheryctl resolves a workspace name through an interactive picker, which
 * would block an agent. Search the Server API instead and require one match.
 */
async function viewByName(name: string, orgId: string): Promise<Record<string, unknown>> {
  // search is a substring match, so read every page before judging uniqueness.
  const found: Record<string, unknown>[] = [];
  const retry = `mesheryctl-axi workspace list --orgId ${orgId}`;
  for (let page = 0; ; page++) {
    const payload = await serverGetJson<Record<string, unknown>>({
      path: API.workspaces,
      query: { orgId, search: name, page, pagesize: 100 },
    });
    // A zero total permits an omitted or null list, not an explicitly malformed one.
    const rows = payload?.['workspaces'];
    if (rows != null && !Array.isArray(rows)) {
      throw new AxiError('Meshery Server returned no workspaces list', 'UNKNOWN', [retry]);
    }
    const items = listRows(payload, {
      keys: ['workspaces'],
      plural: 'workspaces',
      singular: 'workspace',
      retry,
    });
    found.push(...items);
    if (nextPage(page, 100, items.length, listTotal(payload)) === undefined) break;
  }
  const matches = found.filter(
    (item) => String(item['name'] ?? '').toLowerCase() === name.toLowerCase(),
  );
  if (matches.length === 0) {
    throw new AxiError(`No workspace found with name: ${name}`, 'NOT_FOUND', [retry]);
  }
  if (matches.length > 1) {
    throw new AxiError(
      `${matches.length} workspaces are named ${name}; view one by id`,
      'VALIDATION_ERROR',
      matches.map((item) => `mesheryctl-axi workspace view ${String(item['id'])} --orgId ${orgId}`),
    );
  }
  return matches[0];
}

async function viewWorkspace(args: string[]): Promise<string> {
  const schema = selectFields(args, viewSchema, viewSchema, 'workspace view');
  const ref = getSinglePositional(args, ['--orgId', '--fields'], 'workspace view')?.trim();
  if (!ref) {
    throw new AxiError(
      'Workspace id or name is required: mesheryctl-axi workspace view <id|name> --orgId <org-id>',
      'VALIDATION_ERROR',
    );
  }
  const orgId = requireOrgId(args, 'workspace view');
  const raw = UUID.test(ref) ? await viewById(ref, orgId) : await viewByName(ref, orgId);
  return renderOutput([
    renderDetail('workspace', normalizeWorkspace(raw), schema),
    renderHelp(getSuggestions({ domain: 'workspace', action: 'view', orgId })),
  ]);
}

export async function workspaceCommand(args: string[]): Promise<string> {
  const sub = args[0];
  if (sub === undefined || hasHelpFlag(args)) {
    return WORKSPACE_HELP;
  }
  switch (sub) {
    case 'list':
      rejectUnknownFlags(args.slice(1), WORKSPACE_FLAGS.list, 'workspace', 'list');
      rejectPositionals(
        args.slice(1),
        ['--orgId', '--page', '--pagesize', '--limit', '--fields'],
        'workspace list',
      );
      return listWorkspaces(args.slice(1));
    case 'view':
      rejectUnknownFlags(args.slice(1), WORKSPACE_FLAGS.view, 'workspace', 'view');
      return viewWorkspace(args.slice(1));
    default:
      throw new AxiError(`Unknown subcommand: ${sub}`, 'VALIDATION_ERROR', [
        'Available subcommands: list, view',
        'mesheryctl-axi workspace --help',
      ]);
  }
}
