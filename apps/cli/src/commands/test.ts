import type { BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type {
  PackageTestFiles,
  TestAnswer,
  TestOutcomeTested,
  TestTarget,
} from '@rattlebell/proof-system/proof-system';

import type { Command, CommandContext } from '../command.ts';
import type { KnownProof } from '../resolve/known-proof.ts';
import type { OpenedBuildRun } from '../toolchain/project-run.ts';

import { formatPackageDisplayName } from '@rattlebell/contract/names';
import { loadPackageTestFiles } from '@rattlebell/proof-system/package-tests';
import { getRootCrate } from '@rattlebell/proof-system/proof-project';

import { attemptFileSystemCall } from '../lib/file-system.ts';
import { findKnownProof } from '../lib/known-proof.ts';
import { listTestBlocks } from '../output/test-report.ts';
import { chooseTestTarget, parseTestCall } from '../resolve/test-choice.ts';
import {
  buildFolderFaultsError,
  buildProjectSourcesTexts,
  buildRejectedSourcesError,
} from '../toolchain/project-build.ts';
import { openTestRun } from '../toolchain/project-run.ts';

export type TestResult = {
  name: PackageName;
  // What the call asked for: null for every target, and for every name.
  target: TestTarget | null;
  nameFilter: string | null;
  durationMs: number;
  counts: {
    passed: number;
    failed: number;
    leftOut: number;
  };
  tests: TestAnswer[];
  // null where bell knows of no proof of these sources, or of none that accepted a package.
  proof: Pick<KnownProof, 'provedBy' | 'packages'> | null;
};

const COMMAND_TEXT = 'bell test';

const loadProjectTestFiles = (projectFolderPath: string): Promise<BellResult<PackageTestFiles>> =>
{
  return attemptFileSystemCall({
    action: 'read the test files of',
    path: projectFolderPath,
    call: () => loadPackageTestFiles(projectFolderPath),
  });
};

const runTests = async (params: {
  context: CommandContext;
  opened: OpenedBuildRun;
  testFiles: PackageTestFiles;
  target: TestTarget | null;
  nameFilter: string | null;
  includesIgnored: boolean;
}): Promise<BellResult<TestOutcomeTested>> =>
{
  const { project, proofSystem, run } = params.opened;

  const outcome = await params.context.store.runInProjectWorkFolder({
    projectFolderPath: project.folderPath,
    workFolder: { name: 'test', holderText: COMMAND_TEXT },
    commandText: COMMAND_TEXT,
    run: (workFolderPath) =>
    {
      params.context.report({
        kind: 'activity',
        label: `Testing ${formatPackageDisplayName(project.manifest.name)}`,
        progress: null,
      });

      return proofSystem.testProject({
        ...run,
        workFolderPath: workFolderPath,
        testFiles: params.testFiles,
        target: params.target,
        nameFilter: params.nameFilter,
        includesIgnored: params.includesIgnored,
      });
    },
  });

  if (!outcome.success)
  {
    return outcome;
  }

  switch (outcome.value.kind)
  {
    case 'sources-rejected':
      return {
        success: false,
        error: buildRejectedSourcesError({
          ...buildProjectSourcesTexts(COMMAND_TEXT),
          project: run.project,
          errors: outcome.value.errors,
        }),
      };
    case 'tested':
      return { success: true, value: outcome.value };
  }
};

const countTests = (tests: TestAnswer[], outcome: TestAnswer['outcome']): number =>
{
  return tests.filter((test) => test.outcome === outcome).length;
};

export const testCommand: Command<'test', TestResult> = {
  run: async (input, context) =>
  {
    const call = parseTestCall(input);

    if (!call.success)
    {
      return call;
    }

    const opened = await openTestRun({ context: context, commandText: COMMAND_TEXT });

    if (!opened.success)
    {
      return opened;
    }

    const { project, run } = opened.value;
    const testFiles = await loadProjectTestFiles(project.folderPath);

    if (!testFiles.success)
    {
      return testFiles;
    }

    const target = chooseTestTarget({
      targetOption: call.value.targetOption,
      project: run.project,
      testFiles: testFiles.value,
    });

    if (!target.success)
    {
      const { internalCrates } = getRootCrate(run.project);
      const folders = [internalCrates, run.project.programs, testFiles.value];

      // A fault below crates/, bins/, or tests/ can be why the target is missing.
      return folders.every((entries) => entries.faults.length === 0)
        ? target
        : {
          success: false,
          error: buildFolderFaultsError({
            ...buildProjectSourcesTexts(COMMAND_TEXT),
            packageName: project.manifest.name,
            folders: folders,
          }),
        };
    }

    const startedAtMs = context.now().getTime();
    const tested = await runTests({
      context: context,
      opened: opened.value,
      testFiles: testFiles.value,
      target: target.value,
      nameFilter: call.value.nameFilter,
      includesIgnored: input.options['include-ignored'],
    });

    if (!tested.success)
    {
      return tested;
    }

    const durationMs = context.now().getTime() - startedAtMs;
    const { tests, proofInputDigest } = tested.value;
    const knownProof = await findKnownProof({
      store: context.store,
      projectFolderPath: project.folderPath,
      proofInputDigest: proofInputDigest,
    });

    return {
      success: true,
      value: {
        name: project.manifest.name,
        target: target.value,
        nameFilter: call.value.nameFilter,
        durationMs: durationMs,
        counts: {
          passed: countTests(tests, 'passed'),
          failed: countTests(tests, 'failed'),
          leftOut: countTests(tests, 'left-out'),
        },
        tests: tests,
        proof: knownProof === null ? null : { provedBy: knownProof.provedBy, packages: knownProof.packages },
      },
    };
  },
  blocks: listTestBlocks,
  exitStatus: (result) =>
  {
    return result.counts.failed > 0 ? 2 : 0;
  },
};
