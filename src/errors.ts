import { AxiError, exitCodeForError } from 'axi-sdk-js';

export type ErrorCode =
  | 'NOT_FOUND'
  | 'AUTH_REQUIRED'
  | 'VALIDATION_ERROR'
  | 'MESHERYCTL_NOT_INSTALLED'
  | 'MESHERYCTL_INCOMPATIBLE'
  | 'PARTIAL_FAILURE'
  | 'RATE_LIMITED'
  | 'UNKNOWN';

export { AxiError, exitCodeForError };

/** AxiError that carries pre-rendered TOON results printed ahead of the error block. */
export class AxiResultsError extends AxiError {
  constructor(
    message: string,
    code: ErrorCode,
    readonly results: string,
    suggestions: string[] = [],
  ) {
    super(message, code, suggestions);
  }
}

/**
 * A command that ran but did not fully succeed. `results` is its normal TOON
 * output, printed ahead of the error so per-item outcomes are not lost.
 */
export class AxiPartialFailureError extends AxiResultsError {
  constructor(message: string, results: string, suggestions: string[] = []) {
    super(message, 'PARTIAL_FAILURE', results, suggestions);
  }
}

/** A rate-limited request that still emits structured TOON status and retry guidance. */
export class AxiRateLimitError extends AxiResultsError {
  constructor(message: string, results: string, suggestions: string[] = []) {
    super(message, 'RATE_LIMITED', results, suggestions);
  }
}

/** mesheryctl found several items for a name and wanted the user to pick one. */
export class AmbiguousNameError extends AxiError {
  constructor(message: string) {
    super(message, 'VALIDATION_ERROR', ['Pass the ID instead of the name']);
  }
}

/** Default minimum for JSON views. Commands that need newer flags override `requiredVersion`. */
export const REQUIRED_MESHERYCTL_HINT = 'v1.0.69+';

/** Minimum mesheryctl release supporting non-interactive `system signup` subcommands. */
export const REQUIRED_SIGNUP_MESHERYCTL_HINT = 'v1.0.89+';

export interface MapMesheryctlErrorOptions {
  requiredVersion?: string;
  incompatibleNotes?: readonly string[];
}

export function mesheryctlNotInstalledError(): AxiError {
  return new AxiError(
    'mesheryctl is not installed — see https://docs.meshery.io/installation (set MESHERYCTL_BIN to override)',
    'MESHERYCTL_NOT_INSTALLED',
    [
      'Install mesheryctl: https://docs.meshery.io/installation',
      'Or set MESHERYCTL_BIN to an executable mesheryctl binary',
    ],
  );
}

export function mesheryctlIncompatibleError(
  detail: string,
  requiredVersion = REQUIRED_MESHERYCTL_HINT,
  notes: readonly string[] = [
    'List/status reporting uses the Meshery Server API when the CLI lacks -o json',
  ],
): AxiError {
  return new AxiError(detail, 'MESHERYCTL_INCOMPATIBLE', [
    `Upgrade mesheryctl to ${requiredVersion} (or newer)`,
    'Install: https://docs.meshery.io/installation',
    ...notes,
  ]);
}

/**
 * Phrases mesheryctl prints when the request failed for lack of a valid login
 * (see ErrUnauthenticated, ErrInvalidToken and ErrAttachAuthToken in
 * mesheryctl/pkg/utils/error.go). Bare "auth", "login" or "token" substrings
 * are not enough: they also occur in resource names such as "oauth2-proxy",
 * file names such as "author-notes.yaml", and YAML parser errors.
 */
const AUTH_FAILURE_PATTERNS: readonly RegExp[] = [
  /\bunauthori[sz]ed\b/i,
  /\bunauthenticated\b/i,
  /\bauthentication (?:required|failed|token not found)\b/i,
  /\b(?:invalid|expired) (?:authentication |auth |user )?token\b/i,
  /\btoken (?:has expired|is (?:invalid|expired)|has expired or is invalid)\b/i,
  /\b(?:not|haven't|have not) logged in\b/i,
  /\bmesheryctl system login\b/i,
  /\b(?:HTTP|status(?: code)?) ?401\b/i,
];

/**
 * Drop double-quoted spans: mesheryctl quotes user-supplied names with %q, and a
 * design named "unauthorized-access" is not an authentication failure.
 */
function withoutQuoted(text: string): string {
  return text.replace(/"[^"\n]*"/g, '""');
}

/** True when mesheryctl's output reports an authentication failure. */
function isAuthFailure(text: string): boolean {
  const unquoted = withoutQuoted(text);
  return AUTH_FAILURE_PATTERNS.some((pattern) => pattern.test(unquoted));
}

/**
 * How mesheryctl reports a name that needs an interactive choice: an
 * ErrAmbiguousSelection for models, components and connections, and the
 * selection prompt itself for designs.
 */
const AMBIGUOUS_NAME_PATTERN = /requires an interactive selection|Use the arrow keys to navigate/;

export function mapMesheryctlError(
  stderr: string,
  exitCode: number,
  options?: MapMesheryctlErrorOptions,
): AxiError {
  // mesheryctl prints deprecation warnings to stderr ahead of the actual error.
  const text = stderr
    .split(/\r?\n/)
    .filter((line) => !line.startsWith('DEPRECATION:'))
    .join('\n')
    .trim();
  const first = text.split('\n')[0] ?? '';

  if (/unknown flag|unknown command|unknown shorthand/i.test(text)) {
    const requiredVersion = options?.requiredVersion ?? REQUIRED_MESHERYCTL_HINT;
    return mesheryctlIncompatibleError(
      first || `mesheryctl rejected a flag/command (need ${requiredVersion})`,
      requiredVersion,
      options?.incompatibleNotes,
    );
  }
  if (AMBIGUOUS_NAME_PATTERN.test(withoutQuoted(text))) {
    return new AmbiguousNameError('Several items match this name');
  }
  if (isAuthFailure(text)) {
    return new AxiError(first || 'Meshery authentication required', 'AUTH_REQUIRED', [
      'Run `mesheryctl system login` (or provider login) and retry',
    ]);
  }
  if (/not found|no such|does not exist/i.test(text)) {
    return new AxiError(first || 'Resource not found', 'NOT_FOUND');
  }
  return new AxiError(first || `mesheryctl exited with code ${exitCode}`, 'UNKNOWN');
}
