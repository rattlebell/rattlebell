import type { Answer } from '../commands/mcp/answer.ts';
import type { Tool } from '../commands/mcp/tool.ts';
import type { SpecCheckout, SpecMachine } from './locked-project.ts';
import type { SpecProofSystem } from './proof-system.ts';

import { buildAnswer } from '../commands/mcp/answer.ts';
import { createSpecCheckout, createSpecMachine, installSpecCheckout, serveSpecLockedApp } from './locked-project.ts';

// Calls a tool as the server does, without its notices: the schema reads the input, and the answer is a client's.
export const runSpecTool = async (params: {
  machine: SpecMachine;
  tool: Tool;
  // Left out, the call names nothing.
  input?: Record<string, unknown>;
}): Promise<Answer> =>
{
  const input = params.tool.inputSchema.parse(params.input ?? {});

  return buildAnswer({
    plan: params.tool.plan,
    outcome: await params.tool.run(input, params.machine.buildContext({ isOffline: false })),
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
