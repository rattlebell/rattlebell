import type { ChildProcessEnd, ChildProcessTimeout } from '@rattlebell/child-process/child-process';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { ArchiveIntegrities } from '@rattlebell/contract/platform-checks';

import type { CommandContext } from '../../command.ts';
import type { InstalledCrates } from '../../lib/crate-manifests.ts';
import type { ProofKitStoreReader } from '../../lib/toolchain-store.ts';
import type { BazelCommands, WorkspacePlan } from '../../resolve/workspace-plan.ts';
import type { CompilerRoute, VerifiedBuildCommandText } from '../host.ts';
import type { RattleTreeFolderFound } from '../rattle-home.ts';
import type { Bazel } from './bazel.ts';

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import { buildChildProcessEnv, formatChildProcessOutcome } from '@rattlebell/child-process/child-process';

import { copyCrateSources } from '../../lib/crate-sources.ts';
import { attemptFileSystemCall, emptyFolder } from '../../lib/file-system.ts';
import { formatCount } from '../../lib/format-count.ts';
import { hasBazelEndedByItself } from '../../resolve/bazel/end.ts';
import { findBazelVersionFault } from '../../resolve/bazel/version.ts';
import { planWorkspace } from '../../resolve/workspace-plan.ts';
import { hostToCompilerRoute } from '../host.ts';
import { findTreeX86ModelPath, findVerifiedBuildTree, loadTreeDownloads } from '../rattle-tree.ts';
import { createContainerBazel } from './container.ts';
import { createNativeBazel } from './native.ts';

// The written workspace of a verified build, and a Bazel that runs in it.
export type BazelWorkspace = {
  // The command the workspace was written for, which the fix of an error names to run again.
  commandText: VerifiedBuildCommandText;
  integrities: ArchiveIntegrities;
  plan: WorkspacePlan;
  // The sources of the root project in the workspace, relative to its folder, in the order of their code units.
  ownSourcePaths: string[];
  bazel: Bazel;
  // The text of the .bazelversion of the Rattle tree.
  bazelVersionText: string;
};

const loadBazelVersionText = (treeFolderPath: string): Promise<BellResult<string>> =>
{
  const path = `${treeFolderPath}/.bazelversion`;

  return attemptFileSystemCall({ action: 'read', path: path, call: () => readFile(path, 'utf8') });
};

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

// Answers the ownSourcePaths.
const copyWorkspaceSources = async (plan: WorkspacePlan): Promise<BellResult<string[]>> =>
{
  for (const sourceCopy of plan.dependencySourceCopies)
  {
    const copied = await copyCrateSources(sourceCopy);

    if (!copied.success)
    {
      return copied;
    }
  }

  return copyCrateSources(plan.rootSourceCopy);
};

// Deletes what an earlier run left, so no file of it stays in the workspace. The folder itself stays, because the server
// of Bazel ends once its workspace folder is another one, and a new server costs about 10 s. Answers the ownSourcePaths.
const writeWorkspace = async (plan: WorkspacePlan): Promise<BellResult<string[]>> =>
{
  const emptied = await attemptFileSystemCall({
    action: 'empty',
    path: plan.workspaceFolderPath,
    call: () => emptyFolder(plan.workspaceFolderPath),
  });

  if (!emptied.success)
  {
    return emptied;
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

  return copyWorkspaceSources(plan);
};

const createBazel = async (params: {
  route: CompilerRoute;
  tree: RattleTreeFolderFound;
  workspaceFolderPath: string;
  commandText: VerifiedBuildCommandText;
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
        commandText: params.commandText,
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
        commandText: params.commandText,
        report: params.context.report,
      });
    }
  }
};

// What a verified build of the installed crates needs on this machine, before anything of it is written.
export type PlannedBazelWorkspace = {
  route: CompilerRoute;
  tree: RattleTreeFolderFound;
  integrities: ArchiveIntegrities;
  plan: WorkspacePlan;
  // The text of the .bazelversion of the Rattle tree.
  bazelVersionText: string;
};

// Finds what a verified build of the installed crates needs on this machine and plans its workspace; writes nothing and
// looks for neither Bazel nor docker.
export const planBazelWorkspace = async (params: {
  installed: InstalledCrates;
  commandText: VerifiedBuildCommandText;
  context: CommandContext;
}): Promise<BellResult<PlannedBazelWorkspace>> =>
{
  const route = hostToCompilerRoute({
    platform: params.context.host.platform,
    arch: params.context.host.arch,
    user: params.context.host.user,
    commandText: params.commandText,
  });

  if (!route.success)
  {
    return route;
  }

  const tree = await findVerifiedBuildTree({
    env: params.context.env,
    cwd: params.context.cwd,
    manifest: params.installed.project.manifest,
    lockfile: params.installed.lockfile,
    proofKits: params.context.proofKits,
    route: route.value,
    commandText: params.commandText,
    loadCpuInfoText: params.context.host.loadCpuInfoText,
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

  const integrities = await loadArchiveIntegrities(tree.value, params.context.proofKits);

  if (!integrities.success)
  {
    return integrities;
  }

  const treeDownloads = await loadTreeDownloads({
    treeFolderPath: tree.value.folderPath,
    commandText: params.commandText,
    report: params.context.report,
  });
  const plan = planWorkspace({
    commandText: params.commandText,
    lockfile: params.installed.lockfile,
    rootManifest: params.installed.project.manifest,
    crateManifests: params.installed.crateManifests,
    projectFolderPath: params.installed.project.folderPath,
    rattleTreePath: tree.value.folderPath,
    x86ModelPath: findTreeX86ModelPath(tree.value),
    bazelVersionText: bazelVersionText.value,
    treeDownloads: treeDownloads,
  });

  if (!plan.success)
  {
    return plan;
  }

  return {
    success: true,
    value: {
      route: route.value,
      tree: tree.value,
      integrities: integrities.value,
      plan: plan.value,
      bazelVersionText: bazelVersionText.value,
    },
  };
};

// Finds what a verified build of the installed crates needs on this machine, writes its workspace anew, and starts no
// Bazel yet.
export const openBazelWorkspace = async (params: {
  installed: InstalledCrates;
  commandText: VerifiedBuildCommandText;
  // Bounds the probe of docker and each read of a file in a container.
  timeout: ChildProcessTimeout | null;
  context: CommandContext;
}): Promise<BellResult<BazelWorkspace>> =>
{
  const planned = await planBazelWorkspace({
    installed: params.installed,
    commandText: params.commandText,
    context: params.context,
  });

  if (!planned.success)
  {
    return planned;
  }

  const { route, tree, integrities, plan, bazelVersionText } = planned.value;
  const ownSourcePaths = await writeWorkspace(plan);

  if (!ownSourcePaths.success)
  {
    return ownSourcePaths;
  }

  const bazel = await createBazel({
    route: route,
    tree: tree,
    workspaceFolderPath: plan.workspaceFolderPath,
    commandText: params.commandText,
    timeout: params.timeout,
    context: params.context,
  });

  if (!bazel.success)
  {
    return bazel;
  }

  return {
    success: true,
    value: {
      commandText: params.commandText,
      integrities: integrities,
      plan: plan,
      ownSourcePaths: ownSourcePaths.value,
      bazel: bazel.value,
      bazelVersionText: bazelVersionText,
    },
  };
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

const buildBazelProbeStoppedError = (end: ChildProcessEnd, commandText: VerifiedBuildCommandText): BellError =>
{
  return {
    code: 'build-failed',
    message: `\`bazel --version\` was stopped before it answered: it ${formatChildProcessOutcome(end)}.`,
    fix: `Run \`${commandText}\` again, and let it run to its end.`,
  };
};

// The probe of `bazel --version`, which runs in the workspace, so a Bazelisk there reads the .bazelversion of the plan.
export const findBazelFault = async (
  workspace: BazelWorkspace,
  timeout: ChildProcessTimeout | null,
): Promise<BellError | null> =>
{
  const versionLines: string[] = [];
  const end = await workspace.bazel.run({
    command: ['bazel', '--version'],
    timeout: timeout,
    onLine: (stream, line) =>
    {
      switch (stream)
      {
        case 'stdout':
          versionLines.push(line);
          break;
        case 'stderr':
          workspace.bazel.versionProbe.reportStderrLine(line);
          break;
      }
    },
  });

  if (!end.success)
  {
    return end.error;
  }

  if (end.value.kind === 'timed-out' && timeout !== null)
  {
    return buildBazelProbeTimedOutError(timeout, workspace.bazel.versionProbe.timedOutFix);
  }

  const hostFault = workspace.bazel.findHostFault({ end: end.value, failedActionExitCodes: [] });

  if (hostFault !== null)
  {
    return hostFault;
  }

  if (!hasBazelEndedByItself(end.value))
  {
    return buildBazelProbeStoppedError(end.value, workspace.commandText);
  }

  return findBazelVersionFault({
    requiredVersionText: workspace.bazelVersionText,
    versionOutput: versionLines.join('\n'),
    mismatchFix: workspace.bazel.versionProbe.mismatchFix,
  });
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

type RunBazelCommand<TRun> = (command: string[], timeout: ChildProcessTimeout | null) => Promise<BellResult<TRun>>;

const runPlainCommand = async <TRun>(params: {
  workspace: BazelWorkspace;
  command: string[];
  timeout: ChildProcessTimeout | null;
  run: RunBazelCommand<TRun>;
}): Promise<BellResult<TRun>> =>
{
  // An action of the sparing run may have written into the workspace.
  const written = await writeWorkspace(params.workspace.plan);

  if (!written.success)
  {
    return written;
  }

  return params.run(params.command, params.timeout);
};

// Runs without the downloads a verified build can spare, and once more with them when that run left something open,
// since the fault may lie in what it spared. No second run follows one that was stopped from outside.
export const runWithDownloadFallback = async <TRun>(params: {
  workspace: BazelWorkspace;
  commands: BazelCommands;
  // Of both runs together.
  timeout: ChildProcessTimeout | null;
  context: Pick<CommandContext, 'now' | 'report'>;
  run: RunBazelCommand<TRun>;
  // The end of a run that left something open; null for one another run has nothing to add to.
  findOpenEnd: (run: TRun) => ChildProcessEnd | null;
  // What the sparing run did not reach and what the command does again, in the middle of the sentence that reports it.
  fallbackText: string;
}): Promise<BellResult<{ sparing: TRun; plain: BellResult<TRun> | null; }>> =>
{
  const startedAt = params.context.now();
  const sparing = await params.run(params.commands.sparing, params.timeout);

  if (!sparing.success)
  {
    return sparing;
  }

  const openEnd = params.findOpenEnd(sparing.value);

  if (openEnd === null || !hasBazelEndedByItself(openEnd))
  {
    return { success: true, value: { sparing: sparing.value, plain: null } };
  }

  const elapsedMs = params.context.now().getTime() - startedAt.getTime();

  params.context.report({
    kind: 'notice',
    text: `Bazel ${
      formatChildProcessOutcome(openEnd)
    } before ${params.fallbackText} once more without sparing downloads.`,
  });

  const plain = await runPlainCommand({
    workspace: params.workspace,
    command: params.commands.plain,
    timeout: buildRemainingTimeout(params.timeout, elapsedMs),
    run: params.run,
  });

  return { success: true, value: { sparing: sparing.value, plain: plain } };
};
