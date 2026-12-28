import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { TestRunner } from 'vitest';

import { createTemporaryFolder } from './temporary-folder.fixtures.ts';

// Ends the running case as skipped on Windows. A fixture that writes a shell program or starts a shell calls it, so its
// cases need no mark; a case that does so without such a fixture calls it itself.
export const skipWithoutPosixShell = (): void =>
{
  if (process.platform === 'win32')
  {
    TestRunner.getCurrentTest()?.context.skip('Windows has no /bin/sh and starts no shell script as a program.');
  }
};

// A program of the name that runs the shell script; answers the folder a spec puts on the PATH.
export const createSpecProgram = async (name: string, script: string): Promise<string> =>
{
  skipWithoutPosixShell();

  const folderPath = await createTemporaryFolder();

  await writeFile(
    join(folderPath, name),
    `#!/bin/sh
${script}`,
    { mode: 0o755 },
  );

  return folderPath;
};
