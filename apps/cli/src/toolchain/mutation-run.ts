import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { SourceFile } from '@rattlebell/proof-system/package-sources';
import type {
  BuildOutcome,
  CrateAnswer,
  FunctionContract,
  ProofOutcome,
  ProofProject,
  ProofRun,
} from '@rattlebell/proof-system/proof-system';

import type { CommandContext } from '../command.ts';
import type { FunctionSelector, UnmatchedSelector } from '../resolve/mutation/function-selection.ts';
import type { BatchJudgement, MutantBatch } from '../resolve/mutation/mutant-batches.ts';
import type { Mutant, MutateResult, SettledMutant } from '../resolve/mutation/mutant.ts';
import type { TryBound } from '../resolve/mutation/try-bound.ts';
import type { OpenedProofRun } from './project-run.ts';

import { join, relative, resolve } from 'node:path';

import { runNotingInterrupt } from '@rattlebell/child-process/interrupt';
import { collectEachResult } from '@rattlebell/contract/errors';
import { quoteForeignText } from '@rattlebell/contract/foreign-text';
import { formatPackageVersionDisplayName } from '@rattlebell/contract/names';
import { copyPackageFiles, findPackageFilePaths } from '@rattlebell/proof-system/package-sources';
import { getRootCrate } from '@rattlebell/proof-system/proof-project';

import { startCountedActivity } from '../lib/counted-activity.ts';
import { attemptFileSystemCall, createFolder, deleteFolder, replaceFileWhole } from '../lib/file-system.ts';
import { formatCount } from '../lib/format-count.ts';
import { toProjectRelativePath } from '../lib/project.ts';
import { loadSourceFiles } from '../lib/source-files.ts';
import { formatProofAnswerClause } from '../resolve/answer-text.ts';
import { listOwnFunctions, parseFunctionSelector, selectFunctions } from '../resolve/mutation/function-selection.ts';
import { buildBatches, judgeBuild, judgeBuildError, judgeProof } from '../resolve/mutation/mutant-batches.ts';
import { listMutants, orderMutants, plantMutants } from '../resolve/mutation/mutants.ts';
import { buildMutateResult } from '../resolve/mutation/mutate-result.ts';
import { getTryBound } from '../resolve/mutation/try-bound.ts';
import { isEveryPackageAccepted, isTimedOutPackage, isUnreachedPackage } from '../resolve/package-answers.ts';
import { buildProjectSourcesTexts, buildRejectedSourcesError } from './project-build.ts';

export const MUTATE_COMMAND_TEXT = 'bell mutate';

const MILLISECONDS_PER_SECOND = 1000;

type MutationParams = {
  context: CommandContext;
  opened: OpenedProofRun;
  workFolderPath: string;
  // The arguments of the call, each a function or a file; none for every function.
  selection: string[];
  // null where the time alone bounds the run.
  mutantMaxCount: number | null;
  // Of the whole run, the proof of the unchanged project included.
  timeoutSeconds: number;
  failsOnSurvivors: boolean;
};

type WorkFolders = {
  sourcesFolderPath: string;
  buildFolderPath: string;
  proveFolderPath: string;
};

// The project as every run of the compiler sees it: its root is a copy.
type CopiedProject = WorkFolders & {
  project: ProofProject;
  sources: SourceFile[];
};

type MutationRun = {
  params: MutationParams;
  copy: CopiedProject;
  isInterrupted: () => boolean;
  getLeftSeconds: () => number;
};

const prepareWorkFolders = async (workFolderPath: string): Promise<BellResult<WorkFolders>> =>
{
  const folders: WorkFolders = {
    sourcesFolderPath: join(workFolderPath, 'sources'),
    // Apart, because a build rewrites the generated project a later proof reuses.
    buildFolderPath: join(workFolderPath, 'build'),
    proveFolderPath: join(workFolderPath, 'prove'),
  };
  const emptied = await deleteFolder(folders.sourcesFolderPath);

  if (!emptied.success)
  {
    return emptied;
  }

  const created = await collectEachResult(Object.values(folders), (folderPath) =>
  {
    return createFolder({ folderPath: folderPath });
  });

  return created.success ? { success: true, value: folders } : created;
};

const copyProject = async (params: MutationParams): Promise<BellResult<CopiedProject>> =>
{
  const folders = await prepareWorkFolders(params.workFolderPath);

  if (!folders.success)
  {
    return folders;
  }

  const project = params.opened.run.project;
  const rootCrate = getRootCrate(project);
  const { sourcesFolderPath } = folders.value;
  const copied = await attemptFileSystemCall({
    action: 'copy the sources of',
    path: rootCrate.folderPath,
    call: async () =>
    {
      await copyPackageFiles({
        fromFolderPath: rootCrate.folderPath,
        toFolderPath: sourcesFolderPath,
        filePaths: await findPackageFilePaths(rootCrate.folderPath),
      });
    },
  });

  if (!copied.success)
  {
    return copied;
  }

  const sources = await loadSourceFiles(sourcesFolderPath);

  if (!sources.success)
  {
    return sources;
  }

  const crates = project.crates.map((crate) =>
  {
    return crate === rootCrate ? { ...crate, folderPath: sourcesFolderPath } : crate;
  });

  return {
    success: true,
    value: { ...folders.value, project: { ...project, crates: crates }, sources: sources.value },
  };
};

// The bound before the first change, since getTryBound derives one from the proof of the unchanged project.
const getWholeLeftSeconds = (run: MutationRun): number =>
{
  return Math.max(1, Math.floor(run.getLeftSeconds()));
};

const buildLateProofError = (run: MutationRun, message: string): BellError =>
{
  return {
    code: 'project-not-proved',
    message: message,
    fix:
      `Run \`${MUTATE_COMMAND_TEXT}\` again with a \`--timeout\` above ${run.params.timeoutSeconds}, since the bound covers the proof of the unchanged project too.`,
  };
};

// What every run of the proof system over the copy shares.
const buildCopyRun = (run: MutationRun): Omit<ProofRun, 'workFolderPath' | 'timeoutSeconds'> =>
{
  return { ...run.params.opened.run, project: run.copy.project, isInterrupted: run.isInterrupted };
};

const loadFunctions = async (run: MutationRun): Promise<BellResult<FunctionContract[]>> =>
{
  run.params.context.report({ kind: 'activity', label: 'Reading the contracts of the project', progress: null });

  const outcome = await run.params.opened.proofSystem.loadFunctions({
    ...buildCopyRun(run),
    workFolderPath: run.copy.buildFolderPath,
    timeoutSeconds: getWholeLeftSeconds(run),
  });

  if (!outcome.success)
  {
    return outcome;
  }

  switch (outcome.value.kind)
  {
    case 'loaded':
      return { success: true, value: outcome.value.functions };
    case 'sources-rejected':
      return {
        success: false,
        error: buildRejectedSourcesError({
          ...buildProjectSourcesTexts(MUTATE_COMMAND_TEXT),
          project: run.copy.project,
          errors: outcome.value.errors,
        }),
      };
    case 'timed-out':
      return {
        success: false,
        error: buildLateProofError(run, 'The time of the run ended before the compiler had read the contracts.'),
      };
  }
};

// A person names a file from the folder they stand in, and the places of the contracts name it from that of the project.
const parseSelection = (params: MutationParams): FunctionSelector[] =>
{
  return params.selection.map(parseFunctionSelector).map((selector) =>
  {
    switch (selector.kind)
    {
      case 'file':
        return {
          kind: 'file',
          path: toProjectRelativePath(params.opened.project.folderPath, resolve(params.context.cwd, selector.path)),
        };
      case 'function':
        return selector;
    }
  });
};

const buildFunctionNotFoundError = (params: MutationParams, unmatched: UnmatchedSelector): BellError =>
{
  const { selector, closestName } = unmatched;
  const everyText = `run \`${MUTATE_COMMAND_TEXT}\` without a name to take every function`;

  switch (selector.kind)
  {
    case 'file':
    {
      const closestPath = closestName === null
        ? null
        : relative(params.context.cwd, join(params.opened.project.folderPath, closestName));

      return {
        code: 'function-not-found',
        message: `No function of the project stands in a file ${quoteForeignText(selector.path)}.`,
        fix: closestPath === null
          ? `Name a file of the project that holds a function, or ${everyText}.`
          : `Name the closest one, ${quoteForeignText(closestPath)}, or ${everyText}.`,
      };
    }
    case 'function':
      return {
        code: 'function-not-found',
        message: `The project has no function ${quoteForeignText(selector.path)}.`,
        fix: closestName === null
          ? `Name a function of the project by its path or the end of it, or ${everyText}.`
          : `Name the closest one, ${quoteForeignText(closestName)}, or ${everyText}.`,
      };
  }
};

const findUnprovedFault = (run: MutationRun, packages: CrateAnswer[]): BellError | null =>
{
  if (isEveryPackageAccepted(packages))
  {
    return null;
  }

  if (packages.some(isTimedOutPackage))
  {
    const timeoutText = formatCount(run.params.timeoutSeconds, 'second', 'seconds');

    return buildLateProofError(
      run,
      `The proof of the unchanged project did not end within the ${timeoutText} of the run.`,
    );
  }

  const unproved = packages.filter((crate) => crate.answer.state !== 'accepted');
  const crate = unproved.find((candidate) => !isUnreachedPackage(candidate)) ?? unproved[0];
  const causeText = crate === undefined
    ? ''
    : `: ${formatPackageVersionDisplayName(crate.name, crate.version)}: ${formatProofAnswerClause(crate.answer)}`;

  return {
    code: 'project-not-proved',
    message: `The unchanged project is not proved${causeText}`,
    fix:
      `Run \`bell prove\` in ${run.params.opened.project.folderPath} and mend what it shows until no goal is open, then run \`${MUTATE_COMMAND_TEXT}\` again.`,
  };
};

const proveCopy = (
  run: MutationRun,
  proof: Pick<ProofRun, 'timeoutSeconds' | 'reportLine'>,
): Promise<BellResult<ProofOutcome>> =>
{
  return run.params.opened.proofSystem.proveProject({
    ...buildCopyRun(run),
    workFolderPath: run.copy.proveFolderPath,
    timeoutSeconds: proof.timeoutSeconds,
    reportLine: proof.reportLine,
  });
};

// The seconds the proof of the unchanged project took; null where the person ended it.
const proveUnchangedProject = async (run: MutationRun): Promise<BellResult<number | null>> =>
{
  run.params.context.report({ kind: 'activity', label: 'Proving the unchanged project', progress: null });

  const leftSeconds = run.getLeftSeconds();
  const outcome = await proveCopy(run, {
    timeoutSeconds: getWholeLeftSeconds(run),
    reportLine: run.params.opened.run.reportLine,
  });

  if (run.isInterrupted())
  {
    return { success: true, value: null };
  }

  if (!outcome.success)
  {
    return outcome;
  }

  const fault = findUnprovedFault(run, outcome.value.crates);

  return fault === null
    ? { success: true, value: leftSeconds - run.getLeftSeconds() }
    : { success: false, error: fault };
};

// What the compiler says of a change is no news to a person: a refused one is the good case.
const ignoreLine = (): void =>
{
  return undefined;
};

const buildCopy = (run: MutationRun, bound: TryBound): Promise<BellResult<BuildOutcome>> =>
{
  return run.params.opened.proofSystem.buildProject({
    ...buildCopyRun(run),
    mode: 'development',
    workFolderPath: run.copy.buildFolderPath,
    timeoutSeconds: bound.timeoutSeconds,
    reportLine: ignoreLine,
  });
};

type BatchTry = {
  run: MutationRun;
  batch: MutantBatch;
  baseProofSeconds: number;
};

// Writes each source the batch changes into the copy, with the mutants of its file planted.
const saveBatchSources = (params: {
  run: MutationRun;
  batch: MutantBatch;
  plantedMutants: Mutant[];
}): Promise<BellResult<null[]>> =>
{
  const sources = params.run.copy.sources.filter((source) =>
  {
    return params.batch.some((mutant) => mutant.place.path === source.path);
  });

  return collectEachResult(sources, (source) =>
  {
    const mutants = params.plantedMutants.filter((mutant) => mutant.place.path === source.path);

    return replaceFileWhole({
      filePath: join(params.run.copy.sourcesFolderPath, source.path),
      content: mutants.length === 0 ? source.content : plantMutants(source.content, mutants),
    });
  });
};

const restoreBatchSources = (params: BatchTry): Promise<BellResult<null[]>> =>
{
  return saveBatchSources({ run: params.run, batch: params.batch, plantedMutants: [] });
};

const findTryBound = (params: BatchTry): TryBound | null =>
{
  return getTryBound({ baseProofSeconds: params.baseProofSeconds, leftSeconds: params.run.getLeftSeconds() });
};

type BuildTry = {
  built: BellResult<BuildOutcome>;
  isCutByRun: boolean;
};

// null where the person or the time ended the run before the build did.
const tryBuild = async (params: BatchTry): Promise<BuildTry | null> =>
{
  const bound = findTryBound(params);

  if (bound === null)
  {
    return null;
  }

  const built = await buildCopy(params.run, bound);

  return params.run.isInterrupted() ? null : { built: built, isCutByRun: bound.isCutByRun };
};

// Builds the unchanged project as a control: a fault of the machine fails that build too, and ends the run, while a bug
// of the compiler needs the change.
const judgeFailedBuild = async (params: BatchTry, error: BellError): Promise<BellResult<BatchJudgement | null>> =>
{
  const restored = await restoreBatchSources(params);

  if (!restored.success)
  {
    return restored;
  }

  const control = await tryBuild(params);

  if (control === null)
  {
    return { success: true, value: null };
  }

  if (!control.built.success)
  {
    return control.built;
  }

  const endedWithRun = control.built.value.kind === 'timed-out' && control.isCutByRun;

  return { success: true, value: endedWithRun ? null : judgeBuildError(params.batch, error) };
};

// null where the person or the time ended the run before the batch was judged.
const judgePlantedBatch = async (params: BatchTry): Promise<BellResult<BatchJudgement | null>> =>
{
  const build = await tryBuild(params);

  if (build === null)
  {
    return { success: true, value: null };
  }

  if (!build.built.success)
  {
    return judgeFailedBuild(params, build.built.error);
  }

  const buildJudgement = judgeBuild({
    batch: params.batch,
    outcome: build.built.value,
    isCutByRun: build.isCutByRun,
  });

  if (buildJudgement !== null)
  {
    return { success: true, value: buildJudgement };
  }

  const proofBound = findTryBound(params);

  if (proofBound === null)
  {
    return { success: true, value: null };
  }

  const proved = await proveCopy(params.run, { timeoutSeconds: proofBound.timeoutSeconds, reportLine: ignoreLine });

  if (params.run.isInterrupted())
  {
    return { success: true, value: null };
  }

  if (!proved.success)
  {
    return proved;
  }

  return {
    success: true,
    value: judgeProof({
      batch: params.batch,
      outcome: proved.value,
      proofSources: params.run.copy.sources,
      rootName: getRootCrate(params.run.copy.project).name,
      isCutByRun: proofBound.isCutByRun,
    }),
  };
};

// Plants the batch in the copy, judges it, and brings the copy back to the sources of the project.
const tryBatch = async (params: BatchTry): Promise<BellResult<BatchJudgement | null>> =>
{
  const planted = await saveBatchSources({ run: params.run, batch: params.batch, plantedMutants: params.batch });

  if (!planted.success)
  {
    return planted;
  }

  const judgement = await judgePlantedBatch(params);
  const restored = await restoreBatchSources(params);

  return judgement.success && !restored.success ? restored : judgement;
};

const settleMutants = async (params: {
  run: MutationRun;
  mutants: Mutant[];
  baseProofSeconds: number;
}): Promise<BellResult<SettledMutant[]>> =>
{
  const countSettled = startCountedActivity({
    report: params.run.params.context.report,
    label: `Trying ${formatCount(params.mutants.length, 'change', 'changes')}`,
    total: params.mutants.length,
  });
  const settled: SettledMutant[] = [];
  const openBatches = buildBatches(params.mutants);

  while (!params.run.isInterrupted())
  {
    const batch = openBatches.shift();

    if (batch === undefined)
    {
      break;
    }

    const judgement = await tryBatch({
      run: params.run,
      batch: batch,
      baseProofSeconds: params.baseProofSeconds,
    });

    if (!judgement.success)
    {
      return judgement;
    }

    if (judgement.value === null)
    {
      break;
    }

    settled.push(...judgement.value.settled);
    judgement.value.settled.forEach(countSettled);
    // Behind the others, so each batch gets its first try before one gets a second.
    openBatches.push(...judgement.value.open);
  }

  return { success: true, value: settled };
};

const settleChosenMutants = async (run: MutationRun, mutants: Mutant[]): Promise<BellResult<SettledMutant[]>> =>
{
  if (mutants.length === 0 || run.isInterrupted())
  {
    return { success: true, value: [] };
  }

  const baseProofSeconds = await proveUnchangedProject(run);

  if (!baseProofSeconds.success)
  {
    return baseProofSeconds;
  }

  return baseProofSeconds.value === null
    ? { success: true, value: [] }
    : settleMutants({ run: run, mutants: mutants, baseProofSeconds: baseProofSeconds.value });
};

const runMutations = async (run: MutationRun): Promise<BellResult<MutateResult>> =>
{
  const { params, copy } = run;
  const rootCrate = getRootCrate(copy.project);
  const functions = await loadFunctions(run);

  if (!functions.success)
  {
    return functions;
  }

  const ownFunctions = listOwnFunctions(functions.value, rootCrate.name);
  const selected = selectFunctions(ownFunctions, parseSelection(params));

  if (!selected.success)
  {
    return { success: false, error: buildFunctionNotFoundError(params, selected.error) };
  }

  const { mutants, unmutatedFunctions } = listMutants({
    functions: selected.value,
    ownFunctions: ownFunctions,
    sources: copy.sources,
  });
  const chosenMutants = orderMutants(mutants).slice(0, params.mutantMaxCount ?? mutants.length);
  const settled = await settleChosenMutants(run, chosenMutants);

  if (!settled.success)
  {
    return settled;
  }

  return {
    success: true,
    value: buildMutateResult({
      name: rootCrate.name,
      version: rootCrate.version,
      mutants: mutants,
      chosenMutants: chosenMutants,
      settledMutants: settled.value,
      unmutatedFunctions: unmutatedFunctions,
      isInterrupted: run.isInterrupted(),
      failsOnSurvivors: params.failsOnSurvivors,
    }),
  };
};

// Changes a copy of the project, batch after batch, and asks the compiler and the prover what they say of each. An
// interrupt ends it with what was settled by then.
export const mutateProject = async (params: MutationParams): Promise<BellResult<MutateResult>> =>
{
  const startedAtMs = params.context.now().getTime();
  const getLeftSeconds = (): number =>
  {
    return params.timeoutSeconds - (params.context.now().getTime() - startedAtMs) / MILLISECONDS_PER_SECOND;
  };

  return runNotingInterrupt(async (isInterrupted) =>
  {
    const copy = await copyProject(params);

    return copy.success
      ? runMutations({
        params: params,
        copy: copy.value,
        isInterrupted: isInterrupted,
        getLeftSeconds: getLeftSeconds,
      })
      : copy;
  });
};
