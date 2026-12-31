import type { CheckedPackage } from './checked-packages.fixtures.ts';
import type { ProverJob } from './prover-job.ts';

import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import { specIntegrities } from '@rattlebell/contract/listed-toolchains.fixtures';

import { checkIdentity, parserName } from './checked-packages.fixtures.ts';

// Writes the tarballs and an empty work folder into the folder, as the runner does before it starts the prover process.
export const createSpecProverJob = async (params: {
  folderPath: string;
  rootName: ProverJob['rootName'];
  packages: Pick<CheckedPackage, 'name' | 'version' | 'tarball' | 'integrity'>[];
  toolchain: ProverJob['toolchain'];
  proofDeadlineMs: number;
}): Promise<ProverJob> =>
{
  const workFolderPath = join(params.folderPath, 'work');

  await mkdir(workFolderPath);

  const packages: ProverJob['packages'] = [];

  for (const { name, version, integrity, tarball } of params.packages)
  {
    const tarballFilePath = join(params.folderPath, `${name}.tgz`);

    await writeFile(tarballFilePath, tarball);
    packages.push({ name: name, version: version, integrity: integrity, tarballFilePath: tarballFilePath });
  }

  return {
    rootName: params.rootName,
    packages: packages,
    toolchain: params.toolchain,
    workFolderPath: workFolderPath,
    proofDeadlineMs: params.proofDeadlineMs,
    timeoutSeconds: 3600,
  };
};

// The job of a check of acme__parser over these packages, in a temporary folder of the test. The deadline counts for a
// spec that makes a proof alone.
export const createParserProverJob = async (packages: CheckedPackage[], proofDeadlineMs = 0): Promise<ProverJob> =>
{
  return createSpecProverJob({
    folderPath: await createTemporaryFolder(),
    rootName: parserName,
    packages: packages,
    toolchain: { compiler: checkIdentity.compiler, integrities: specIntegrities, folderPath: '/opt/toolchain' },
    proofDeadlineMs: proofDeadlineMs,
  });
};
