import { AmbiguousNameError, AxiError } from './errors.js';
import { listTotal, nextPage, serverGetJson } from './server.js';

const PAGE_SIZE = 100;
/** Most candidates an error lists, so a broad name does not flood the output. */
const MAX_CANDIDATES = 10;

export interface NameLookup {
  /** Resource name used in messages, e.g. `component`. */
  resource: string;
  /** Command to suggest for each candidate, e.g. `component view`. */
  command: string;
  /** Server API list path that supports `search`. */
  path: string;
  /** Key of the item array in the response. */
  key: string;
  /** Names an item can be referred to by. */
  names: (item: Record<string, unknown>) => unknown[];
  /** Short text that tells apart items with the same name. */
  describe: (item: Record<string, unknown>) => string;
}

/** Server search is a substring match, so read every page before comparing names. */
async function searchByName(lookup: NameLookup, name: string): Promise<Record<string, unknown>[]> {
  const found: Record<string, unknown>[] = [];
  for (let page = 0; ; page++) {
    const payload = await serverGetJson<Record<string, unknown>>({
      path: lookup.path,
      query: { search: name, page, pagesize: PAGE_SIZE },
    });
    const items = payload[lookup.key];
    if (!Array.isArray(items)) break;
    found.push(...(items as Record<string, unknown>[]));
    if (nextPage(page, PAGE_SIZE, items.length, listTotal(payload)) === undefined) break;
  }
  return found;
}

/** Items whose whole name is `name`, preferring the same letter case. */
function exactMatches(
  lookup: NameLookup,
  items: Record<string, unknown>[],
  name: string,
): Record<string, unknown>[] {
  const exact = items.filter((item) => lookup.names(item).includes(name));
  if (exact.length > 0) return exact;
  const folded = name.toLowerCase();
  return items.filter((item) =>
    lookup.names(item).some((n) => typeof n === 'string' && n.toLowerCase() === folded),
  );
}

/**
 * Run a mesheryctl view, and settle a name that matches several items.
 *
 * mesheryctl searches by substring and asks the user to pick from the matches,
 * which an agent cannot do. When that happens, look the name up on Meshery
 * Server: one item with exactly that name is viewed by ID, otherwise the error
 * lists the candidates with their IDs.
 */
export async function viewResolvingName<T>(
  ref: string,
  lookup: NameLookup,
  view: (ref: string) => Promise<T>,
): Promise<T> {
  try {
    return await view(ref);
  } catch (error) {
    if (!(error instanceof AmbiguousNameError)) throw error;
  }
  const name = ref.trim();
  const items = await searchByName(lookup, name);
  const matches = exactMatches(lookup, items, name);
  if (matches.length === 1) return view(String(matches[0]['id']));

  const candidates = matches.length > 0 ? matches : items;
  const shown = candidates.slice(0, MAX_CANDIDATES);
  throw new AxiError(
    matches.length > 0
      ? `${matches.length} ${lookup.resource}s are named '${name}'; pass the ID of one`
      : `No ${lookup.resource} is named exactly '${name}', but ${items.length} names contain it`,
    'VALIDATION_ERROR',
    [
      ...shown.map(
        (item) =>
          `mesheryctl-axi ${lookup.command} ${String(item['id'])}  # ${lookup.describe(item)}`,
      ),
      ...(candidates.length > shown.length
        ? [`${candidates.length - shown.length} more not shown; use a more specific name`]
        : []),
    ],
  );
}
