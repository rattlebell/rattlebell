import type { BellResult } from '@rattlebell/contract/errors';
import type { StartTool, ToolHost } from '@rattlebell/proof-system/cargo-rattle';
import type { ProofSystem } from '@rattlebell/proof-system/proof-system';

import type { DockerMount } from './docker/run.ts';
import type { CompilerCommandText, CompilerRoute, CompilerRouteContainer } from './host.ts';

import { buildChildProcessEnv } from '@rattlebell/child-process/child-process';
import { stopSignals } from '@rattlebell/child-process/interrupt';
import { createCargoRattle, isIllegalInstructionLine, startNativeTool } from '@rattlebell/proof-system/cargo-rattle';
import { toolPythonText } from '@rattlebell/proof-system/tool-python';

import { formatByteSize } from '../lib/format-byte-size.ts';
import { compilerImage } from './compiler-image.ts';
import {
  buildFolderDigest,
  isLocalRootlessPodman,
  loadDockerMemory,
  loadMounts,
  runDockerContainer,
} from './docker/client.ts';
import { findIllegalInstructionError } from './docker/faults.ts';
import { compilerContainerFolders, isolatedDockerReach } from './docker/run.ts';
import { buildToolchainVolumeNames } from './docker/toolchain-volume.ts';

export {
  cargoRattleFirstStrengthVersion as firstStrengthCompilerVersion,
  cargoRattleFirstTestingVersion as firstTestingCompilerVersion,
} from '@rattlebell/proof-system/cargo-rattle';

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
  const toolchainTarget = { containerPath: compilerContainerFolders.toolchainFolderPath, isReadOnly: true };
  const toolchainEntry = route.toolchainPlace === 'volume'
    ? {
      ...toolchainTarget,
      kind: 'volume' as const,
      volumeName: buildToolchainVolumeNames(tool.toolchainFolderPath).toolchain,
    }
    : { ...toolchainTarget, kind: 'path' as const, path: tool.toolchainFolderPath };

  return loadMounts([
    toolchainEntry,
    {
      kind: 'path',
      path: tool.workFolderPath,
      containerPath: compilerContainerFolders.workFolderPath,
      isReadOnly: false,
    },
  ]);
};

type RouteProofSystemParams = {
  route: CompilerRoute;
  // The command an error of the route runs again.
  commandText: CompilerCommandText;
  platform: string;
  // Of the docker client, as DockerClientPlace names it; the native tool runs in a folder of its own.
  folderPath: string;
  env: Record<string, string>;
  reportNotice?: (text: string) => void;
};

// Cargo-rattle can outlive a prover that the system killed. It reports the signal in an error or the final verdict.
const saysStepKilled = (stream: 'stdout' | 'stderr', line: string): boolean =>
{
  return line.includes('crashed (signal: 9, SIGKILL)')
    && (stream === 'stderr' ? line.startsWith('error: the ') : /"reason"\s*:\s*"prove-finished"/u.test(line));
};

const toolDeniedLine =
  `${compilerImage.pythonPath}: can't open file '${compilerContainerFolders.toolchainFolderPath}/cargo-rattle': [Errno 13] Permission denied`;

const buildContainerToolStart = (params: RouteProofSystemParams & { route: CompilerRouteContainer; }): StartTool =>
{
  let hasReportedKill = false;
  let hasCheckedUser = false;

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
    let hasKilledStep = false;
    let toolDenied = false;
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
      folderPath: params.folderPath,
      env: buildChildProcessEnv(params.env),
      timeout: tool.timeout,
      onLine: (stream, line) =>
      {
        if (saysStepKilled(stream, line))
        {
          hasKilledStep = true;
        }

        if (stream === 'stderr' && isIllegalInstructionLine(line))
        {
          hasIllegalInstructionBelow = true;
        }

        if (stream === 'stderr' && line === toolDeniedLine)
        {
          toolDenied = true;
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

    if (illegalInstructionError !== null)
    {
      return { success: false, error: illegalInstructionError };
    }

    // Keep the tool's answer, including a proof without a verdict. A check can start it several times.
    if (
      toolDenied && end.value.kind === 'exited' && end.value.exitCode === 2 && params.platform === 'linux'
      && !hasCheckedUser && params.reportNotice !== undefined && tool.isInterrupted?.() !== true
    )
    {
      hasCheckedUser = true;

      if (await isLocalRootlessPodman({ folderPath: params.folderPath, env: buildChildProcessEnv(params.env) }))
      {
        const { userId, groupId } = params.route.user;
        const native = params.route.pythonFault === null
          ? ''
          : ` To run without Podman, put ${toolPythonText} on PATH as \`python3\`.`;

        params.reportNotice(
          `Rootless Podman could not read the mounted toolchain. Check how Podman maps \`--user ${userId}:${groupId}\` to your files. The container needs to read /rattlebell/toolchain and write to /rattlebell/work.${native} Then run \`${params.commandText}\` again.`,
        );
      }
    }

    // Docker reports SIGKILL as 128 + 9. Cargo-rattle exits with 102 where a step crashed below it.
    const killed = end.value.kind === 'exited'
      && (end.value.exitCode === 137 || (end.value.exitCode === 102 && hasKilledStep));

    if (
      killed && !hasReportedKill && params.reportNotice !== undefined && tool.isInterrupted?.() !== true
      && tool.command.some((word, index) => word === 'prove' && tool.command[index - 1]?.endsWith('/cargo-rattle'))
    )
    {
      hasReportedKill = true;
      const bytes = await loadDockerMemory({ folderPath: params.folderPath, env: buildChildProcessEnv(params.env) });
      const memory = bytes === null ? '' : ` The engine reports ${formatByteSize(bytes)} of memory in total.`;

      params.reportNotice(
        `A proof step in Docker was killed and may have run out of memory.${memory} Check the memory available to Docker before running \`${params.commandText}\` again.`,
      );
    }

    return end;
  };
};

const buildToolHost = (params: RouteProofSystemParams): ToolHost =>
{
  switch (params.route.kind)
  {
    case 'native':
      return {
        pythonPath: params.route.pythonPath,
        pathVariable: params.env['PATH'] ?? '',
        containerFolders: null,
        crateTakerPath: null,
        startTool: (tool) => startNativeTool({ ...tool, forwardedSignals: stopSignals }),
      };
    case 'container':
      return {
        pythonPath: compilerImage.pythonPath,
        pathVariable: compilerImage.pathVariable,
        containerFolders: compilerContainerFolders,
        crateTakerPath: null,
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
