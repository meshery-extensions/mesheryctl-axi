import { afterEach, describe, expect, it } from 'vitest';
import { main } from '../src/cli.js';
import { DESIGN_HELP } from '../src/commands/design.js';
import { setMesheryctlRunner } from '../src/mesheryctl.js';

afterEach(() => {
  setMesheryctlRunner(undefined);
});

describe('cli main', () => {
  it('treats --help after the separator as a design name, not a help request', async () => {
    const previous = process.exitCode;
    let output = '';
    const stdout = {
      write: (chunk: string) => {
        output += chunk;
        return true;
      },
    };
    try {
      process.exitCode = 0;
      await main({ argv: ['design', '--help'], stdout });
      expect(output).toBe(DESIGN_HELP);
      expect(process.exitCode).toBe(0);

      // For import, -- can be the value of -n rather than an option separator.
      output = '';
      await main({ argv: ['design', 'import', '-n', '--', '-f', 'app.yaml', '--help'], stdout });
      expect(output).toBe(DESIGN_HELP);

      output = '';
      await main({
        argv: ['design', 'view', '--id', '3817ec9a-1d83-4f6f-9154-0fd4408ba9f0', '--', '--help'],
        stdout,
      });
      expect(output).toContain('code: VALIDATION_ERROR');
      expect(output).toContain('--id cannot be combined');
      expect(process.exitCode).toBe(2);
    } finally {
      process.exitCode = previous;
    }
  });

  it.each([
    ['view', 'absent-model'],
    ['content', 'absent-model'],
    ['content', 'absent-model', '--format', 'json'],
    ['content', 'absent-model', '--format', 'yaml'],
  ])('reports a missing model for model %s (case %#)', async (...args) => {
    const diagnostic = 'No model found with name or ID: absent-model';
    setMesheryctlRunner(async () => ({ stdout: '', stderr: diagnostic + '\n', exitCode: 0 }));
    const previous = process.exitCode;
    let output = '';
    try {
      await main({
        argv: ['model', ...args],
        stdout: {
          write: (chunk: string) => {
            output += chunk;
            return true;
          },
        },
      });
      expect(output).toContain('code: NOT_FOUND');
      expect(output).toContain(diagnostic);
      expect(Number(process.exitCode ?? 0)).toBeGreaterThan(0);
    } finally {
      process.exitCode = previous;
    }
  });

  it('unknown flag yields non-zero via thrown AxiError path in command', async () => {
    // Exercise formatError path by capturing stdout from main when a command throws.
    // runAxiCli catches errors and writes TOON - we assert via argv routing.
    let written = '';
    const stdout = {
      write: (chunk: string) => {
        written += chunk;
        return true;
      },
    };

    // Patch process.exitCode indirectly: runAxiCli sets exit and writes error output.
    const prevExitCode = process.exitCode;
    setMesheryctlRunner(async () => ({
      stdout: '[]',
      stderr: '',
      exitCode: 0,
    }));

    await main({ argv: ['connection', 'list', '--totally-unknown'], stdout });

    expect(written).toContain('error');
    expect(written).toContain('VALIDATION_ERROR');
    expect(written).toContain('--totally-unknown');
    expect(written).toContain('help[2]:\n  mesheryctl-axi connection list [flags]');
    // exitCode should be non-zero after error formatting
    expect(Number(process.exitCode ?? 0)).toBeGreaterThan(0);
    process.exitCode = prevExitCode;
  });

  it('home writes description/bin header plus help', async () => {
    let written = '';
    const stdout = {
      write: (chunk: string) => {
        written += chunk;
        return true;
      },
    };
    setMesheryctlRunner(async () => ({
      stdout: '',
      stderr: 'nope',
      exitCode: 1,
    }));
    await main({ argv: [], stdout });
    expect(written.toLowerCase()).toContain('description');
    expect(written).toMatch(/help\[\d+\]:/);
  });
});

it('renders an extra positional error with a quoting hint', async () => {
  let written = '';
  const prevExitCode = process.exitCode;
  try {
    await main({
      argv: ['design', 'view', 'Pod', 'Liveness'],
      stdout: {
        write: (chunk: string) => {
          written += chunk;
          return true;
        },
      },
    });
    expect(written).toContain('VALIDATION_ERROR');
    expect(written).toContain('help[1]:');
    expect(written).toContain('mesheryctl-axi design view "Pod Liveness"');
    expect(Number(process.exitCode ?? 0)).toBeGreaterThan(0);
  } finally {
    process.exitCode = prevExitCode;
  }
});
