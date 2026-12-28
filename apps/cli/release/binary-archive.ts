import { execFileSync } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

import { bellProgramNames, PROGRAM_NAME } from '../src/lib/program-name.ts';

export const isWindows = process.platform === 'win32';

export const executableName = isWindows ? `${PROGRAM_NAME}.exe` : PROGRAM_NAME;

// The other names of bell, each with the file beside the executable that starts it under that name.
export const otherPrograms = bellProgramNames
  .filter((name) => name !== PROGRAM_NAME)
  .map((name) =>
  {
    return { name: name, fileName: isWindows ? `${name}.cmd` : name };
  });

// The words a person reads in place of those of Node.js.
const systemNames: Partial<Record<NodeJS.Platform, string>> = { darwin: 'macos', win32: 'windows' };

const systemName = systemNames[process.platform] ?? process.platform;

export const binaryBuildFolderPath = join(import.meta.dirname, '..', 'dist-binary');

// The archive of the system this runs on. Its name holds no version, so the URL of the latest release never changes.
const archivePath = join(
  binaryBuildFolderPath,
  `bell-${systemName}-${process.arch}.${isWindows ? 'zip' : 'tar.gz'}`,
);

// The tar of Git, which may stand first in the PATH on Windows, reads and writes no zip.
const tarPath = isWindows ? join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';

const runTar = (tarArguments: string[]): void =>
{
  execFileSync(tarPath, tarArguments, {
    // The tar of macOS else adds a file ._<name> for each file with extended attributes.
    env: { ...process.env, COPYFILE_DISABLE: '1' },
    stdio: 'inherit',
  });
};

export const packBinaryArchive = async (folderPath: string): Promise<void> =>
{
  const fileNames = await readdir(folderPath);

  runTar(['--auto-compress', '--create', '--file', archivePath, '--directory', folderPath, ...fileNames.toSorted()]);
};

export const unpackBinaryArchive = (folderPath: string): void =>
{
  runTar(['--extract', '--file', archivePath, '--directory', folderPath]);
};
