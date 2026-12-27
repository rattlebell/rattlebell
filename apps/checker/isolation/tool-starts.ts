import type { AcceptedRun } from '@rattlebell/proof-system/accepted-runs.fixtures';
import type { StartTool } from '@rattlebell/proof-system/cargo-rattle';

import type { ToolStart, ToolStartFile } from './recipe.ts';

import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { computeIntegrity } from '@rattlebell/archive/integrity';
import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { createAcceptedRuns } from '@rattlebell/proof-system/accepted-runs.fixtures';

import { packPackageFiles } from '../src/checked-packages.fixtures.ts';
import { buildProofFolderPath, createCheckerProofSystem, proveJob } from '../src/prove-package.ts';
import { createSpecProverJob } from '../src/prover-job.fixtures.ts';

const PATH_PLACEHOLDER = '<path>';

const PROOF_TIME_MS = 60_000;

type ReplaceFolderPaths = (text: string) => string;

const loadHandedFiles = async (
  proofFolderPath: string,
  replaceFolderPaths: ReplaceFolderPaths,
): Promise<ToolStartFile[]> =>
{
  const entries = await readdir(proofFolderPath, { recursive: true, withFileTypes: true });
  const files: ToolStartFile[] = [];

  for (const entry of entries)
  {
    const entryPath = join(entry.parentPath, entry.name);

    if (entry.isFile())
    {
      files.push({ path: replaceFolderPaths(entryPath), integrity: computeIntegrity(await readFile(entryPath)) });
    }
    else if (!entry.isDirectory())
    {
      throw new Error(`The tool is handed ${entryPath}, which is neither a file nor a folder.`);
    }
  }

  return files.toSorted((left, right) => compareCodeUnits(left.path, right.path));
};

const recordedOptionNames = ['command', 'folderPath', 'env'];

// The timeout follows the clock and decides only whether a check ends undecided; onLine takes what the tool prints.
const leftOutOptionNames = ['timeout', 'onLine'];

const buildToolStart = async (params: {
  start: Parameters<StartTool>[0];
  proofFolderPath: string;
  replaceFolderPaths: ReplaceFolderPaths;
}): Promise<ToolStart> =>
{
  const unknownOptionNames = Object.keys(params.start).filter((name) =>
  {
    return !recordedOptionNames.includes(name) && !leftOutOptionNames.includes(name);
  });

  if (unknownOptionNames.length > 0)
  {
    throw new Error(
      `Record this option of a start of the tool, or name it as left out: ${unknownOptionNames.join(', ')}.`,
    );
  }

  const variables = Object.entries(params.start.env)
    .map(([name, value]): [string, string] => [name, params.replaceFolderPaths(value)])
    .toSorted(([leftName], [rightName]) => compareCodeUnits(leftName, rightName));

  return {
    command: params.start.command.map(params.replaceFolderPaths),
    folderPath: params.replaceFolderPaths(params.start.folderPath),
    env: Object.fromEntries(variables),
    files: await loadHandedFiles(params.proofFolderPath, params.replaceFolderPaths),
  };
};

const recordAcceptedRun = async (acceptedRun: AcceptedRun, folderPath: string): Promise<ToolStart[]> =>
{
  const rootName = acceptedRun.packages.at(-1)?.manifest.name;

  if (rootName === undefined)
  {
    throw new Error(`The sample "${acceptedRun.title}" holds no package.`);
  }

  const packages = await Promise.all(acceptedRun.packages.map(async ({ manifest, files }) =>
  {
    return { name: manifest.name, version: manifest.version, ...await packPackageFiles(manifest, files) };
  }));
  const job = await createSpecProverJob({
    folderPath: folderPath,
    rootName: rootName,
    packages: packages,
    toolchain: acceptedRun.toolchain,
    proofDeadlineMs: PROOF_TIME_MS,
  });
  const replaceFolderPaths: ReplaceFolderPaths = (text) =>
  {
    return text
      .replaceAll(job.workFolderPath, '<work>')
      .replaceAll(job.toolchain.folderPath, '<toolchain>');
  };
  const toolStarts: ToolStart[] = [];
  const proofSystem = createCheckerProofSystem({
    pathVariable: PATH_PLACEHOLDER,
    startTool: async (start) =>
    {
      toolStarts.push(
        await buildToolStart({
          start: start,
          proofFolderPath: buildProofFolderPath(job),
          replaceFolderPaths: replaceFolderPaths,
        }),
      );

      return acceptedRun.startTool(start);
    },
  });
  const { answer } = await proveJob({
    job: job,
    proofSystem: proofSystem,
    now: () => 0,
    reportLine: () =>
    {
      // The replayed lines, and those of the programs the replay leaves no file of.
    },
  });

  if (answer.state !== 'accepted')
  {
    throw new Error(`The sample "${acceptedRun.title}" ends in no acceptance: ${JSON.stringify(answer)}`);
  }

  return toolStarts;
};

// Every start of the tool the checker makes over the accepted samples of the proof system, in their order. It runs
// within a test, which removes the folder of the toolchain.
export const recordToolStarts = async (): Promise<ToolStart[]> =>
{
  const toolStarts: ToolStart[] = [];

  for (const acceptedRun of await createAcceptedRuns())
  {
    const folderPath = await mkdtemp(join(tmpdir(), 'rattlebell-recipe-'));

    try
    {
      toolStarts.push(...await recordAcceptedRun(acceptedRun, folderPath));
    }
    finally
    {
      await rm(folderPath, { recursive: true, force: true });
    }
  }

  return toolStarts;
};
