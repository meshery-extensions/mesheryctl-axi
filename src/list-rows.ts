import { AxiError } from './errors.js';
import { listTotal } from './server.js';

/** True for a plain JSON object: not null, not an array. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export type ListRowsOptions = {
  /** Response keys that may hold the rows, in order of preference. */
  keys: string[];
  /** Plural resource name for the error message, e.g. `designs`. */
  plural: string;
  /** Singular resource name for the error message, e.g. `design`. */
  singular: string;
  /** Command an agent can run to retry, shown in `help[]`. */
  retry: string;
  /** Accept a bare JSON array as the row list (older connection responses). */
  allowBareArray?: boolean;
};

/**
 * Read the rows of a Meshery Server list response.
 *
 * A definitive empty collection is reported only when the server says so: an
 * empty array, or no array with a total of 0 (the remote provider omits an
 * empty array). A body that is not an object, a missing or non-array list with
 * any other total, and a row that is not an object are UNKNOWN errors, so a
 * malformed response is never shown as "no resources" or as a blank row.
 */
export function listRows(payload: unknown, options: ListRowsOptions): Record<string, unknown>[] {
  const noList = () =>
    new AxiError(`Meshery Server returned no ${options.plural} list`, 'UNKNOWN', [options.retry]);
  let list: unknown[];
  if (options.allowBareArray && Array.isArray(payload)) {
    list = payload;
  } else {
    if (!isRecord(payload)) throw noList();
    const total = listTotal(payload);
    const key = options.keys.find((k) => Array.isArray(payload[k]));
    if (key !== undefined) {
      list = payload[key] as unknown[];
    } else if (total === 0) {
      list = [];
    } else {
      throw noList();
    }
  }
  if (!list.every(isRecord)) {
    throw new AxiError(`Meshery Server returned a malformed ${options.singular}`, 'UNKNOWN', [
      options.retry,
    ]);
  }
  return list;
}
