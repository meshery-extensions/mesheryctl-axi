import { AxiError } from './errors.js';

function flagEqualsPrefix(flag: string): string {
  return `${flag}=`;
}

/** Get a flag's value from --flag value or --flag=value without modifying args. */
export function getFlag(args: string[], name: string): string | undefined {
  const equalsPrefix = flagEqualsPrefix(name);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === name) {
      if (i + 1 >= args.length) return undefined;
      return args[i + 1].startsWith('-') ? undefined : args[i + 1];
    }
    if (arg.startsWith(equalsPrefix)) {
      return arg.slice(equalsPrefix.length);
    }
  }
  return undefined;
}

/** A value flag's value, or VALIDATION_ERROR when the flag is given without one. */
export function flagValue(args: string[], flag: string, command: string): string | undefined {
  const given = args.some((arg) => arg === flag || arg.startsWith(`${flag}=`));
  if (!given) return undefined;
  const value = getFlag(args, flag)?.trim();
  if (!value) {
    throw new AxiError(`${flag} requires a value`, 'VALIDATION_ERROR', [
      `mesheryctl-axi ${command} ${flag} <value>`,
    ]);
  }
  return value;
}

/** Get all values for repeatable flags, including comma-separated values. */
export function getFlagValues(args: string[], names: readonly string[]): string[] {
  const values: string[] = [];
  const nameSet = new Set(names);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (nameSet.has(arg)) {
      const value = args[i + 1];
      if (value !== undefined && !value.startsWith('-')) {
        values.push(
          ...value
            .split(',')
            .map((part) => part.trim())
            .filter(Boolean),
        );
      }
      continue;
    }
    for (const name of names) {
      const prefix = flagEqualsPrefix(name);
      if (arg.startsWith(prefix)) {
        values.push(
          ...arg
            .slice(prefix.length)
            .split(',')
            .map((part) => part.trim())
            .filter(Boolean),
        );
        break;
      }
    }
  }
  return values;
}

/** Check if a boolean flag is present. */
export function hasFlag(args: string[], flag: string): boolean {
  return args.includes(flag);
}

/** True when --help or -h appears before `--`, so the command must not run. */
export function hasHelpFlag(args: string[]): boolean {
  for (const arg of args) {
    if (arg === '--') break;
    if (arg === '--help' || arg === '-h') return true;
  }
  return false;
}

/** Get the first positional arg (non-flag) starting from startIndex. */
export function getPositional(
  args: string[],
  startIndex = 0,
  valueFlags: readonly string[] = [],
): string | undefined {
  for (let i = startIndex; i < args.length; i++) {
    if (valueFlags.includes(args[i])) {
      i++;
      continue;
    }
    if (valueFlags.some((flag) => args[i].startsWith(`${flag}=`))) continue;
    if (!args[i].startsWith('-')) return args[i];
  }
  return undefined;
}

/** Get the sole positional argument, rejecting accidental unquoted names. */
export function getSinglePositional(
  args: string[],
  valueFlags: readonly string[],
  command: string,
): string | undefined {
  const positionals: string[] = [];
  let afterSeparator = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!afterSeparator && arg === '--') {
      afterSeparator = true;
    } else if (!afterSeparator && valueFlags.includes(arg)) {
      if (args[i + 1] !== undefined && !args[i + 1].startsWith('-')) i++;
    } else if (!afterSeparator && arg.startsWith('-')) {
      continue;
    } else {
      positionals.push(arg);
    }
  }
  if (positionals.length > 1) {
    throw new AxiError(
      `mesheryctl-axi ${command} accepts at most one positional argument`,
      'VALIDATION_ERROR',
      [`Quote names containing spaces, e.g. mesheryctl-axi ${command} "Pod Liveness"`],
    );
  }
  return positionals[0];
}

/** Reject any positional arguments on commands that accept none. */
export function rejectPositionals(
  args: string[],
  valueFlags: readonly string[],
  command: string,
): void {
  let afterSeparator = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!afterSeparator && arg === '--') {
      afterSeparator = true;
      continue;
    }
    if (!afterSeparator && valueFlags.includes(arg)) {
      const next = args[i + 1];
      if (next !== undefined && (!next.startsWith('-') || next === '--')) i++;
      continue;
    }
    if (!afterSeparator && arg.startsWith('-')) {
      continue;
    }
    throw new AxiError(
      `mesheryctl-axi ${command} does not accept positional arguments`,
      'VALIDATION_ERROR',
      [`mesheryctl-axi ${command} --help`],
    );
  }
}

/**
 * Reject unknown flags. Positionals and --help/-h always pass; -- ends scanning.
 * Throws VALIDATION_ERROR with structured suggestions.
 */
export function rejectUnknownFlags(
  args: string[],
  known: readonly string[],
  command: string,
  sub: string,
  valueFlags: readonly string[] = [],
): void {
  const knownSet = new Set(known);
  const valueSet = new Set(valueFlags);
  const unknown: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const tok = args[i];
    if (tok === '--') break;
    if (!tok.startsWith('-')) continue;
    const name = tok.split('=', 1)[0];
    if (name === '--help' || name === '-h') continue;
    if (knownSet.has(name)) {
      // The next token is this flag's operand (e.g. `-n -draft`), not a flag.
      if (tok === name && valueSet.has(name)) i++;
      continue;
    }
    if (!unknown.includes(name)) unknown.push(name);
  }
  if (unknown.length === 0) return;
  const list = unknown.join(', ');
  throw new AxiError(
    `unknown flag${unknown.length > 1 ? 's' : ''} for mesheryctl-axi ${command} ${sub}: ${list}`,
    'VALIDATION_ERROR',
    [`mesheryctl-axi ${command} ${sub} [flags]`, `mesheryctl-axi ${command} ${sub} --help`],
  );
}
