export type SuggestionContext = {
  domain:
    | 'home'
    | 'connection'
    | 'system'
    | 'design'
    | 'model'
    | 'component'
    | 'relationship'
    | 'workspace'
    | 'environment'
    | 'organization';
  action: string;
  isEmpty?: boolean;
  /** The list was narrowed by a filter, so an empty result does not mean there are no resources. */
  filtered?: boolean;
  nextPage?: number;
  nextPageFlags?: readonly string[];
  /** Concrete resource name or ID to put in suggestions instead of <name>. */
  name?: string;
  /** Kubernetes context the command targeted, kept in follow-up commands. */
  context?: string;
  /** Organization the command targeted, or the only one listed, for follow-up workspace/environment commands. */
  orgId?: string;
  /** Sign-up ID returned by `system signup start` for follow-up commands. */
  signupId?: string;
  /** Server-requested delay in seconds for provisioning or rate-limited retries. */
  retryAfterSeconds?: number;
};

/** Quote a value for a suggested shell command when it needs quoting. */
export function suggestionValue(value: string): string {
  return /^[A-Za-z0-9._:/-]+$/.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`;
}

/** A flag and its value for a suggested command; a value starting with `-` needs the `=` form. */
export function suggestionFlag(flag: string, value: string): string {
  return `${flag}${value.startsWith('-') ? '=' : ' '}${suggestionValue(value)}`;
}

/** Contextual next-step suggestions for help[] on success. */
export function getSuggestions(ctx: SuggestionContext): string[] {
  const { domain, action, isEmpty, nextPage, nextPageFlags = [] } = ctx;
  const name = ctx.name === undefined ? '<name>' : suggestionValue(ctx.name);
  const context = ctx.context === undefined ? '' : ` --context ${suggestionValue(ctx.context)}`;
  const hints: string[] = [];

  if (domain === 'home') {
    return [
      'mesheryctl-axi connection list',
      'mesheryctl-axi system status',
      'mesheryctl-axi design list',
      'mesheryctl-axi model list',
    ];
  }

  if (isEmpty) {
    hints.push(
      ctx.filtered
        ? `No ${domain} matches these filters`
        : `No ${domain} resources found - create one with mesheryctl or Meshery UI`,
    );
  }

  switch (domain) {
    case 'connection':
      if (action === 'list') hints.push('mesheryctl-axi connection view <id>');
      else hints.push('mesheryctl-axi connection list');
      break;
    case 'workspace': {
      const org = ` --orgId ${ctx.orgId === undefined ? '<org-id>' : suggestionValue(ctx.orgId)}`;
      if (action === 'list') hints.push(`mesheryctl-axi workspace view <id>${org}`);
      else hints.push(`mesheryctl-axi workspace list${org}`);
      break;
    }
    case 'environment': {
      const org = ` --orgId ${ctx.orgId === undefined ? '<org-id>' : suggestionValue(ctx.orgId)}`;
      if (action === 'list') hints.push(`mesheryctl-axi environment view <id>${org}`);
      else hints.push(`mesheryctl-axi environment list${org}`);
      break;
    }
    case 'organization': {
      const org = ctx.orgId === undefined ? '<id>' : suggestionValue(ctx.orgId);
      if (!isEmpty) hints.push(`mesheryctl-axi workspace list --orgId ${org}`);
      break;
    }
    case 'system': {
      const idFlag = ctx.signupId ? ` --signup-id ${suggestionValue(ctx.signupId)}` : '';
      const waitPrefix =
        ctx.retryAfterSeconds !== undefined ? `Wait ${ctx.retryAfterSeconds}s and retry: ` : '';
      if (action === 'status') {
        hints.push('mesheryctl-axi system context');
      } else if (action === 'signup-start') {
        hints.push(`mesheryctl-axi system signup verify${idFlag} --code <6-digit-code>`);
        hints.push(`mesheryctl-axi system signup resend${idFlag}`);
      } else if (action === 'signup-resend') {
        hints.push(`mesheryctl-axi system signup verify${idFlag} --code <6-digit-code>`);
      } else if (action === 'signup-verify-provisioning') {
        hints.push(
          `${waitPrefix}mesheryctl-axi system signup verify${idFlag} --code <6-digit-code>`,
        );
      } else if (action === 'signup-resend-provisioning') {
        hints.push(`${waitPrefix}mesheryctl-axi system signup resend${idFlag}`);
      } else if (action === 'signup-verify') {
        hints.push('mesheryctl-axi system context');
        hints.push('mesheryctl-axi system status');
      } else {
        hints.push('mesheryctl-axi system status');
      }
      break;
    }
    case 'design':
      if (action === 'list') {
        hints.push('mesheryctl-axi design view <name>');
        hints.push('mesheryctl-axi design content <name> --format yaml');
      } else if (action === 'view') {
        hints.push('mesheryctl-axi design content <name> --format yaml');
        hints.push('mesheryctl-axi design list');
      } else if (action === 'import') {
        hints.push(`mesheryctl-axi design view ${name}`);
        hints.push(`mesheryctl-axi design content ${name} --format yaml`);
      } else if (action === 'evaluate') {
        hints.push(`mesheryctl-axi design deploy ${name} --dry-run${context}`);
        hints.push(`mesheryctl-axi design content ${name} --format yaml`);
      } else if (action === 'dry-run') {
        hints.push(`mesheryctl-axi design deploy ${name}${context}`);
      } else if (action === 'deploy') {
        hints.push(`mesheryctl-axi design undeploy ${name}${context}`);
        hints.push(`mesheryctl-axi design view ${name}`);
      } else if (action === 'undeploy') {
        hints.push(`mesheryctl-axi design deploy ${name}${context}`);
      } else {
        hints.push('mesheryctl-axi design list');
      }
      break;
    case 'model':
      if (action === 'list') {
        hints.push('mesheryctl-axi model view <name>');
        hints.push('mesheryctl-axi model content <name> --format json');
      } else if (action === 'view') {
        hints.push('mesheryctl-axi model content <name> --format json');
        hints.push('mesheryctl-axi model list');
      } else {
        hints.push('mesheryctl-axi model list');
      }
      break;
    case 'component':
      if (action === 'list') hints.push('mesheryctl-axi component view <name>');
      else hints.push('mesheryctl-axi component list');
      break;
    case 'relationship':
      if (action === 'list') hints.push('mesheryctl-axi relationship view <id>');
      else hints.push('mesheryctl-axi relationship list');
      break;
  }

  if (nextPage !== undefined) {
    const suffix = nextPageFlags.length > 0 ? ` ${nextPageFlags.join(' ')}` : '';
    hints.push(`mesheryctl-axi ${domain} list --page ${nextPage}${suffix}`);
  }

  return hints;
}
