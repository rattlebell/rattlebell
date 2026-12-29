import type { BellResult } from '@rattlebell/contract/errors';
import type { CrateFunctionsOutcome } from '@rattlebell/proof-system/proof-system';

import type { Answer } from '../commands/mcp/answer.ts';
import type { Tool } from '../commands/mcp/tool.ts';
import type { SpecMachine } from './locked-project.ts';

import { buildAnswer } from '../commands/mcp/answer.ts';
import { buildSpecLoadedCrateFunctions, specMeasuringFunction } from './proof-system.ts';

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

// The loadCrateFunctions of a proof system that reads specMeasuringFunction alone.
export const loadSpecMeasuringFunction = (): Promise<BellResult<CrateFunctionsOutcome>> =>
{
  return Promise.resolve({ success: true, value: buildSpecLoadedCrateFunctions([specMeasuringFunction]) });
};
