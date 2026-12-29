import { execFileSync } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

import { buildBinaryArchiveName, buildExecutableName, listOtherPrograms } from './binary-names.ts';

// Everything here is of the system this runs on.
export const isWindows = process.platform === 'win32';

export const executableName = buildExecutableName(process.platform);

export const otherPrograms = listOtherPrograms(process.platform);

export const binaryBuildFolderPath = join(import.meta.dirname, '..', 'dist-binary');

export const archiveName = buildBinaryArchiveName(process.platform, process.arch);

export const archivePath = join(binaryBuildFolderPath, archiveName);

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
