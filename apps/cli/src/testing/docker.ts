import { chmod, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { createTemporaryFolder } from './temporary-folder.ts';

export type SpecDocker = {
  // Holds the `docker` a spec puts on the PATH.
  folderPath: string;
  // One line per call in their order, each the arguments joined by a blank; missing until the first call.
  callsPath: string;
};

// A fake `docker` whose engine answers: `version` and `rm` exit with 0, and for `run` it runs the shell script with
// all arguments of the call.
export const createSpecDocker = async (runScript: string): Promise<SpecDocker> =>
{
  const folderPath = await createTemporaryFolder();
  const callsPath = join(folderPath, 'calls');

  await writeFile(
    join(folderPath, 'docker'),
    `#!/bin/sh
printf '%s\\n' "$*" >> '${callsPath}'
case "$1" in
  version | rm) exit 0 ;;
esac
${runScript}`,
  );
  await chmod(join(folderPath, 'docker'), 0o755);

  return { folderPath: folderPath, callsPath: callsPath };
};
