import type { AcceptedRun } from '@rattlebell/proof-system/accepted-runs.fixtures';

import type { CheckedPackage } from './checked-packages.fixtures.ts';
import type { ProverJob } from './prover-job.ts';

import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { packPackageFiles } from '@rattlebell/archive/archive.fixtures';
import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import { specIntegrities } from '@rattlebell/contract/listed-toolchains.fixtures';

import { checkIdentity, parserName } from './checked-packages.fixtures.ts';

export type PackedPackage = Pick<CheckedPackage, 'name' | 'version' | 'tarball' | 'integrity'>;

export const packSamplePackages = (samplePackages: AcceptedRun['packages']): PackedPackage[] =>
{
  return samplePackages.map(({ manifest, files }) =>
  {
    return { name: manifest.name, version: manifest.version, ...packPackageFiles(manifest, files) };
  });
};

// Writes the tarballs and an empty work folder into the folder, as the runner does before it starts the prover process.
export const createSpecProverJob = async (params: {
  folderPath: string;
  // The last package when left out.
  rootName?: ProverJob['rootName'];
  packages: PackedPackage[];
  toolchain: ProverJob['toolchain'];
  // None when left out.
  builtCrates?: ProverJob['builtCrates'];
  proofDeadlineMs: number;
}): Promise<ProverJob> =>
{
  const workFolderPath = join(params.folderPath, 'work');
  const rootName = params.rootName ?? params.packages.at(-1)?.name;

  if (rootName === undefined)
  {
    throw new Error('A prover job of a spec holds no package.');
  }

  await mkdir(workFolderPath);

  const packages: ProverJob['packages'] = [];

  for (const { name, version, integrity, tarball } of params.packages)
  {
    const tarballFilePath = join(params.folderPath, `${name}.tgz`);

    await writeFile(tarballFilePath, tarball);
    packages.push({ name: name, version: version, integrity: integrity, tarballFilePath: tarballFilePath });
  }

  return {
    rootName: rootName,
    packages: packages,
    toolchain: params.toolchain,
    builtCrates: params.builtCrates ?? [],
    workFolderPath: workFolderPath,
    proofDeadlineMs: params.proofDeadlineMs,
    timeoutSeconds: 3600,
  };
};

// The job of a check of acme__parser over these packages, in a temporary folder of the test. The deadline and the built
// crates count for a spec that makes a proof alone.
export const createParserProverJob = async (
  packages: CheckedPackage[],
  proof: Partial<Pick<ProverJob, 'proofDeadlineMs' | 'builtCrates'>> = {},
): Promise<ProverJob> =>
{
  return createSpecProverJob({
    folderPath: await createTemporaryFolder(),
    rootName: parserName,
    packages: packages,
    toolchain: { compiler: checkIdentity.compiler, integrities: specIntegrities, folderPath: '/opt/toolchain' },
    builtCrates: proof.builtCrates ?? [],
    proofDeadlineMs: proof.proofDeadlineMs ?? 0,
  });
};
