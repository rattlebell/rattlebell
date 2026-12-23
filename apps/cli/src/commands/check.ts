import type { ChildProcessEnd, ChildProcessTimeout } from '@rattlebell/child-process/child-process';
import type { CheckCommandResult } from '@rattlebell/contract/command-json';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { OpenAssumption, PlatformCheckProvenance } from '@rattlebell/contract/platform-checks';
import type { ToolchainTarget } from '@rattlebell/contract/toolchains';
import type { Version } from '@rattlebell/contract/versions';

import type { Command, CommandContext, ReportCommandEvent } from '../command.ts';
import type { ProofKitStoreReader } from '../lib/toolchain-store.ts';
import type { BodiesFile } from '../resolve/bodies-file.ts';
import type { BuildEventSummary } from '../resolve/build-events.ts';
import type { CrateRunOutcome, PackageCheckResult, PackageCheckUndecidedCause } from '../resolve/check-outcome.ts';
import type { CheckPlan } from '../resolve/check-plan.ts';
import type { Bazel } from '../toolchain/bazel/bazel.ts';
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
import { CHECK_RULE } from '@rattlebell/contract/platform-checks';

import { buildInvalidArgumentsError } from '../command.ts';
import { loadInstalledCrates } from '../lib/crate-manifests.ts';
import { copyCrateSources } from '../lib/crate-sources.ts';
import { attemptFileSystemCall, deleteFolderTree, loadFileTextIfPresent } from '../lib/file-system.ts';
import { formatCount } from '../lib/format-count.ts';
import { formatErrorText } from '../lib/format-error.ts';
import { formatBazelPhaseTimes, parseBazelProfile } from '../resolve/bazel-profile.ts';
import { findBazelVersionFault } from '../resolve/bazel-version.ts';
import { BODIES_FILE_MAX_BYTES, findDeclaredAssumptions, listCheckBodiesFiles } from '../resolve/bodies-file.ts';
import { parseBuildEvents } from '../resolve/build-events.ts';
import {
  countDecidedCrates,
  DIAGNOSTIC_MAX_LENGTH,
  getCheckExitStatus,
  hasBazelEndedByItself,
  hasCrateLeftOpen,
  toCrateRunOutcomes,
  toPackageCheckResults,
} from '../resolve/check-outcome.ts';
import { planCheck } from '../resolve/check-plan.ts';
import { formatPlatformCheckRefusal } from '../resolve/refusal-text.ts';
import { createContainerBazel } from '../toolchain/bazel/container.ts';
import { createNativeBazel } from '../toolchain/bazel/native.ts';
import { HOST_TOOLCHAIN_TARGET, hostToCompilerRoute } from '../toolchain/host.ts';
import { findTreeX86ModelPath, findVerifiedBuildTree, loadTreeDownloads } from '../toolchain/rattle-tree.ts';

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

type ArchiveIntegrities = Pick<PlatformCheckProvenance, 'toolchainIntegrity' | 'proofKitIntegrity'>;

const loadArchiveIntegrities = async (
  tree: RattleTreeFolderFound,
  proofKits: ProofKitStoreReader,
): Promise<BellResult<ArchiveIntegrities>> =>
{
  switch (tree.kind)
  {
    // No archive gave the tree of RATTLE_HOME.
    case 'rattle-home':
      return { success: true, value: { toolchainIntegrity: null, proofKitIntegrity: null } };
    case 'in-store':
    {
      // Null where the store holds no record of the archive the proof kit was installed from.
      const proofKitIntegrity = await proofKits.loadIntegrity(tree.toolchain);

      if (!proofKitIntegrity.success)
      {
        return proofKitIntegrity;
      }

      return {
        success: true,
        value: { toolchainIntegrity: tree.toolchain.integrity, proofKitIntegrity: proofKitIntegrity.value },
      };
    }
  }
};

const loadCheckProvenance = async (params: {
  tree: RattleTreeFolderFound;
  proofKits: ProofKitStoreReader;
  bellVersion: Version;
}): Promise<BellResult<PlatformCheckProvenance>> =>
{
  const integrities = await loadArchiveIntegrities(params.tree, params.proofKits);

  if (!integrities.success)
  {
    return integrities;
  }

  return {
    success: true,
    value: {
      checkRule: CHECK_RULE,
      toolchainIntegrity: integrities.value.toolchainIntegrity,
      proofKitIntegrity: integrities.value.proofKitIntegrity,
      bellVersion: params.bellVersion,
    },
  };
};

// Deletes what an earlier build left, so no file of it stays in the workspace or passes for an event of the next one.
const createCheckWorkspace = async (plan: CheckPlan): Promise<BellResult<null>> =>
{
  const cleared = await attemptFileSystemCall({
    action: 'delete',
    path: plan.workspaceFolderPath,
    call: async () =>
    {
      await deleteFolderTree(plan.workspaceFolderPath);
      await rm(plan.buildEventsPath, { force: true });
      await rm(plan.profilePath, { force: true });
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
  const end = await params.bazel.run({
    command: ['bazel', '--version'],
    timeout: params.timeout,
    onLine: (stream, line) =>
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
    },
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

    const bytes = await loadBuildEventFileStart({
      bazel: bazel,
      uri: action.stderr.uri,
      byteCount: DIAGNOSTIC_MAX_BYTES,
    });

    if (bytes !== null)
    {
      diagnostics[action.stderr.uri] = new TextDecoder().decode(bytes);
    }
  }

  return diagnostics;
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
  bazel: Bazel;
  plan: CheckPlan;
  command: string[];
  timeout: ChildProcessTimeout | null;
  report: ReportCommandEvent;
}): Promise<BellResult<CheckBuild>> =>
{
  const end = await params.bazel.run({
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

  const buildEventsText = await loadFileTextIfPresent(params.plan.buildEventsPath);

  if (!buildEventsText.success)
  {
    return buildEventsText;
  }

  // Bazel may end before it writes the file.
  const events = parseBuildEvents(buildEventsText.value ?? '');
  const diagnostics = await loadDiagnostics(params.bazel, events);
  const declarations = await loadDeclarations({
    bazel: params.bazel,
    events: events,
    bodiesFiles: listCheckBodiesFiles(params.plan.crates),
  });
  const outcomes = toCrateRunOutcomes({
    crates: params.plan.crates,
    events: events,
    runEnd: end.value,
    diagnostics: diagnostics,
    declarations: declarations,
  });
  const hostFault = params.bazel.findHostFault({
    end: end.value,
    failedActionExitCodes: events.failedActions.map((action) => action.exitCode),
  });

  await reportBazelPhaseTimes(params.plan.profilePath, params.report);

  return { success: true, value: { end: end.value, outcomes: outcomes, hostFault: hostFault } };
};

// The clock may step back, which must not lengthen the timeout.
const buildRemainingTimeout = (timeout: ChildProcessTimeout | null, elapsedMs: number): ChildProcessTimeout | null =>
{
  if (timeout === null)
  {
    return null;
  }

  return { afterMs: Math.max(1, timeout.afterMs - Math.max(0, elapsedMs)), graceMs: timeout.graceMs };
};

const runPlainCheckBuild = async (params: {
  bazel: Bazel;
  plan: CheckPlan;
  timeout: ChildProcessTimeout | null;
  report: ReportCommandEvent;
}): Promise<BellResult<CheckBuild>> =>
{
  // An action of the first build may have written into the workspace.
  const workspace = await createCheckWorkspace(params.plan);

  if (!workspace.success)
  {
    return workspace;
  }

  return runCheckBuild({
    bazel: params.bazel,
    plan: params.plan,
    command: params.plan.bazelCommands.plain,
    timeout: params.timeout,
    report: params.report,
  });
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

// Builds without the downloads a check can spare, and once more with them when that build left a crate open, since the
// fault may lie in what it spared. The second build answers whole, unless it decides fewer crates than the first.
const runCheckBuilds = async (params: {
  bazel: Bazel;
  plan: CheckPlan;
  timeout: ChildProcessTimeout | null;
  context: CommandContext;
}): Promise<BellResult<CheckBuild>> =>
{
  const startedAt = params.context.now();
  const sparingBuild = await runCheckBuild({
    bazel: params.bazel,
    plan: params.plan,
    command: params.plan.bazelCommands.sparing,
    timeout: params.timeout,
    report: params.context.report,
  });

  if (!sparingBuild.success)
  {
    return sparingBuild;
  }

  if (!hasCrateLeftOpen(sparingBuild.value.outcomes) || !hasBazelEndedByItself(sparingBuild.value.end))
  {
    return sparingBuild;
  }

  const elapsedMs = params.context.now().getTime() - startedAt.getTime();

  params.context.report({
    kind: 'notice',
    text: `Bazel ${
      formatChildProcessOutcome(sparingBuild.value.end)
    } before it decided every crate, so ${COMMAND_TEXT} builds once more without sparing downloads.`,
  });

  const plainBuild = await runPlainCheckBuild({
    bazel: params.bazel,
    plan: params.plan,
    timeout: buildRemainingTimeout(params.timeout, elapsedMs),
    report: params.context.report,
  });
  const plainDecidedCount = plainBuild.success ? countDecidedCrates(plainBuild.value.outcomes) : 0;
  const isPlainBuildAnswered = plainDecidedCount >= countDecidedCrates(sparingBuild.value.outcomes);

  if (!isPlainBuildAnswered)
  {
    params.context.report({ kind: 'notice', text: formatFirstBuildStands(plainBuild) });
  }

  if (!plainBuild.success)
  {
    return isPlainBuildAnswered ? plainBuild : sparingBuild;
  }

  return {
    success: true,
    value: isPlainBuildAnswered
      ? adoptHostFault(plainBuild.value, sparingBuild.value)
      : adoptHostFault(sparingBuild.value, plainBuild.value),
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
      return `its dependencies ${formatPackageDisplayNames(cause.names)} are undecided`;
    case 'declarations-unread':
      return 'bell check cannot read which declarations of it nothing proves';
    case 'timed-out':
      return 'the timeout stopped the build';
    case 'bazel-ended':
      return `Bazel ${formatChildProcessOutcome(cause.end)}`;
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
      return `${label}: ${formatPlatformCheckRefusal(result.refusal)}`;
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

export const checkCommand: Command<'check', CheckResult> = {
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

    const { project, lockfile, crateManifests } = installed.value;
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
      manifest: project.manifest,
      lockfile: lockfile,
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

    const provenance = await loadCheckProvenance({
      tree: tree.value,
      proofKits: context.proofKits,
      bellVersion: context.bellVersion,
    });

    if (!provenance.success)
    {
      return provenance;
    }

    const plan = planCheck({
      lockfile: lockfile,
      rootManifest: project.manifest,
      crateManifests: crateManifests,
      projectFolderPath: project.folderPath,
      rattleTreePath: tree.value.folderPath,
      x86ModelPath: findTreeX86ModelPath(tree.value),
      bazelVersionText: bazelVersionText.value,
      treeDownloads: await loadTreeDownloads(tree.value.folderPath, context.report),
    });

    if (!plan.success)
    {
      return plan;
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

    const build = await runCheckBuilds({
      bazel: bazel.value,
      plan: plan.value,
      timeout: timeout.value,
      context: context,
    });

    if (!build.success)
    {
      return build;
    }

    const result: CheckResult = {
      target: HOST_TOOLCHAIN_TARGET,
      provenance: provenance.value,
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
    const lines = [...result.packages.map(formatPackageCheckLine), formatCountLine(result.packages)];

    if (result.hostFault !== undefined)
    {
      lines.push('', formatErrorText(result.hostFault));
    }

    return lines.join('\n');
  },
  exitStatus: (result) =>
  {
    return getCheckExitStatus(result.packages);
  },
};
