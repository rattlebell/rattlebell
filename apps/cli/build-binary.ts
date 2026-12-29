import type { OtherProgram } from './release/binary-names.ts';

import { copyFile, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { bundleNodeApp } from '@rattlebell/release/bundle-node-app';
import { copyLicenceFiles } from '@rattlebell/release/licence-files';
import { packNodeBinary } from '@rattlebell/release/pack-node-binary';

import {
  binaryBuildFolderPath,
  executableName,
  isWindows,
  otherPrograms,
  packBinaryArchive,
} from './release/binary-archive.ts';

// Relative to this folder.
const BUNDLE_PATH = 'dist-binary/bell.cjs';

const contentFolderPath = join(binaryBuildFolderPath, 'content');

const writeOtherProgramFile = async (program: OtherProgram): Promise<void> =>
{
  const filePath = join(contentFolderPath, program.fileName);

  if (isWindows)
  {
    // bell names itself as it was called, and the path of the executable does not say so.
    const setCalledAs = `setlocal & set "RATTLEBELL_CALLED_AS=${program.name}"`;

    await writeFile(filePath, `@${setCalledAs} & "%~dp0${executableName}" %*\r\n`);

    return;
  }

  await symlink(executableName, filePath);
};

const nodeFolderPath = dirname(process.execPath);
const nodeLicencePath = join(isWindows ? nodeFolderPath : dirname(nodeFolderPath), 'LICENSE');

// The archive holds the whole folder content, so a file an earlier build left there would ship with it.
await rm(binaryBuildFolderPath, { recursive: true, force: true });
await mkdir(contentFolderPath, { recursive: true });

await copyLicenceFiles(contentFolderPath);
// The executable holds Node.js and what Node.js bundles.
await copyFile(nodeLicencePath, join(contentFolderPath, 'LICENSE-node'));

await bundleNodeApp({
  entryPoint: 'src/bell-binary.ts',
  outFile: BUNDLE_PATH,
  target: 'node24',
  workingDirectory: import.meta.dirname,
  noticesPath: join(contentFolderPath, 'THIRD-PARTY-NOTICES'),
});

await packNodeBinary({
  mainPath: join(import.meta.dirname, BUNDLE_PATH),
  outputPath: join(contentFolderPath, executableName),
});

for (const program of otherPrograms)
{
  await writeOtherProgramFile(program);
}

await packBinaryArchive(contentFolderPath);
