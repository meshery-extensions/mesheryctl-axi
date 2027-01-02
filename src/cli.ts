import { runAxiCli } from 'axi-sdk-js';
import { hasHelpFlag } from './args.js';
import { COMPONENT_HELP, componentCommand } from './commands/component.js';
import { CONNECTION_HELP, connectionCommand } from './commands/connection.js';
import { DESIGN_HELP, designCommand } from './commands/design.js';
import { ENVIRONMENT_HELP, environmentCommand } from './commands/environment.js';
import { homeCommand } from './commands/home.js';
import { MODEL_HELP, modelCommand } from './commands/model.js';
import { ORGANIZATION_HELP, organizationCommand } from './commands/organization.js';
import { RELATIONSHIP_HELP, relationshipCommand } from './commands/relationship.js';
import { SETUP_HELP, setupCommand } from './commands/setup.js';
import { SYSTEM_HELP, systemCommand } from './commands/system.js';
import { WORKSPACE_HELP, workspaceCommand } from './commands/workspace.js';
import { AxiError, AxiResultsError, exitCodeForError } from './errors.js';
import { renderError } from './toon.js';
import { VERSION } from './version.js';

export const DESCRIPTION =
  'Agent ergonomic wrapper around mesheryctl. Prefer this over raw mesheryctl for agent workflows. Requires mesheryctl installed and authenticated (MESHERYCTL_BIN to override).';

export const TOP_HELP = `usage: mesheryctl-axi [command] [args] [flags]
commands[10]:
  (none)=home, connection, system, design, model, component, relationship, organization, workspace, environment, setup
flags[2]:
  --help, -v/-V/--version
requires:
  mesheryctl installed and authenticated (set MESHERYCTL_BIN to override the binary)
examples:
  mesheryctl-axi
  mesheryctl-axi connection list
  mesheryctl-axi system status
  mesheryctl-axi design list
  mesheryctl-axi design content my-design --format yaml
  mesheryctl-axi design import -f app.yaml -s manifest -n my-app
  mesheryctl-axi design deploy my-design --dry-run
  mesheryctl-axi model content kubernetes --format json
  mesheryctl-axi component list
  mesheryctl-axi relationship list --model kubernetes
  mesheryctl-axi organization list
  mesheryctl-axi workspace list --orgId <org-id>
  mesheryctl-axi environment list --orgId <org-id>
  mesheryctl-axi setup hooks
`;

const COMMAND_HELP: Record<string, string> = {
  connection: CONNECTION_HELP,
  system: SYSTEM_HELP,
  design: DESIGN_HELP,
  model: MODEL_HELP,
  component: COMPONENT_HELP,
  relationship: RELATIONSHIP_HELP,
  organization: ORGANIZATION_HELP,
  workspace: WORKSPACE_HELP,
  environment: ENVIRONMENT_HELP,
  setup: SETUP_HELP,
};

type CliStdout = Pick<NodeJS.WriteStream, 'write'>;

type MainOptions = {
  argv?: string[];
  stdout?: CliStdout;
};

export async function main(options: MainOptions = {}): Promise<void> {
  const argv = options.argv ?? process.argv.slice(2);
  await runAxiCli({
    argv,
    description: DESCRIPTION,
    version: VERSION,
    topLevelHelp: TOP_HELP,
    ...(options.stdout ? { stdout: options.stdout } : {}),
    home: homeCommand,
    commands: {
      connection: connectionCommand,
      system: systemCommand,
      design: designCommand,
      model: modelCommand,
      component: componentCommand,
      relationship: relationshipCommand,
      organization: organizationCommand,
      workspace: workspaceCommand,
      environment: environmentCommand,
      setup: setupCommand,
    },
    getCommandHelp: (command) => {
      // Let design view handle a literal --help after the option separator.
      if (command === 'design' && argv[1] === 'view' && !hasHelpFlag(argv)) return undefined;
      return COMMAND_HELP[command];
    },
    formatError: (error) => {
      const axiError =
        error instanceof AxiError
          ? error
          : new AxiError(error instanceof Error ? error.message : String(error), 'UNKNOWN');
      const results = axiError instanceof AxiResultsError ? `${axiError.results}\n` : '';
      return {
        output: `${results}${renderError(axiError.message, axiError.code, axiError.suggestions)}\n`,
        exitCode: exitCodeForError(axiError),
      };
    },
  });
}
