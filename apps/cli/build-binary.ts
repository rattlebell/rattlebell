import { copyFile, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { bundleNodeApp } from '@rattlebell/release/bundle-node-app';
import { copyLicenceFiles } from '@rattlebell/release/licence-files';
import { packNodeBinary } from '@rattlebell/release/pack-node-binary';

import { binaryBuildFolderPath, packBinaryArchive } from './release/binary-archive.ts';
import { bellProgramNames, PROGRAM_NAME } from './src/lib/program-name.ts';

const isWindows = process.platform === 'win32';
const contentFolderPath = join(binaryBuildFolderPath, 'content');
const executableName = isWindows ? `${PROGRAM_NAME}.exe` : PROGRAM_NAME;

const writeOtherName = async (programName: string): Promise<void> =>
{
  if (isWindows)
  {
    await writeFile(join(contentFolderPath, `${programName}.cmd`), `@"%~dp0${executableName}" %*\r\n`);

    return;
  }

  await symlink(executableName, join(contentFolderPath, programName));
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
  outFile: 'dist-binary/bell.cjs',
  target: 'node24',
  workingDirectory: import.meta.dirname,
  noticesPath: join(contentFolderPath, 'THIRD-PARTY-NOTICES'),
});

await packNodeBinary({
  mainPath: join(binaryBuildFolderPath, 'bell.cjs'),
  outputPath: join(contentFolderPath, executableName),
});

for (const programName of bellProgramNames.filter((name) => name !== PROGRAM_NAME))
{
  await writeOtherName(programName);
}

await packBinaryArchive(contentFolderPath);
