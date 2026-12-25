import type { ChildProcessEnd, ChildProcessTimeout } from '@rattlebell/child-process/child-process';
import type { CheckCommandResult } from '@rattlebell/contract/command-json';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { OpenAssumption, PlatformCheckProvenance } from '@rattlebell/contract/platform-checks';
import type { ToolchainTarget } from '@rattlebell/contract/toolchains';

import type { Command, CommandContext, ReportCommandEvent } from '../command.ts';
import type { BodiesFile } from '../resolve/bodies-file.ts';
import type { BuildEventSummary } from '../resolve/build-events.ts';
import type { CrateRunOutcome, PackageCheckResult, PackageCheckUndecidedCause } from '../resolve/check-outcome.ts';
import type { CheckBuildPlan } from '../resolve/check-plan.ts';
import type { LocalCheckPackage, LocalCheckUndecidedCause } from '../resolve/direct/outcome.ts';
import type { Bazel } from '../toolchain/bazel/bazel.ts';
import type { BazelWorkspace } from '../toolchain/bazel/workspace.ts';
import type { LocalCheckResult } from '../toolchain/direct/direct-check.ts';

import { fileURLToPath } from 'node:url';

import {
  CHILD_PROCESS_TIMEOUT_MAX_SECONDS,
  formatChildProcessOutcome,
  parseTimeoutSeconds,
} from '@rattlebell/child-process/child-process';
import { commandCatalogue } from '@rattlebell/contract/commands';
import { CHECK_BAZEL_STOP_GRACE_SECONDS } from '@rattlebell/contract/limits';
import { formatPackageDisplayNames, formatPackageVersionDisplayName } from '@rattlebell/contract/names';
import { CHECK_RULE } from '@rattlebell/contract/platform-checks';

import { buildInvalidArgumentsError } from '../command.ts';
import { loadInstalledCrates } from '../lib/crate-manifests.ts';
import { deleteFiles, loadFileTextIfPresent } from '../lib/file-system.ts';
import { formatCount } from '../lib/format-count.ts';
import { formatErrorText } from '../lib/format-error.ts';
import { formatBazelPhaseTimes, parseBazelProfile } from '../resolve/bazel/profile.ts';
import { BODIES_FILE_MAX_BYTES, findDeclaredAssumptions, listCheckBodiesFiles } from '../resolve/bodies-file.ts';
import { parseBuildEvents } from '../resolve/build-events.ts';
import {
  countDecidedCrates,
  FAILED_STEP_TEXT_MAX_BYTES,
  getCheckExitStatus,
  hasCrateLeftOpen,
  toCrateRunOutcomes,
  toPackageCheckResults,
} from '../resolve/check-outcome.ts';
import { planCheckBuild } from '../resolve/check-plan.ts';
import { getLocalCheckExitStatus } from '../resolve/direct/outcome.ts';
import { formatCheckRefusal, formatFailedGoal, formatLocalCheckRefusal } from '../resolve/refusal-text.ts';
import {
  findBazelFault,
  openBazelWorkspace,
  planBazelWorkspace,
  runWithDownloadFallback,
} from '../toolchain/bazel/workspace.ts';
import { runDirectCheck } from '../toolchain/direct/direct-check.ts';
import { HOST_TOOLCHAIN_TARGET } from '../toolchain/host.ts';

export type CheckResult = {
  // The target every crate was built for.
  target: ToolchainTarget;
  provenance: PlatformCheckProvenance;
  // One result per package of the graph, each after the packages it depends on, the root project last.
  packages: PackageCheckResult[];
  // Present only when a fault of this machine ended a build or a step of one, which leaves packages undecided.
  hostFault?: BellError;
};

const COMMAND_TEXT = 'bell check';

const LINE_FEED_BYTE = 0x0a;

const parseBazelTimeout = (timeoutText: string | null): BellResult<ChildProcessTimeout | null> =>
{
  if (timeoutText === null)
  {
    return { success: true, value: null };
  }

  const seconds = parseTimeoutSeconds(timeoutText);

  if (seconds === null)
  {
    return {
      success: false,
      error: buildInvalidArgumentsError(
        { name: 'check', description: commandCatalogue.check },
        `--timeout takes a whole number of seconds from 1 to ${CHILD_PROCESS_TIMEOUT_MAX_SECONDS}, but got: ${timeoutText}.`,
      ),
    };
  }

  return { success: true, value: { afterMs: seconds * 1000, graceMs: CHECK_BAZEL_STOP_GRACE_SECONDS * 1000 } };
};

// Null for another URI and for a file:// URI that names no local path, such as one with a host.
const parseFileUriPath = (uri: string): string | null =>
{
  try
  {
    return fileURLToPath(uri);
  }
  catch
  {
    return null;
  }
};

// The start of a file the build events name by its file:// URI; null for another URI and for a file that cannot be read.
const loadBuildEventFileStart = async (params: {
  bazel: Bazel;
  uri: string;
  byteCount: number;
}): Promise<Uint8Array | null> =>
{
  const path = parseFileUriPath(params.uri);

  return path === null ? null : params.bazel.loadFileStart(path, params.byteCount);
};

// A text that reaches the bound ends after its last whole line, so no goal is read in half.
const decodeFailedStepText = (bytes: Uint8Array): string =>
{
  const lastLineEndIndex = bytes.lastIndexOf(LINE_FEED_BYTE);
  const isCut = bytes.length >= FAILED_STEP_TEXT_MAX_BYTES && lastLineEndIndex !== -1;

  return new TextDecoder().decode(isCut ? bytes.subarray(0, lastLineEndIndex + 1) : bytes);
};

// By the URI of the file that holds each. Reads no file of an action of another repository, whose text decides no
// package.
const loadFailedStepTexts = async (bazel: Bazel, events: BuildEventSummary): Promise<Record<string, string>> =>
{
  const failedStepTexts: Record<string, string> = {};

  for (const action of events.failedActions)
  {
    if (action.packageName === null || action.stderr === null || action.stderr.kind !== 'file')
    {
      continue;
    }

    if (action.stderr.uri in failedStepTexts)
    {
      continue;
    }

    const bytes = await loadBuildEventFileStart({
      bazel: bazel,
      uri: action.stderr.uri,
      byteCount: FAILED_STEP_TEXT_MAX_BYTES,
    });

    if (bytes !== null)
    {
      failedStepTexts[action.stderr.uri] = decodeFailedStepText(bytes);
    }
  }

  return failedStepTexts;
};

// Reads one file after the other and keeps only what it declares, so at most one of them stands in memory. A file Bazel
// did not build and one that cannot be read have no entry.
const loadDeclarations = async (params: {
  bazel: Bazel;
  events: BuildEventSummary;
  bodiesFiles: BodiesFile[];
}): Promise<Record<string, OpenAssumption[] | null>> =>
{
  const declarations: Record<string, OpenAssumption[] | null> = {};

  for (const bodiesFile of params.bodiesFiles)
  {
    const uri = params.events.bodiesFileUris[bodiesFile.name];

    if (uri === undefined)
    {
      continue;
    }

    const bodies = await loadBuildEventFileStart({
      bazel: params.bazel,
      uri: uri,
      byteCount: BODIES_FILE_MAX_BYTES,
    });

    if (bodies !== null)
    {
      declarations[bodiesFile.name] = findDeclaredAssumptions({ bodies: bodies, crateName: bodiesFile.crateName });
    }
  }

  return declarations;
};

// The times only inform, so a profile that is missing or cannot be read reports nothing.
const reportBazelPhaseTimes = async (profilePath: string, report: ReportCommandEvent): Promise<void> =>
{
  const text = await loadFileTextIfPresent(profilePath);

  if (!text.success || text.value === null)
  {
    return;
  }

  const times = parseBazelProfile(text.value);

  if (times !== null)
  {
    report({ kind: 'notice', text: formatBazelPhaseTimes(times) });
  }
};

type CheckBuild = {
  end: ChildProcessEnd;
  outcomes: CrateRunOutcome[];
  hostFault: BellError | null;
};

const runCheckBuild = async (params: {
  workspace: BazelWorkspace;
  buildPlan: CheckBuildPlan;
  command: string[];
  timeout: ChildProcessTimeout | null;
  report: ReportCommandEvent;
}): Promise<BellResult<CheckBuild>> =>
{
  // So neither the events nor the profile of an earlier build pass for those of this one.
  const deleted = await deleteFiles([params.buildPlan.buildEventsPath, params.buildPlan.profilePath]);

  if (!deleted.success)
  {
    return deleted;
  }

  const end = await params.workspace.bazel.run({
    command: params.command,
    timeout: params.timeout,
    onLine: (stream, line) =>
    {
      params.report({ kind: 'compiler-output', stream: stream, line: line });
    },
  });

  if (!end.success)
  {
    return end;
  }

  const buildEventsText = await loadFileTextIfPresent(params.buildPlan.buildEventsPath);

  if (!buildEventsText.success)
  {
    return buildEventsText;
  }

  // Bazel may end before it writes the file.
  const events = parseBuildEvents(buildEventsText.value ?? '');
  const failedStepTexts = await loadFailedStepTexts(params.workspace.bazel, events);
  const declarations = await loadDeclarations({
    bazel: params.workspace.bazel,
    events: events,
    bodiesFiles: listCheckBodiesFiles(params.workspace.plan.crates),
  });
  const outcomes = toCrateRunOutcomes({
    crates: params.workspace.plan.crates,
    events: events,
    runEnd: end.value,
    failedStepTexts: failedStepTexts,
    declarations: declarations,
  });
  const hostFault = params.workspace.bazel.findHostFault({
    end: end.value,
    failedActionExitCodes: events.failedActions.map((action) => action.exitCode),
  });

  await reportBazelPhaseTimes(params.buildPlan.profilePath, params.report);

  return { success: true, value: { end: end.value, outcomes: outcomes, hostFault: hostFault } };
};

const formatFirstBuildStands = (plainBuild: BellResult<CheckBuild>): string =>
{
  if (!plainBuild.success)
  {
    return `The second build ended with an error, so the results of the first one stand: ${plainBuild.error.message}`;
  }

  return `The second build ${
    formatChildProcessOutcome(plainBuild.value.end)
  } and decided fewer packages, so the results of the first one stand.`;
};

// A fault of the other build explains nothing where the answered one gave each package a reason of its own.
const adoptHostFault = (answeredBuild: CheckBuild, otherBuild: CheckBuild): CheckBuild =>
{
  if (answeredBuild.hostFault !== null || !hasCrateLeftOpen(answeredBuild.outcomes))
  {
    return answeredBuild;
  }

  return { ...answeredBuild, hostFault: otherBuild.hostFault };
};

// The second build of a pair answers whole, unless it decides fewer crates than the first.
const runCheckBuilds = async (params: {
  workspace: BazelWorkspace;
  timeout: ChildProcessTimeout | null;
  context: CommandContext;
}): Promise<BellResult<CheckBuild>> =>
{
  const buildPlan = planCheckBuild(params.workspace.plan);
  const builds = await runWithDownloadFallback<CheckBuild>({
    workspace: params.workspace,
    commands: buildPlan.bazelCommands,
    timeout: params.timeout,
    context: params.context,
    run: (command, timeout) =>
    {
      return runCheckBuild({
        workspace: params.workspace,
        buildPlan: buildPlan,
        command: command,
        timeout: timeout,
        report: params.context.report,
      });
    },
    findOpenEnd: (build) =>
    {
      return hasCrateLeftOpen(build.outcomes) ? build.end : null;
    },
    fallbackText: `it decided every crate, so ${COMMAND_TEXT} builds`,
  });

  if (!builds.success)
  {
    return builds;
  }

  const { sparing: sparingBuild, plain: plainBuild } = builds.value;

  if (plainBuild === null)
  {
    return { success: true, value: sparingBuild };
  }

  const plainDecidedCount = plainBuild.success ? countDecidedCrates(plainBuild.value.outcomes) : 0;
  const isPlainBuildAnswered = plainDecidedCount >= countDecidedCrates(sparingBuild.outcomes);

  if (!isPlainBuildAnswered)
  {
    params.context.report({ kind: 'notice', text: formatFirstBuildStands(plainBuild) });
  }

  if (!plainBuild.success)
  {
    return isPlainBuildAnswered ? plainBuild : { success: true, value: sparingBuild };
  }

  return {
    success: true,
    value: isPlainBuildAnswered
      ? adoptHostFault(plainBuild.value, sparingBuild)
      : adoptHostFault(sparingBuild, plainBuild.value),
  };
};

const formatUndecidedCause = (cause: PackageCheckUndecidedCause): string =>
{
  switch (cause.kind)
  {
    case 'refusal-unread':
      return `the ${cause.step} step failed with a text bell check cannot read`;
    case 'step-failed':
      return `the step ${cause.mnemonic} failed`;
    case 'dependency-undecided':
      return `its dependencies ${formatPackageDisplayNames(cause.names)} did not build`;
    case 'declarations-unread':
      return 'bell check cannot read which declarations of it nothing proves';
    case 'timed-out':
      return 'the timeout stopped the build';
    case 'bazel-ended':
      return `Bazel ${formatChildProcessOutcome(cause.end)}`;
  }
};

// One line per package, and one more for each goal beyond that of its refusal.
const formatPackageCheckLines = (result: PackageCheckResult): string[] =>
{
  const label = formatPackageVersionDisplayName(result.name, result.version);

  switch (result.state)
  {
    case 'accepted':
      return [`${label}: accepted`];
    case 'refused':
    {
      const furtherGoals = result.goals?.slice(1) ?? [];

      return [
        `${label}: ${formatCheckRefusal(result.refusal)}`,
        ...furtherGoals.map((goal) => `  ${formatFailedGoal(goal)}`),
      ];
    }
    case 'undecided':
      return [`${label}: undecided, ${formatUndecidedCause(result.cause)}`];
  }
};

const formatCountLine = (results: PackageCheckResult[]): string =>
{
  const countOf = (state: PackageCheckResult['state']): number =>
  {
    return results.filter((result) => result.state === state).length;
  };
  return `${formatCount(results.length, 'package', 'packages')}: ${countOf('accepted')} accepted, ${
    countOf('refused')
  } refused, ${countOf('undecided')} undecided.`;
};

const formatLocalUndecidedCause = (cause: LocalCheckUndecidedCause): string =>
{
  switch (cause.kind)
  {
    case 'dependency-undecided':
      return `its dependencies ${formatPackageDisplayNames(cause.names)} are undecided`;
    case 'not-comparable':
      return `${cause.reason}, so only a check through Bazel decides`;
    case 'interrupted':
      return 'an interrupt stopped the check';
    case 'refusal-unread':
    case 'step-failed':
    case 'timed-out':
      return formatUndecidedCause(cause);
  }
};

// One line per package, and one more for each goal beyond that of its refusal.
const formatLocalCheckLines = (result: LocalCheckPackage): string[] =>
{
  const label = formatPackageVersionDisplayName(result.name, result.version);

  switch (result.state)
  {
    case 'passed-locally':
      return [`${label}: passed the local check`];
    case 'refused-locally':
    {
      const furtherGoals = result.goals?.slice(1) ?? [];

      return [
        `${label}: ${formatLocalCheckRefusal(result.refusal)}`,
        ...furtherGoals.map((goal) => `  ${formatFailedGoal(goal)}`),
      ];
    }
    case 'undecided':
      return [`${label}: undecided, ${formatLocalUndecidedCause(result.cause)}`];
  }
};

const formatLocalCheckText = (packages: LocalCheckPackage[]): string =>
{
  const countOf = (state: LocalCheckPackage['state']): number =>
  {
    return packages.filter((result) => result.state === state).length;
  };

  return [
    ...packages.flatMap(formatLocalCheckLines),
    `${formatCount(packages.length, 'package', 'packages')}: ${countOf('passed-locally')} passed, ${
      countOf('refused-locally')
    } refused, ${countOf('undecided')} undecided.`,
    'This was an experimental check without Bazel. It accepts no package: run `bell check` without --experimental-direct for that.',
  ].join('\n');
};

export const checkCommand: Command<'check', CheckResult | LocalCheckResult> = {
  run: async (input, context) =>
  {
    const timeout = parseBazelTimeout(input.options.timeout);

    if (!timeout.success)
    {
      return timeout;
    }

    const installed = await loadInstalledCrates(context.cwd, COMMAND_TEXT);

    if (!installed.success)
    {
      return installed;
    }

    if (input.options['experimental-direct'])
    {
      const planned = await planBazelWorkspace({
        installed: installed.value,
        commandText: COMMAND_TEXT,
        context: context,
      });

      if (!planned.success)
      {
        return planned;
      }

      return runDirectCheck({
        plan: planned.value.plan,
        tree: planned.value.tree,
        route: planned.value.route,
        lockfile: installed.value.lockfile,
        projectFolderPath: installed.value.project.folderPath,
        timeout: timeout.value,
        context: context,
      });
    }

    const workspace = await openBazelWorkspace({
      installed: installed.value,
      commandText: COMMAND_TEXT,
      timeout: timeout.value,
      context: context,
    });

    if (!workspace.success)
    {
      return workspace;
    }

    const bazelFault = await findBazelFault(workspace.value, timeout.value);

    if (bazelFault !== null)
    {
      return { success: false, error: bazelFault };
    }

    context.report({
      kind: 'activity',
      label: `Checking ${formatCount(workspace.value.plan.crates.length, 'crate', 'crates')} with Bazel`,
      progress: null,
    });

    const build = await runCheckBuilds({
      workspace: workspace.value,
      timeout: timeout.value,
      context: context,
    });

    if (!build.success)
    {
      return build;
    }

    const result: CheckResult = {
      target: HOST_TOOLCHAIN_TARGET,
      provenance: {
        checkRule: CHECK_RULE,
        toolchainIntegrity: workspace.value.integrities.toolchainIntegrity,
        proofKitIntegrity: workspace.value.integrities.proofKitIntegrity,
        bellVersion: context.bellVersion,
      },
      packages: toPackageCheckResults(build.value.outcomes),
    };

    if (build.value.hostFault !== null)
    {
      result.hostFault = build.value.hostFault;
    }

    // The contract reads this result from the --json output of bell check, so it stays a CheckCommandResult.
    return { success: true, value: result satisfies CheckCommandResult };
  },
  text: (result) =>
  {
    if ('localCheck' in result)
    {
      return formatLocalCheckText(result.localCheck.packages);
    }

    const lines = [...result.packages.flatMap(formatPackageCheckLines), formatCountLine(result.packages)];

    if (result.hostFault !== undefined)
    {
      lines.push('', formatErrorText(result.hostFault));
    }

    return lines.join('\n');
  },
  exitStatus: (result) =>
  {
    return 'localCheck' in result
      ? getLocalCheckExitStatus(result.localCheck.packages)
      : getCheckExitStatus(result.packages);
  },
};
