import { describe, expect, it } from 'vitest';

import { specWorkflowCommands } from './workflow-commands.fixtures.ts';

describe('specWorkflowCommands', () =>
{
  it('finds the bell commands that the workflow runs', () =>
  {
    expect(specWorkflowCommands).not.toHaveLength(0);
  });
});
