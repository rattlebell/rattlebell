import type { ProjectManifest } from '@rattlebell/contract/manifest';
import type { ProofPackage, ProofProjectResult } from '@rattlebell/proof-system/proof-project';
import type { ProofSystem } from '@rattlebell/proof-system/proof-system';

import type { ProverJob, ProverOutput } from './prover-job.ts';

import { createReadStream } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { packageArchiveRules } from '@rattlebell/archive/rules';
import { unpackArchive } from '@rattlebell/archive/unpack';
import { runChildProcess } from '@rattlebell/child-process/child-process';
import { installedManifestSchema, MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { createCargoRattle } from '@rattlebell/proof-system/cargo-rattle';
import { buildProofProject } from '@rattlebell/proof-system/proof-project';

import { proverJobSchema } from './prover-job.ts';

// The Python of the image.
const PYTHON_PATH = '/usr/bin/python3';

type JobPackage = ProverJob['packages'][number];

type PackageUnpackUnpacked = {
  kind: 'unpacked';
  proofPackage: ProofPackage;
};

type PackageUnpackFailed = {
  kind: 'failed';
  reason: string;
};

type PackageUnpack = PackageUnpackUnpacked | PackageUnpackFailed;

const loadManifest = async (packageFolderPath: string): Promise<ProjectManifest | null> =>
{
  try
  {
    const json: unknown = JSON.parse(await readFile(join(packageFolderPath, MANIFEST_FILE_NAME), 'utf8'));
    const manifest = installedManifestSchema.safeParse(json);

    return manifest.success ? manifest.data : null;
  }
  catch
  {
    return null;
  }
};

const unpackPackage = async (jobPackage: JobPackage, workFolderPath: string): Promise<PackageUnpack> =>
{
  const packageText = `${jobPackage.name} ${jobPackage.version}`;
  const packageFolderPath = join(workFolderPath, 'packages', jobPackage.name);
  const unpacked = await unpackArchive({
    stream: createReadStream(jobPackage.tarballFilePath),
    archiveFilePath: join(workFolderPath, `${jobPackage.name}.tgz`),
    expectedIntegrity: jobPackage.integrity,
    expectedSizeBytes: null,
    rules: packageArchiveRules,
    targetFolderPath: packageFolderPath,
    validateUnpackedSize: () => Promise.resolve(null),
  });

  if (!unpacked.success)
  {
    return { kind: 'failed', reason: `the tarball of ${packageText} was not unpacked: ${unpacked.error.message}` };
  }

  const manifest = await loadManifest(packageFolderPath);

  if (manifest === null)
  {
    return { kind: 'failed', reason: `the tarball of ${packageText} holds no valid ${MANIFEST_FILE_NAME}` };
  }

  if (manifest.name !== jobPackage.name || manifest.version !== jobPackage.version)
  {
    return {
      kind: 'failed',
      reason: `the tarball of ${packageText} holds ${manifest.name} ${manifest.version}`,
    };
  }

  return { kind: 'unpacked', proofPackage: { manifest: manifest, folderPath: packageFolderPath } };
};

const formatProjectFault = (fault: Exclude<ProofProjectResult, { kind: 'built'; }>): string =>
{
  switch (fault.kind)
  {
    case 'package-missing':
      return `${fault.dependentName} depends on ${fault.name}, which the check does not name`;
    case 'cycle':
      return `the packages of the check depend on each other in a cycle: ${fault.names.join(', ')}`;
    case 'package-unreached':
      return `the check names ${fault.name}, which no package of it depends on`;
  }
};

export const proveJob = async (params: {
  job: ProverJob;
  proofSystem: ProofSystem;
  now: () => number;
  reportLine: (line: string) => void;
}): Promise<ProverOutput> =>
{
  const job = params.job;
  const proofPackages: ProofPackage[] = [];

  for (const jobPackage of job.packages)
  {
    const unpack = await unpackPackage(jobPackage, job.workFolderPath);

    if (unpack.kind === 'failed')
    {
      return unpack;
    }

    proofPackages.push(unpack.proofPackage);
  }

  const built = buildProofProject({ rootName: job.rootName, packages: proofPackages });

  if (built.kind !== 'built')
  {
    return { kind: 'failed', reason: formatProjectFault(built) };
  }

  const timeoutSeconds = Math.floor((job.proofDeadlineMs - params.now()) / 1000);

  if (timeoutSeconds < 1)
  {
    return { kind: 'timed-out' };
  }

  const proofFolderPath = join(job.workFolderPath, 'proof');

  await mkdir(proofFolderPath);

  const outcome = await params.proofSystem.proveProject({
    project: built.project,
    toolchain: {
      compiler: job.toolchain.compiler,
      integrities: job.toolchain.integrities,
      buildFolderPath: job.toolchain.folderPath,
      proofKitFolderPath: job.toolchain.folderPath,
    },
    workFolderPath: proofFolderPath,
    timeoutSeconds: timeoutSeconds,
    reportLine: params.reportLine,
  });

  if (!outcome.success)
  {
    return { kind: 'failed', reason: outcome.error.message };
  }

  const rootAnswer = outcome.value.crates.find((crate) => crate.name === job.rootName);

  if (rootAnswer === undefined)
  {
    throw new Error(`The proof system answered nothing for the root ${job.rootName}.`);
  }

  const answer = rootAnswer.answer;

  if (answer.state === 'undecided' && answer.cause.kind === 'timed-out')
  {
    return { kind: 'timed-out' };
  }

  return { kind: 'answered', answer: answer };
};

// The prover process: it reads its job from the file and prints one ProverOutput to stdout.
export const provePackage = async (jobFilePath: string): Promise<void> =>
{
  const job = proverJobSchema.parse(JSON.parse(await readFile(jobFilePath, 'utf8')));
  const output = await proveJob({
    job: job,
    proofSystem: createCargoRattle({
      pythonPath: PYTHON_PATH,
      pathVariable: process.env['PATH'] ?? '',
      startTool: runChildProcess,
    }),
    now: () => Date.now(),
    reportLine: (line) =>
    {
      process.stderr.write(`${line}\n`);
    },
  });

  process.stdout.write(`${JSON.stringify(output)}\n`);
};
