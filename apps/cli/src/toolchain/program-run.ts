import type { UnboundedProcessEnd } from '@rattlebell/child-process/foreground-process';
import type { CompilerTarget } from '@rattlebell/contract/compilers';
import type { BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';

import type { CommandContext } from '../command.ts';
import type { RelayedPort } from './docker/port-relay.ts';
import type { CompilerCommandText, ProgramRoute } from './host.ts';

import { buildChildProcessEnv } from '@rattlebell/child-process/child-process';
import { formatPackageDisplayName } from '@rattlebell/contract/names';

import { compilerImage } from './compiler-image.ts';
import { findIllegalInstructionError } from './docker/faults.ts';
import { runDockerProgram } from './docker/program.ts';
import { loadDockerImageState, prepareDocker } from './docker/start.ts';
import { targetToProgramRoute } from './host.ts';
import { createProgramStart, runHostProcess } from './program-start.ts';

const programMachineTexts = {
  'x86_64-linux': 'an x86-64 Linux with glibc',
  'aarch64-darwin': 'macOS 15 or later on Apple silicon',
} as const satisfies Record<CompilerTarget, string>;

const formatListeningLine = (name: PackageName, port: RelayedPort): string =>
{
  const takenText = port.hostPort === port.containerPort
    ? ''
    : `, since the port ${port.containerPort} is taken on this machine`;

  return `${formatPackageDisplayName(name)} listens on http://127.0.0.1:${port.hostPort}${takenText}`;
};

export type PreparedProgramRoute = {
  route: ProgramRoute;
  // false on a native route, which needs none.
  isImageAbsent: boolean;
};

// How this machine runs a published program for the target, once everything it needs of the machine answers.
export const prepareProgramRoute = async (params: {
  context: CommandContext;
  commandText: CompilerCommandText;
  // One findProgramMachine names for the machine.
  target: CompilerTarget;
  // Where the program will run.
  folderPath: string;
}): Promise<BellResult<PreparedProgramRoute>> =>
{
  const route = targetToProgramRoute(params.target, params.context.host);

  if (route.kind === 'native')
  {
    return { success: true, value: { route: route, isImageAbsent: false } };
  }

  const dockerFault = await prepareDocker(params);

  if (dockerFault !== null)
  {
    return { success: false, error: dockerFault };
  }

  const imageState = await loadDockerImageState({ ...params, image: compilerImage.reference });

  switch (imageState.kind)
  {
    case 'present':
      return { success: true, value: { route: route, isImageAbsent: false } };
    case 'missing':
      // Offline nothing downloads it, so the caller refuses the run.
      if (params.context.offline === null)
      {
        params.context.report({
          kind: 'notice',
          text:
            `${params.commandText} runs the program in Docker, which first downloads the image ${compilerImage.reference}, once for this machine.`,
        });
      }

      return { success: true, value: { route: route, isImageAbsent: true } };
    case 'unavailable':
      return { success: false, error: imageState.error };
  }
};

// Runs the program to its end. It gets the environment of the shell but no variable of bell.
export const runBuiltProgram = async (params: {
  context: CommandContext;
  commandText: CompilerCommandText;
  route: ProgramRoute;
  // Where it runs: the folder of the project or, for a published program, the one the person stands in.
  folderPath: string;
  // The package that brings it.
  packageName: PackageName;
  // The one the program was built for, on this machine or by the registry.
  target: CompilerTarget;
  programPath: string;
  programArguments: string[];
}): Promise<BellResult<UnboundedProcessEnd>> =>
{
  const terminal = params.context.programTerminal;
  const env = buildChildProcessEnv(params.context.env);

  if (params.route.kind === 'native')
  {
    return runHostProcess({
      startProgram: createProgramStart(params.context),
      command: [params.programPath, ...params.programArguments],
      folderPath: params.folderPath,
      env: env,
      refusedFix: `Run the program on ${
        programMachineTexts[params.target]
      }, from a folder whose file system lets programs run, then run \`${params.commandText}\` again.`,
    });
  }

  const openStdin = terminal?.isInteractive === true ? 'terminal' : 'open';
  const end = await runDockerProgram({
    image: compilerImage.reference,
    // Offline the image may go between the look at it and the run.
    imagePull: params.context.offline === null ? params.route.imagePull : 'never',
    pythonPath: compilerImage.pythonPath,
    user: params.route.user,
    hostSystem: params.route.hostSystem,
    folderPath: params.folderPath,
    programPath: params.programPath,
    programArguments: params.programArguments,
    env: env,
    stdin: terminal === null ? 'closed' : openStdin,
    commandText: params.commandText,
    platform: params.context.host.platform,
    startProgram: createProgramStart(params.context),
    reportPort: (port) =>
    {
      const text = formatListeningLine(params.packageName, port);

      if (terminal === null)
      {
        params.context.report({ kind: 'notice', text: text });
      }
      else
      {
        terminal.writeLine(text);
      }
    },
  });

  if (!end.success)
  {
    return end;
  }

  const illegalInstructionError = findIllegalInstructionError({
    subject: 'the program',
    end: end.value,
    hasIllegalInstructionBelow: false,
    commandText: params.commandText,
    platform: params.context.host.platform,
  });

  // The status is the one of the program, which may end with it for a reason of its own.
  if (illegalInstructionError !== null)
  {
    params.context.report({
      kind: 'notice',
      text: `${illegalInstructionError.message} ${illegalInstructionError.fix}`,
    });
  }

  return end;
};
