import type { ChildProcessTimeout } from '@rattlebell/child-process/child-process';
import type { CheckCommandResult } from '@rattlebell/contract/command-json';
import type { BellError, BellResult } from '@rattlebell/contract/errors';

import type { Command } from '../command.ts';
import type { BuildEventSummary } from '../resolve/build-events.ts';
import type { PackageCheckResult, PackageCheckUndecidedCause } from '../resolve/check-outcome.ts';
import type { CheckPlan } from '../resolve/check-plan.ts';

import { mkdir, open, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  buildChildProcessEnv,
  CHILD_PROCESS_TIMEOUT_MAX_SECONDS,
  formatChildProcessOutcome,
  parseTimeoutSeconds,
  runChildProcess,
} from '@rattlebell/child-process/child-process';
import { commandCatalogue } from '@rattlebell/contract/commands';
import { CHECK_BAZEL_STOP_GRACE_SECONDS } from '@rattlebell/contract/limits';
import { formatPackageDisplayNames, formatPackageVersionDisplayName } from '@rattlebell/contract/names';

import { buildInvalidArgumentsError } from '../command.ts';
import { loadCrateManifests } from '../lib/crate-manifests.ts';
import { copyCrateSources } from '../lib/crate-sources.ts';
import { attemptFileSystemCall, attemptFileSystemCallTolerating, deleteFolderTree } from '../lib/file-system.ts';
import { formatCount } from '../lib/format-count.ts';
import { loadInstalledLockfile } from '../lib/lockfile.ts';
import { loadProject } from '../lib/project.ts';
import { BAZELISK_FIX, findBazelVersionFault } from '../resolve/bazel-version.ts';
import { parseBuildEvents } from '../resolve/build-events.ts';
import {
  DIAGNOSTIC_MAX_LENGTH,
  getCheckExitStatus,
  toCrateRunOutcomes,
  toPackageCheckResults,
} from '../resolve/check-outcome.ts';
import { planCheck } from '../resolve/check-plan.ts';
import { hostToCompilerRoute } from '../toolchain/host.ts';
import { findTreeX86ModelPath, findVerifiedBuildTree } from '../toolchain/rattle-tree.ts';

export type CheckResult = {
  // One result per package of the graph, each after the packages it depends on, the root project last.
  packages: PackageCheckResult[];
};

const COMMAND_TEXT = 'bell check';

// A character of UTF-8 takes at most four bytes, so this many bytes hold the first DIAGNOSTIC_MAX_LENGTH characters.
const DIAGNOSTIC_MAX_BYTES = DIAGNOSTIC_MAX_LENGTH * 4;

const FILE_URI_PROTOCOL = 'file:';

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

const buildBazelNotFoundError = (errorCode: string): BellError =>
{
  return {
    code: 'bazel-not-found',
    message: `bell check could not start \`bazel\` from the PATH: the system answered ${errorCode}.`,
    fix: BAZELISK_FIX,
  };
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

// Bazelisk downloads the Bazel of the .bazelversion on its first run, which may outlast the timeout.
const buildBazelProbeTimedOutError = (params: {
  workspaceFolderPath: string;
  timeout: ChildProcessTimeout;
}): BellError =>
{
  return {
    code: 'bazel-probe-timed-out',
    message: `\`bazel --version\` printed no version within the timeout of ${
      formatCount(params.timeout.afterMs / 1000, 'second', 'seconds')
    }.`,
    fix:
      `Run \`bazel --version\` once in ${params.workspaceFolderPath}, so that Bazelisk downloads the Bazel the Rattle tree needs, or give --timeout more seconds, then run \`bell check\` again.`,
  };
};

// The probe of `bazel --version` in the workspace folder, so a Bazelisk there reads the .bazelversion of the plan.
const findBazelFault = async (params: {
  plan: CheckPlan;
  env: Record<string, string>;
  bazelVersionText: string;
  timeout: ChildProcessTimeout | null;
}): Promise<BellError | null> =>
{
  const versionLines: string[] = [];
  const outcome = await runChildProcess({
    command: ['bazel', '--version'],
    folderPath: params.plan.workspaceFolderPath,
    env: params.env,
    onLine: (stream, line) =>
    {
      if (stream === 'stdout')
      {
        versionLines.push(line);
      }
    },
    timeout: params.timeout,
  });

  if (outcome.kind === 'not-started')
  {
    return buildBazelNotFoundError(outcome.errorCode);
  }

  if (outcome.kind === 'timed-out' && params.timeout !== null)
  {
    return buildBazelProbeTimedOutError({
      workspaceFolderPath: params.plan.workspaceFolderPath,
      timeout: params.timeout,
    });
  }

  return findBazelVersionFault({
    requiredVersionText: params.bazelVersionText,
    versionOutput: versionLines.join('\n'),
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

// The start of the file of a file:// URI; null for another URI and for a file that cannot be read.
const loadDiagnosticText = async (uri: string): Promise<string | null> =>
{
  if (!URL.canParse(uri) || new URL(uri).protocol !== FILE_URI_PROTOCOL)
  {
    return null;
  }

  const text = await attemptFileSystemCall({
    action: 'read',
    path: uri,
    call: async () =>
    {
      const file = await open(fileURLToPath(uri), 'r');

      try
      {
        const read = await file.read({ buffer: Buffer.alloc(DIAGNOSTIC_MAX_BYTES), position: 0 });

        return new TextDecoder().decode(read.buffer.subarray(0, read.bytesRead));
      }
      finally
      {
        await file.close();
      }
    },
  });

  return text.success ? text.value : null;
};

const loadDiagnostics = async (events: BuildEventSummary): Promise<Record<string, string>> =>
{
  const diagnostics: Record<string, string> = {};

  for (const action of events.failedActions)
  {
    if (action.stderr === null || action.stderr.kind !== 'file' || action.stderr.uri in diagnostics)
    {
      continue;
    }

    const text = await loadDiagnosticText(action.stderr.uri);

    if (text !== null)
    {
      diagnostics[action.stderr.uri] = text;
    }
  }

  return diagnostics;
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
    {
      const refusal = result.refusal;

      if (refusal.kind === 'dependency-refused')
      {
        return `${label}: refused, since its dependency ${
          formatPackageVersionDisplayName(refusal.name, refusal.version)
        } is refused`;
      }

      return `${label}: refused in the ${refusal.step} step, goal ${refusal.goal} at ${refusal.place.path}:${refusal.place.line}:${refusal.place.column}`;
    }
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

    const workspace = await createCheckWorkspace(plan.value);

    if (!workspace.success)
    {
      return workspace;
    }

    const childEnv = buildChildProcessEnv(context.env);
    const bazelFault = await findBazelFault({
      plan: plan.value,
      env: childEnv,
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

    const runEnd = await runChildProcess({
      command: plan.value.bazelCommand,
      folderPath: plan.value.workspaceFolderPath,
      env: childEnv,
      onLine: (stream, line) =>
      {
        context.report({ kind: 'compiler-output', stream: stream, line: line });
      },
      timeout: timeout.value,
    });

    if (runEnd.kind === 'not-started')
    {
      return { success: false, error: buildBazelNotFoundError(runEnd.errorCode) };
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
      runEnd: runEnd,
      diagnostics: await loadDiagnostics(events),
    });

    // The contract reads this result from the --json output of bell check, so it stays a CheckCommandResult.
    const result = {
      packages: toPackageCheckResults({ crates: plan.value.crates, outcomes: outcomes }),
    } satisfies CheckCommandResult;

    return { success: true, value: result };
  },
  text: (result) =>
  {
    return [...result.packages.map(formatPackageCheckLine), formatCountLine(result.packages)].join('\n');
  },
  exitStatus: (result) =>
  {
    return getCheckExitStatus(result.packages);
  },
};
