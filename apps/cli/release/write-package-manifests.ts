import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { versionSchema } from '@rattlebell/contract/versions';
import { readScriptArguments } from '@rattlebell/release/check-script';

import { parseChecksumList } from './package-managers/checksum-list.ts';
import { buildPackageManifests } from './package-managers/manifests.ts';

const [version, checksumListPath, outputFolderPath] = readScriptArguments(
  'apps/cli/release/write-package-manifests.ts',
  ['version', 'checksum list', 'output folder'],
);

const checksums = parseChecksumList(await readFile(checksumListPath, 'utf8'));

for (const file of buildPackageManifests(versionSchema.parse(version), checksums))
{
  const filePath = join(outputFolderPath, file.path);

  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, file.content);
  console.log(filePath);
}
