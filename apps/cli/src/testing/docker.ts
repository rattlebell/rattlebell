import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { createSpecProgram } from '@rattlebell/child-process/program.fixtures';

export type SpecDocker = {
  // Holds the `docker` a spec puts on the PATH.
  folderPath: string;
  // One line per call in their order, each the arguments joined by a blank; missing until the first call.
  callsPath: string;
};

const VOLUMES_FOLDER_NAME = 'volumes';

// A fake `docker` whose engine answers for Linux containers: `version` and `rm` exit with 0, `volume` keeps the names and
// the labels of its volumes and lists those with the label of its last argument, name and value, and for every other
// command, such as `run`, it runs the shell script with all arguments of the call.
export const createSpecDocker = async (runScript: string): Promise<SpecDocker> =>
{
  const folderPath = await createSpecProgram(
    'docker',
    `folder="\${0%/*}"
printf '%s\\n' "$*" >> "$folder/calls"
case "$1 $2" in
  'version '*) echo linux; exit 0 ;;
  'rm '*) exit 0 ;;
  'volume ls')
    for filter; do :; done
    for volume in "$folder/${VOLUMES_FOLDER_NAME}"/*
    do
      [ -e "$volume" ] || continue
      while IFS= read -r line
      do
        [ "label=$line" = "$filter" ] && echo "\${volume##*/}"
      done < "$volume"
    done
    exit 0 ;;
  'volume create')
    for name; do :; done
    printf '%s\\n' "$@" > "$folder/${VOLUMES_FOLDER_NAME}/$name"
    exit 0 ;;
  'volume rm')
    shift 3
    for name; do /bin/rm -f "$folder/${VOLUMES_FOLDER_NAME}/$name"; done
    exit 0 ;;
esac
${runScript}`,
  );

  await mkdir(join(folderPath, VOLUMES_FOLDER_NAME));

  return { folderPath: folderPath, callsPath: join(folderPath, 'calls') };
};

// The lines of callsPath, once there was a call.
export const loadSpecDockerCalls = async (callsPath: string): Promise<string[]> =>
{
  return (await readFile(callsPath, 'utf8')).trimEnd().split('\n');
};

export const addSpecDockerVolumes = async (docker: SpecDocker, names: string[], label: string): Promise<void> =>
{
  for (const name of names)
  {
    await writeFile(join(docker.folderPath, VOLUMES_FOLDER_NAME, name), `${label}\n`);
  }
};

export const listSpecDockerVolumes = async (docker: SpecDocker): Promise<string[]> =>
{
  return (await readdir(join(docker.folderPath, VOLUMES_FOLDER_NAME))).toSorted();
};
