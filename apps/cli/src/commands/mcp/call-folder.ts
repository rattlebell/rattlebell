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

// The real path of the folder at this path; an error where a file or nothing stands there. Its text speaks of --folder,
// since only the start of the server shows it: a call answers buildFolderError in its place.
export const loadExistingFolder = async (path: string): Promise<BellResult<string>> =>
{
  const folderPath = await loadRealPath(path);

  if (!folderPath.success)
  {
    return folderPath;
  }

  const stats = await loadEntryStats(folderPath.value);

  if (!stats.success)
  {
    return stats;
  }

  if (stats.value?.isDirectory() !== true)
  {
    return {
      success: false,
      error: {
        code: 'invalid-request',
        message: `${path} is no folder, so bell mcp cannot work in it.`,
        fix: 'Name the folder of a project with `--folder`, or leave the option out for the folder bell mcp starts in.',
      },
    };
  }

  return folderPath;
};

// The real path of the folder a call names, which is the folder of the server or stands in it once every link is
// followed.
export const findCallFolder = async (params: {
  // A real path.
  serverFolderPath: string;
  // As the client wrote it; null for the folder of the server.
  folder: string | null;
}): Promise<BellResult<string>> =>
{
  if (params.folder === null)
  {
    return { success: true, value: params.serverFolderPath };
  }

  const folderPath = await loadExistingFolder(resolve(params.serverFolderPath, params.folder));

  if (
    !folderPath.success
    || !isFolderWithin({ folderPath: folderPath.value, outerPath: params.serverFolderPath, separator: sep })
  )
  {
    return { success: false, error: buildFolderError(params.serverFolderPath, params.folder) };
  }

  return folderPath;
};
