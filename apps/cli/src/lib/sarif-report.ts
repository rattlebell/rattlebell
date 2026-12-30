import type { SarifCommand } from '@rattlebell/contract/commands';
import type { BellResult } from '@rattlebell/contract/errors';

import { resolve } from 'node:path';

import { refuseArguments } from '../command.ts';
import { saveNewFile } from './new-file.ts';

// Validate before starting the compiler or writing any proofs. Create the parent only once a report is ready.
export const parseSarifPath = (
  command: SarifCommand,
  cwd: string,
  options: { sarif: string | null; overwrite: boolean; },
): BellResult<string | null> =>
{
  if (options.sarif === '')
  {
    return refuseArguments(command, '--sarif needs the path of a file.');
  }

  if (options.overwrite && options.sarif === null)
  {
    return refuseArguments(command, '--overwrite needs --sarif.');
  }

  return { success: true, value: options.sarif === null ? null : resolve(cwd, options.sarif) };
};

export const saveSarifReport = (params: {
  command: SarifCommand;
  filePath: string;
  overwrite: boolean;
  content: string;
}): Promise<BellResult<null>> =>
{
  return saveNewFile({
    filePath: params.filePath,
    createParent: true,
    content: params.content,
    isReplacing: params.overwrite,
    exists: {
      code: `${params.command}-report-exists`,
      commandText: `bell ${params.command}`,
      fix: `Choose a different path for --sarif or add --overwrite to replace ${params.filePath}.`,
    },
  });
};
