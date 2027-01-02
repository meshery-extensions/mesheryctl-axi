import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { componentCommand } from '../src/commands/component.js';
import { connectionCommand } from '../src/commands/connection.js';
import { designCommand } from '../src/commands/design.js';
import { environmentCommand } from '../src/commands/environment.js';
import { modelCommand } from '../src/commands/model.js';
import { organizationCommand } from '../src/commands/organization.js';
import { relationshipCommand } from '../src/commands/relationship.js';
import { setupCommand } from '../src/commands/setup.js';
import { systemCommand } from '../src/commands/system.js';
import { workspaceCommand } from '../src/commands/workspace.js';
import { setMesheryctlRunner } from '../src/mesheryctl.js';
import { setServerFetcher } from '../src/server.js';

describe('-h prints help without running the command', () => {
  const fetcher = vi.fn();
  const runner = vi.fn();

  beforeEach(() => {
    fetcher.mockReset().mockRejectedValue(new Error('server called'));
    runner.mockReset().mockRejectedValue(new Error('mesheryctl called'));
    setServerFetcher(fetcher);
    setMesheryctlRunner(runner);
  });

  afterEach(() => {
    setServerFetcher(undefined);
    setMesheryctlRunner(undefined);
  });

  it.each([
    ['design', designCommand, ['deploy', 'demo', '-h']],
    ['design', designCommand, ['deploy', '-h', 'demo']],
    ['design', designCommand, ['undeploy', 'demo', '-h']],
    ['design', designCommand, ['import', '-f', 'app.yaml', '-h']],
    ['design', designCommand, ['evaluate', 'demo', '-h']],
    ['connection', connectionCommand, ['list', '-h']],
    ['model', modelCommand, ['view', 'demo', '-h']],
    ['component', componentCommand, ['view', 'demo', '-h']],
    ['relationship', relationshipCommand, ['list', '-h']],
    ['relationship', relationshipCommand, ['view', 'demo', '-h']],
    ['system', systemCommand, ['status', '-h']],
    ['system', systemCommand, ['context', '-h']],
    ['organization', organizationCommand, ['list', '-h']],
    ['workspace', workspaceCommand, ['list', '-h']],
    ['workspace', workspaceCommand, ['view', 'demo', '-h']],
    ['environment', environmentCommand, ['list', '-h']],
    ['environment', environmentCommand, ['view', 'demo', '-h']],
    ['setup', setupCommand, ['-h']],
    ['setup', setupCommand, ['hooks', '-h']],
  ])('%s: %#', async (name, command, args) => {
    await expect(command(args)).resolves.toContain(`usage: mesheryctl-axi ${name}`);
    expect(fetcher).not.toHaveBeenCalled();
    expect(runner).not.toHaveBeenCalled();
  });
});
