import { componentViewArgv } from './commands/component.js';
import { connectionViewArgv } from './commands/connection.js';
import {
  DESIGN_VIEW_ID_MIN_VERSION,
  designImportArgv,
  designViewArgv,
  designViewByIdArgv,
} from './commands/design.js';
import { environmentListArgv } from './commands/environment.js';
import { modelImportArgv } from './commands/model-import.js';
import { modelViewArgv } from './commands/model.js';
import { signupResendArgv, signupStartArgv, signupVerifyArgv } from './commands/signup.js';
import { workspaceViewArgv } from './commands/workspace.js';

/**
 * One wrapper-to-`mesheryctl` call the contract suite checks against a real
 * binary: the subcommand path must exist and every listed flag must appear in
 * its `--help` output. `argv` is the exact argv the wrapper sends (built by
 * the same builders the commands use, so the table cannot drift from them).
 */
export interface MesheryctlContractCase {
  /** Wrapper command, used in failure messages. */
  axi: string;
  /** Subcommand path probed as `mesheryctl <path...> --help`. */
  path: string[];
  /** Flags the wrapper passes that must be accepted by that subcommand. */
  flags: string[];
  /** Representative full argv the wrapper sends. */
  argv: string[];
  /**
   * Minimum released `mesheryctl` version (`X.Y.Z`) required by this case.
   * Set this only on cases that need a new subcommand or flag so
   * `test/contract/mesheryctl.test.ts` still checks older forms.
   */
  minVersion?: string;
}

export type SemverTuple = readonly [number, number, number];

const ANSI_CSI_PATTERN = new RegExp(`${String.fromCharCode(0x1b)}\\[[0-9;]*m`, 'g');

/** Parse `X.Y.Z` (with optional `v` prefix / pre-release suffix) into numeric tuple. */
export function parseSemver(raw: string): SemverTuple | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(raw.trim());
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** Extract the installed CLI client version from `mesheryctl version` output. */
export function parseMesheryctlClientVersion(output: string): SemverTuple | null {
  const plain = output.replace(ANSI_CSI_PATTERN, '');
  const clientMatch = /\bClient\b[\s│|:]+(v?\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)/i.exec(plain);
  if (clientMatch?.[1]) return parseSemver(clientMatch[1]);
  const lineMatch = /^v?(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)$/m.exec(plain.trim());
  return lineMatch?.[1] ? parseSemver(lineMatch[1]) : null;
}

/** True when `actual` is greater than or equal to `minVersion`. */
export function meetsMinVersion(actual: SemverTuple, minVersion: string): boolean {
  const req = parseSemver(minVersion);
  if (!req) return true;
  if (actual[0] !== req[0]) return actual[0] > req[0];
  if (actual[1] !== req[1]) return actual[1] > req[1];
  return actual[2] >= req[2];
}

/** Skip reason when the installed release is older than `c.minVersion`, unless `strict` is set. */
export function contractCaseSkipReason(
  c: Pick<MesheryctlContractCase, 'axi' | 'minVersion'>,
  clientVersion: SemverTuple | null,
  strict = false,
): string | undefined {
  if (strict || !c.minVersion || !clientVersion) return undefined;
  if (meetsMinVersion(clientVersion, c.minVersion)) return undefined;
  return `${c.axi} requires mesheryctl >= v${c.minVersion} (detected v${clientVersion.join('.')})`;
}

function viewCase(axi: string, path: string[], argv: string[]): MesheryctlContractCase {
  return { axi, path, flags: ['--output-format'], argv };
}

/**
 * Every argv this package sends to the `mesheryctl` binary. Most lists,
 * status, and context go through the Server API or local config instead
 * (see #5); `environment list` is the exception, as it accepts
 * `--output-format`. Add a case here whenever a command starts spawning a
 * new `mesheryctl` subcommand or flag.
 */
export const MESHERYCTL_CONTRACT_CASES: MesheryctlContractCase[] = [
  {
    axi: 'model import',
    path: ['model', 'import'],
    flags: ['--file'],
    argv: modelImportArgv(['-f', './my model']),
  },
  viewCase('design view', ['design', 'view'], designViewArgv('<name>', 'json')),
  {
    axi: 'design view --id',
    path: ['design', 'view'],
    // meshery/meshery#27791 landed after v1.0.88.
    minVersion: DESIGN_VIEW_ID_MIN_VERSION,
    flags: ['--id', '--output-format'],
    argv: designViewByIdArgv('<uuid>'),
  },
  viewCase('design content', ['design', 'view'], designViewArgv('<name>', 'json')),
  {
    axi: 'design import',
    path: ['design', 'import'],
    flags: ['--file', '--source-type', '--name'],
    argv: designImportArgv('<file|url>', 'Kubernetes Manifest', '<name>'),
  },
  viewCase('model view', ['model', 'view'], modelViewArgv('<name>', 'json')),
  viewCase('model content', ['model', 'view'], modelViewArgv('<name>', 'yaml')),
  viewCase('component view', ['component', 'view'], componentViewArgv('<name>', 'json')),
  viewCase('connection view', ['connection', 'view'], connectionViewArgv('<id>', 'json')),
  {
    axi: 'environment list',
    path: ['environment', 'list'],
    flags: ['--orgId', '--page', '--pagesize', '--output-format'],
    argv: environmentListArgv('<org-id>', 1, 10, 'json'),
  },
  {
    axi: 'workspace view',
    path: ['workspace', 'view'],
    flags: ['--orgId', '--output-format'],
    argv: workspaceViewArgv('<id>', '<org-id>', 'json'),
  },
  // Non-interactive `system signup` subcommands landed after v1.0.88 (meshery/meshery#25092);
  // keep them gated until `v1.0.89` is released so PR contract runs against v1.0.88 pass.
  {
    axi: 'system signup start',
    path: ['system', 'signup', 'start'],
    minVersion: '1.0.89',
    flags: [
      '--provider',
      '--email',
      '--first-name',
      '--last-name',
      '--password-file',
      '--password-stdin',
      '--output-format',
    ],
    argv: signupStartArgv({
      provider: '<provider>',
      email: '<email>',
      firstName: '<first>',
      lastName: '<last>',
      passwordFile: '<path>',
    }),
  },
  {
    axi: 'system signup verify',
    path: ['system', 'signup', 'verify'],
    minVersion: '1.0.89',
    flags: ['--signup-id', '--code', '--output-format'],
    argv: signupVerifyArgv({ signupId: '<id>', code: '123456' }),
  },
  {
    axi: 'system signup resend',
    path: ['system', 'signup', 'resend'],
    minVersion: '1.0.89',
    flags: ['--signup-id', '--output-format'],
    argv: signupResendArgv({ signupId: '<id>' }),
  },
];
