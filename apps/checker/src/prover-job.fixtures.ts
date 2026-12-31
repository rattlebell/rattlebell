import type { CheckedPackage } from './checked-packages.fixtures.ts';
import type { ProverJob } from './prover-job.ts';

import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// Writes the tarballs and an empty work folder into the folder, as the runner does before it starts the prover process.
export const createSpecProverJob = async (params: {
  folderPath: string;
  rootName: ProverJob['rootName'];
  packages: Pick<CheckedPackage, 'name' | 'version' | 'tarball' | 'integrity'>[];
  toolchain: ProverJob['toolchain'];
  // None when left out.
  builtCrates?: ProverJob['builtCrates'];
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
    builtCrates: params.builtCrates ?? [],
    workFolderPath: workFolderPath,
    proofDeadlineMs: params.proofDeadlineMs,
    timeoutSeconds: 3600,
  };
};
