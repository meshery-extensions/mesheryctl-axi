import {
  getFlagValues,
  getSinglePositional,
  hasHelpFlag,
  rejectPositionals,
  rejectUnknownFlags,
} from '../args.js';
import { AxiError } from '../errors.js';
import { selectFields, selectViewFields } from '../fields.js';
import { listRows } from '../list-rows.js';
import { asObject, mesheryctlJson, mesheryctlViewArgv } from '../mesheryctl.js';
import { API } from '../paths.js';
import { lastPage, listQueryFromFlags, listTotal, nextPage, serverGetJson } from '../server.js';
import { getSuggestions, suggestionValue } from '../suggestions.js';
import {
  emptyState,
  field,
  lower,
  renderDetail,
  renderHelp,
  renderList,
  renderListCounts,
  renderOutput,
  renderStatusSummary,
  type FieldDef,
} from '../toon.js';

export const CONNECTION_FLAGS: Record<string, readonly string[]> = {
  list: ['--page', '--pagesize', '--limit', '--fields', '--full', '--kind', '-k', '--status', '-s'],
  view: ['--fields', '--full'],
};

export const CONNECTION_HELP = `usage: mesheryctl-axi connection <subcommand>
subcommands[2]:
  list, view
flags{list}:
  --page, --pagesize, --limit, -k/--kind, -s/--status, --fields, --full
flags{view}:
  --fields, --full
examples:
  mesheryctl-axi connection list
  mesheryctl-axi connection view <id>
`;

const listSchema: FieldDef[] = [
  field('id'),
  field('name'),
  lower('status'),
  field('kind'),
  field('type'),
];

const viewSchema: FieldDef[] = [
  field('id'),
  field('name'),
  lower('status'),
  field('kind'),
  field('type'),
  field('created_at', 'created'),
  field('updated_at', 'updated'),
];

/**
 * argv the wrapper sends to `mesheryctl connection view`.
 * Exported so the mesheryctl contract suite can check it against a real binary.
 */
export function connectionViewArgv(id: string, format: string): string[] {
  return mesheryctlViewArgv('connection', id, format);
}

function normalizeConnection(item: Record<string, unknown>): Record<string, unknown> {
  return {
    id: item['id'] ?? item['ID'],
    name: item['name'] ?? item['Name'],
    status: item['status'] ?? item['Status'],
    kind: item['kind'] ?? item['Kind'],
    type: item['type'] ?? item['connection_type'] ?? item['ConnectionType'],
    created_at: item['created_at'] ?? item['createdAt'],
    updated_at: item['updated_at'] ?? item['updatedAt'],
  };
}

const CONNECTION_FILTER_FLAGS = ['--kind', '-k', '--status', '-s'] as const;

/**
 * Reject explicitly supplied connection filter flags (--kind/-k, --status/-s)
 * that have missing, empty, whitespace-only, or comma-only values.
 */
function validateConnectionFilterFlags(args: string[]): void {
  const filterSet = new Set<string>(CONNECTION_FILTER_FLAGS);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') break;

    let flagName: string | undefined;
    let rawValue: string | undefined;

    if (filterSet.has(arg)) {
      flagName = arg;
      const next = args[i + 1];
      if (next === undefined || next.startsWith('-')) {
        rawValue = '';
      } else {
        rawValue = next;
        i++;
      }
    } else {
      const matched = CONNECTION_FILTER_FLAGS.find((f) => arg.startsWith(`${f}=`));
      if (matched) {
        flagName = matched;
        rawValue = arg.slice(matched.length + 1);
      }
    }

    if (flagName !== undefined) {
      const hasValue = rawValue!
        .split(',')
        .map((part) => part.trim())
        .some(Boolean);
      if (!hasValue) {
        throw new AxiError(`${flagName} requires a non-empty value`, 'VALIDATION_ERROR', [
          'mesheryctl-axi connection list [flags]',
          'mesheryctl-axi connection list --help',
        ]);
      }
    }
  }
}

async function listConnections(args: string[]): Promise<string> {
  validateConnectionFilterFlags(args);
  const schema = selectFields(args, listSchema, viewSchema, 'connection list');
  const kinds = getFlagValues(args, ['--kind', '-k']);
  const statuses = getFlagValues(args, ['--status', '-s']);
  // Interim: mesheryctl connection list has no --output-format; use Server API
  // (same path as mesheryctl: api/integrations/connections). Never scrape tables.
  const q = listQueryFromFlags(args);
  const payload = await serverGetJson<Record<string, unknown>>({
    path: API.connections,
    query: {
      page: q.page,
      pagesize: q.pagesize,
      kind: kinds,
      status: statuses,
    },
  });
  const rows = listRows(payload, {
    keys: ['connections'],
    plural: 'connections',
    singular: 'connection',
    retry: 'mesheryctl-axi connection list',
    allowBareArray: true,
  });
  const items = rows.map(normalizeConnection);
  const isEmpty = items.length === 0;
  const total = listTotal(payload);
  const sourceSummary = payload['statusSummary'] ?? payload['status_summary'];
  const summary: Record<string, number> = {};
  // The server summary is usable only when every entry is a non-negative
  // integer count; a mixed or fractional summary falls back to row statuses
  // so valid rows are never silently dropped.
  let sourceSummaryValid = false;
  if (sourceSummary && typeof sourceSummary === 'object' && !Array.isArray(sourceSummary)) {
    // Accept only numbers and non-empty numeric strings: booleans, null,
    // and arrays coerce to 0/1 via Number() and must not pass validation.
    const entries = Object.entries(sourceSummary).map(([status, value]) => ({
      status: status.toLowerCase(),
      count:
        typeof value === 'number'
          ? value
          : typeof value === 'string' && value.trim() !== ''
            ? Number(value)
            : NaN,
    }));
    sourceSummaryValid =
      entries.length > 0 && entries.every(({ count }) => Number.isInteger(count) && count >= 0);
    if (sourceSummaryValid) {
      for (const { status, count } of entries) {
        summary[status] = count;
      }
    }
  }
  if (!sourceSummaryValid) {
    for (const item of items) {
      const status = item['status'];
      if (typeof status === 'string' && status.length > 0) {
        const key = status.toLowerCase();
        summary[key] = (summary[key] ?? 0) + 1;
      }
    }
  }
  return renderOutput([
    renderListCounts(items.length, total),
    isEmpty ? emptyState('connections') : renderList('connections', items, schema),
    Object.keys(summary).length > 0 ? renderStatusSummary(summary) : '',
    renderHelp(
      getSuggestions({
        domain: 'connection',
        action: 'list',
        isEmpty,
        lastPage: lastPage(q.pagesize, items.length, total),
        nextPage: nextPage(q.page, q.pagesize, items.length, total),
        nextPageFlags: [
          ...(q.pagesize === 10 ? [] : ['--pagesize', String(q.pagesize)]),
          ...kinds.flatMap((kind) => ['--kind', suggestionValue(kind)]),
          ...statuses.flatMap((status) => ['--status', suggestionValue(status)]),
        ],
      }),
    ),
  ]);
}

async function viewConnection(args: string[]): Promise<string> {
  const schema = selectViewFields(args, viewSchema, viewSchema, 'connection view');
  const id = getSinglePositional(args, ['--fields'], 'connection view');
  if (!id) {
    throw new AxiError(
      'Connection id is required: mesheryctl-axi connection view <id>',
      'VALIDATION_ERROR',
    );
  }

  // view supports --output-format on released mesheryctl
  const payload = await mesheryctlJson(connectionViewArgv(id, 'json'));
  const item = normalizeConnection(asObject(payload));
  return renderOutput([
    renderDetail('connection', item, schema),
    renderHelp(getSuggestions({ domain: 'connection', action: 'view' })),
  ]);
}

export async function connectionCommand(args: string[]): Promise<string> {
  const sub = args[0];
  if (sub === undefined || hasHelpFlag(args)) {
    return CONNECTION_HELP;
  }
  switch (sub) {
    case 'list':
      rejectUnknownFlags(args.slice(1), CONNECTION_FLAGS.list, 'connection', 'list');
      rejectPositionals(
        args.slice(1),
        ['--page', '--pagesize', '--limit', '--fields', '--kind', '-k', '--status', '-s'],
        'connection list',
      );
      return listConnections(args.slice(1));
    case 'view':
      rejectUnknownFlags(args.slice(1), CONNECTION_FLAGS.view, 'connection', 'view');
      return viewConnection(args.slice(1));
    default:
      throw new AxiError(`Unknown subcommand: ${sub}`, 'VALIDATION_ERROR', [
        'Available subcommands: list, view',
        'mesheryctl-axi connection --help',
      ]);
  }
}
