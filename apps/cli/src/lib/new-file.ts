import { dirname, resolve } from 'node:path';

import type { SarifCommand } from '@rattlebell/contract/commands';
import type { BellResult } from '@rattlebell/contract/errors';

import { refuseArguments } from '../command.ts';
import { createFileWhole, createFolder, replaceFileWhole } from './file-system.ts';

// Resolve --output-dir at the caller, even where the project stands further up.
// Leave the folder alone until the command has the bytes it will write.
export const parseOutputFolder = (
  command: 'pack' | 'docs',
  cwd: string,
  folder: string | null,
): BellResult<string | null> =>
{
  return folder === ''
    ? refuseArguments(command, '--output-dir needs the path of a folder.')
    : { success: true, value: folder === null ? null : resolve(cwd, folder) };
};

// A file bell makes for a person, which replaces none that stands at the path unless isReplacing says so.
export const saveNewFile = async (params: {
  // Absolute.
  filePath: string;
  // Only for a folder the caller explicitly asked for.
  createParent?: boolean;
  content: string | Uint8Array;
  isReplacing: boolean;
  // What the error of a file that stands there says beside its path.
  exists: {
    code: 'docs-exists' | `${SarifCommand}-report-exists` | 'tarball-exists' | 'test-report-exists';
    commandText: 'bell docs' | 'bell pack' | 'bell test' | `bell ${SarifCommand}`;
    fix: string;
  };
}): Promise<BellResult<null>> =>
{
  if (params.createParent === true)
  {
    const created = await createFolder({ folderPath: dirname(params.filePath) });

    if (!created.success)
    {
      return created;
    }
  }

  if (params.isReplacing)
  {
    return replaceFileWhole({ filePath: params.filePath, content: params.content });
  }

  const created = await createFileWhole({ filePath: params.filePath, content: params.content });

  if (!created.success)
  {
    return created;
  }

  if (created.value === 'exists')
  {
    return {
      success: false,
      error: {
        code: params.exists.code,
        message: `${params.filePath} already exists, and ${params.exists.commandText} never replaces a file unasked.`,
        fix: params.exists.fix,
      },
    };
  }

  return { success: true, value: null };
};
