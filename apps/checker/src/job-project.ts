import type { Result } from '@rattlebell/contract/errors';
import type { ProofCrateSource, ProofProjectUnread } from '@rattlebell/proof-system/proof-crate';
import type { ProofProjectFault } from '@rattlebell/proof-system/proof-project';
import type { ProofProject } from '@rattlebell/proof-system/proof-system';

import type { ProverJob } from './prover-job.ts';

import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { packageArchiveRules } from '@rattlebell/archive/rules';
import { unpackArchive } from '@rattlebell/archive/unpack';
import { collectEachResult } from '@rattlebell/contract/errors';
import { parseJsonText } from '@rattlebell/contract/json-text';
import { installedManifestSchema, MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { attemptSystemCall } from '@rattlebell/contract/system-call';
import { checkedRules } from '@rattlebell/proof-system/package/rules';
import { loadProofProject } from '@rattlebell/proof-system/proof-crate';

type JobPackage = ProverJob['packages'][number];

const formatTarball = (version: Pick<JobPackage, 'name' | 'version'>): string =>
{
  return `the tarball of ${version.name} ${version.version}`;
};

const loadUnpackedSource = async (
  jobPackage: JobPackage,
  folderPath: string,
): Promise<Result<ProofCrateSource, string>> =>
{
  const tarballText = formatTarball(jobPackage);
  const packageFolderPath = join(folderPath, 'packages', jobPackage.name);
  const unpacked = await unpackArchive({
    stream: createReadStream(jobPackage.tarballFilePath),
    archiveFilePath: join(folderPath, `${jobPackage.name}.tgz`),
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

  return {
    success: true,
    value: { manifest: manifest.data, folderPath: packageFolderPath, rules: checkedRules },
  };
};

const formatUnreadPart = (unread: ProofProjectUnread): string =>
{
  const { manifest } = unread.source;

  switch (unread.part)
  {
    case 'internal-crates':
      return `the internal crates of ${formatTarball(manifest)}`;
    case 'programs':
      return `the programs of ${manifest.name} ${manifest.version}`;
  }
};

const formatProjectFault = (fault: ProofProjectFault | ProofProjectUnread): string =>
{
  switch (fault.kind)
  {
    case 'unread':
      return `${formatUnreadPart(fault)} could not be read: ${fault.code}`;
    case 'package-missing':
      return `${fault.dependentName} depends on ${fault.name}, which the check does not name`;
    case 'cycle':
      return `the packages of the check depend on each other in a cycle: ${fault.names.join(', ')}`;
    case 'package-unreached':
      return `the check names ${fault.name}, which no package of it depends on`;
  }
};

// The packages of a job in the order of their proof, the version under check last. It unpacks their tarballs below the
// folder.
export const loadJobProject = async (job: ProverJob, folderPath: string): Promise<Result<ProofProject, string>> =>
{
  const sources = await collectEachResult(job.packages, (jobPackage) =>
  {
    return loadUnpackedSource(jobPackage, folderPath);
  });

  if (!sources.success)
  {
    return sources;
  }

  const { root: [root] = [], dependencies = [] } = Object.groupBy(sources.value, (source) =>
  {
    return source.manifest.name === job.rootName ? 'root' : 'dependencies';
  });

  if (root === undefined)
  {
    throw new Error(`The job names no package ${job.rootName}, its root.`);
  }

  const built = await loadProofProject({ root: root, dependencies: dependencies });

  return built.kind === 'built'
    ? { success: true, value: built.project }
    : { success: false, error: formatProjectFault(built) };
};
