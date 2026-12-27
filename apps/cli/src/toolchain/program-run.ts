import type { UnboundedProcessEnd } from '@rattlebell/child-process/foreground-process';
import type { CompilerTarget } from '@rattlebell/contract/compilers';
import type { BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';

import type { CommandContext, ProgramTerminal } from '../command.ts';
import type { RelayedPort } from './docker/port-relay.ts';
import type { StartProgram } from './docker/program.ts';
import type { CompilerCommandText, ProgramRoute } from './host.ts';

import { buildChildProcessEnv, runChildProcess } from '@rattlebell/child-process/child-process';
import { runForegroundProcess } from '@rattlebell/child-process/foreground-process';
import { formatPackageDisplayName } from '@rattlebell/contract/names';

import { compilerImage } from './compiler-image.ts';
import { runDockerProgram } from './docker/program.ts';

const createTerminalStart = (terminal: ProgramTerminal): StartProgram =>
{
  return (program) =>
  {
    terminal.release();

    return runForegroundProcess({ ...program, isInterruptShared: terminal.isInterruptShared });
  };
};

const createReportedStart = (report: CommandContext['report']): StartProgram =>
{
  return async (program) =>
  {
    const outcome = await runChildProcess({
      ...program,
      onLine: (stream, line) =>
      {
        report({ kind: 'program-output', stream: stream, line: line });
      },
      timeout: null,
      forwardedSignals: ['SIGINT', 'SIGTERM', 'SIGHUP'],
    });

    if (outcome.kind === 'timed-out')
    {
      throw new Error('A program without a timeout was stopped by one.');
    }

    return outcome;
  };
};

const programMachineTexts = {
  'x86_64-linux': 'an x86-64 Linux with glibc',
  'aarch64-darwin': 'macOS 15 or later on Apple silicon',
} as const satisfies Record<CompilerTarget, string>;

const runNativeProgram = async (params: {
  command: string[];
  target: CompilerTarget;
  folderPath: string;
  env: Record<string, string>;
  startProgram: StartProgram;
  commandText: CompilerCommandText;
}): Promise<BellResult<UnboundedProcessEnd>> =>
{
  const outcome = await params.startProgram(params);

  if (outcome.kind === 'not-started')
  {
    return {
      success: false,
      error: {
        code: 'host-unsupported',
        message: `The system refused to start ${params.command[0] ?? ''}: ${outcome.errorCode}.`,
        fix: `Run the program on ${
          programMachineTexts[params.target]
        }, from a folder whose file system lets programs run, then run \`${params.commandText}\` again.`,
      },
    };
  }

  return { success: true, value: outcome };
};

const formatListeningLine = (name: PackageName, port: RelayedPort): string =>
{
  const takenText = port.hostPort === port.containerPort
    ? ''
    : `, since the port ${port.containerPort} is taken on this machine`;

  return `${formatPackageDisplayName(name)} listens on http://127.0.0.1:${port.hostPort}${takenText}`;
};

// Runs the program to its end, in the folder of its project or, for a published program, the one the person stands in.
// It gets the environment of the shell but no variable of bell.
export const runBuiltProgram = async (params: {
  context: CommandContext;
  commandText: CompilerCommandText;
  route: ProgramRoute;
  project: { folderPath: string; name: PackageName; };
  // The one the program was built for, on this machine or by the registry.
  target: CompilerTarget;
  programPath: string;
  programArguments: string[];
}): Promise<BellResult<UnboundedProcessEnd>> =>
{
  const { context, project } = params;
  const terminal = context.programTerminal;
  const env = buildChildProcessEnv(context.env);
  const startProgram = terminal === null ? createReportedStart(context.report) : createTerminalStart(terminal);

  if (params.route.kind === 'native')
  {
    return runNativeProgram({
      command: [params.programPath, ...params.programArguments],
      target: params.target,
      folderPath: project.folderPath,
      env: env,
      startProgram: startProgram,
      commandText: params.commandText,
    });
  }

  const openStdin = terminal?.isInteractive === true ? 'terminal' : 'open';

  return runDockerProgram({
    image: compilerImage.reference,
    pythonPath: compilerImage.pythonPath,
    user: params.route.user,
    folderPath: project.folderPath,
    programPath: params.programPath,
    programArguments: params.programArguments,
    env: env,
    stdin: terminal === null ? 'closed' : openStdin,
    commandText: params.commandText,
    platform: context.host.platform,
    startProgram: startProgram,
    reportPort: (port) =>
    {
      const text = formatListeningLine(project.name, port);

      if (terminal === null)
      {
        context.report({ kind: 'notice', text: text });
      }
      else
      {
        terminal.writeLine(text);
      }
    },
  });
};
