import type { ChildProcessOutcome } from '@rattlebell/child-process/child-process';
import type { StartTool, ToolHost } from '@rattlebell/proof-system/cargo-rattle';
import type { ProofSystem } from '@rattlebell/proof-system/proof-system';

import type { CompilerCommandText, CompilerRoute, CompilerRouteContainer } from './host.ts';

import { createHash } from 'node:crypto';

import { buildChildProcessEnv, runChildProcess } from '@rattlebell/child-process/child-process';
import { createCargoRattle } from '@rattlebell/proof-system/cargo-rattle';

import { compilerImage } from './compiler-image.ts';
import { loadBindMounts, runDockerContainer } from './docker/client.ts';
import { findIllegalInstructionError } from './docker/faults.ts';

const PROGRAM_TEXT = 'the proof system';

const FOLDERS_DIGEST_LENGTH = 12;

// One container at a time works on each folder, and a run removes the one a killed run left.
const buildContainerName = (userId: number, writtenFolderPaths: string[]): string =>
{
  const digest = createHash('sha256').update(writtenFolderPaths.join('\n')).digest('hex');

  return `rattlebell-${userId}-${digest.slice(0, FOLDERS_DIGEST_LENGTH)}`;
};

// What the tool writes to stderr of a compiler the CPU refused an instruction.
const isIllegalInstructionLine = (line: string): boolean =>
{
  return line.startsWith('error: ') && line.includes('(signal: 4, SIGILL)');
};

// The status the tool ends with once a SIGINT stopped it, as a shell names it.
const TOOL_INTERRUPTED_EXIT_CODE = 130;

// Names the signal, so a run a person stopped passes for no refusal of the tool, after which its adapter asks for the
// errors in a second start.
const nameInterrupt = (outcome: ChildProcessOutcome): ChildProcessOutcome =>
{
  return outcome.kind === 'exited' && outcome.exitCode === TOOL_INTERRUPTED_EXIT_CODE
    ? { kind: 'killed', signal: 'SIGINT' }
    : outcome;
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

  return { success: true, value: nameInterrupt(outcome) };
};

const buildContainerToolStart = (params: {
  route: CompilerRouteContainer;
  commandText: CompilerCommandText;
  platform: string;
  env: Record<string, string>;
}): StartTool =>
{
  const { route, commandText, platform, env } = params;

  return async (tool) =>
  {
    const mounts = await loadBindMounts([
      ...tool.readFolderPaths.map((path) => ({ hostPath: path, containerPath: path, isReadOnly: true })),
      ...tool.writtenFolderPaths.map((path) => ({ hostPath: path, containerPath: path, isReadOnly: false })),
    ]);

    if (!mounts.success)
    {
      return mounts;
    }

    let hasIllegalInstructionBelow = false;
    const end = await runDockerContainer({
      run: {
        image: compilerImage.reference,
        containerName: buildContainerName(route.user.userId, tool.writtenFolderPaths),
        user: route.user,
        network: 'none',
        env: tool.env,
        folderPath: tool.folderPath,
        mounts: mounts.value,
        command: tool.command,
      },
      commandText: commandText,
      programText: PROGRAM_TEXT,
      platform: platform,
      // bell build has always named a run that Docker refused build-failed.
      runFailedCode: commandText === 'bell build' ? 'build-failed' : 'docker-run-failed',
      env: buildChildProcessEnv(env),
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
      commandText: commandText,
      programText: PROGRAM_TEXT,
      platform: platform,
    });

    return illegalInstructionError === null
      ? { success: true, value: nameInterrupt(end.value) }
      : { success: false, error: illegalInstructionError };
  };
};

const buildToolHost = (params: {
  route: CompilerRoute;
  commandText: CompilerCommandText;
  platform: string;
  env: Record<string, string>;
}): ToolHost =>
{
  const { route } = params;

  switch (route.kind)
  {
    case 'native':
      return {
        pythonPath: route.pythonPath,
        pathVariable: params.env['PATH'] ?? '',
        startTool: startNativeTool,
      };
    case 'container':
      return {
        pythonPath: compilerImage.pythonPath,
        pathVariable: compilerImage.pathVariable,
        startTool: buildContainerToolStart({ ...params, route: route }),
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
