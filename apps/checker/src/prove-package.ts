import type { CheckAnswer } from '@rattlebell/contract/checks';
import type { Result } from '@rattlebell/contract/errors';
import type { ProofPackage, ProofProjectResult } from '@rattlebell/proof-system/proof-project';
import type { ProofSystem } from '@rattlebell/proof-system/proof-system';

import type { ProverJob } from './prover-job.ts';

import { createReadStream } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { packageArchiveRules } from '@rattlebell/archive/rules';
import { unpackArchive } from '@rattlebell/archive/unpack';
import { parseJsonText } from '@rattlebell/contract/json-text';
import { installedManifestSchema, MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { buildNoVerdictAnswer, buildTimedOutAnswer } from '@rattlebell/contract/reported-text';
import { attemptSystemCall } from '@rattlebell/contract/system-call';
import { createCargoRattle, startNativeTool } from '@rattlebell/proof-system/cargo-rattle';
import { loadPackagePrograms } from '@rattlebell/proof-system/package-programs';
import { buildProofProject } from '@rattlebell/proof-system/proof-project';

import { proverJobSchema } from './prover-job.ts';

// The Python of the image.
const PYTHON_PATH = '/usr/bin/python3';

type JobPackage = ProverJob['packages'][number];

const unpackPackage = async (
  jobPackage: JobPackage,
  workFolderPath: string,
): Promise<Result<ProofPackage, string>> =>
{
  const tarballText = `the tarball of ${jobPackage.name} ${jobPackage.version}`;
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
    return { success: false, error: `${tarballText} was not unpacked: ${unpacked.error.message}` };
  }

  const manifestText = await attemptSystemCall(() => readFile(join(packageFolderPath, MANIFEST_FILE_NAME), 'utf8'));

  if (!manifestText.success)
  {
    return {
      success: false,
      error: `the ${MANIFEST_FILE_NAME} of ${tarballText} could not be read: ${manifestText.error.code}`,
    };
  }

  const manifest = installedManifestSchema.safeParse(parseJsonText(manifestText.value));

  if (!manifest.success)
  {
    return { success: false, error: `${tarballText} holds no valid ${MANIFEST_FILE_NAME}` };
  }

  if (manifest.data.name !== jobPackage.name || manifest.data.version !== jobPackage.version)
  {
    return { success: false, error: `${tarballText} holds ${manifest.data.name} ${manifest.data.version}` };
  }

  return { success: true, value: { manifest: manifest.data, folderPath: packageFolderPath } };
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
}): Promise<CheckAnswer> =>
{
  const proofPackages: ProofPackage[] = [];

  for (const jobPackage of params.job.packages)
  {
    const unpacked = await unpackPackage(jobPackage, params.job.workFolderPath);

    if (!unpacked.success)
    {
      return buildNoVerdictAnswer(unpacked.error);
    }

    proofPackages.push(unpacked.value);
  }

  const rootPackage = proofPackages.find((proofPackage) => proofPackage.manifest.name === params.job.rootName);

  if (rootPackage === undefined)
  {
    throw new Error(`The job names no package ${params.job.rootName}, its root.`);
  }

  const built = buildProofProject({
    rootName: params.job.rootName,
    packages: proofPackages,
    programs: await loadPackagePrograms(rootPackage.folderPath),
  });

  if (built.kind !== 'built')
  {
    return buildNoVerdictAnswer(formatProjectFault(built));
  }

  const secondsLeft = Math.floor((params.job.proofDeadlineMs - params.now()) / 1000);

  if (secondsLeft < 1)
  {
    return buildTimedOutAnswer(params.job.timeoutSeconds);
  }

  const proofFolderPath = join(params.job.workFolderPath, 'proof');

  await mkdir(proofFolderPath);

  const outcome = await params.proofSystem.proveProject({
    project: built.project,
    toolchain: params.job.toolchain,
    workFolderPath: proofFolderPath,
    timeoutSeconds: secondsLeft,
    reportLine: params.reportLine,
  });

  if (!outcome.success)
  {
    return buildNoVerdictAnswer(outcome.error.message);
  }

  const root = outcome.value.crates.find((crate) => crate.name === params.job.rootName);

  if (root === undefined)
  {
    throw new Error(`The proof system answered nothing for the root ${params.job.rootName}.`);
  }

  if (root.answer.state === 'undecided' && root.answer.cause.kind === 'timed-out')
  {
    return buildTimedOutAnswer(params.job.timeoutSeconds);
  }

  return root.answer;
};

// The prover process: it reads its job from the file, prints one CheckAnswer to stdout, and answers the exit code.
export const provePackage = async (jobFilePath: string): Promise<number> =>
{
  const job = proverJobSchema.parse(JSON.parse(await readFile(jobFilePath, 'utf8')));
  const answer = await proveJob({
    job: job,
    proofSystem: createCargoRattle({
      pythonPath: PYTHON_PATH,
      pathVariable: process.env['PATH'] ?? '',
      startTool: startNativeTool,
    }),
    now: () => Date.now(),
    reportLine: (line) =>
    {
      process.stderr.write(`${line}\n`);
    },
  });

  process.stdout.write(`${JSON.stringify(answer)}\n`);

  return 0;
};
