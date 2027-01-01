import type { Result } from '@rattlebell/contract/errors';
import type { ProofCrate } from '@rattlebell/proof-system/proof-system';

import type { CrateList } from './prover-job.ts';

import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { collectResults } from '@rattlebell/contract/errors';
import { toOneLine } from '@rattlebell/contract/foreign-text';
import { attemptSystemCall } from '@rattlebell/contract/system-call';
import { listPackageCrates } from '@rattlebell/proof-system/proof-project';

import { loadJobProject } from './job-project.ts';
import { proverJobSchema } from './prover-job.ts';

const listCratesOfPackage = (packageCrate: ProofCrate): Result<CrateList['packages'][number], string> =>
{
  const { faults } = packageCrate.internalCrates;

  if (faults.length > 0)
  {
    return {
      success: false,
      error: `the internal crates of ${packageCrate.name} ${packageCrate.version} have faults: ${faults.join('; ')}`,
    };
  }

  const crates = listPackageCrates(packageCrate).map((crate) =>
  {
    return { name: crate.name, dependencyNames: crate.dependencyNames };
  });

  return { success: true, value: { name: packageCrate.name, crates: crates } };
};

const loadCrateList = async (jobFilePath: string): Promise<Result<CrateList, string>> =>
{
  const job = proverJobSchema.parse(JSON.parse(await readFile(jobFilePath, 'utf8')));

  // Never the work folder of the job, which the prover process needs empty. The runner clears the temporary folder, since
  // a timeout can end this process at any point.
  const project = await loadJobProject(job, await mkdtemp(join(tmpdir(), 'crate-list-')));

  if (!project.success)
  {
    return project;
  }

  const packages = collectResults(project.value.crates.map(listCratesOfPackage));

  return packages.success ? { success: true, value: { packages: packages.value } } : packages;
};

// Runs as the checker user before the proof: it reads its job from the file, prints one CrateList to stdout, and answers
// the exit code.
export const listCrates = async (jobFilePath: string): Promise<number> =>
{
  const attempt = await attemptSystemCall(() => loadCrateList(jobFilePath));
  const crateList: Result<CrateList, string> = attempt.success
    ? attempt.value
    : { success: false, error: `the packages could not be read: ${attempt.error.code}` };

  if (!crateList.success)
  {
    process.stderr.write(`${toOneLine(crateList.error)}\n`);

    return 1;
  }

  process.stdout.write(`${JSON.stringify(crateList.value)}\n`);

  return 0;
};
