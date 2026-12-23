import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';

import { extract } from 'tar';

// Each recorded result of a proof kit ends with a file that holds the name of its archive, so a cut one shows.
const KEY_FILE_NAME = 'key';

// Unpacks one recorded result of a proof kit, a plain tar named <key>.tar, over the folder. False when it does not end
// with its key or holds anything but files and folders; the folder is then of no use.
export const unpackRecordedResult = async (params: {
  archivePath: string;
  key: string;
  folderPath: string;
}): Promise<boolean> =>
{
  let hasOnlyFiles = true;

  await extract({
    file: params.archivePath,
    cwd: params.folderPath,
    strict: true,
    filter: (_path, entry) =>
    {
      const isPlain = 'type' in entry && (entry.type === 'File' || entry.type === 'Directory');

      hasOnlyFiles &&= isPlain;

      return isPlain;
    },
  });

  const keyPath = join(params.folderPath, KEY_FILE_NAME);

  try
  {
    const recordedKey = await readFile(keyPath, 'utf8');

    return hasOnlyFiles && recordedKey.trim() === params.key;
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
