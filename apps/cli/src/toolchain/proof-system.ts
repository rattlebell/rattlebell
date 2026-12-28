import type { StartTool, ToolHost } from '@rattlebell/proof-system/cargo-rattle';
import type { ProjectRun, ProofSystem } from '@rattlebell/proof-system/proof-system';

import type { CompilerCommandText, CompilerRoute, CompilerRouteContainer } from './host.ts';

import { createHash } from 'node:crypto';

import { buildChildProcessEnv } from '@rattlebell/child-process/child-process';
import {
  cargoRattleIdentity,
  createCargoRattle,
  isIllegalInstructionLine,
  startNativeTool,
} from '@rattlebell/proof-system/cargo-rattle';

import { compilerImage } from './compiler-image.ts';
import { loadBindMounts, runDockerContainer } from './docker/client.ts';
import { findIllegalInstructionError } from './docker/faults.ts';
import { isolatedDockerReach } from './docker/run.ts';

const FOLDER_DIGEST_LENGTH = 12;

// One container at a time works on each work folder, and a run removes the one a killed run left.
const buildContainerName = (userId: number, workFolderPath: string): string =>
{
  const digest = createHash('sha256').update(workFolderPath).digest('hex');

  return `rattlebell-${userId}-${digest.slice(0, FOLDER_DIGEST_LENGTH)}`;
};

// The run whose folders the tool works on.
type RunFolders = Pick<ProjectRun, 'toolchain' | 'workFolderPath'>;

const buildContainerToolStart = (params: {
  route: CompilerRouteContainer;
  commandText: CompilerCommandText;
  platform: string;
  env: Record<string, string>;
  run: RunFolders;
}): StartTool =>
{
  return async (tool) =>
  {
    // Each at the path it has here, because the command and the output of the tool name them.
    const mounts = await loadBindMounts([
      { path: params.run.toolchain.folderPath, isReadOnly: true },
      { path: params.run.workFolderPath, isReadOnly: false },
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
        containerName: buildContainerName(params.route.user.userId, params.run.workFolderPath),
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

const buildToolHost = (params: RouteProofSystemParams & { run: RunFolders; }): ToolHost =>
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
export const createRouteProofSystem = (params: RouteProofSystemParams): ProofSystem =>
{
  // One per run, since a container mounts the folders of its run alone.
  const createRunProofSystem = (run: RunFolders): ProofSystem =>
  {
    return createCargoRattle(buildToolHost({ ...params, run: run }));
  };

  return {
    identity: cargoRattleIdentity,
    proveProject: (run) => createRunProofSystem(run).proveProject(run),
    buildProject: (run) => createRunProofSystem(run).buildProject(run),
    loadContracts: (run) => createRunProofSystem(run).loadContracts(run),
    formatSources: (run) => createRunProofSystem(run).formatSources(run),
  };
};
