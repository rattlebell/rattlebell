import type { ChildProcessTimeout } from '@rattlebell/child-process/child-process';
import type { CheckCommandResult } from '@rattlebell/contract/command-json';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PlatformCheckRefusal } from '@rattlebell/contract/platform-checks';

import type { Command, CommandContext } from '../command.ts';
import type { BuildEventSummary } from '../resolve/build-events.ts';
import type { PackageCheckResult, PackageCheckUndecidedCause } from '../resolve/check-outcome.ts';
import type { CheckPlan } from '../resolve/check-plan.ts';
import type { LocalCheckPackage, LocalCheckUndecidedCause } from '../resolve/direct/outcome.ts';
import type { Bazel } from '../toolchain/bazel/bazel.ts';
import type { LocalCheckResult } from '../toolchain/direct/direct-check.ts';
import type { CompilerRoute } from '../toolchain/host.ts';
import type { RattleTreeFolderFound } from '../toolchain/rattle-home.ts';

import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  buildChildProcessEnv,
  CHILD_PROCESS_TIMEOUT_MAX_SECONDS,
  formatChildProcessOutcome,
  parseTimeoutSeconds,
} from '@rattlebell/child-process/child-process';
import { commandCatalogue } from '@rattlebell/contract/commands';
import { CHECK_BAZEL_STOP_GRACE_SECONDS } from '@rattlebell/contract/limits';
import { formatPackageDisplayNames, formatPackageVersionDisplayName } from '@rattlebell/contract/names';

import { buildInvalidArgumentsError } from '../command.ts';
import { loadCrateManifests } from '../lib/crate-manifests.ts';
import { copyCrateSources } from '../lib/crate-sources.ts';
import { attemptFileSystemCall, attemptFileSystemCallTolerating, deleteFolderTree } from '../lib/file-system.ts';
import { formatCount } from '../lib/format-count.ts';
import { formatErrorText } from '../lib/format-error.ts';
import { loadInstalledLockfile } from '../lib/lockfile.ts';
import { loadProject } from '../lib/project.ts';
import { findBazelVersionFault } from '../resolve/bazel-version.ts';
import { parseBuildEvents } from '../resolve/build-events.ts';
import {
  DIAGNOSTIC_MAX_LENGTH,
  getCheckExitStatus,
  toCrateRunOutcomes,
  toPackageCheckResults,
} from '../resolve/check-outcome.ts';
import { planCheck } from '../resolve/check-plan.ts';
import { getLocalCheckExitStatus } from '../resolve/direct/outcome.ts';
import { createContainerBazel } from '../toolchain/bazel/container.ts';
import { createNativeBazel } from '../toolchain/bazel/native.ts';
import { runDirectCheck } from '../toolchain/direct/direct-check.ts';
import { hostToCompilerRoute } from '../toolchain/host.ts';
import { findTreeX86ModelPath, findVerifiedBuildTree } from '../toolchain/rattle-tree.ts';

export type CheckResult = {
  // One result per package of the graph, each after the packages it depends on, the root project last.
  packages: PackageCheckResult[];
  // Present only when a fault of this machine ended a step of the build, which leaves packages undecided.
  hostFault?: BellError;
};

const COMMAND_TEXT = 'bell check';

// A character of UTF-8 takes at most four bytes, so this many bytes hold the first DIAGNOSTIC_MAX_LENGTH characters.
const DIAGNOSTIC_MAX_BYTES = DIAGNOSTIC_MAX_LENGTH * 4;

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

const loadBazelVersionText = (treeFolderPath: string): Promise<BellResult<string>> =>
{
  const path = `${treeFolderPath}/.bazelversion`;

  return attemptFileSystemCall({ action: 'read', path: path, call: () => readFile(path, 'utf8') });
};

// Deletes what an earlier run left, so no file of it stays in the workspace or passes for an event of this run.
const createCheckWorkspace = async (plan: CheckPlan): Promise<BellResult<null>> =>
{
  const cleared = await attemptFileSystemCall({
    action: 'delete',
    path: plan.workspaceFolderPath,
    call: async () =>
    {
      await deleteFolderTree(plan.workspaceFolderPath);
      await rm(plan.buildEventsPath, { force: true });
    },
  });

  if (!cleared.success)
  {
    return cleared;
  }

  for (const file of plan.files)
  {
    const path = `${plan.workspaceFolderPath}/${file.relativePath}`;
    const written = await attemptFileSystemCall({
      action: 'write',
      path: path,
      call: async () =>
      {
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, file.text);
      },
    });

    if (!written.success)
    {
      return written;
    }
  }

  for (const sourceCopy of plan.sourceCopies)
  {
    const copied = await copyCrateSources(sourceCopy);

    if (!copied.success)
    {
      return copied;
    }
  }

  return { success: true, value: null };
};

const createBazel = async (params: {
  route: CompilerRoute;
  tree: RattleTreeFolderFound;
  workspaceFolderPath: string;
  timeout: ChildProcessTimeout | null;
  context: CommandContext;
}): Promise<BellResult<Bazel>> =>
{
  const childEnv = buildChildProcessEnv(params.context.env);

  switch (params.route.kind)
  {
    case 'native':
    {
      const bazel = createNativeBazel({
        workspaceFolderPath: params.workspaceFolderPath,
        env: childEnv,
        timeout: params.timeout,
      });

      return { success: true, value: bazel };
    }
    case 'container':
    {
      return createContainerBazel({
        workspaceFolderPath: params.workspaceFolderPath,
        tree: params.tree,
        user: params.route.user,
        platform: params.context.host.platform,
        env: childEnv,
        timeout: params.timeout,
        report: params.context.report,
      });
    }
  }
};

const buildBazelProbeTimedOutError = (timeout: ChildProcessTimeout, fix: string): BellError =>
{
  return {
    code: 'bazel-probe-timed-out',
    message: `\`bazel --version\` printed no version within the timeout of ${
      formatCount(timeout.afterMs / 1000, 'second', 'seconds')
    }.`,
    fix: fix,
  };
};

// The probe of `bazel --version`, which runs in the workspace, so a Bazelisk there reads the .bazelversion of the plan.
const findBazelFault = async (params: {
  bazel: Bazel;
  bazelVersionText: string;
  timeout: ChildProcessTimeout | null;
}): Promise<BellError | null> =>
{
  const versionLines: string[] = [];
  const end = await params.bazel.run(['bazel', '--version'], (stream, line) =>
  {
    switch (stream)
    {
      case 'stdout':
        versionLines.push(line);
        break;
      case 'stderr':
        params.bazel.versionProbe.reportStderrLine(line);
        break;
    }
  });

  if (!end.success)
  {
    return end.error;
  }

  if (end.value.kind === 'timed-out' && params.timeout !== null)
  {
    return buildBazelProbeTimedOutError(params.timeout, params.bazel.versionProbe.timedOutFix);
  }

  const hostFault = params.bazel.findHostFault({ end: end.value, failedActionExitCodes: [] });

  if (hostFault !== null)
  {
    return hostFault;
  }

  return findBazelVersionFault({
    requiredVersionText: params.bazelVersionText,
    versionOutput: versionLines.join('\n'),
    mismatchFix: params.bazel.versionProbe.mismatchFix,
  });
};

// Bazel may end before it writes the file, which then holds no event.
const loadBuildEventsText = async (buildEventsPath: string): Promise<BellResult<string>> =>
{
  const text = await attemptFileSystemCallTolerating({
    action: 'read',
    path: buildEventsPath,
    toleratedSystemCodes: ['ENOENT'],
    call: () => readFile(buildEventsPath, 'utf8'),
  });

  if (!text.success)
  {
    return text;
  }

  return { success: true, value: text.value ?? '' };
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

// The start of the file of a file:// URI; null for another URI and for a file that cannot be read.
const loadDiagnosticText = async (bazel: Bazel, uri: string): Promise<string | null> =>
{
  const path = parseFileUriPath(uri);

  if (path === null)
  {
    return null;
  }

  const bytes = await bazel.loadFileStart(path, DIAGNOSTIC_MAX_BYTES);

  return bytes === null ? null : new TextDecoder().decode(bytes);
};

// Reads no file of an action of another repository, whose diagnostic no package carries.
const loadDiagnostics = async (bazel: Bazel, events: BuildEventSummary): Promise<Record<string, string>> =>
{
  const diagnostics: Record<string, string> = {};

  for (const action of events.failedActions)
  {
    if (action.packageName === null || action.stderr === null || action.stderr.kind !== 'file')
    {
      continue;
    }

    if (action.stderr.uri in diagnostics)
    {
      continue;
    }

    const text = await loadDiagnosticText(bazel, action.stderr.uri);

    if (text !== null)
    {
      diagnostics[action.stderr.uri] = text;
    }
  }

  return diagnostics;
};

const formatUndecidedCause = (cause: PackageCheckUndecidedCause | LocalCheckUndecidedCause): string =>
{
  switch (cause.kind)
  {
    case 'refusal-unread':
      return `the ${cause.step} step failed with a text bell check cannot read`;
    case 'step-failed':
      return `the step ${cause.mnemonic} failed`;
    case 'dependency-undecided':
      return `its dependencies ${formatPackageDisplayNames(cause.names)} are undecided`;
    case 'timed-out':
      return 'the timeout stopped the build';
    case 'bazel-ended':
      return `Bazel ${formatChildProcessOutcome(cause.end)}`;
    case 'not-comparable':
      return `${cause.reason}, so only a check through Bazel decides`;
    case 'interrupted':
      return 'an interrupt stopped the check';
  }
};

const formatRefusal = (refusal: PlatformCheckRefusal): string =>
{
  switch (refusal.kind)
  {
    case 'dependency-refused':
      return `, since its dependency ${formatPackageVersionDisplayName(refusal.name, refusal.version)} is refused`;
    case 'goal-failed':
      return ` in the ${refusal.step} step, goal ${refusal.goal} at ${refusal.place.path}:${refusal.place.line}:${refusal.place.column}`;
  }
};

const formatPackageCheckLine = (result: PackageCheckResult): string =>
{
  const label = formatPackageVersionDisplayName(result.name, result.version);

  switch (result.state)
  {
    case 'accepted':
      return `${label}: accepted`;
    case 'refused':
      return `${label}: refused${formatRefusal(result.refusal)}`;
    case 'undecided':
      return `${label}: undecided, ${formatUndecidedCause(result.cause)}`;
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

const formatLocalCheckLine = (result: LocalCheckPackage): string =>
{
  const label = formatPackageVersionDisplayName(result.name, result.version);

  switch (result.state)
  {
    case 'passed-locally':
      return `${label}: passed the local check`;
    case 'refused-locally':
      return `${label}: refused by the local check${formatRefusal(result.refusal)}`;
    case 'undecided':
      return `${label}: undecided, ${formatUndecidedCause(result.cause)}`;
  }
};

const formatLocalCheckText = (packages: LocalCheckPackage[]): string =>
{
  const countOf = (state: LocalCheckPackage['state']): number =>
  {
    return packages.filter((result) => result.state === state).length;
  };

  return [
    ...packages.map(formatLocalCheckLine),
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

    const project = await loadProject(context.cwd);

    if (!project.success)
    {
      return project;
    }

    const lockfile = await loadInstalledLockfile(project.value.folderPath, COMMAND_TEXT);

    if (!lockfile.success)
    {
      return lockfile;
    }

    const crateManifests = await loadCrateManifests({
      projectFolderPath: project.value.folderPath,
      lockfile: lockfile.value,
      commandText: COMMAND_TEXT,
    });

    if (!crateManifests.success)
    {
      return crateManifests;
    }

    const route = hostToCompilerRoute({
      platform: context.host.platform,
      arch: context.host.arch,
      user: context.host.user,
      commandText: COMMAND_TEXT,
    });

    if (!route.success)
    {
      return route;
    }

    const tree = await findVerifiedBuildTree({
      env: context.env,
      cwd: context.cwd,
      manifest: project.value.manifest,
      lockfile: lockfile.value,
      proofKits: context.proofKits,
      route: route.value,
      loadCpuInfoText: context.host.loadCpuInfoText,
    });

    if (!tree.success)
    {
      return tree;
    }

    const bazelVersionText = await loadBazelVersionText(tree.value.folderPath);

    if (!bazelVersionText.success)
    {
      return bazelVersionText;
    }

    const plan = planCheck({
      lockfile: lockfile.value,
      rootManifest: project.value.manifest,
      crateManifests: crateManifests.value,
      projectFolderPath: project.value.folderPath,
      rattleTreePath: tree.value.folderPath,
      x86ModelPath: findTreeX86ModelPath(tree.value),
      bazelVersionText: bazelVersionText.value,
    });

    if (!plan.success)
    {
      return plan;
    }

    if (input.options['experimental-direct'])
    {
      return runDirectCheck({
        plan: plan.value,
        tree: tree.value,
        route: route.value,
        lockfile: lockfile.value,
        projectFolderPath: project.value.folderPath,
        timeout: timeout.value,
        context: context,
      });
    }

    const workspace = await createCheckWorkspace(plan.value);

    if (!workspace.success)
    {
      return workspace;
    }

    const bazel = await createBazel({
      route: route.value,
      tree: tree.value,
      workspaceFolderPath: plan.value.workspaceFolderPath,
      timeout: timeout.value,
      context: context,
    });

    if (!bazel.success)
    {
      return bazel;
    }

    const bazelFault = await findBazelFault({
      bazel: bazel.value,
      bazelVersionText: bazelVersionText.value,
      timeout: timeout.value,
    });

    if (bazelFault !== null)
    {
      return { success: false, error: bazelFault };
    }

    context.report({
      kind: 'activity',
      label: `Checking ${formatCount(plan.value.crates.length, 'crate', 'crates')} with Bazel`,
      progress: null,
    });

    const runEnd = await bazel.value.run(plan.value.bazelCommand, (stream, line) =>
    {
      context.report({ kind: 'compiler-output', stream: stream, line: line });
    });

    if (!runEnd.success)
    {
      return runEnd;
    }

    const buildEventsText = await loadBuildEventsText(plan.value.buildEventsPath);

    if (!buildEventsText.success)
    {
      return buildEventsText;
    }

    const events = parseBuildEvents(buildEventsText.value);
    const outcomes = toCrateRunOutcomes({
      crates: plan.value.crates,
      events: events,
      runEnd: runEnd.value,
      diagnostics: await loadDiagnostics(bazel.value, events),
    });
    const result: CheckResult = {
      packages: toPackageCheckResults({ crates: plan.value.crates, outcomes: outcomes }),
    };
    const hostFault = bazel.value.findHostFault({
      end: runEnd.value,
      failedActionExitCodes: events.failedActions.map((action) => action.exitCode),
    });

    if (hostFault !== null)
    {
      result.hostFault = hostFault;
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

    const lines = [...result.packages.map(formatPackageCheckLine), formatCountLine(result.packages)];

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
