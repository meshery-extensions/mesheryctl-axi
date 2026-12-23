import { execFile } from 'node:child_process';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  MESHERYCTL_CONTRACT_CASES,
  contractCaseSkipReason,
  parseMesheryctlClientVersion,
  parseSemver,
  type SemverTuple,
} from '../../src/contract.js';
import { resolveMesheryctlBin } from '../../src/mesheryctl.js';

/**
 * Contract suite: every argv the wrapper sends to `mesheryctl` must exist on
 * a real `mesheryctl` release. Skipped unless MESHERYCTL_CONTRACT=1 so the
 * default suite stays hermetic; CI runs this file with the flag set after
 * installing the latest mesheryctl release. See issue #7.
 */
const enabled = process.env['MESHERYCTL_CONTRACT'] === '1';
const strict = process.env['MESHERYCTL_CONTRACT_STRICT'] === '1';

interface HelpResult {
  combined: string;
  exitCode: number;
}

function runBinary(bin: string, args: string[], timeout?: number): Promise<HelpResult> {
  return new Promise((resolve) => {
    const child = execFile(bin, args, { encoding: 'utf8', timeout }, (error, stdout, stderr) => {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      resolve({
        combined: `${stdout ?? ''}\n${stderr ?? ''}`,
        exitCode: typeof code === 'number' ? code : error ? 1 : 0,
      });
    });
    child.stdin?.on('error', () => {});
    child.stdin?.end();
  });
}

describe.runIf(enabled)('mesheryctl argv contract', () => {
  let clientVersion: SemverTuple | null = null;

  beforeAll(async () => {
    if (strict || !MESHERYCTL_CONTRACT_CASES.some((c) => c.minVersion !== undefined)) return;
    const explicit = process.env['MESHERYCTL_CONTRACT_CLIENT_VERSION'];
    if (explicit) {
      clientVersion = parseSemver(explicit);
      return;
    }
    const { combined } = await runBinary(resolveMesheryctlBin(), ['version'], 5000);
    clientVersion = parseMesheryctlClientVersion(combined);
  });

  for (const c of MESHERYCTL_CONTRACT_CASES) {
    it(`${c.axi}: mesheryctl ${c.path.join(' ')} accepts ${c.flags.join(', ')}`, async (ctx) => {
      const skipReason = contractCaseSkipReason(c, clientVersion, strict);
      if (skipReason) {
        ctx.skip(skipReason);
      }
      const bin = resolveMesheryctlBin();
      const { combined, exitCode } = await runBinary(bin, [...c.path, '--help']);
      expect(
        combined,
        `${c.axi} sends ${JSON.stringify(c.argv)} but the subcommand is missing: ${combined.slice(0, 300)}`,
      ).not.toMatch(/unknown command/i);
      expect(
        exitCode,
        `${c.axi}: mesheryctl ${c.path.join(' ')} --help exited ${exitCode}: ${combined.slice(0, 300)}`,
      ).toBe(0);
      for (const flag of c.flags) {
        expect(
          combined,
          `${c.axi} sends ${flag} but mesheryctl ${c.path.join(' ')} does not list it`,
        ).toContain(flag);
      }
    });
  }
});
