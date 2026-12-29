import type { CommandOutcome, CommandOutput } from '../command.ts';

export const buildSpecOutcome = (fields: Partial<CommandOutput> = {}): CommandOutcome =>
{
  return {
    success: true,
    value: { result: null, blocks: () => [], exitStatus: 0, annotations: [], ...fields },
    offlineAge: null,
  };
};
