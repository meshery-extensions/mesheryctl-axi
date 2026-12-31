import {
  getFlag,
  getSinglePositional,
  hasHelpFlag,
  rejectPositionals,
  rejectUnknownFlags,
} from '../args.js';
import { AxiError } from '../errors.js';
import { selectFields } from '../fields.js';
import { isRecord, listRows } from '../list-rows.js';
import { mesheryctlJson } from '../mesheryctl.js';
import { listQueryFromFlags, listTotal, nextPage } from '../server.js';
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

export const ENVIRONMENT_FLAGS: Record<string, readonly string[]> = {
  list: ['--orgId', '--page', '--pagesize', '--limit', '--fields', '--full'],
  view: ['--orgId', '--fields', '--full'],
};

export const ENVIRONMENT_HELP = `usage: mesheryctl-axi environment <subcommand>
subcommands[2]:
  list, view
flags{list}:
  --orgId (required), --page, --pagesize, --limit, --fields, --full
flags{view}:
  --orgId (required), --fields, --full
examples:
  mesheryctl-axi environment list --orgId <org-id>
  mesheryctl-axi environment view <id|name> --orgId <org-id>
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
 * argv the wrapper sends to `mesheryctl environment list` for one page.
 * `page` is 1-based, as mesheryctl expects. Exported so the mesheryctl
 * contract suite can check it against a real binary.
 */
export function environmentListArgv(
  orgId: string,
  page: number,
  pagesize: number,
  format: string,
): string[] {
  return [
    'environment',
    'list',
    '--orgId',
    orgId,
    '--page',
    String(page),
    '--pagesize',
    String(pagesize),
    '--output-format',
    format,
  ];
}

function normalizeEnvironment(item: Record<string, unknown>): Record<string, unknown> {
  return {
    id: item['id'] ?? item['ID'],
    name: item['name'] ?? item['Name'],
    orgId: item['organization_id'] ?? item['organizationId'] ?? item['orgId'],
    description: item['description'] ?? item['Description'],
    created_at: item['created_at'] ?? item['createdAt'],
    updated_at: item['updated_at'] ?? item['updatedAt'],
  };
}

/** mesheryctl requires a UUID --orgId for both environment commands; check it before any call. */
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

type EnvironmentPage = {
  rows: Record<string, unknown>[];
  total: number | undefined;
};

/** One page of `mesheryctl environment list --output-format json` (1-based page). */
async function fetchEnvironmentPage(
  orgId: string,
  page: number,
  pagesize: number,
): Promise<EnvironmentPage> {
  const payload = await mesheryctlJson<unknown>(environmentListArgv(orgId, page, pagesize, 'json'));
  const rows = listRows(payload, {
    keys: ['environments'],
    plural: 'environments',
    singular: 'environment',
    retry: `mesheryctl-axi environment list --orgId ${orgId}`,
  });
  return { rows, total: isRecord(payload) ? listTotal(payload) : undefined };
}

async function listEnvironments(args: string[]): Promise<string> {
  const schema = selectFields(args, listSchema, viewSchema, 'environment list');
  const orgId = requireOrgId(args, 'environment list');
  // mesheryctl environment list accepts --output-format json, so wrap it
  // directly instead of calling the Server API. Never scrape its table.
  const q = listQueryFromFlags(args);
  const { rows, total } = await fetchEnvironmentPage(orgId, q.page + 1, q.pagesize);
  const items = rows.map(normalizeEnvironment);
  const isEmpty = items.length === 0;
  return renderOutput([
    renderListCounts(items.length, total),
    isEmpty ? emptyState('environments') : renderList('environments', items, schema),
    renderHelp(
      getSuggestions({
        domain: 'environment',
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

/**
 * `mesheryctl environment view` takes no id and picks through an interactive
 * prompt when the organization has more than one environment, which would
 * block an agent. Resolve the id or exact name from the wrapped list instead
 * and require one match.
 */
async function findEnvironment(ref: string, orgId: string): Promise<Record<string, unknown>> {
  const byId = UUID.test(ref);
  const matches: Record<string, unknown>[] = [];
  for (let page = 1; ; page++) {
    const { rows, total } = await fetchEnvironmentPage(orgId, page, 100);
    for (const row of rows) {
      const value = byId ? row['id'] : row['name'];
      if (String(value ?? '').toLowerCase() === ref.toLowerCase()) matches.push(row);
    }
    // Ids are unique, so one match settles it; a name needs every page
    // read before it can be called unique.
    if (byId && matches.length > 0) break;
    if (nextPage(page - 1, 100, rows.length, total) === undefined) break;
  }
  if (matches.length === 0) {
    throw new AxiError(`No environment found with ${byId ? 'id' : 'name'}: ${ref}`, 'NOT_FOUND', [
      `mesheryctl-axi environment list --orgId ${orgId}`,
    ]);
  }
  if (matches.length > 1) {
    throw new AxiError(
      `${matches.length} environments are named ${ref}; view one by id`,
      'VALIDATION_ERROR',
      matches.map(
        (item) => `mesheryctl-axi environment view ${String(item['id'])} --orgId ${orgId}`,
      ),
    );
  }
  return matches[0];
}

async function viewEnvironment(args: string[]): Promise<string> {
  const schema = selectFields(args, viewSchema, viewSchema, 'environment view');
  const ref = getSinglePositional(args, ['--orgId', '--fields'], 'environment view')?.trim();
  if (!ref) {
    throw new AxiError(
      'Environment id or name is required: mesheryctl-axi environment view <id|name> --orgId <org-id>',
      'VALIDATION_ERROR',
    );
  }
  const orgId = requireOrgId(args, 'environment view');
  const raw = await findEnvironment(ref, orgId);
  return renderOutput([
    renderDetail('environment', normalizeEnvironment(raw), schema),
    renderHelp(getSuggestions({ domain: 'environment', action: 'view', orgId })),
  ]);
}

export async function environmentCommand(args: string[]): Promise<string> {
  const sub = args[0];
  if (sub === undefined || hasHelpFlag(args)) {
    return ENVIRONMENT_HELP;
  }
  switch (sub) {
    case 'list':
      rejectUnknownFlags(args.slice(1), ENVIRONMENT_FLAGS.list, 'environment', 'list');
      rejectPositionals(
        args.slice(1),
        ['--orgId', '--page', '--pagesize', '--limit', '--fields'],
        'environment list',
      );
      return listEnvironments(args.slice(1));
    case 'view':
      rejectUnknownFlags(args.slice(1), ENVIRONMENT_FLAGS.view, 'environment', 'view');
      return viewEnvironment(args.slice(1));
    default:
      throw new AxiError(`Unknown subcommand: ${sub}`, 'VALIDATION_ERROR', [
        'Available subcommands: list, view',
        'mesheryctl-axi environment --help',
      ]);
  }
}
