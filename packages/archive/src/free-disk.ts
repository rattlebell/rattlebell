import { statfs } from 'node:fs/promises';

// The bytes a process without the rights of root may still write on the file system of the folder. Throws the error of the
// system, which each caller words.
export const loadFreeBytesOfDisk = async (folderPath: string): Promise<number> =>
{
  const stats = await statfs(folderPath);

  return stats.bavail * stats.bsize;
};
