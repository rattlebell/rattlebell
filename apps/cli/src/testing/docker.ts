import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { createSpecProgram } from '@rattlebell/child-process/program.fixtures';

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
  const folderPath = await createSpecProgram(
    'docker',
    `printf '%s\\n' "$*" >> "\${0%/*}/calls"
case "$1" in
  version | rm) exit 0 ;;
esac
${runScript}`,
  );

  return { folderPath: folderPath, callsPath: join(folderPath, 'calls') };
};

// The lines of callsPath, once there was a call.
export const loadSpecDockerCalls = async (callsPath: string): Promise<string[]> =>
{
  return (await readFile(callsPath, 'utf8')).trimEnd().split('\n');
};
