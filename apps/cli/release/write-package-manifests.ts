import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { writeFolderFiles } from '@rattlebell/archive/folder-files';
import { versionSchema } from '@rattlebell/contract/versions';
import { readScriptArguments } from '@rattlebell/release/check-script';

import { parseChecksumList } from './package-managers/checksum-list.ts';
import { buildPackageManifests } from './package-managers/manifests.ts';

const [version, checksumListPath, outputFolderPath] = readScriptArguments(
  'apps/cli/release/write-package-manifests.ts',
  ['version', 'checksum list', 'output folder'],
);

const checksums = parseChecksumList(await readFile(checksumListPath, 'utf8'));
const manifests = buildPackageManifests(versionSchema.parse(version), checksums);

await writeFolderFiles(outputFolderPath, manifests);

for (const manifestPath of Object.keys(manifests))
{
  console.log(join(outputFolderPath, manifestPath));
}
