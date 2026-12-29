import type { StartTool, ToolHost } from '@rattlebell/proof-system/cargo-rattle';
import type { ProofSystem } from '@rattlebell/proof-system/proof-system';

import type { CompilerCommandText, CompilerRoute, CompilerRouteContainer } from './host.ts';

import { createHash } from 'node:crypto';

import { buildChildProcessEnv } from '@rattlebell/child-process/child-process';
import { createCargoRattle, isIllegalInstructionLine, startNativeTool } from '@rattlebell/proof-system/cargo-rattle';

import { compilerImage } from './compiler-image.ts';
import { loadBindMounts, runDockerContainer } from './docker/client.ts';
import { findIllegalInstructionError } from './docker/faults.ts';
import { isolatedDockerReach } from './docker/run.ts';

// The first compiler the proof system runs tests with.
export { cargoRattleFirstTestingVersion as firstTestingCompilerVersion } from '@rattlebell/proof-system/cargo-rattle';

const FOLDER_DIGEST_LENGTH = 12;

// One container at a time works on each work folder, and a run removes the one a killed run left.
const buildContainerName = (userId: number, workFolderPath: string): string =>
{
  const digest = createHash('sha256').update(workFolderPath).digest('hex');

  return `rattlebell-${userId}-${digest.slice(0, FOLDER_DIGEST_LENGTH)}`;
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
    // Each at the path it has here, because the command and the output of the tool name them.
    const mounts = await loadBindMounts([
      { path: tool.toolchainFolderPath, isReadOnly: true },
      { path: tool.workFolderPath, isReadOnly: false },
    ]);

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
        folders: null,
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
