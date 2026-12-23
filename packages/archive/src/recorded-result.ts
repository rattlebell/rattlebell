import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';

import { extract } from 'tar';

// Each recorded result of a proof kit ends with a file that holds the name of its archive, so a cut one shows.
const KEY_FILE_NAME = 'key';

// Unpacks one recorded result of a proof kit, a plain tar named <key>.tar, over the folder. False when it does not end
// with its key; the folder is then of no use. Only files and folders are unpacked, and none outside the folder.
export const unpackRecordedResult = async (params: {
  archivePath: string;
  key: string;
  folderPath: string;
}): Promise<boolean> =>
{
  await extract({
    file: params.archivePath,
    cwd: params.folderPath,
    strict: true,
    filter: (_path, entry) => 'type' in entry && (entry.type === 'File' || entry.type === 'Directory'),
  });

  const keyPath = join(params.folderPath, KEY_FILE_NAME);

  try
  {
    const recordedKey = await readFile(keyPath, 'utf8');

    return recordedKey.trim() === params.key;
  }
  catch
  {
    return false;
  }
  finally
  {
    await rm(keyPath, { force: true });
  }
};
