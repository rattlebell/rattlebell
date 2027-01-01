import type { Result } from '@rattlebell/contract/errors';

import type { ProverJob } from '../prover-job.ts';
import type { ListedCheck } from './listed-check.ts';
import type { CheckedVersion } from './versions.ts';

import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { packageArchiveRules } from '@rattlebell/archive/rules';
import { spoolVerifiedArchive } from '@rattlebell/archive/unpack';
import { collectEachResult } from '@rattlebell/contract/errors';
import { attemptSystemCall } from '@rattlebell/contract/system-call';

import { buildCheckerHomePaths, createCheckerFoldersAnew } from '../checker/user.ts';

// The runner compares each tarball with its integrity and reads no entry of it.
const spoolTarball = async (version: CheckedVersion, tarballFilePath: string): Promise<string | null> =>
{
  const tarballText = `the tarball of ${version.name} ${version.version}`;
  const loaded = await version.loadTarball();

  if (!loaded.success)
  {
    return `${tarballText} could not be loaded: ${loaded.error}`;
  }

  const spooled = await spoolVerifiedArchive({
    stream: loaded.value,
    archiveFilePath: tarballFilePath,
    expectedIntegrity: version.integrity,
    expectedSizeBytes: version.sizeBytes,
    rules: packageArchiveRules,
  });

  return spooled.success ? null : `${tarballText} is not the listed one: ${spooled.error.message}`;
};

const spoolTarballs = (
  versions: CheckedVersion[],
  tarballsFolderPath: string,
): Promise<Result<ProverJob['packages'], string>> =>
{
  return collectEachResult(versions, async (version): Promise<Result<ProverJob['packages'][number], string>> =>
  {
    const tarballFilePath = join(tarballsFolderPath, `${version.name}.tgz`);
    const fault = await spoolTarball(version, tarballFilePath);

    return fault === null
      ? {
        success: true,
        value: {
          name: version.name,
          version: version.version,
          integrity: version.integrity,
          tarballFilePath: tarballFilePath,
        },
      }
      : { success: false, error: fault };
  });
};

const attemptInputWrite = async <T>(write: () => Promise<Result<T, string>>): Promise<Result<T, string>> =>
{
  const written = await attemptSystemCall(write);

  return written.success
    ? written.value
    : { success: false, error: `the input of the prover process could not be written: ${written.error.code}` };
};

// Puts into the home of the checker user what its processes read, the verified tarballs and the job, which belong to
// root, and the two folders they write to, which belong to that user. Answers the job, which holds no built crate yet.
export const prepareProverInput = async (params: {
  check: ListedCheck;
  versions: CheckedVersion[];
  toolchainFolderPath: string;
}): Promise<Result<ProverJob, string>> =>
{
  const paths = buildCheckerHomePaths(params.check.run.checkerUser.home);

  return attemptInputWrite(async (): Promise<Result<ProverJob, string>> =>
  {
    await mkdir(paths.tarballsFolderPath);

    const packages = await spoolTarballs(params.versions, paths.tarballsFolderPath);

    if (!packages.success)
    {
      return packages;
    }

    const job: ProverJob = {
      rootName: params.check.run.environment.name,
      packages: packages.value,
      toolchain: {
        compiler: params.check.toolchain.compiler,
        integrities: params.check.toolchain.integrities,
        folderPath: params.toolchainFolderPath,
      },
      builtCrates: [],
      workFolderPath: paths.workFolderPath,
      proofDeadlineMs: params.check.deadlines.proofDeadlineMs,
      timeoutSeconds: params.check.run.environment.timeoutSeconds,
    };

    await writeFile(paths.jobFilePath, JSON.stringify(job));

    const folders = await createCheckerFoldersAnew(params.check.run.checkerUser);

    return folders.success ? { success: true, value: job } : folders;
  });
};

// Puts the job with its built crates in the place of the one the crate list read. A new file, so nothing is written
// through a link.
export const replaceProverJob = (check: ListedCheck, job: ProverJob): Promise<Result<null, string>> =>
{
  const { jobFilePath } = buildCheckerHomePaths(check.run.checkerUser.home);

  return attemptInputWrite(async (): Promise<Result<null, string>> =>
  {
    await rm(jobFilePath);
    await writeFile(jobFilePath, JSON.stringify(job), { flag: 'wx' });

    return { success: true, value: null };
  });
};
