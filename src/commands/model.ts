import {
  flagValue,
  getFlag,
  getSinglePositional,
  hasFlag,
  hasHelpFlag,
  rejectPositionals,
  rejectUnknownFlags,
} from '../args.js';
import { AxiError } from '../errors.js';
import { selectFields, selectViewFields } from '../fields.js';
import { listRows } from '../list-rows.js';
import { asObject, mesheryctlExec, mesheryctlJson, mesheryctlViewArgv } from '../mesheryctl.js';
import { API } from '../paths.js';
import { viewResolvingName, type NameLookup } from '../resolve.js';
import { listQueryFromFlags, listTotal, nextPage, serverGetJson } from '../server.js';
import { getSuggestions, suggestionFlag } from '../suggestions.js';
import {
  emptyState,
  encodeTotal,
  field,
  renderDetail,
  renderHelp,
  renderList,
  renderListCounts,
  renderOutput,
  type FieldDef,
} from '../toon.js';

export const MODEL_FLAGS: Record<string, readonly string[]> = {
  list: ['--search', '--page', '--pagesize', '--limit', '--count', '--fields', '--full'],
  view: ['--fields', '--full'],
  content: ['--format'],
};

export const MODEL_HELP = `usage: mesheryctl-axi model <subcommand>
subcommands[3]:
  list, view, content
flags{list}:
  --search, --page, --pagesize, --limit, --count, --fields, --full
flags{view}:
  --fields, --full
flags{content}:
  --format yaml|json (default json)
notes:
  list --count prints only the total number of models (with --search, of matching models)
  content returns schema-faithful YAML/JSON — never TOON
examples:
  mesheryctl-axi model list
  mesheryctl-axi model list --search kubernetes
  mesheryctl-axi model view <name|id>
  mesheryctl-axi model content <name|id> --format json
`;

const listSchema: FieldDef[] = [
  field('name'),
  field('version'),
  field('category'),
  field('displayname', 'display'),
];

const viewSchema: FieldDef[] = [
  field('name'),
  field('version'),
  field('category'),
  field('displayname', 'display'),
  field('registrant'),
];

/**
 * argv the wrapper sends to `mesheryctl model view`.
 * Exported so the mesheryctl contract suite can check it against a real binary.
 */
export function modelViewArgv(name: string, format: string): string[] {
  return mesheryctlViewArgv('model', name, format);
}

/** The registrant is a full connection record; its name says who registered the model. */
function registrantName(registrant: unknown): unknown {
  if (typeof registrant !== 'object' || registrant === null) return registrant;
  const record = registrant as Record<string, unknown>;
  return record['name'] || record['Name'] || record['kind'];
}

function normalizeModel(item: Record<string, unknown>): Record<string, unknown> {
  const category = item['category'];
  const categoryName =
    typeof category === 'object' && category !== null
      ? ((category as Record<string, unknown>)['name'] ??
        (category as Record<string, unknown>)['Name'])
      : category;
  const model = item['model'];
  const modelRecord =
    typeof model === 'object' && model !== null ? (model as Record<string, unknown>) : undefined;
  const usableReleaseVersion = [modelRecord?.['version'], modelRecord?.['Version']]
    .find((value): value is string => typeof value === 'string' && value.trim() !== '')
    ?.trim();
  return {
    name: item['name'] ?? item['Name'],
    // The top-level version is the definition schema version. Prefer the
    // nested model release version so agents can identify what is installed.
    version: usableReleaseVersion ?? item['version'] ?? item['Version'],
    category: categoryName,
    displayname: item['displayname'] ?? item['displayName'] ?? item['DisplayName'],
    registrant: registrantName(item['registrant'] ?? item['Registrant']),
  };
}

function modelLookup(command: string): NameLookup {
  return {
    resource: 'model',
    command,
    path: API.models,
    key: 'models',
    names: (item) => {
      const { name, displayname } = normalizeModel(item);
      return [name, displayname];
    },
    describe: (item) => {
      const { name, version } = normalizeModel(item);
      return `${name} ${version}`;
    },
  };
}

async function listModels(args: string[]): Promise<string> {
  const schema = selectFields(args, listSchema, viewSchema, 'model list');
  const q = listQueryFromFlags(args);
  const search = flagValue(args, '--search', 'model list');
  const filterFlags = search === undefined ? [] : [suggestionFlag('--search', search)];
  // --count is a bare flag. --count=true passes flag validation, but hasFlag does
  // not see it, so the full list would be printed without a word.
  const countValue = args.find((arg) => arg.startsWith('--count='));
  if (countValue) {
    throw new AxiError(
      `${countValue} is invalid; --count does not take a value`,
      'VALIDATION_ERROR',
      ['mesheryctl-axi model list --count'],
    );
  }
  if (hasFlag(args, '--count')) {
    return countModels(search);
  }
  const payload = await serverGetJson<Record<string, unknown>>({
    path: API.models,
    query: { page: q.page, pagesize: q.pagesize, search },
  });
  const rows = listRows(payload, {
    keys: ['models'],
    plural: 'models',
    singular: 'model',
    retry: 'mesheryctl-axi model list',
  });
  const items = rows.map(normalizeModel);
  const isEmpty = items.length === 0;
  const total = listTotal(payload);
  return renderOutput([
    renderListCounts(items.length, total),
    isEmpty ? emptyState('models') : renderList('models', items, schema),
    renderHelp(
      getSuggestions({
        domain: 'model',
        action: 'list',
        // Past the last page the filters did match something.
        isEmpty: isEmpty && !(filterFlags.length > 0 && total),
        filtered: filterFlags.length > 0,
        nextPage: nextPage(q.page, q.pagesize, items.length, total),
        nextPageFlags: [
          ...filterFlags,
          ...(q.pagesize === 10 ? [] : ['--pagesize', String(q.pagesize)]),
        ],
      }),
    ),
  ]);
}

/** Only the total, so an agent does not pay for a page of rows it did not ask for. */
async function countModels(search: string | undefined): Promise<string> {
  const payload = await serverGetJson<Record<string, unknown>>({
    path: API.models,
    query: { page: 0, pagesize: 1, search },
  });
  const total = listTotal(payload);
  if (total === undefined) {
    throw new AxiError('Meshery Server did not report the number of models', 'UNKNOWN');
  }
  return renderOutput([
    encodeTotal(total),
    renderHelp(
      getSuggestions({
        domain: 'model',
        action: 'list',
        isEmpty: total === 0,
        filtered: search !== undefined,
      }),
    ),
  ]);
}

async function viewModel(args: string[]): Promise<string> {
  const schema = selectViewFields(args, viewSchema, viewSchema, 'model view');
  const name = getSinglePositional(args, ['--fields'], 'model view');
  if (!name) {
    throw new AxiError(
      'Model name is required: mesheryctl-axi model view <name>',
      'VALIDATION_ERROR',
    );
  }
  const payload = await viewResolvingName(name, modelLookup('model view'), (ref) =>
    mesheryctlJson(modelViewArgv(ref, 'json')),
  );
  return renderOutput([
    renderDetail('model', normalizeModel(asObject(payload)), schema),
    renderHelp(getSuggestions({ domain: 'model', action: 'view' })),
  ]);
}

async function contentModel(args: string[]): Promise<string> {
  const name = getSinglePositional(args, ['--format'], 'model content');
  if (!name) {
    throw new AxiError(
      'Model name is required: mesheryctl-axi model content <name> [--format yaml|json]',
      'VALIDATION_ERROR',
    );
  }
  const format = (getFlag(args, '--format') ?? 'json').toLowerCase();
  if (format !== 'yaml' && format !== 'json') {
    throw new AxiError(`--format must be yaml or json (got ${format})`, 'VALIDATION_ERROR');
  }
  const raw = await viewResolvingName(name, modelLookup('model content'), (ref) =>
    mesheryctlExec(modelViewArgv(ref, format)),
  );
  return raw.endsWith('\n') ? raw : `${raw}\n`;
}

export async function modelCommand(args: string[]): Promise<string> {
  const sub = args[0];
  if (sub === undefined || hasHelpFlag(args)) {
    return MODEL_HELP;
  }
  switch (sub) {
    case 'list':
      rejectUnknownFlags(args.slice(1), MODEL_FLAGS.list, 'model', 'list');
      rejectPositionals(
        args.slice(1),
        ['--search', '--page', '--pagesize', '--limit', '--fields'],
        'model list',
      );
      return listModels(args.slice(1));
    case 'view':
      rejectUnknownFlags(args.slice(1), MODEL_FLAGS.view, 'model', 'view');
      return viewModel(args.slice(1));
    case 'content':
      rejectUnknownFlags(args.slice(1), MODEL_FLAGS.content, 'model', 'content');
      return contentModel(args.slice(1));
    default:
      throw new AxiError(`Unknown subcommand: ${sub}`, 'VALIDATION_ERROR', [
        'Available subcommands: list, view, content',
        'mesheryctl-axi model --help',
      ]);
  }
}
