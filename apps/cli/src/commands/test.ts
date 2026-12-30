import type { BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type {
  ListedTest,
  PackageTestFiles,
  TestAnswer,
  TestFilter,
  TestOutcomeListed,
  TestOutcomeTested,
  TestTarget,
} from '@rattlebell/proof-system/proof-system';

import type { Command, CommandContext } from '../command.ts';
import type { KnownProof } from '../resolve/known-proof.ts';
import type { OpenedBuildRun } from '../toolchain/project-run.ts';

import { formatPackageDisplayName } from '@rattlebell/contract/names';
import { loadPackageTestFiles } from '@rattlebell/proof-system/package-tests';
import { listEntryErrors } from '@rattlebell/proof-system/proof-project';

import { attemptFileSystemCall } from '../lib/file-system.ts';
import { findKnownProof } from '../lib/known-proof.ts';
import { listTestBlocks } from '../output/test-report.ts';
import { chooseTestTarget, parseTestCall } from '../resolve/test-choice.ts';
import { buildProjectSourcesTexts, buildRejectedSourcesError } from '../toolchain/project-build.ts';
import { openTestRun } from '../toolchain/project-run.ts';

type TestSelection = {
  name: PackageName;
  // What the call asked for: null for every target, and for every name.
  target: TestTarget | null;
  nameFilter: string | null;
  exact?: true;
  ignoredOnly?: true;
  durationMs: number;
};

export type TestListing = TestSelection & {
  listed: true;
  tests: ListedTest[];
};

export type TestResult = TestSelection & {
  // Only when --fail-on-empty gives the run its status. No individual test failed in this case.
  emptyRunFailed?: true;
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
  filter: TestFilter;
  list: boolean;
}): Promise<BellResult<TestOutcomeTested | TestOutcomeListed>> =>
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
        label: `${params.list ? 'Listing tests of' : 'Testing'} ${formatPackageDisplayName(project.manifest.name)}`,
        progress: null,
      });

      return proofSystem.testProject({
        ...run,
        workFolderPath: workFolderPath,
        testFiles: params.testFiles,
        target: params.target,
        list: params.list,
        ...params.filter,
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
          errors: outcome.value.errors,
        }),
      };
    case 'listed':
    case 'tested':
      return { success: true, value: outcome.value };
  }
};

const countTests = (tests: TestAnswer[], outcome: TestAnswer['outcome']): number =>
{
  return tests.filter((test) => test.outcome === outcome).length;
};

export const testCommand: Command<'test', TestResult | TestListing> = {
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
      const entryErrors = [run.project.programs, testFiles.value].flatMap((entries) =>
      {
        return listEntryErrors(project.manifest.name, entries);
      });

      // A fault below bins/ or tests/ can be why the target is missing.
      return entryErrors.length === 0
        ? target
        : {
          success: false,
          error: buildRejectedSourcesError({
            ...buildProjectSourcesTexts(COMMAND_TEXT),
            errors: entryErrors,
          }),
        };
    }

    const startedAtMs = context.now().getTime();
    const tested = await runTests({
      context: context,
      opened: opened.value,
      testFiles: testFiles.value,
      target: target.value,
      filter: call.value.filter,
      list: input.options.list,
    });

    if (!tested.success)
    {
      return tested;
    }

    const selection: TestSelection = {
      name: project.manifest.name,
      target: target.value,
      nameFilter: call.value.filter.nameFilter,
      ...(call.value.filter.exact ? { exact: true } : {}),
      ...(call.value.filter.ignored === 'only' ? { ignoredOnly: true } : {}),
      durationMs: context.now().getTime() - startedAtMs,
    };

    if (tested.value.kind === 'listed')
    {
      return { success: true, value: { ...selection, listed: true, tests: tested.value.tests } };
    }

    const { tests, proofInputDigest } = tested.value;
    const counts = {
      passed: countTests(tests, 'passed'),
      failed: countTests(tests, 'failed'),
      leftOut: countTests(tests, 'left-out'),
    };
    const emptyRunFailed = input.options['fail-on-empty'] && counts.passed + counts.failed === 0;
    const knownProof = await findKnownProof({
      store: context.store,
      projectFolderPath: project.folderPath,
      proofInputDigest: proofInputDigest,
    });

    return {
      success: true,
      value: {
        ...selection,
        ...(emptyRunFailed ? { emptyRunFailed: true } : {}),
        counts: counts,
        tests: tests,
        proof: knownProof === null ? null : { provedBy: knownProof.provedBy, packages: knownProof.packages },
      },
    };
  },
  blocks: listTestBlocks,
  exitStatus: (result) =>
  {
    if ('listed' in result)
    {
      return 0;
    }

    return result.counts.failed > 0 || result.emptyRunFailed === true ? 2 : 0;
  },
};
