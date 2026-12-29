import { resolve, sep } from 'node:path';

import type { BellError, BellResult } from '@rattlebell/contract/errors';

import { isFolderWithin } from '@rattlebell/contract/folder-paths';

import { loadEntryStats, loadRealPath } from '../../lib/file-system.ts';

// One text for every folder it refuses, so an answer never says whether something stands at a path outside.
const buildFolderError = (serverFolderPath: string, folder: string): BellError =>
{
  return {
    code: 'invalid-request',
    message: `${JSON.stringify(folder)} is no folder this server works in.`,
    fix:
      `Leave out \`folder\` for the project of ${serverFolderPath}, or name an existing folder in it, absolute or relative to it. For a project elsewhere, ask the person to start \`bell mcp\` there.`,
  };
};

// The real path of the folder a call names, which is the folder of the server or stands in it once every link is
// followed.
export const findCallFolder = async (params: {
  // A real path.
  serverFolderPath: string;
  // As the client wrote it; left out, the folder of the server counts.
  folder: string | undefined;
}): Promise<BellResult<string>> =>
{
  if (params.folder === undefined)
  {
    return { success: true, value: params.serverFolderPath };
  }

  const refusal: BellResult<string> = {
    success: false,
    error: buildFolderError(params.serverFolderPath, params.folder),
  };

  const folderPath = await loadRealPath(resolve(params.serverFolderPath, params.folder));

  if (
    !folderPath.success
    || !isFolderWithin({ folderPath: folderPath.value, outerPath: params.serverFolderPath, separator: sep })
  )
  {
    return refusal;
  }

  const stats = await loadEntryStats(folderPath.value);

  return stats.success && stats.value?.isDirectory() === true ? folderPath : refusal;
};
