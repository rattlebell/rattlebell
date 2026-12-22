import type { ChildProcessEnd, ChildProcessOutcome } from '@rattlebell/child-process/child-process';
import type { BellError, BellErrorCode, BellResult } from '@rattlebell/contract/errors';

import type { CompilerCommandText } from '../host.ts';

import { formatChildProcessOutcome } from '@rattlebell/child-process/child-process';

const AMD64_EMULATION_COMMAND = 'docker run --privileged --rm tonistiigi/binfmt --install amd64';

const buildDockerNotFoundError = (commandText: CompilerCommandText): BellError =>
{
  return {
    code: 'docker-not-found',
    message: `${commandText} runs the Rattle compiler in Docker on this machine, and finds no \`docker\` on the PATH.`,
    fix:
      `Install Docker Desktop, or Docker Engine on Linux, so that \`docker\` is on the PATH, then run \`${commandText}\` again.`,
  };
};

const buildDockerNotRunningError = (params: {
  outcome: ChildProcessOutcome;
  dockerCommandText: 'docker version' | 'docker run';
  commandText: CompilerCommandText;
}): BellError =>
{
  return {
    code: 'docker-not-running',
    message:
      `${params.commandText} runs the Rattle compiler in Docker on this machine, and \`${params.dockerCommandText}\` ${
        formatChildProcessOutcome(params.outcome)
      }, so Docker answers without its engine.`,
    fix:
      `Start Docker Desktop or the Docker engine and wait until \`docker version\` shows a Server. On Linux, if Docker reports a permission denied on its socket, add the user to the group docker. Then run \`${params.commandText}\` again.`,
  };
};

export const dockerProbeOutcomeToError = (
  outcome: ChildProcessOutcome,
  commandText: CompilerCommandText,
): BellError | null =>
{
  if (outcome.kind === 'exited' && outcome.exitCode === 0)
  {
    return null;
  }

  if (outcome.kind === 'not-started' && outcome.errorCode === 'ENOENT')
  {
    return buildDockerNotFoundError(commandText);
  }

  return buildDockerNotRunningError({
    outcome: outcome,
    dockerCommandText: 'docker version',
    commandText: commandText,
  });
};

// The init of Docker reports the first form, the runtime of Docker the second.
const execFormatErrorExpressions = [
  /^\[FATAL tini \(\d+\)\] exec .+ failed: exec format error$/iu,
  /^exec .+: exec format error$/iu,
];

export const isExecFormatErrorLine = (line: string): boolean =>
{
  return execFormatErrorExpressions.some((expression) => expression.test(line));
};

const buildExecFormatError = (params: {
  commandText: CompilerCommandText;
  programText: string;
  platform: string;
}): BellError =>
{
  return {
    code: 'host-unsupported',
    message:
      `Docker on this machine runs no x86-64 Linux program, so ${params.programText} could not start in the container (exec format error).`,
    fix: params.platform === 'darwin'
      ? `Turn on Rosetta for x86-64/amd64 emulation in the settings of Docker Desktop, then run \`${params.commandText}\` again.`
      : `Register amd64 emulation for Docker with \`${AMD64_EMULATION_COMMAND}\`, then run \`${params.commandText}\` again.`,
  };
};

// The code of a run Docker itself refused, which bell build has always named build-failed.
const dockerRunFailedCodes = {
  'bell build': 'build-failed',
  'bell check': 'docker-run-failed',
} as const satisfies Record<CompilerCommandText, BellErrorCode>;

const DOCKER_RUN_FAILED_MIN_EXIT_CODE = 125;
const DOCKER_RUN_FAILED_MAX_EXIT_CODE = 127;

// How the program of a run ended, or the error that says why Docker never ran it.
export const dockerRunOutcomeToEnd = (params: {
  outcome: ChildProcessOutcome;
  // True when the run reported a line of isExecFormatErrorLine.
  hasExecFormatError: boolean;
  commandText: CompilerCommandText;
  programText: string;
  platform: string;
}): BellResult<ChildProcessEnd> =>
{
  if (params.outcome.kind === 'not-started')
  {
    if (params.outcome.errorCode === 'ENOENT')
    {
      return { success: false, error: buildDockerNotFoundError(params.commandText) };
    }

    return {
      success: false,
      error: buildDockerNotRunningError({
        outcome: params.outcome,
        dockerCommandText: 'docker run',
        commandText: params.commandText,
      }),
    };
  }

  if (params.outcome.kind !== 'exited' || params.outcome.exitCode === 0)
  {
    return { success: true, value: params.outcome };
  }

  if (params.hasExecFormatError)
  {
    return {
      success: false,
      error: buildExecFormatError({
        commandText: params.commandText,
        programText: params.programText,
        platform: params.platform,
      }),
    };
  }

  if (
    params.outcome.exitCode >= DOCKER_RUN_FAILED_MIN_EXIT_CODE
    && params.outcome.exitCode <= DOCKER_RUN_FAILED_MAX_EXIT_CODE
  )
  {
    return {
      success: false,
      error: {
        code: dockerRunFailedCodes[params.commandText],
        message:
          `Docker could not run ${params.programText} in the container: docker run exited with the code ${params.outcome.exitCode}.`,
        fix:
          `Read the Docker output ${params.commandText} reported before this error, fix its cause, then run \`${params.commandText}\` again.`,
      },
    };
  }

  return { success: true, value: params.outcome };
};

// 128 plus SIGILL, the status of a program the CPU refused an instruction.
const ILLEGAL_INSTRUCTION_EXIT_CODE = 132;

// The exit codes are those of a container and of the steps that ran in it.
export const findIllegalInstructionError = (params: {
  exitCodes: number[];
  commandText: CompilerCommandText;
  programText: string;
  platform: string;
}): BellError | null =>
{
  if (!params.exitCodes.includes(ILLEGAL_INSTRUCTION_EXIT_CODE))
  {
    return null;
  }

  const emulationFix = params.platform === 'darwin'
    ? `Turn on Rosetta for x86-64/amd64 emulation in Docker Desktop on macOS 15 or later, then run \`${params.commandText}\` again`
    : `Renew the amd64 emulation with \`${AMD64_EMULATION_COMMAND}\`, then run \`${params.commandText}\` again, since QEMU emulates AVX2 from version 7.2 on`;

  return {
    code: 'host-unsupported',
    message:
      `In the container, ${params.programText} stopped on an instruction the emulated x86-64 CPU lacks, most likely AVX2.`,
    fix: `${emulationFix}; otherwise run \`${params.commandText}\` on an x86-64 Linux machine with AVX2.`,
  };
};
