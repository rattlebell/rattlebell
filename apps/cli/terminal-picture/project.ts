import { cp } from 'node:fs/promises';
import { basename } from 'node:path';

import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';

import { loadManifest, saveManifest } from '../src/lib/project.ts';

// What bell leaves in the folder of an example, as examples/.gitignore names it.
const leftoverNames = [LOCKFILE_FILE_NAME, '.rattlebell'];

// Copies the example as a clean checkout holds it, without its dependencies, which the session adds itself.
export const createSessionProject = async (exampleFolder: string, projectFolder: string): Promise<void> =>
{
  await cp(exampleFolder, projectFolder, {
    recursive: true,
    filter: (sourcePath) => !leftoverNames.includes(basename(sourcePath)),
  });

  const manifest = await loadManifest(projectFolder);

  if (!manifest.success)
  {
    throw new Error(manifest.error.message);
  }

  const saved = await saveManifest({ folderPath: projectFolder, manifest: { ...manifest.value, dependencies: {} } });

  if (!saved.success)
  {
    throw new Error(saved.error.message);
  }
};
