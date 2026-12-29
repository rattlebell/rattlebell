import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export const writeFolderFiles = async (folderPath: string, files: Record<string, string | Uint8Array>): Promise<void> =>
{
  for (const [filePath, content] of Object.entries(files))
  {
    await mkdir(dirname(join(folderPath, filePath)), { recursive: true });
    await writeFile(join(folderPath, filePath), content);
  }
};
