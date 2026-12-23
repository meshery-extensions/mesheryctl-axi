import { afterEach, describe, expect, it, vi } from 'vitest';
import { main } from '../src/cli.js';
import { setSignupStdinReader } from '../src/commands/signup.js';
import { systemCommand } from '../src/commands/system.js';
import {
  MESHERYCTL_CONTRACT_CASES,
  contractCaseSkipReason,
  meetsMinVersion,
  parseMesheryctlClientVersion,
} from '../src/contract.js';
import { AxiError, AxiRateLimitError, REQUIRED_SIGNUP_MESHERYCTL_HINT } from '../src/errors.js';
import { mesheryctlRaw, setMesheryctlRunner, type ExecResult } from '../src/mesheryctl.js';

const SIGNUP_ID = '11111111-2222-4333-8444-555555555555';
const SECRET_PW = 'correct-horse-battery-99';
const SECRET_TOKEN = 'eyJhbGciOiJub25lIn0.secret-token-value';

function okJson(payload: unknown): ExecResult {
  return { stdout: `${JSON.stringify(payload)}\n`, stderr: '', exitCode: 0 };
}

async function runCli(argv: string[]): Promise<{ out: string; exitCode: number | undefined }> {
  let out = '';
  const prevExitCode = process.exitCode;
  process.exitCode = undefined;
  try {
    await main({
      argv,
      stdout: {
        write: (chunk: string) => {
          out += chunk;
          return true;
        },
      },
    });
    return { out, exitCode: process.exitCode };
  } finally {
    process.exitCode = prevExitCode;
  }
}

afterEach(() => {
  setMesheryctlRunner(undefined);
  setSignupStdinReader(undefined);
});

describe('system signup help and step routing', () => {
  it('returns signup usage for help invocations', async () => {
    for (const args of [
      ['signup'],
      ['signup', '--help'],
      ['signup', '-h'],
      ['signup', 'start', '-h'],
    ]) {
      const out = await systemCommand(args);
      expect(out).toContain('usage: mesheryctl-axi system signup');
      expect(out).toContain('start, verify, resend');
    }
  });

  it('rejects unknown signup steps with VALIDATION_ERROR', async () => {
    await expect(systemCommand(['signup', 'bogus'])).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      message: expect.stringContaining('Unknown signup step'),
    });
  });
});

describe('system signup validation and security boundaries', () => {
  const baseStart = [
    'signup',
    'start',
    '-p',
    'Meshery',
    '--email',
    'jane@example.com',
    '--first-name',
    'Jane',
    '--last-name',
    'Doe',
  ];

  it('rejects --password flag and never leaks its value or spawns mesheryctl', async () => {
    const runner = vi.fn();
    setMesheryctlRunner(runner);

    let thrown: unknown;
    try {
      await systemCommand([...baseStart, '--password', SECRET_PW]);
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(AxiError);
    const err = thrown as AxiError;
    expect(err.code).toBe('VALIDATION_ERROR');
    expect(err.message).toContain('--password');
    expect(err.message).not.toContain(SECRET_PW);
    expect(runner).not.toHaveBeenCalled();
  });

  it('rejects missing, conflicting, or invalid start inputs before spawning mesheryctl', async () => {
    const runner = vi.fn();
    setMesheryctlRunner(runner);

    const invalidCases: string[][] = [
      [
        'signup',
        'start',
        '--email',
        'jane@example.com',
        '--first-name',
        'Jane',
        '--last-name',
        'Doe',
        '--password-file',
        './pw.txt',
      ],
      [
        'signup',
        'start',
        '-p',
        'Meshery',
        '--first-name',
        'Jane',
        '--last-name',
        'Doe',
        '--password-file',
        './pw.txt',
      ],
      [
        'signup',
        'start',
        '-p',
        'Meshery',
        '--email',
        'not-an-email',
        '--first-name',
        'Jane',
        '--last-name',
        'Doe',
        '--password-file',
        './pw.txt',
      ],
      [
        'signup',
        'start',
        '-p',
        'Meshery',
        '--email',
        'jane@example.com',
        '--last-name',
        'Doe',
        '--password-file',
        './pw.txt',
      ],
      [
        'signup',
        'start',
        '-p',
        'Meshery',
        '--email',
        'jane@example.com',
        '--first-name',
        'Jane',
        '--password-file',
        './pw.txt',
      ],
      baseStart,
      [...baseStart, '--password-file', './pw.txt', '--password-stdin'],
      [...baseStart, '--password-file', './pw.txt', 'unexpected-positional'],
      [...baseStart, '--password-file', '--email'],
      [...baseStart, '--password-file', './pw.txt', '--output-format', 'json'],
    ];

    for (const args of invalidCases) {
      await expect(systemCommand(args)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    }
    expect(runner).not.toHaveBeenCalled();
  });

  it.each([
    'http://cloud.example.com',
    'http://localhost.evil.com',
    'http://127.0.0.1.evil.com',
    'http://192.168.1.50:9081',
  ])('refuses non-localhost http:// provider URL %s before spawning mesheryctl', async (url) => {
    const runner = vi.fn();
    setMesheryctlRunner(runner);

    await expect(
      systemCommand([
        'signup',
        'start',
        '-p',
        url,
        '--email',
        'jane@example.com',
        '--first-name',
        'Jane',
        '--last-name',
        'Doe',
        '--password-file',
        './pw.txt',
      ]),
    ).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      message: expect.stringContaining('non-HTTPS'),
    });
    expect(runner).not.toHaveBeenCalled();
  });

  it.each([
    'http://localhost:9081',
    'http://127.0.0.1:9081',
    'http://[::1]:9081',
    'https://cloud.layer5.io',
  ])('allows loopback http:// and remote https:// provider URL %s', async (url) => {
    const runner = vi.fn(async () =>
      okJson({ status: 'code_sent', signupId: SIGNUP_ID, email: 'jane@example.com' }),
    );
    setMesheryctlRunner(runner);

    const out = await systemCommand([
      'signup',
      'start',
      '-p',
      url,
      '--email',
      'jane@example.com',
      '--first-name',
      'Jane',
      '--last-name',
      'Doe',
      '--password-file',
      './pw.txt',
    ]);
    expect(out).toContain('status: code_sent');
    expect(runner).toHaveBeenCalledTimes(1);
    expect(runner.mock.calls[0]![1]).toContain(url);
  });

  it('validates verify --code, --signup-id, and resend --signup-id upfront', async () => {
    const runner = vi.fn();
    setMesheryctlRunner(runner);

    for (const args of [
      ['signup', 'verify'],
      ['signup', 'verify', '--code', '12345'],
      ['signup', 'verify', '--code', 'abcdef'],
      ['signup', 'verify', '--code', '123456', '--signup-id', '../../escape'],
      ['signup', 'verify', '--signup-id', '--code', '123456'],
      ['signup', 'verify', '--code', '123456', 'extra'],
      ['signup', 'resend', '--signup-id', 'not-a-uuid'],
      ['signup', 'resend', '--signup-id'],
      ['signup', 'resend', 'extra'],
    ]) {
      await expect(systemCommand(args)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    }
    expect(runner).not.toHaveBeenCalled();
  });

  it('rejects short stdin password without echoing it', async () => {
    const runner = vi.fn();
    setMesheryctlRunner(runner);
    setSignupStdinReader(async () => 'short1\n');

    let thrown: unknown;
    try {
      await systemCommand([...baseStart, '--password-stdin']);
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(AxiError);
    expect((thrown as AxiError).code).toBe('VALIDATION_ERROR');
    expect((thrown as AxiError).message).not.toContain('short1');
    expect(runner).not.toHaveBeenCalled();
  });
});

describe('system signup flows and output contract', () => {
  it('start with --password-file emits code_sent TOON and follow-up hints', async () => {
    let seenArgs: string[] = [];
    let seenStdin: string | undefined;
    setMesheryctlRunner(async (_bin, args, _env, stdin) => {
      seenArgs = args;
      seenStdin = stdin;
      return okJson({ status: 'code_sent', signupId: SIGNUP_ID, email: 'jane@example.com' });
    });

    const out = await systemCommand([
      'signup',
      'start',
      '-p',
      'Meshery',
      '--email',
      'jane@example.com',
      '--first-name',
      'Jane',
      '--last-name',
      'Doe',
      '--password-file',
      './pw.txt',
    ]);

    expect(seenArgs).toEqual([
      'system',
      'signup',
      'start',
      '--provider',
      'Meshery',
      '--email',
      'jane@example.com',
      '--first-name',
      'Jane',
      '--last-name',
      'Doe',
      '--password-file',
      './pw.txt',
      '--output-format',
      'json',
    ]);
    expect(seenStdin).toBeUndefined();
    expect(out).toContain('signup:');
    expect(out).toContain('status: code_sent');
    expect(out).toContain(`signupId: ${SIGNUP_ID}`);
    expect(out).toContain('email: jane@example.com');
    expect(out).not.toContain('retryAfterSeconds');
    expect(out).toContain(
      `mesheryctl-axi system signup verify --signup-id ${SIGNUP_ID} --code <6-digit-code>`,
    );
    expect(out).toContain(`mesheryctl-axi system signup resend --signup-id ${SIGNUP_ID}`);
  });

  it('start with --password-stdin pipes password via stdin and never puts it in argv or output', async () => {
    let seenArgs: string[] = [];
    let seenStdin: string | undefined;
    setSignupStdinReader(async () => `${SECRET_PW}\n`);
    setMesheryctlRunner(async (_bin, args, _env, stdin) => {
      seenArgs = args;
      seenStdin = stdin;
      return okJson({ status: 'code_sent', signupId: SIGNUP_ID, email: 'jane@example.com' });
    });

    const { out, exitCode } = await runCli([
      'system',
      'signup',
      'start',
      '-p',
      'Meshery',
      '--email',
      'jane@example.com',
      '--first-name',
      'Jane',
      '--last-name',
      'Doe',
      '--password-stdin',
    ]);

    expect(exitCode).toBeUndefined();
    expect(seenArgs).toContain('--password-stdin');
    expect(seenArgs.join(' ')).not.toContain(SECRET_PW);
    expect(seenStdin).toBe(`${SECRET_PW}\n`);
    expect(out).toContain('status: code_sent');
    expect(out).not.toContain(SECRET_PW);
  });

  it('verify emits verified TOON and never exposes tokens', async () => {
    let seenArgs: string[] = [];
    setMesheryctlRunner(async (_bin, args) => {
      seenArgs = args;
      return okJson({ status: 'verified', signupId: SIGNUP_ID, email: 'jane@example.com' });
    });

    const out = await systemCommand(['signup', 'verify', '--code', '123456']);
    expect(seenArgs).toEqual([
      'system',
      'signup',
      'verify',
      '--code',
      '123456',
      '--output-format',
      'json',
    ]);
    expect(out).toContain('status: verified');
    expect(out).toContain(`signupId: ${SIGNUP_ID}`);
    expect(out).toContain('email: jane@example.com');
    expect(out).toContain('mesheryctl-axi system context');
    expect(out).toContain('mesheryctl-axi system status');
    expect(out).not.toContain(SECRET_TOKEN);
  });

  it('resend emits code_sent TOON and suggests verify', async () => {
    let seenArgs: string[] = [];
    setMesheryctlRunner(async (_bin, args) => {
      seenArgs = args;
      return okJson({ status: 'code_sent', signupId: SIGNUP_ID, email: 'jane@example.com' });
    });

    const out = await systemCommand(['signup', 'resend', '--signup-id', SIGNUP_ID]);
    expect(seenArgs).toEqual([
      'system',
      'signup',
      'resend',
      '--signup-id',
      SIGNUP_ID,
      '--output-format',
      'json',
    ]);
    expect(out).toContain('status: code_sent');
    expect(out).toContain(
      `mesheryctl-axi system signup verify --signup-id ${SIGNUP_ID} --code <6-digit-code>`,
    );
  });

  it('handles 202 provisioning on verify non-blockingly with retryAfterSeconds and exit 0', async () => {
    setMesheryctlRunner(async () =>
      okJson({
        status: 'provisioning',
        signupId: SIGNUP_ID,
        email: 'jane@example.com',
        retryAfterSeconds: 5,
      }),
    );

    const { out, exitCode } = await runCli([
      'system',
      'signup',
      'verify',
      '--signup-id',
      SIGNUP_ID,
      '--code',
      '123456',
    ]);

    expect(exitCode).toBeUndefined();
    expect(out).toContain('status: provisioning');
    expect(out).toContain(`signupId: ${SIGNUP_ID}`);
    expect(out).toContain('email: jane@example.com');
    expect(out).toContain('retryAfterSeconds: 5');
    expect(out).toContain(
      `Wait 5s and retry: mesheryctl-axi system signup verify --signup-id ${SIGNUP_ID} --code <6-digit-code>`,
    );
  });

  it('handles 429 rate limit on verify/start/resend with structured TOON, retry hint, and exit 1', async () => {
    setMesheryctlRunner(async () => ({
      stdout: `${JSON.stringify({
        status: 'rate_limited',
        signupId: SIGNUP_ID,
        email: 'jane@example.com',
        retryAfterSeconds: 7,
      })}\n`,
      stderr: 'Error: Too many sign-up requests\nError code: mesheryctl-1272\n',
      exitCode: 1,
    }));

    await expect(
      systemCommand(['signup', 'verify', '--signup-id', SIGNUP_ID, '--code', '123456']),
    ).rejects.toBeInstanceOf(AxiRateLimitError);

    const { out, exitCode } = await runCli([
      'system',
      'signup',
      'verify',
      '--signup-id',
      SIGNUP_ID,
      '--code',
      '123456',
    ]);
    expect(exitCode).toBe(1);
    expect(out).toContain('status: rate_limited');
    expect(out).toContain(`signupId: ${SIGNUP_ID}`);
    expect(out).toContain('retryAfterSeconds: 7');
    expect(out).toContain('code: RATE_LIMITED');
    expect(out).toContain(
      `Wait 7s and retry: mesheryctl-axi system signup verify --signup-id ${SIGNUP_ID} --code <6-digit-code>`,
    );

    // start 429 omits signupId before an account is created
    setMesheryctlRunner(async () => ({
      stdout: `${JSON.stringify({
        status: 'rate_limited',
        email: 'jane@example.com',
        retryAfterSeconds: 12,
      })}\n`,
      stderr: 'Error: Too many sign-up requests\nError code: mesheryctl-1272\n',
      exitCode: 1,
    }));
    const start429 = await runCli([
      'system',
      'signup',
      'start',
      '-p',
      'Meshery',
      '--email',
      'jane@example.com',
      '--first-name',
      'Jane',
      '--last-name',
      'Doe',
      '--password-file',
      './pw.txt',
    ]);
    expect(start429.exitCode).toBe(1);
    expect(start429.out).toContain('status: rate_limited');
    expect(start429.out).not.toContain('signupId');
    expect(start429.out).toContain('retryAfterSeconds: 12');
    expect(start429.out).toContain('Wait 12s and retry: mesheryctl-axi system signup start');
  });

  it('redacts echoed secrets and JSON-escaped secret strings from upstream diagnostics', async () => {
    setSignupStdinReader(async () => `${SECRET_PW}\n`);
    setMesheryctlRunner(async () => ({
      stdout: '',
      stderr: `Error: Sign-up was refused (${SECRET_PW} {"token":"${SECRET_TOKEN}","password":"prefix\\"suffix\\\\tail","accessToken":"tok\\"end"})\nError code: mesheryctl-1271\n`,
      exitCode: 1,
    }));

    const { out, exitCode } = await runCli([
      'system',
      'signup',
      'start',
      '-p',
      'Meshery',
      '--email',
      'jane@example.com',
      '--first-name',
      'Jane',
      '--last-name',
      'Doe',
      '--password-stdin',
    ]);

    expect(exitCode).toBe(1);
    expect(out).toContain('[redacted]');
    expect(out).not.toContain(SECRET_PW);
    expect(out).not.toContain(SECRET_TOKEN);
    expect(out).not.toContain('suffix');
    expect(out).not.toContain('tail');
    expect(out).not.toContain('end"');
  });

  it('masks JSON secret field values before literal replacement when password matches a field name', async () => {
    setSignupStdinReader(async () => 'accessToken\n');
    setMesheryctlRunner(async () => ({
      stdout: '',
      stderr: `Error: Sign-up refused ({"accessToken":"${SECRET_TOKEN}"})\nError code: mesheryctl-1271\n`,
      exitCode: 1,
    }));

    const { out, exitCode } = await runCli([
      'system',
      'signup',
      'start',
      '-p',
      'Meshery',
      '--email',
      'jane@example.com',
      '--first-name',
      'Jane',
      '--last-name',
      'Doe',
      '--password-stdin',
    ]);

    expect(exitCode).toBe(1);
    expect(out).toContain('[redacted]');
    expect(out).not.toContain('accessToken');
    expect(out).not.toContain(SECRET_TOKEN);
  });

  it('redacts the full password when the password itself contains a sensitive JSON field', async () => {
    const jsonShapedPw = 'AlphaPrefix{"token":"hunter2secret"}OmegaSuffix';
    setSignupStdinReader(async () => `${jsonShapedPw}\n`);
    setMesheryctlRunner(async () => ({
      stdout: '',
      stderr: `Error: Sign-up refused (${jsonShapedPw})\nError code: mesheryctl-1271\n`,
      exitCode: 1,
    }));

    const { out, exitCode } = await runCli([
      'system',
      'signup',
      'start',
      '-p',
      'Meshery',
      '--email',
      'jane@example.com',
      '--first-name',
      'Jane',
      '--last-name',
      'Doe',
      '--password-stdin',
    ]);

    expect(exitCode).toBe(1);
    expect(out).toContain('[redacted]');
    expect(out).not.toContain('AlphaPrefix');
    expect(out).not.toContain('OmegaSuffix');
    expect(out).not.toContain('hunter2secret');
    expect(out).not.toContain('"token"');
  });

  it('redacts boundary-crossing JSON-shaped passwords when echoed bare or inside a sensitive field', async () => {
    const boundaryPw =
      'AlphaPrefix{"token":"hunter2secret"token:"hunter2secret"token:"hunter2secret"}';
    const startArgs = [
      'system',
      'signup',
      'start',
      '-p',
      'Meshery',
      '--email',
      'jane@example.com',
      '--first-name',
      'Jane',
      '--last-name',
      'Doe',
      '--password-stdin',
    ];

    setSignupStdinReader(async () => `${boundaryPw}\n`);
    setMesheryctlRunner(async () => ({
      stdout: '',
      stderr: `Error: Sign-up refused (${boundaryPw})\nError code: mesheryctl-1271\n`,
      exitCode: 1,
    }));
    const bare = await runCli(startArgs);
    expect(bare.exitCode).toBe(1);
    expect(bare.out).toContain('[redacted]');
    expect(bare.out).not.toContain('AlphaPrefix');
    expect(bare.out).not.toContain('hunter2secret');
    expect(bare.out).not.toContain('"token"');

    setMesheryctlRunner(async () => ({
      stdout: '',
      stderr: `Error: Sign-up refused ({"token":"${boundaryPw}"})\nError code: mesheryctl-1271\n`,
      exitCode: 1,
    }));
    const wrapped = await runCli(startArgs);
    expect(wrapped.exitCode).toBe(1);
    expect(wrapped.out).toContain('[redacted]');
    expect(wrapped.out).not.toContain('AlphaPrefix');
    expect(wrapped.out).not.toContain('hunter2secret');
  });

  it('redacts JSON-escaped echoes of JSON-shaped passwords completely', async () => {
    const jsonShapedPw = 'AlphaPrefix{"token":"hunter2secret"}OmegaSuffix';
    const escapedPw = JSON.stringify(jsonShapedPw).slice(1, -1);
    const startArgs = [
      'system',
      'signup',
      'start',
      '-p',
      'Meshery',
      '--email',
      'jane@example.com',
      '--first-name',
      'Jane',
      '--last-name',
      'Doe',
      '--password-stdin',
    ];

    setSignupStdinReader(async () => `${jsonShapedPw}\n`);
    setMesheryctlRunner(async () => ({
      stdout: '',
      stderr: `Error: Sign-up refused (${escapedPw})\nError code: mesheryctl-1271\n`,
      exitCode: 1,
    }));
    const bareEscaped = await runCli(startArgs);
    expect(bareEscaped.exitCode).toBe(1);
    expect(bareEscaped.out).toContain('[redacted]');
    expect(bareEscaped.out).not.toContain('AlphaPrefix');
    expect(bareEscaped.out).not.toContain('OmegaSuffix');
    expect(bareEscaped.out).not.toContain('hunter2secret');

    setMesheryctlRunner(async () => ({
      stdout: '',
      stderr: `Error: Sign-up refused ({"token":"${escapedPw}"})\nError code: mesheryctl-1271\n`,
      exitCode: 1,
    }));
    const wrappedEscaped = await runCli(startArgs);
    expect(wrappedEscaped.exitCode).toBe(1);
    expect(wrappedEscaped.out).toContain('[redacted]');
    expect(wrappedEscaped.out).not.toContain('AlphaPrefix');
    expect(wrappedEscaped.out).not.toContain('OmegaSuffix');
    expect(wrappedEscaped.out).not.toContain('hunter2secret');
  });

  it('maps upstream non-HTTPS remote provider refusal to VALIDATION_ERROR and email_in_use to UNKNOWN (not AUTH_REQUIRED)', async () => {
    setMesheryctlRunner(async () => ({
      stdout: '',
      stderr:
        'Error: Invalid sign-up input: Provider "Cloud" URL "http://cloud.example.com" does not use HTTPS.\nError code: mesheryctl-1269\n',
      exitCode: 1,
    }));
    await expect(
      systemCommand([
        'signup',
        'start',
        '-p',
        'Cloud',
        '--email',
        'jane@example.com',
        '--first-name',
        'Jane',
        '--last-name',
        'Doe',
        '--password-file',
        './pw.txt',
      ]),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    setMesheryctlRunner(async () => ({
      stdout: '',
      stderr:
        'Error: An account already exists for this email address. Sign in with `mesheryctl system login`.\nError code: mesheryctl-1271\n',
      exitCode: 1,
    }));
    await expect(
      systemCommand([
        'signup',
        'start',
        '-p',
        'Meshery',
        '--email',
        'jane@example.com',
        '--first-name',
        'Jane',
        '--last-name',
        'Doe',
        '--password-file',
        './pw.txt',
      ]),
    ).rejects.toMatchObject({
      code: 'UNKNOWN',
      suggestions: ['Sign in with `mesheryctl system login`'],
    });
  });

  it.each([
    'Error: unknown command "start" for "mesheryctl system signup"\n',
    'Error: unknown flag: --password-stdin\n',
    'Error: Sign-up needs an interactive terminal\n',
  ])(
    'maps unsupported older mesheryctl binary (%s) to MESHERYCTL_INCOMPATIBLE with signup version guidance',
    async (stderr) => {
      setMesheryctlRunner(async () => ({ stdout: '', stderr, exitCode: 1 }));
      let thrown: unknown;
      try {
        await systemCommand(['signup', 'resend', '--signup-id', SIGNUP_ID]);
      } catch (e) {
        thrown = e;
      }
      expect(thrown).toBeInstanceOf(AxiError);
      const err = thrown as AxiError;
      expect(err.code).toBe('MESHERYCTL_INCOMPATIBLE');
      const joined = err.suggestions.join(' ');
      expect(joined).toContain(REQUIRED_SIGNUP_MESHERYCTL_HINT);
      expect(joined).not.toContain('v1.0.69');
      expect(joined).not.toContain('List/status reporting');
    },
  );
});

describe('signup contract version gating', () => {
  it('marks all three signup contract cases with minVersion 1.0.89 and parses mesheryctl version output', () => {
    const signupCases = MESHERYCTL_CONTRACT_CASES.filter((c) => c.axi.startsWith('system signup'));
    expect(signupCases.map((c) => c.axi)).toEqual([
      'system signup start',
      'system signup verify',
      'system signup resend',
    ]);
    for (const c of signupCases) {
      expect(c.minVersion).toBe('1.0.89');
    }

    const v1088Output = [
      '         Version  GitSHA',
      'Client   v1.0.88  abcdef1',
      'Server   v0.8.0   1234567',
    ].join('\n');
    const detected1088 = parseMesheryctlClientVersion(v1088Output);
    expect(detected1088).toEqual([1, 0, 88]);
    expect(meetsMinVersion(detected1088!, '1.0.89')).toBe(false);
    expect(contractCaseSkipReason(signupCases[0]!, detected1088)).toContain('v1.0.89');
    expect(contractCaseSkipReason(signupCases[0]!, detected1088, true)).toBeUndefined();

    const v1089Output = '│ Client │ v1.0.89 │ abcdef2 │\n│ Server │ unavailable │ unavailable │';
    const detected1089 = parseMesheryctlClientVersion(v1089Output);
    expect(detected1089).toEqual([1, 0, 89]);
    expect(meetsMinVersion(detected1089!, '1.0.89')).toBe(true);
    expect(contractCaseSkipReason(signupCases[0]!, detected1089)).toBeUndefined();

    expect(parseMesheryctlClientVersion('Client  Not Set  unknown')).toBeNull();
    expect(contractCaseSkipReason(signupCases[0]!, null)).toBeUndefined();
  });
});

describe('mesheryctlRaw stdin piping through defaultRunner', () => {
  it('delivers stdin payload to the spawned process without hanging', async () => {
    const origBin = process.env['MESHERYCTL_BIN'];
    try {
      setMesheryctlRunner(undefined);
      process.env['MESHERYCTL_BIN'] = process.execPath;
      const res = await mesheryctlRaw(
        [
          '-e',
          'let d="";process.stdin.setEncoding("utf8");process.stdin.on("data",c=>d+=c);process.stdin.on("end",()=>process.stdout.write(JSON.stringify({received:d.trim()})));',
        ],
        `${SECRET_PW}\n`,
      );
      expect(res.exitCode).toBe(0);
      expect(JSON.parse(res.stdout)).toEqual({ received: SECRET_PW });
    } finally {
      if (origBin === undefined) delete process.env['MESHERYCTL_BIN'];
      else process.env['MESHERYCTL_BIN'] = origBin;
    }
  });
});
