import type { BellResult } from '@rattlebell/contract/errors';
import type { StartTool, ToolHost } from '@rattlebell/proof-system/cargo-rattle';
import type { ProofSystem } from '@rattlebell/proof-system/proof-system';

import type { DockerMount } from './docker/run.ts';
import type { CompilerCommandText, CompilerRoute, CompilerRouteContainer } from './host.ts';

import { buildChildProcessEnv } from '@rattlebell/child-process/child-process';
import { createCargoRattle, isIllegalInstructionLine, startNativeTool } from '@rattlebell/proof-system/cargo-rattle';

import { compilerImage } from './compiler-image.ts';
import { buildFolderDigest, loadBindMounts, runDockerContainer } from './docker/client.ts';
import { findIllegalInstructionError } from './docker/faults.ts';
import { compilerContainerFolders, isolatedDockerReach } from './docker/run.ts';
import { buildToolchainVolumeNames } from './docker/toolchain-volume.ts';

// The first compiler the proof system runs tests with.
export { cargoRattleFirstTestingVersion as firstTestingCompilerVersion } from '@rattlebell/proof-system/cargo-rattle';

// One container at a time works on each work folder, and a run removes the one a killed run left.
const buildContainerName = (userId: number, workFolderPath: string): string =>
{
  return `rattlebell-${userId}-${buildFolderDigest(workFolderPath)}`;
};

const loadToolMounts = async (
  route: CompilerRouteContainer,
  tool: Pick<Parameters<StartTool>[0], 'toolchainFolderPath' | 'workFolderPath'>,
): Promise<BellResult<DockerMount[]>> =>
{
  const toolchainFolder = {
    path: tool.toolchainFolderPath,
    containerPath: compilerContainerFolders.toolchainFolderPath,
    isReadOnly: true,
  };
  const workFolder = {
    path: tool.workFolderPath,
    containerPath: compilerContainerFolders.workFolderPath,
    isReadOnly: false,
  };

  if (route.toolchainPlace === 'folder')
  {
    return loadBindMounts([toolchainFolder, workFolder]);
  }

  const workMounts = await loadBindMounts([workFolder]);

  if (!workMounts.success)
  {
    return workMounts;
  }

  const toolchainMount: DockerMount = {
    kind: 'volume',
    volumeName: buildToolchainVolumeNames(tool.toolchainFolderPath).toolchain,
    containerPath: toolchainFolder.containerPath,
    isReadOnly: toolchainFolder.isReadOnly,
  };

  return { success: true, value: [toolchainMount, ...workMounts.value] };
};

const buildContainerToolStart = (params: {
  route: CompilerRouteContainer;
  commandText: CompilerCommandText;
  platform: string;
  env: Record<string, string>;
}): StartTool =>
{
  return async (tool) =>
  {
    const mounts = await loadToolMounts(params.route, tool);

    if (!mounts.success)
    {
      return mounts;
    }

    if (tool.isInterrupted?.() === true)
    {
      return { success: true, value: { kind: 'killed', signal: 'SIGINT' } };
    }

    let hasIllegalInstructionBelow = false;
    const end = await runDockerContainer({
      run: {
        image: compilerImage.reference,
        imagePull: params.route.imagePull,
        containerName: buildContainerName(params.route.user.userId, tool.workFolderPath),
        user: params.route.user,
        env: tool.env,
        folderPath: tool.folderPath,
        mounts: mounts.value,
        reach: isolatedDockerReach,
        command: tool.command,
      },
      commandText: params.commandText,
      platform: params.platform,
      folderPath: tool.workFolderPath,
      env: buildChildProcessEnv(params.env),
      timeout: tool.timeout,
      onLine: (stream, line) =>
      {
        if (stream === 'stderr' && isIllegalInstructionLine(line))
        {
          hasIllegalInstructionBelow = true;
        }

        tool.onLine(stream, line);
      },
    });

    if (!end.success)
    {
      return end;
    }

    const illegalInstructionError = findIllegalInstructionError({
      subject: 'the proof system',
      end: end.value,
      hasIllegalInstructionBelow: hasIllegalInstructionBelow,
      commandText: params.commandText,
      platform: params.platform,
    });

    return illegalInstructionError === null ? end : { success: false, error: illegalInstructionError };
  };
};

type RouteProofSystemParams = {
  route: CompilerRoute;
  // The command an error of the route runs again.
  commandText: CompilerCommandText;
  platform: string;
  env: Record<string, string>;
};

const buildToolHost = (params: RouteProofSystemParams): ToolHost =>
{
  switch (params.route.kind)
  {
    case 'native':
      return {
        pythonPath: params.route.pythonPath,
        pathVariable: params.env['PATH'] ?? '',
        folders: null,
        startTool: startNativeTool,
      };
    case 'container':
      return {
        pythonPath: compilerImage.pythonPath,
        pathVariable: compilerImage.pathVariable,
        folders: compilerContainerFolders,
        startTool: buildContainerToolStart({ ...params, route: params.route }),
      };
  }
};

// The proof system as it runs on the route. The tool gets the environment its adapter names and no variable beside it,
// since it runs downloaded code.
export const createRouteProofSystem = (params: RouteProofSystemParams): ProofSystem =>
{
  return createCargoRattle(buildToolHost(params));
};
