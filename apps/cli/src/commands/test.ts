import { join, resolve } from 'node:path';

import type { BellResult } from '@rattlebell/contract/errors';
import type { TestListing, TestResult, TestSelection, TestShard } from '@rattlebell/contract/test-command';
import type { WorkflowAnnotation } from '@rattlebell/contract/workflow-annotation';
import type {
  PackageTestFiles,
  TestAnswer,
  TestFilter,
  TestOutcomeListed,
  TestOutcomeTested,
  TestTarget,
} from '@rattlebell/proof-system/proof-system';

import type { Command, CommandContext } from '../command.ts';
import type { TestCommandText } from '../resolve/test-choice.ts';
import type { OpenedBuildRun } from '../toolchain/project-run.ts';

import { formatPackageDisplayName } from '@rattlebell/contract/names';
import { cutMessage } from '@rattlebell/contract/reported-text';
import { TEST_SHARD_COUNT_MAX } from '@rattlebell/contract/test-command';
import { loadPackageTestFiles } from '@rattlebell/proof-system/package/tests';
import { getRootCrate } from '@rattlebell/proof-system/proof-project';

import { attemptFileSystemCall } from '../lib/file-system.ts';
import { findKnownProof } from '../lib/known-proof.ts';
import { saveNewFile } from '../lib/new-file.ts';
import { parsePositiveIntegerOption, parseShardOption } from '../lib/positive-integer-option.ts';
import { formatTestJUnit } from '../output/test-junit.ts';
import { formatFailureOrigin, formatFailureTitle, listTestBlocks } from '../output/test-report.ts';
import { splitForeignLines } from '../resolve/answer-text.ts';
import { chooseTestTarget, formatTestCommand, parseTestCall } from '../resolve/test-choice.ts';
import {
  buildProjectSourcesTexts,
  buildRejectedSourcesError,
  findFolderFaultsError,
} from '../toolchain/project-build.ts';
import { openTestRun } from '../toolchain/project-run.ts';

const COMMAND_TEXT = 'bell test';

// Keep a misplaced count from asking for thousands of workers.
const TEST_JOBS_MAX = 256;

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
  commandText: TestCommandText;
  release: boolean;
  jobs: number | null;
  shard: Pick<TestShard, 'index' | 'count'> | null;
  testFiles: PackageTestFiles;
  failFast: boolean;
  target: TestTarget | null;
  filter: TestFilter;
  list: boolean;
}): Promise<BellResult<TestOutcomeTested | TestOutcomeListed>> =>
{
  const { project, proofSystem, run } = params.opened;
  const { commandText } = params;

  const outcome = await params.context.store.runInProjectWorkFolder({
    projectFolderPath: project.folderPath,
    workFolder: { name: 'test', holderText: COMMAND_TEXT },
    commandText: commandText,
    run: (workFolderPath) =>
    {
      params.context.report({
        kind: 'activity',
        label: `${params.list ? 'Listing tests of' : 'Testing'} ${formatPackageDisplayName(project.manifest.name)}${
          params.release ? ' in release mode' : ''
        }`,
        progress: null,
      });

      return proofSystem.testProject({
        ...run,
        workFolderPath: workFolderPath,
        testFiles: params.testFiles,
        target: params.target,
        list: params.list,
        ...(params.release ? { release: true } : {}),
        ...(params.failFast ? { failFast: true } : {}),
        ...(params.jobs === null ? {} : { jobs: params.jobs }),
        ...(params.shard === null ? {} : { shard: params.shard }),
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
          ...buildProjectSourcesTexts(commandText),
          localProject: project,
          project: run.project,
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

const listTestAnnotations = (report: TestResult | TestListing): WorkflowAnnotation[] =>
{
  if (report.listed === true)
  {
    return [];
  }

  if (report.emptyRunFailed === true)
  {
    return [{ level: 'error', title: 'No test ran', message: '--fail-on-empty requires at least one test to run' }];
  }

  return report.tests.flatMap((test): WorkflowAnnotation[] =>
  {
    if (test.outcome !== 'failed')
    {
      return [];
    }

    const { crateName, place } = test.failure;
    const message = splitForeignLines(cutMessage(test.failure.message)).join('\n');
    const title = cutMessage(formatFailureTitle(test));

    // A package the project depends on may have a source at the very same path.
    if (place === null || crateName !== report.name || report.projectFolder === undefined)
    {
      const origin = formatFailureOrigin(test.failure, report.name);

      return [{ level: 'error', title: title, message: origin === '' ? message : `${origin}: ${message}` }];
    }

    return [{
      level: 'error',
      title: title,
      message: message,
      place: { filePath: join(report.projectFolder, place.path), line: place.line, column: place.column },
    }];
  });
};

export const testCommand: Command<'test', TestResult | TestListing> = {
  run: async (input, context) =>
  {
    const call = parseTestCall(input);

    if (!call.success)
    {
      return call;
    }

    const jobs = parsePositiveIntegerOption({
      commandName: 'test',
      optionName: 'jobs',
      text: input.options.jobs,
      maximum: TEST_JOBS_MAX,
    });

    if (!jobs.success)
    {
      return jobs;
    }

    const shard = parseShardOption({ commandName: 'test', text: input.options.shard, maximum: TEST_SHARD_COUNT_MAX });

    if (!shard.success)
    {
      return shard;
    }

    const commandText = formatTestCommand(input, call.value.targetOption);
    const opened = await openTestRun({ context: context, commandText: commandText });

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
      input: input,
      targetOption: call.value.targetOption,
      project: run.project,
      testFiles: testFiles.value,
    });

    if (!target.success)
    {
      // A fault below crates/, bins/, or tests/ can be why the target is missing.
      const faultsError = findFolderFaultsError({
        ...buildProjectSourcesTexts(commandText),
        packageName: project.manifest.name,
        folders: [getRootCrate(run.project).internalCrates, run.project.programs, testFiles.value],
      });

      return { success: false, error: faultsError ?? target.error };
    }

    const startedAtMs = context.now().getTime();
    const tested = await runTests({
      context: context,
      opened: opened.value,
      commandText: commandText,
      release: input.options.release,
      jobs: jobs.value,
      shard: shard.value,
      testFiles: testFiles.value,
      failFast: input.options['fail-fast'],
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
      projectFolder: project.folderPath,
      target: target.value,
      nameFilter: call.value.filter.nameFilter,
      ...(input.options.release ? { release: true } : {}),
      ...(jobs.value === null ? {} : { jobs: jobs.value }),
      ...(tested.value.shard === undefined ? {} : { shard: tested.value.shard }),
      ...(call.value.filter.exact ? { exact: true } : {}),
      ...(call.value.filter.ignored === 'only' ? { ignoredOnly: true } : {}),
      ...(call.value.filter.skipExamples === true ? { skipExamples: true } : {}),
      ...(call.value.filter.skipFilters === undefined ? {} : { skipFilters: call.value.filter.skipFilters }),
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

    const result: TestResult = {
      ...selection,
      ...(emptyRunFailed ? { emptyRunFailed: true } : {}),
      ...(input.options['fail-fast'] ? { failFast: true } : {}),
      counts: counts,
      tests: tests,
      proof: knownProof === null ? null : { provedBy: knownProof.provedBy, packages: knownProof.packages },
    };

    if (input.options.junit === null)
    {
      return { success: true, value: result };
    }

    const filePath = resolve(context.cwd, input.options.junit);
    const saved = await saveNewFile({
      filePath: filePath,
      createParent: true,
      content: formatTestJUnit(result),
      isReplacing: input.options.overwrite,
      exists: {
        code: 'test-report-exists',
        commandText: COMMAND_TEXT,
        fix: `Choose a different path for --junit or add --overwrite to replace ${filePath}.`,
      },
    });

    return saved.success ? { success: true, value: { ...result, junitFile: filePath } } : saved;
  },
  blocks: listTestBlocks,
  annotations: listTestAnnotations,
  exitStatus: (result) =>
  {
    if (result.listed === true)
    {
      return 0;
    }

    return result.counts.failed > 0 || result.emptyRunFailed === true ? 2 : 0;
  },
};
