import { execFile, type ExecFileException } from 'node:child_process';
import {
  AxiError,
  mapMesheryctlError,
  mesheryctlNotInstalledError,
  type MapMesheryctlErrorOptions,
} from './errors.js';

export interface ExecResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  /** Set when mesheryctl was stopped before it finished, so stdout is incomplete. */
  interrupted?: string;
}

const MAX_BUFFER_BYTES = 10 * 1024 * 1024; // 10 MB

/** Injectable spawn for tests. */
export type MesheryctlRunner = (
  bin: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  stdin?: string,
) => Promise<ExecResult>;

let runnerOverride: MesheryctlRunner | undefined;

/** Override the mesheryctl spawn implementation (tests). */
export function setMesheryctlRunner(runner: MesheryctlRunner | undefined): void {
  runnerOverride = runner;
}

/** Override the wrapped `mesheryctl` binary. Unset or blank keeps PATH lookup. */
export function resolveMesheryctlBin(): string {
  const fromEnv = process.env['MESHERYCTL_BIN']?.trim();
  return fromEnv && fromEnv.length > 0 ? fromEnv : 'mesheryctl';
}

/** Build a view command while keeping leading-dash targets literal. */
export function mesheryctlViewArgv(resource: string, target: string, format: string): string[] {
  const output = ['--output-format', format];
  if (target.startsWith('-')) return [resource, 'view', ...output, '--', target];
  return [resource, 'view', target, ...output];
}

function missingMesheryctlError(): AxiError {
  const overridden = process.env['MESHERYCTL_BIN']?.trim();
  if (overridden) {
    return new AxiError(
      `MESHERYCTL_BIN is not an executable mesheryctl binary: ${overridden}`,
      'MESHERYCTL_NOT_INSTALLED',
    );
  }
  return mesheryctlNotInstalledError();
}

/** Always-non-interactive child env. */
function childEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    // Discourage interactive prompts in mesheryctl / dependent libraries.
    CI: process.env['CI'] ?? '1',
    MESHERYCTL_AXI: '1',
    TERM: process.env['TERM'] ?? 'dumb',
  };
}

/** Explain why mesheryctl stopped early, or undefined when it exited by itself. */
function interruption(error: ExecFileException | null): string | undefined {
  if ((error as NodeJS.ErrnoException | null)?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
    return `mesheryctl output exceeded the ${MAX_BUFFER_BYTES / (1024 * 1024)} MB limit`;
  }
  return error?.signal ? `mesheryctl was stopped by ${error.signal} before it finished` : undefined;
}

function defaultRunner(
  bin: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  stdin?: string,
): Promise<ExecResult> {
  return new Promise((resolve) => {
    // execFile does not attach a TTY; combined with CI/TERM=dumb this stays non-interactive.
    const child = execFile(
      bin,
      args,
      {
        maxBuffer: MAX_BUFFER_BYTES,
        env,
        encoding: 'utf8',
      },
      (error: ExecFileException | null, stdout: string, stderr: string) => {
        // ENOENT: no such binary. EACCES: the path exists but cannot be executed (no
        // execute bit, or a directory). Either way mesheryctl never ran, so both take
        // the missing-binary path instead of reporting a misleading exit code.
        const spawnCode = (error as NodeJS.ErrnoException | null)?.code;
        if (spawnCode === 'ENOENT' || spawnCode === 'EACCES') {
          resolve({ stdout: '', stderr: 'ENOENT', exitCode: 127 });
          return;
        }
        const code = error?.code;
        const exitCode = typeof code === 'number' ? code : error ? 1 : 0;
        resolve({
          stdout: stdout ?? '',
          stderr: stderr ?? '',
          exitCode,
          interrupted: interruption(error),
        });
      },
    );
    // Close child stdin (or write piped input) so non-interactive subprocesses
    // receive EOF immediately; ignore EPIPE when the child exits before reading.
    child.stdin?.on('error', () => {});
    if (stdin !== undefined) {
      child.stdin?.end(stdin);
    } else {
      child.stdin?.end();
    }
  });
}

async function run(args: string[], stdin?: string): Promise<ExecResult> {
  const bin = resolveMesheryctlBin();
  const env = childEnv();
  const runner = runnerOverride ?? defaultRunner;
  return stdin !== undefined ? runner(bin, args, env, stdin) : runner(bin, args, env);
}

/** Execute mesheryctl and return parsed JSON. */
export async function mesheryctlJson<T = unknown>(
  args: string[],
  errorOptions?: MapMesheryctlErrorOptions,
): Promise<T> {
  const text = (await mesheryctlExec(args, errorOptions)).trim();
  if (!text) {
    throw new AxiError('Unexpected empty mesheryctl JSON output', 'UNKNOWN');
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new AxiError(`Unexpected mesheryctl output: ${text.slice(0, 200)}`, 'UNKNOWN');
  }
}

/** Execute mesheryctl and return raw stdout (for YAML/JSON content retrieve). */
export async function mesheryctlExec(
  args: string[],
  errorOptions?: MapMesheryctlErrorOptions,
): Promise<string> {
  const result = await mesheryctlRaw(args);
  // Partial stdout is data, not an error message, so never report or classify it.
  if (result.interrupted) throw new AxiError(result.interrupted, 'UNKNOWN');
  if (result.exitCode !== 0)
    throw mapMesheryctlError(result.stderr || result.stdout, result.exitCode, errorOptions);
  // mesheryctl v1.0.88 reports a missing model on stderr but exits successfully.
  // Both model view and model content use this lookup, regardless of format.
  if (args[0] === 'model' && args[1] === 'view' && !result.stdout.trim()) {
    const diagnostic = result.stderr
      .split(/\r?\n/)
      .find((line) => line.startsWith('No model found with name or ID: '));
    if (diagnostic) throw new AxiError(diagnostic, 'NOT_FOUND');
    throw new AxiError('Unexpected empty mesheryctl model output', 'UNKNOWN');
  }
  // mesheryctl v1.0.88 reports a missing connection on stdout and exits successfully.
  if (args[0] === 'connection' && args[1] === 'view') {
    const diagnostic = result.stdout.trim();
    if (diagnostic.startsWith('No connection(s) found for the given name or ID:')) {
      throw new AxiError(diagnostic, 'NOT_FOUND', ['mesheryctl-axi connection list']);
    }
  }
  return result.stdout;
}

/** Execute mesheryctl without throwing on non-zero (best-effort home slices or custom parsing). */
export async function mesheryctlRaw(args: string[], stdin?: string): Promise<ExecResult> {
  const result = await run(args, stdin);
  if (result.stderr === 'ENOENT') throw missingMesheryctlError();
  return result;
}

/**
 * Normalize mesheryctl JSON list payloads into a plain array.
 * Handles: bare arrays, `{ connections: [...] }`, `{ data: [...] }`, etc.
 */
export function asArray(payload: unknown, preferredKeys: string[] = []): Record<string, unknown>[] {
  if (Array.isArray(payload)) {
    return payload as Record<string, unknown>[];
  }
  if (payload && typeof payload === 'object') {
    const obj = payload as Record<string, unknown>;
    for (const key of preferredKeys) {
      if (Array.isArray(obj[key])) {
        return obj[key] as Record<string, unknown>[];
      }
    }
    for (const value of Object.values(obj)) {
      if (Array.isArray(value)) {
        return value as Record<string, unknown>[];
      }
    }
  }
  return [];
}

/**
 * Normalize a single-item JSON payload into one object.
 */
export function asObject(payload: unknown): Record<string, unknown> {
  if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
    return payload as Record<string, unknown>;
  }
  if (Array.isArray(payload) && payload.length > 0) {
    return payload[0] as Record<string, unknown>;
  }
  return {};
}
