import type { BisectResult } from '../resolve/bisect/bisect-result.ts';

// The arguments of bell in the command a bisect names as the way back.
export const getSpecRestoreArguments = (result: BisectResult): string[] =>
{
  const { outcome } = result;

  if (outcome.kind !== 'found' || outcome.restore.kind !== 'command')
  {
    throw new Error('The bisect names no command as the way back.');
  }

  return outcome.restore.command.split(' ').slice(1);
};
