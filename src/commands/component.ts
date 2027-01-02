import {
  flagValue,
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
import { viewResolvingName, type NameLookup } from '../resolve.js';
import { listQueryFromFlags, listTotal, nextPage, serverGetJson } from '../server.js';
import { getSuggestions, suggestionFlag } from '../suggestions.js';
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

const LIST_VALUE_FLAGS = [
  '--page',
  '--pagesize',
  '--limit',
  '--fields',
  '--model',
  '--search',
] as const;

export const COMPONENT_FLAGS: Record<string, readonly string[]> = {
  list: [...LIST_VALUE_FLAGS, '--full'],
  view: ['--fields', '--full'],
};

export const COMPONENT_HELP = `usage: mesheryctl-axi component <subcommand>
subcommands[2]:
  list, view
flags{list}:
  --model, --search, --page, --pagesize, --limit, --fields, --full
flags{view}:
  --fields, --full
examples:
  mesheryctl-axi component list
  mesheryctl-axi component list --model kubernetes --search Pod
  mesheryctl-axi component view <name|id>
`;

const listSchema: FieldDef[] = [field('name'), field('kind'), field('model'), field('version')];

const viewSchema: FieldDef[] = [
  field('name'),
  field('kind'),
  field('model'),
  field('version'),
  field('apiVersion', 'api_version'),
];

/**
 * argv the wrapper sends to `mesheryctl component view`.
 * Exported so the mesheryctl contract suite can check it against a real binary.
 */
export function componentViewArgv(name: string, format: string): string[] {
  return mesheryctlViewArgv('component', name, format);
}

function normalizeComponent(item: Record<string, unknown>): Record<string, unknown> {
  const model = item['model'];
  const modelObj =
    typeof model === 'object' && model !== null ? (model as Record<string, unknown>) : undefined;
  const modelName = modelObj !== undefined ? (modelObj['name'] ?? modelObj['Name']) : model;
  const nestedModel =
    typeof modelObj?.['model'] === 'object' && modelObj?.['model'] !== null
      ? (modelObj['model'] as Record<string, unknown>)
      : undefined;
  const modelReleaseVersion = nestedModel?.['version'] ?? nestedModel?.['Version'];

  const compObj =
    typeof item['component'] === 'object' && item['component'] !== null
      ? (item['component'] as Record<string, unknown>)
      : undefined;
  const resourceVersion =
    compObj?.['version'] ?? compObj?.['apiVersion'] ?? compObj?.['api_version'];

  const kind = compObj?.['kind'] ?? compObj?.['Kind'] ?? item['kind'] ?? item['Kind'];

  const apiVersion = resourceVersion ?? item['apiVersion'] ?? item['api_version'];

  const version = modelReleaseVersion ?? resourceVersion ?? item['version'];

  return {
    name: item['name'] ?? item['displayName'] ?? item['DisplayName'] ?? item['Name'],
    kind,
    model: modelName,
    version,
    apiVersion,
  };
}

/** Several models can define a component with the same name, so show the model too. */
const componentLookup: NameLookup = {
  resource: 'component',
  command: 'component view',
  path: API.components,
  key: 'components',
  names: (item) => [normalizeComponent(item)['name']],
  describe: (item) => {
    const { name, model, version, apiVersion } = normalizeComponent(item);
    return `${name}, model ${model} ${version}, API version ${apiVersion}`;
  },
};

/** Server API path for the components of every model, or of one model. */
function componentsPath(model: string | undefined): string {
  return model === undefined
    ? API.components
    : `${API.models}/${encodeURIComponent(model)}/components`;
}

async function listComponents(args: string[]): Promise<string> {
  const schema = selectFields(args, listSchema, viewSchema, 'component list');
  const q = listQueryFromFlags(args);
  const model = flagValue(args, '--model', 'component list');
  const search = flagValue(args, '--search', 'component list');
  const filterFlags = [
    ...(model === undefined ? [] : [suggestionFlag('--model', model)]),
    ...(search === undefined ? [] : [suggestionFlag('--search', search)]),
  ];
  const payload = await serverGetJson<Record<string, unknown>>({
    path: componentsPath(model),
    query: { page: q.page, pagesize: q.pagesize, search },
  });
  const rows = listRows(payload, {
    keys: ['components'],
    plural: 'components',
    singular: 'component',
    retry: 'mesheryctl-axi component list',
  });
  const items = rows.map(normalizeComponent);
  const isEmpty = items.length === 0;
  const total = listTotal(payload);
  return renderOutput([
    renderListCounts(items.length, total),
    isEmpty ? emptyState('components') : renderList('components', items, schema),
    renderHelp(
      getSuggestions({
        domain: 'component',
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

async function viewComponent(args: string[]): Promise<string> {
  const schema = selectViewFields(args, viewSchema, viewSchema, 'component view');
  const name = getSinglePositional(args, ['--fields'], 'component view');
  if (!name) {
    throw new AxiError(
      'Component name is required: mesheryctl-axi component view <name>',
      'VALIDATION_ERROR',
    );
  }
  const payload = await viewResolvingName(name, componentLookup, (ref) =>
    mesheryctlJson(componentViewArgv(ref, 'json')),
  );
  return renderOutput([
    renderDetail('component', normalizeComponent(asObject(payload)), schema),
    renderHelp(getSuggestions({ domain: 'component', action: 'view' })),
  ]);
}

export async function componentCommand(args: string[]): Promise<string> {
  const sub = args[0];
  if (sub === undefined || hasHelpFlag(args)) {
    return COMPONENT_HELP;
  }
  switch (sub) {
    case 'list':
      rejectUnknownFlags(args.slice(1), COMPONENT_FLAGS.list, 'component', 'list');
      rejectPositionals(args.slice(1), LIST_VALUE_FLAGS, 'component list');
      return listComponents(args.slice(1));
    case 'view':
      rejectUnknownFlags(args.slice(1), COMPONENT_FLAGS.view, 'component', 'view');
      return viewComponent(args.slice(1));
    default:
      throw new AxiError(`Unknown subcommand: ${sub}`, 'VALIDATION_ERROR', [
        'Available subcommands: list, view',
        'mesheryctl-axi component --help',
      ]);
  }
}
