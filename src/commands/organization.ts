import { hasHelpFlag, rejectPositionals, rejectUnknownFlags } from '../args.js';
import { AxiError } from '../errors.js';
import { selectFields } from '../fields.js';
import { API } from '../paths.js';
import { listQueryFromFlags, listTotal, nextPage, serverGetJson } from '../server.js';
import { getSuggestions } from '../suggestions.js';
import {
  emptyState,
  field,
  renderHelp,
  renderList,
  renderListCounts,
  renderOutput,
  type FieldDef,
} from '../toon.js';

export const ORGANIZATION_FLAGS: Record<string, readonly string[]> = {
  list: ['--page', '--pagesize', '--limit', '--fields', '--full'],
};

export const ORGANIZATION_HELP = `usage: mesheryctl-axi organization <subcommand>
subcommands[1]:
  list
flags{list}:
  --page, --pagesize, --limit, --fields, --full
examples:
  mesheryctl-axi organization list
  mesheryctl-axi workspace list --orgId <org-id>
`;

const listSchema: FieldDef[] = [field('id'), field('name'), field('description')];

const fullSchema: FieldDef[] = [
  field('id'),
  field('name'),
  field('description'),
  field('created_at', 'created'),
  field('updated_at', 'updated'),
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeOrganization(item: Record<string, unknown>): Record<string, unknown> {
  return {
    id: item['id'] ?? item['ID'],
    name: item['name'] ?? item['Name'],
    description: item['description'] ?? item['Description'],
    created_at: item['createdAt'] ?? item['created_at'],
    updated_at: item['updatedAt'] ?? item['updated_at'],
  };
}

async function listOrganizations(args: string[]): Promise<string> {
  const schema = selectFields(args, listSchema, fullSchema, 'organization list');
  // mesheryctl organization list has no --output-format; use the same Server API
  // path it calls (api/identity/orgs). Never scrape its table.
  const q = listQueryFromFlags(args);
  const body = await serverGetJson<unknown>({
    path: API.organizations,
    query: { page: q.page, pagesize: q.pagesize },
  });
  const pageSizeFlags = q.pagesize === 10 ? [] : ['--pagesize', String(q.pagesize)];
  const firstPage = ['mesheryctl-axi organization list', ...pageSizeFlags].join(' ');
  // Only a JSON object can carry a list; anything else (null, an array) is malformed.
  if (!isRecord(body)) {
    throw new AxiError('Meshery Server returned no organizations list', 'UNKNOWN', [firstPage]);
  }
  const total = listTotal(body);
  const rows = body['organizations'];
  // Remote providers may omit an empty list (omitempty), so a missing array is
  // only definitive when the server also reports a total of 0.
  if (!Array.isArray(rows) && total !== 0) {
    throw new AxiError('Meshery Server returned no organizations list', 'UNKNOWN', [firstPage]);
  }
  const list: unknown[] = Array.isArray(rows) ? rows : [];
  // A row that is not an object is malformed; counting it would report a blank organization.
  if (!list.every(isRecord)) {
    throw new AxiError('Meshery Server returned a malformed organization', 'UNKNOWN', [firstPage]);
  }
  const items = list.map(normalizeOrganization);
  const isEmpty = items.length === 0;
  // An empty page with a positive total is past the end, not a missing collection.
  if (isEmpty && total !== undefined && total > 0) {
    return renderOutput([
      renderListCounts(0, total),
      emptyState('organizations'),
      renderHelp([`No organizations on this page - ${total} in total`, firstPage]),
    ]);
  }
  // With a single organization the next step is unambiguous, so suggest its id.
  const onlyId = items.length === 1 && total === 1 ? String(items[0]['id'] ?? '') : '';
  return renderOutput([
    renderListCounts(items.length, total),
    isEmpty ? emptyState('organizations') : renderList('organizations', items, schema),
    renderHelp(
      getSuggestions({
        domain: 'organization',
        action: 'list',
        isEmpty,
        orgId: onlyId || undefined,
        nextPage: nextPage(q.page, q.pagesize, items.length, total),
        nextPageFlags: pageSizeFlags,
      }),
    ),
  ]);
}

export async function organizationCommand(args: string[]): Promise<string> {
  const sub = args[0];
  if (sub === undefined || hasHelpFlag(args)) {
    return ORGANIZATION_HELP;
  }
  switch (sub) {
    case 'list':
      rejectUnknownFlags(args.slice(1), ORGANIZATION_FLAGS.list, 'organization', 'list');
      rejectPositionals(
        args.slice(1),
        ['--page', '--pagesize', '--limit', '--fields'],
        'organization list',
      );
      return listOrganizations(args.slice(1));
    default:
      throw new AxiError(`Unknown subcommand: ${sub}`, 'VALIDATION_ERROR', [
        'Available subcommands: list',
        'mesheryctl-axi organization --help',
      ]);
  }
}
