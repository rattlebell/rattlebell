import type { StartTool, ToolHost } from '@rattlebell/proof-system/cargo-rattle';
import type { ProofSystem } from '@rattlebell/proof-system/proof-system';

import type { CompilerCommandText, CompilerRoute, CompilerRouteContainer } from './host.ts';

import { createHash } from 'node:crypto';

import { buildChildProcessEnv, runChildProcess } from '@rattlebell/child-process/child-process';
import { createCargoRattle, isIllegalInstructionLine } from '@rattlebell/proof-system/cargo-rattle';

import { compilerImage } from './compiler-image.ts';
import { loadBindMounts, runDockerContainer } from './docker/client.ts';
import { findIllegalInstructionError } from './docker/faults.ts';

const FOLDERS_DIGEST_LENGTH = 12;

// One container at a time works on each folder, and a run removes the one a killed run left.
const buildContainerName = (userId: number, writtenFolderPaths: string[]): string =>
{
  const digest = createHash('sha256').update(writtenFolderPaths.join('\n')).digest('hex');

  return `rattlebell-${userId}-${digest.slice(0, FOLDERS_DIGEST_LENGTH)}`;
};

const startNativeTool: StartTool = async (tool) =>
{
  const outcome = await runChildProcess({
    command: tool.command,
    folderPath: tool.folderPath,
    env: tool.env,
    onLine: tool.onLine,
    timeout: tool.timeout,
  });

  return { success: true, value: outcome };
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
    const mounts = await loadBindMounts([
      ...tool.readFolderPaths.map((path) => ({ path: path, isReadOnly: true })),
      ...tool.writtenFolderPaths.map((path) => ({ path: path, isReadOnly: false })),
    ]);

    if (!mounts.success)
    {
      return mounts;
    }

    let hasIllegalInstructionBelow = false;
    const end = await runDockerContainer({
      run: {
        image: compilerImage.reference,
        containerName: buildContainerName(params.route.user.userId, tool.writtenFolderPaths),
        user: params.route.user,
        network: 'none',
        env: tool.env,
        folderPath: tool.folderPath,
        mounts: mounts.value,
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
      end: end.value,
      hasIllegalInstructionBelow: hasIllegalInstructionBelow,
      commandText: params.commandText,
      platform: params.platform,
    });

    return illegalInstructionError === null ? end : { success: false, error: illegalInstructionError };
  };
};

const buildToolHost = (params: {
  route: CompilerRoute;
  commandText: CompilerCommandText;
  platform: string;
  env: Record<string, string>;
}): ToolHost =>
{
  switch (params.route.kind)
  {
    case 'native':
      return {
        pythonPath: params.route.pythonPath,
        pathVariable: params.env['PATH'] ?? '',
        startTool: startNativeTool,
      };
    case 'container':
      return {
        pythonPath: compilerImage.pythonPath,
        pathVariable: compilerImage.pathVariable,
        startTool: buildContainerToolStart({ ...params, route: params.route }),
      };
  }
};

// The proof system as it runs on the route. The tool gets the environment its adapter names and no variable beside it,
// since it runs downloaded code.
export const createRouteProofSystem = (params: {
  route: CompilerRoute;
  // The command an error of the route runs again.
  commandText: CompilerCommandText;
  platform: string;
  env: Record<string, string>;
}): ProofSystem =>
{
  return createCargoRattle(buildToolHost(params));
};
