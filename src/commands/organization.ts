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
  const payload = await serverGetJson<Record<string, unknown>>({
    path: API.organizations,
    query: { page: q.page, pagesize: q.pagesize },
  });
  const items = (
    Array.isArray(payload['organizations'])
      ? (payload['organizations'] as Record<string, unknown>[])
      : []
  ).map(normalizeOrganization);
  const isEmpty = items.length === 0;
  const total = listTotal(payload);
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
        nextPageFlags: q.pagesize === 10 ? [] : ['--pagesize', String(q.pagesize)],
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
