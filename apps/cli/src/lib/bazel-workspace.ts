import type { ChildProcessEnd, ChildProcessTimeout } from '@rattlebell/child-process/child-process';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { ArchiveIntegrities } from '@rattlebell/contract/platform-checks';

import type { CommandContext } from '../command.ts';
import type { BazelCommands, CrateSourceCopy, WorkspacePlan } from '../resolve/workspace-plan.ts';
import type { Bazel } from '../toolchain/bazel/bazel.ts';
import type { CompilerRoute, VerifiedBuildCommandText } from '../toolchain/host.ts';
import type { RattleTreeFolderFound } from '../toolchain/rattle-home.ts';
import type { InstalledCrates } from './crate-manifests.ts';
import type { ProofKitStoreReader } from './toolchain-store.ts';

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import { buildChildProcessEnv } from '@rattlebell/child-process/child-process';

import { hasEndedByItself } from '../resolve/bazel-end.ts';
import { findBazelVersionFault } from '../resolve/bazel-version.ts';
import { planWorkspace } from '../resolve/workspace-plan.ts';
import { createContainerBazel } from '../toolchain/bazel/container.ts';
import { createNativeBazel } from '../toolchain/bazel/native.ts';
import { hostToCompilerRoute } from '../toolchain/host.ts';
import { findTreeX86ModelPath, findVerifiedBuildTree, loadTreeDownloads } from '../toolchain/rattle-tree.ts';
import { copyCrateSources } from './crate-sources.ts';
import { attemptFileSystemCall, emptyFolder } from './file-system.ts';
import { formatCount } from './format-count.ts';

// The written workspace of a verified build, and a Bazel that runs in it.
export type BazelWorkspace = {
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

// Answers the copied paths of the last crate, the root project.
const copyWorkspaceSources = async (sourceCopies: CrateSourceCopy[]): Promise<BellResult<string[]>> =>
{
  let lastCopiedPaths: string[] = [];

  for (const sourceCopy of sourceCopies)
  {
    const copied = await copyCrateSources(sourceCopy);

    if (!copied.success)
    {
      return copied;
    }

    lastCopiedPaths = copied.value;
  }

  return { success: true, value: lastCopiedPaths };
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

  return copyWorkspaceSources(plan.sourceCopies);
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
  const { project, lockfile, crateManifests } = params.installed;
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
    manifest: project.manifest,
    lockfile: lockfile,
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
    lockfile: lockfile,
    rootManifest: project.manifest,
    crateManifests: crateManifests,
    projectFolderPath: project.folderPath,
    rattleTreePath: tree.value.folderPath,
    x86ModelPath: findTreeX86ModelPath(tree.value),
    bazelVersionText: bazelVersionText.value,
    treeDownloads: treeDownloads,
  });

  if (!plan.success)
  {
    return plan;
  }

  const ownSourcePaths = await writeWorkspace(plan.value);

  if (!ownSourcePaths.success)
  {
    return ownSourcePaths;
  }

  const bazel = await createBazel({
    route: route.value,
    tree: tree.value,
    workspaceFolderPath: plan.value.workspaceFolderPath,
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
      integrities: integrities.value,
      plan: plan.value,
      ownSourcePaths: ownSourcePaths.value,
      bazel: bazel.value,
      bazelVersionText: bazelVersionText.value,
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
  now: () => Date;
  run: RunBazelCommand<TRun>;
  // The end of a run that left something open; null for one that left nothing open.
  findOpenEnd: (run: TRun) => ChildProcessEnd | null;
  reportFallback: (end: ChildProcessEnd) => void;
}): Promise<BellResult<{ sparing: TRun; plain: BellResult<TRun> | null; }>> =>
{
  const startedAt = params.now();
  const sparing = await params.run(params.commands.sparing, params.timeout);

  if (!sparing.success)
  {
    return sparing;
  }

  const openEnd = params.findOpenEnd(sparing.value);

  if (openEnd === null || !hasEndedByItself(openEnd))
  {
    return { success: true, value: { sparing: sparing.value, plain: null } };
  }

  const elapsedMs = params.now().getTime() - startedAt.getTime();

  params.reportFallback(openEnd);

  const plain = await runPlainCommand({
    workspace: params.workspace,
    command: params.commands.plain,
    timeout: buildRemainingTimeout(params.timeout, elapsedMs),
    run: params.run,
  });

  return { success: true, value: { sparing: sparing.value, plain: plain } };
};
