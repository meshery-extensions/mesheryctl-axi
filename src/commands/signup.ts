import { rejectPositionals, rejectUnknownFlags } from '../args.js';
import {
  AxiError,
  AxiRateLimitError,
  REQUIRED_SIGNUP_MESHERYCTL_HINT,
  mapMesheryctlError,
  mesheryctlIncompatibleError,
} from '../errors.js';
import { mesheryctlRaw } from '../mesheryctl.js';
import { isLoopbackHost } from '../server.js';
import { getSuggestions, suggestionValue } from '../suggestions.js';
import { field, renderDetail, renderHelp, renderOutput, type FieldDef } from '../toon.js';

export type SignupStep = 'start' | 'verify' | 'resend';

const SIGNUP_VALUE_FLAGS: Record<SignupStep, readonly string[]> = {
  start: ['-p', '--provider', '--email', '--first-name', '--last-name', '--password-file'],
  verify: ['--signup-id', '--code'],
  resend: ['--signup-id'],
};

export const SIGNUP_FLAGS: Record<SignupStep, readonly string[]> = {
  start: [...SIGNUP_VALUE_FLAGS.start, '--password-stdin'],
  verify: [...SIGNUP_VALUE_FLAGS.verify],
  resend: [...SIGNUP_VALUE_FLAGS.resend],
};

export const SYSTEM_SIGNUP_HELP = `usage: mesheryctl-axi system signup <step> [flags]
steps[3]:
  start, verify, resend
flags{start}:
  -p/--provider <name> (required), --email <email> (required),
  --first-name <name> (required), --last-name <name> (required),
  --password-file <path> | --password-stdin (one required)
flags{verify}:
  --code <6-digit-code> (required), --signup-id <uuid>
flags{resend}:
  --signup-id <uuid>
notes:
  requires mesheryctl ${REQUIRED_SIGNUP_MESHERYCTL_HINT} (non-interactive system signup start/verify/resend)
  remote providers must use https://; http:// is allowed only on loopback hosts
  never pass a password on the command line; passwords and tokens are never echoed
examples:
  mesheryctl-axi system signup start -p Meshery --email jane@example.com --first-name Jane --last-name Doe --password-file ./pw.txt
  printf '%s\\n' "$PASS" | mesheryctl-axi system signup start -p Meshery --email jane@example.com --first-name Jane --last-name Doe --password-stdin
  mesheryctl-axi system signup verify --signup-id <id> --code 123456
  mesheryctl-axi system signup resend --signup-id <id>
`;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CODE_PATTERN = /^\d{6}$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+$/;
const MAX_PASSWORD_STDIN_BYTES = 4096;

export type SignupStdinReader = () => Promise<string>;

let stdinReaderOverride: SignupStdinReader | undefined;

/** Override stdin reading for `--password-stdin` (tests). */
export function setSignupStdinReader(reader: SignupStdinReader | undefined): void {
  stdinReaderOverride = reader;
}

async function defaultReadSignupStdin(): Promise<string> {
  if (process.stdin.isTTY) {
    throw new AxiError(
      '--password-stdin requires piped stdin (non-interactive)',
      'VALIDATION_ERROR',
      ['Pipe the password to stdin or pass --password-file <path>'],
    );
  }
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of process.stdin) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    total += buf.length;
    if (total > MAX_PASSWORD_STDIN_BYTES) {
      throw new AxiError(
        `Password input exceeds maximum allowed size (${MAX_PASSWORD_STDIN_BYTES} bytes)`,
        'VALIDATION_ERROR',
      );
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export interface SignupStartOptions {
  provider?: string;
  email?: string;
  firstName?: string;
  lastName?: string;
  passwordFile?: string;
  passwordStdin?: boolean;
}

export interface SignupVerifyOptions {
  signupId?: string;
  code?: string;
}

export interface SignupResendOptions {
  signupId?: string;
}

/**
 * argv the wrapper sends to `mesheryctl system signup start`.
 * Exported so the mesheryctl contract suite can check it against a real binary.
 */
export function signupStartArgv(opts: SignupStartOptions): string[] {
  return [
    'system',
    'signup',
    'start',
    ...(opts.provider ? ['--provider', opts.provider] : []),
    ...(opts.email ? ['--email', opts.email] : []),
    ...(opts.firstName ? ['--first-name', opts.firstName] : []),
    ...(opts.lastName ? ['--last-name', opts.lastName] : []),
    ...(opts.passwordFile ? ['--password-file', opts.passwordFile] : []),
    ...(opts.passwordStdin ? ['--password-stdin'] : []),
    '--output-format',
    'json',
  ];
}

/**
 * argv the wrapper sends to `mesheryctl system signup verify`.
 * Exported so the mesheryctl contract suite can check it against a real binary.
 */
export function signupVerifyArgv(opts: SignupVerifyOptions): string[] {
  return [
    'system',
    'signup',
    'verify',
    ...(opts.signupId ? ['--signup-id', opts.signupId] : []),
    ...(opts.code ? ['--code', opts.code] : []),
    '--output-format',
    'json',
  ];
}

/**
 * argv the wrapper sends to `mesheryctl system signup resend`.
 * Exported so the mesheryctl contract suite can check it against a real binary.
 */
export function signupResendArgv(opts: SignupResendOptions): string[] {
  return [
    'system',
    'signup',
    'resend',
    ...(opts.signupId ? ['--signup-id', opts.signupId] : []),
    '--output-format',
    'json',
  ];
}

function hasHelpFlag(args: string[]): boolean {
  for (const arg of args) {
    if (arg === '--') break;
    if (arg === '--help' || arg === '-h') return true;
  }
  return false;
}

function parseStepFlags(
  args: string[],
  step: SignupStep,
): { values: Map<string, string>; passwordStdin: boolean } {
  const knownFlags = SIGNUP_FLAGS[step];
  const valueFlags = SIGNUP_VALUE_FLAGS[step];
  rejectUnknownFlags(args, knownFlags, 'system signup', step, valueFlags);

  const values = new Map<string, string>();
  let passwordStdin = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') break;
    if (arg === '--password-stdin') {
      passwordStdin = true;
      continue;
    }
    const matched = valueFlags.find((f) => arg === f || arg.startsWith(`${f}=`));
    if (matched === undefined) continue;

    const canonical = matched === '-p' ? '--provider' : matched;
    const next = args[i + 1];
    const nextIsBoundary =
      next === undefined ||
      next === '--' ||
      knownFlags.some((f) => next === f || next.startsWith(`${f}=`));
    const rawValue =
      arg === matched ? (nextIsBoundary ? undefined : next) : arg.slice(matched.length + 1);
    if (arg === matched && !nextIsBoundary) i++;

    if (rawValue === undefined || rawValue.trim() === '') {
      throw new AxiError(`${matched} requires a value`, 'VALIDATION_ERROR', [
        'mesheryctl-axi system signup --help',
      ]);
    }
    if (!values.has(canonical)) {
      values.set(canonical, rawValue.trim());
    }
  }

  rejectPositionals(args, valueFlags, `system signup ${step}`);
  return { values, passwordStdin };
}

function assertRequired(values: Map<string, string>, flag: string): string {
  const val = values.get(flag);
  if (!val) {
    throw new AxiError(`Missing required ${flag} option`, 'VALIDATION_ERROR', [
      'mesheryctl-axi system signup --help',
    ]);
  }
  return val;
}

function assertValidProvider(provider: string): void {
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(provider)) return;
  let url: URL;
  try {
    url = new URL(provider);
  } catch {
    throw new AxiError(`Invalid provider URL: ${provider}`, 'VALIDATION_ERROR', [
      'Provide a valid provider name or https:// URL',
    ]);
  }
  if (!url.hostname) {
    throw new AxiError(`Invalid provider URL: ${provider}`, 'VALIDATION_ERROR', [
      'Provide a valid provider name or https:// URL',
    ]);
  }
  if (url.protocol === 'https:') return;
  if (url.protocol === 'http:' && isLoopbackHost(url.hostname)) return;
  throw new AxiError(
    `Refusing non-HTTPS remote provider URL ${url.protocol}//${url.host}`,
    'VALIDATION_ERROR',
    [
      'Use an https:// URL for remote providers',
      'Plain http:// is allowed only on localhost / loopback hosts',
    ],
  );
}

function assertValidEmail(email: string): void {
  if (email.length > 254 || !EMAIL_PATTERN.test(email)) {
    throw new AxiError('--email must be a valid email address', 'VALIDATION_ERROR', [
      'Pass --email user@example.com',
    ]);
  }
}

function assertValidName(value: string, flag: string): void {
  const len = [...value].length;
  if (len < 1 || len > 64) {
    throw new AxiError(`${flag} must be 1 to 64 characters`, 'VALIDATION_ERROR');
  }
}

function assertValidUuid(value: string): void {
  if (!UUID_PATTERN.test(value)) {
    throw new AxiError('--signup-id must be a valid UUID', 'VALIDATION_ERROR', [
      'Pass the UUID returned by `mesheryctl-axi system signup start`',
    ]);
  }
}

function validateStdinPassword(raw: string): string {
  const pw = raw.replace(/(?:\r?\n)+$/, '');
  const len = [...pw].length;
  if (len < 8 || len > 256) {
    throw new AxiError('Password must be 8 to 256 characters', 'VALIDATION_ERROR');
  }
  return pw;
}

function stripUnsafeChars(text: string): string {
  let out = '';
  for (const ch of text.replace(/\p{Cf}/gu, '')) {
    const code = ch.charCodeAt(0);
    if (code >= 0x20 || ch === '\n' || ch === '\t') {
      out += ch;
    }
  }
  return out;
}

const SENSITIVE_JSON_FIELD_PATTERN =
  /("(?:password|accessToken|token|codeVerifier|refreshToken|secret)"\s*:\s*")((?:\\.|[^"\\])*)(")/gi;

function mergeRanges(ranges: Array<[number, number]>): Array<[number, number]> {
  const first = ranges[0];
  if (!first || ranges.length <= 1) return ranges;
  ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: Array<[number, number]> = [];
  let curStart = ranges[0]?.[0] ?? first[0];
  let curEnd = ranges[0]?.[1] ?? first[1];
  for (let i = 1; i < ranges.length; i++) {
    const entry = ranges[i];
    if (!entry) continue;
    const [start, end] = entry;
    if (start <= curEnd) {
      if (end > curEnd) curEnd = end;
    } else {
      merged.push([curStart, curEnd]);
      curStart = start;
      curEnd = end;
    }
  }
  merged.push([curStart, curEnd]);
  return merged;
}

function collectSecretVariants(secrets: readonly string[]): string[] {
  const variants = new Set<string>();
  for (const secret of secrets) {
    if (!secret) continue;
    const cleaned = stripUnsafeChars(secret);
    for (const candidate of [secret, cleaned]) {
      if (!candidate) continue;
      variants.add(candidate);
      const escaped = JSON.stringify(candidate).slice(1, -1);
      if (escaped) variants.add(escaped);
    }
  }
  return [...variants];
}

function redactSignupText(text: string, secrets: readonly string[]): string {
  // Collect sensitive JSON field value spans and literal secret spans (raw,
  // stripped, and JSON-escaped) on the same unmutated text, then merge and
  // replace in one pass. This prevents a field-name password (e.g.
  // "accessToken") from mangling a JSON key before masking its value, and
  // prevents contextual field masking from breaking matches for JSON-shaped
  // or boundary-crossing passwords.
  const cleaned = stripUnsafeChars(text);
  const ranges: Array<[number, number]> = [];

  SENSITIVE_JSON_FIELD_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = SENSITIVE_JSON_FIELD_PATTERN.exec(cleaned)) !== null) {
    const prefix = match[1];
    const value = match[2];
    if (prefix !== undefined && value !== undefined && value.length > 0) {
      const start = match.index + prefix.length;
      ranges.push([start, start + value.length]);
    }
  }

  for (const variant of collectSecretVariants(secrets)) {
    let from = 0;
    while (from <= cleaned.length - variant.length) {
      const idx = cleaned.indexOf(variant, from);
      if (idx === -1) break;
      ranges.push([idx, idx + variant.length]);
      from = idx + 1;
    }
  }

  const merged = mergeRanges(ranges);
  if (merged.length === 0) return cleaned;

  let out = '';
  let cursor = 0;
  for (const [start, end] of merged) {
    out += cleaned.slice(cursor, start) + '[redacted]';
    cursor = end;
  }
  return out + cleaned.slice(cursor);
}

type SignupStepStatus = 'code_sent' | 'verified' | 'provisioning' | 'rate_limited';

interface ParsedSignupOutput {
  status: SignupStepStatus;
  signupId?: string;
  email?: string;
  retryAfterSeconds?: number;
}

const VALID_STATUSES = new Set<string>(['code_sent', 'verified', 'provisioning', 'rate_limited']);

function parseSignupStepOutput(
  stdout: string,
  secrets: readonly string[],
): ParsedSignupOutput | null {
  const trimmed = stdout.trim();
  if (!trimmed) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;
  const status = obj['status'];
  if (typeof status !== 'string' || !VALID_STATUSES.has(status)) return null;

  const signupId =
    typeof obj['signupId'] === 'string' && obj['signupId'].trim() !== ''
      ? redactSignupText(obj['signupId'].trim(), secrets)
      : undefined;
  const email =
    typeof obj['email'] === 'string' && obj['email'].trim() !== ''
      ? redactSignupText(obj['email'].trim(), secrets)
      : undefined;
  const retryRaw = obj['retryAfterSeconds'];
  const retryAfterSeconds =
    typeof retryRaw === 'number' && Number.isFinite(retryRaw) && retryRaw > 0
      ? Math.ceil(retryRaw)
      : undefined;

  return {
    status: status as SignupStepStatus,
    ...(signupId !== undefined ? { signupId } : {}),
    ...(email !== undefined ? { email } : {}),
    ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
  };
}

function renderSignupBlock(data: ParsedSignupOutput): string {
  const schema: FieldDef[] = [field('status')];
  if (data.signupId !== undefined) schema.push(field('signupId'));
  if (data.email !== undefined) schema.push(field('email'));
  if (data.retryAfterSeconds !== undefined) schema.push(field('retryAfterSeconds'));
  return renderDetail('signup', data as unknown as Record<string, unknown>, schema);
}

function signupRateLimitSuggestion(
  step: SignupStep,
  signupId?: string,
  retryAfterSeconds?: number,
): string {
  const wait = retryAfterSeconds !== undefined ? `${retryAfterSeconds}s` : 'a moment';
  const idPart = signupId ? ` --signup-id ${suggestionValue(signupId)}` : '';
  if (step === 'verify') {
    return `Wait ${wait} and retry: mesheryctl-axi system signup verify${idPart} --code <6-digit-code>`;
  }
  if (step === 'resend') {
    return `Wait ${wait} and retry: mesheryctl-axi system signup resend${idPart}`;
  }
  return `Wait ${wait} and retry: mesheryctl-axi system signup start`;
}

function cleanMesheryctlMessage(text: string): string {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== '' && !/^Error code:\s*mesheryctl-\d+$/i.test(l));
  const raw = (lines[0] ?? text.trim()).replace(/^Error:\s*/i, '').trim();
  return raw.slice(0, 240) || 'Sign-up failed';
}

const SIGNUP_ERROR_OPTIONS = {
  requiredVersion: REQUIRED_SIGNUP_MESHERYCTL_HINT,
  incompatibleNotes: [
    `Non-interactive \`system signup\` subcommands require mesheryctl ${REQUIRED_SIGNUP_MESHERYCTL_HINT} (or MESHERYCTL_BIN set to a newer build)`,
  ],
} as const;

function signupFailureSuggestions(step: SignupStep, text: string, signupId?: string): string[] {
  const idPart = signupId ? ` --signup-id ${suggestionValue(signupId)}` : '';
  if (/system login/i.test(text)) {
    return ['Sign in with `mesheryctl system login`'];
  }
  if (/signup resend|resend/i.test(text) && step === 'verify') {
    return [
      `mesheryctl-axi system signup resend${idPart}`,
      `mesheryctl-axi system signup verify${idPart} --code <6-digit-code>`,
    ];
  }
  if (/signup start/i.test(text)) {
    return ['Start a new sign-up with `mesheryctl-axi system signup start --help`'];
  }
  return ['mesheryctl-axi system signup --help'];
}

async function executeSignupStep(
  step: SignupStep,
  argv: string[],
  stdin?: string,
  secrets: readonly string[] = [],
  requestedSignupId?: string,
): Promise<string> {
  const result = await mesheryctlRaw(argv, stdin);
  const parsed = parseSignupStepOutput(result.stdout, secrets);

  if (parsed?.status === 'rate_limited') {
    const signupBlock = renderSignupBlock(parsed);
    const waitText =
      parsed.retryAfterSeconds !== undefined
        ? `${parsed.retryAfterSeconds} second(s)`
        : 'a little while';
    const hint = signupRateLimitSuggestion(
      step,
      parsed.signupId ?? requestedSignupId,
      parsed.retryAfterSeconds,
    );
    throw new AxiRateLimitError(`Sign-up rate limited; retry after ${waitText}`, signupBlock, [
      hint,
    ]);
  }

  if (result.exitCode === 0) {
    if (!parsed) {
      throw new AxiError('Unexpected mesheryctl system signup output', 'UNKNOWN');
    }
    const id = parsed.signupId ?? requestedSignupId;
    const action =
      parsed.status === 'provisioning'
        ? step === 'resend'
          ? 'signup-resend-provisioning'
          : 'signup-verify-provisioning'
        : `signup-${step}`;
    return renderOutput([
      renderSignupBlock(parsed),
      renderHelp(
        getSuggestions({
          domain: 'system',
          action,
          signupId: id,
          retryAfterSeconds: parsed.retryAfterSeconds,
        }),
      ),
    ]);
  }

  const combined = redactSignupText(
    [result.stderr, result.stdout].filter((part) => part.trim() !== '').join('\n'),
    secrets,
  );
  if (
    /unknown flag|unknown command|unknown shorthand|needs an interactive terminal/i.test(combined)
  ) {
    throw mesheryctlIncompatibleError(
      cleanMesheryctlMessage(combined),
      SIGNUP_ERROR_OPTIONS.requiredVersion,
      SIGNUP_ERROR_OPTIONS.incompatibleNotes,
    );
  }

  const message = cleanMesheryctlMessage(combined);
  if (/mesheryctl-1268|mesheryctl-1269|does not use HTTPS|Invalid sign-up input/i.test(combined)) {
    throw new AxiError(
      message,
      'VALIDATION_ERROR',
      signupFailureSuggestions(step, combined, requestedSignupId),
    );
  }
  if (/mesheryctl-1272|too many sign-up requests|rate limit/i.test(combined)) {
    throw new AxiError(message, 'RATE_LIMITED', [
      signupRateLimitSuggestion(step, requestedSignupId, undefined),
    ]);
  }
  if (/mesheryctl-127[0-6]|sign-?up|verification code/i.test(combined)) {
    throw new AxiError(
      message,
      'UNKNOWN',
      signupFailureSuggestions(step, combined, requestedSignupId),
    );
  }
  throw mapMesheryctlError(combined, result.exitCode, SIGNUP_ERROR_OPTIONS);
}

async function signupStart(args: string[]): Promise<string> {
  const { values, passwordStdin } = parseStepFlags(args, 'start');
  const provider = assertRequired(values, '--provider');
  const email = assertRequired(values, '--email');
  const firstName = assertRequired(values, '--first-name');
  const lastName = assertRequired(values, '--last-name');
  const passwordFile = values.get('--password-file');

  assertValidProvider(provider);
  assertValidEmail(email);
  assertValidName(firstName, '--first-name');
  assertValidName(lastName, '--last-name');

  if (passwordFile !== undefined && passwordStdin) {
    throw new AxiError(
      'Specify only one of --password-file or --password-stdin',
      'VALIDATION_ERROR',
      ['mesheryctl-axi system signup --help'],
    );
  }
  if (passwordFile === undefined && !passwordStdin) {
    throw new AxiError(
      'Provide a password using --password-file or --password-stdin',
      'VALIDATION_ERROR',
      ['mesheryctl-axi system signup --help'],
    );
  }

  let stdinPayload: string | undefined;
  const secrets: string[] = [];
  if (passwordStdin) {
    const raw = await (stdinReaderOverride ?? defaultReadSignupStdin)();
    const pw = validateStdinPassword(raw);
    stdinPayload = raw;
    secrets.push(pw, raw);
  }

  const argv = signupStartArgv({
    provider,
    email,
    firstName,
    lastName,
    passwordFile,
    passwordStdin,
  });
  return executeSignupStep('start', argv, stdinPayload, secrets);
}

async function signupVerify(args: string[]): Promise<string> {
  const { values } = parseStepFlags(args, 'verify');
  const code = assertRequired(values, '--code');
  if (!CODE_PATTERN.test(code)) {
    throw new AxiError('--code must be a 6-digit verification code', 'VALIDATION_ERROR');
  }
  const signupId = values.get('--signup-id');
  if (signupId !== undefined) assertValidUuid(signupId);

  return executeSignupStep('verify', signupVerifyArgv({ signupId, code }), undefined, [], signupId);
}

async function signupResend(args: string[]): Promise<string> {
  const { values } = parseStepFlags(args, 'resend');
  const signupId = values.get('--signup-id');
  if (signupId !== undefined) assertValidUuid(signupId);

  return executeSignupStep('resend', signupResendArgv({ signupId }), undefined, [], signupId);
}

/** Handle `mesheryctl-axi system signup <start|verify|resend>`. */
export async function signupCommand(args: string[]): Promise<string> {
  const step = args[0];
  if (step === '--help' || step === '-h' || step === undefined) {
    return SYSTEM_SIGNUP_HELP;
  }
  const stepArgs = args.slice(1);
  if (step === 'start' || step === 'verify' || step === 'resend') {
    if (hasHelpFlag(stepArgs)) return SYSTEM_SIGNUP_HELP;
    switch (step) {
      case 'start':
        return signupStart(stepArgs);
      case 'verify':
        return signupVerify(stepArgs);
      case 'resend':
        return signupResend(stepArgs);
    }
  }
  throw new AxiError(`Unknown signup step: ${step}`, 'VALIDATION_ERROR', [
    'Available steps: start, verify, resend',
    'mesheryctl-axi system signup --help',
  ]);
}
