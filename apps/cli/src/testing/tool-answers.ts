import type { CommandContext } from '../command.ts';
import type { Answer } from '../commands/mcp/answer.ts';
import type { Tool } from '../commands/mcp/tool.ts';
import type { SpecCheckout } from './locked-project.ts';
import type { SpecProofSystem } from './proof-system.ts';

import { buildAnswer } from '../commands/mcp/answer.ts';
import { createSpecCheckout, createSpecMachine, installSpecCheckout, serveSpecLockedApp } from './locked-project.ts';

// Calls a tool as the server does, without its notices: the schema reads the input, and the answer is a client's.
export const runSpecTool = async (call: {
  tool: Tool;
  input: Record<string, unknown>;
  context: CommandContext;
}): Promise<Answer> =>
{
  const input = call.tool.inputSchema.parse(call.input);

  return buildAnswer({
    plan: call.tool.plan,
    outcome: await call.tool.run(input, call.context),
    start: input.start ?? 0,
    notices: [],
    compilerLines: [],
    asOf: null,
  });
};

// The app of serveSpecLockedApp with its packages installed, on a machine with this proof system.
export const createSpecInstalledCheckout = async (proofSystem?: SpecProofSystem): Promise<SpecCheckout> =>
{
  serveSpecLockedApp();

  const { folderPath } = await createSpecCheckout();
  const checkout = {
    folderPath: folderPath,
    machine: await createSpecMachine({ cwd: folderPath, proofSystem: proofSystem }),
  };

  await installSpecCheckout(checkout);

  return checkout;
};
