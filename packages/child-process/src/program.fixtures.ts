import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { createTemporaryFolder } from './temporary-folder.fixtures.ts';

// A program of the name that runs the shell script; answers the folder a spec puts on the PATH.
export const createSpecProgram = async (name: string, script: string): Promise<string> =>
{
  const folderPath = await createTemporaryFolder();

  await writeFile(
    join(folderPath, name),
    `#!/bin/sh
${script}`,
    { mode: 0o755 },
  );

  return folderPath;
};
