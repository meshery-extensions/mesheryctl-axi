import {
  getFlag,
  getSinglePositional,
  hasHelpFlag,
  rejectPositionals,
  rejectUnknownFlags,
} from '../args.js';
import { AxiError } from '../errors.js';
import { selectFields, selectViewFields } from '../fields.js';
import { listRows } from '../list-rows.js';
import { API } from '../paths.js';
import { listQueryFromFlags, listTotal, nextPage, serverGetJson } from '../server.js';
import { getSuggestions, suggestionValue } from '../suggestions.js';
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

/** Filters `relationship list` passes to the Server API, keyed by flag. */
const LIST_FILTERS = [
  { flag: '--kind', query: 'kind' },
  { flag: '--type', query: 'type' },
  { flag: '--subtype', query: 'subType' },
] as const;

const LIST_VALUE_FLAGS = [
  '--page',
  '--pagesize',
  '--limit',
  '--fields',
  '--model',
  '--kind',
  '--type',
  '--subtype',
] as const;

export const RELATIONSHIP_FLAGS: Record<string, readonly string[]> = {
  list: [...LIST_VALUE_FLAGS, '--full'],
  view: ['--fields', '--full'],
};

export const RELATIONSHIP_HELP = `usage: mesheryctl-axi relationship <subcommand>
subcommands[2]:
  list, view
flags{list}:
  --model, --kind, --type, --subtype, --page, --pagesize, --limit, --fields, --full
flags{view}:
  --fields, --full
examples:
  mesheryctl-axi relationship list
  mesheryctl-axi relationship list --model kubernetes --kind edge
  mesheryctl-axi relationship view <id>
`;

const listSchema: FieldDef[] = [
  field('id'),
  field('kind'),
  field('type'),
  field('subType'),
  field('model'),
  field('version'),
];

const viewSchema: FieldDef[] = [
  ...listSchema,
  field('status'),
  field('evaluationQuery'),
  field('description'),
  field('schemaVersion'),
];

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function normalizeRelationship(item: Record<string, unknown>): Record<string, unknown> {
  const model = asRecord(item['model']);
  const metadata = asRecord(item['metadata']);
  return {
    id: item['id'],
    kind: item['kind'],
    type: item['type'] ?? item['RelationshipType'],
    subType: item['subType'] ?? item['subtype'],
    model: model !== undefined ? (model['name'] ?? model['displayName']) : item['model'],
    version: item['version'],
    status: item['status'],
    evaluationQuery: item['evaluationQuery'] ?? item['evaluation policy'],
    description: metadata?.['description'],
    schemaVersion: item['schemaVersion'],
  };
}

/** A value flag's value, or VALIDATION_ERROR when the flag is given without one. */
function flagValue(args: string[], flag: string, command: string): string | undefined {
  const given = args.some((arg) => arg === flag || arg.startsWith(`${flag}=`));
  if (!given) return undefined;
  const value = getFlag(args, flag)?.trim();
  if (!value) {
    throw new AxiError(`${flag} requires a value`, 'VALIDATION_ERROR', [
      `mesheryctl-axi ${command} ${flag} <value>`,
    ]);
  }
  return value;
}

/** Server API path for the relationships of every model, or of one model. */
function relationshipsPath(model: string | undefined): string {
  return model === undefined
    ? API.relationships
    : `${API.models}/${encodeURIComponent(model)}/relationships`;
}

async function listRelationships(args: string[]): Promise<string> {
  const schema = selectFields(args, listSchema, viewSchema, 'relationship list');
  const q = listQueryFromFlags(args);
  const model = flagValue(args, '--model', 'relationship list');
  const query: Record<string, string | number> = { page: q.page, pagesize: q.pagesize };
  const filterFlags: string[] = model === undefined ? [] : ['--model', suggestionValue(model)];
  for (const { flag, query: key } of LIST_FILTERS) {
    const value = flagValue(args, flag, 'relationship list');
    if (value === undefined) continue;
    query[key] = value;
    filterFlags.push(flag, suggestionValue(value));
  }

  const payload = await serverGetJson<Record<string, unknown>>({
    path: relationshipsPath(model),
    query,
  });
  const rows = listRows(payload, {
    keys: ['relationships'],
    plural: 'relationships',
    singular: 'relationship',
    retry: 'mesheryctl-axi relationship list',
  });
  const items = rows.map(normalizeRelationship);
  const isEmpty = items.length === 0;
  const total = listTotal(payload);
  return renderOutput([
    renderListCounts(items.length, total),
    isEmpty ? emptyState('relationships') : renderList('relationships', items, schema),
    renderHelp(
      getSuggestions({
        domain: 'relationship',
        action: 'list',
        isEmpty,
        nextPage: nextPage(q.page, q.pagesize, items.length, total),
        nextPageFlags: [
          ...filterFlags,
          ...(q.pagesize === 10 ? [] : ['--pagesize', String(q.pagesize)]),
        ],
      }),
    ),
  ]);
}

async function viewRelationship(args: string[]): Promise<string> {
  const schema = selectViewFields(args, viewSchema, viewSchema, 'relationship view');
  const id = getSinglePositional(args, ['--fields'], 'relationship view')?.trim();
  if (!id) {
    throw new AxiError(
      'Relationship ID is required: mesheryctl-axi relationship view <id>',
      'VALIDATION_ERROR',
      ['mesheryctl-axi relationship list'],
    );
  }
  const payload = await serverGetJson<Record<string, unknown>>({
    path: API.relationships,
    query: { id, page: 0, pagesize: 1 },
  });
  const rows = listRows(payload, {
    keys: ['relationships'],
    plural: 'relationships',
    singular: 'relationship',
    retry: `mesheryctl-axi relationship view ${suggestionValue(id)}`,
  });
  // The server ignores an id filter it cannot use, so only accept the exact match.
  const match = rows.find((row) => row['id'] === id);
  if (match === undefined) {
    throw new AxiError(`Relationship not found: ${id}`, 'NOT_FOUND', [
      'mesheryctl-axi relationship list',
    ]);
  }
  return renderOutput([
    renderDetail('relationship', normalizeRelationship(match), schema),
    renderHelp(getSuggestions({ domain: 'relationship', action: 'view' })),
  ]);
}

export async function relationshipCommand(args: string[]): Promise<string> {
  const sub = args[0];
  if (sub === undefined || hasHelpFlag(args)) {
    return RELATIONSHIP_HELP;
  }
  switch (sub) {
    case 'list':
      rejectUnknownFlags(args.slice(1), RELATIONSHIP_FLAGS.list, 'relationship', 'list');
      rejectPositionals(args.slice(1), LIST_VALUE_FLAGS, 'relationship list');
      return listRelationships(args.slice(1));
    case 'view':
      rejectUnknownFlags(args.slice(1), RELATIONSHIP_FLAGS.view, 'relationship', 'view');
      return viewRelationship(args.slice(1));
    default:
      throw new AxiError(`Unknown subcommand: ${sub}`, 'VALIDATION_ERROR', [
        'Available subcommands: list, view',
        'mesheryctl-axi relationship --help',
      ]);
  }
}
