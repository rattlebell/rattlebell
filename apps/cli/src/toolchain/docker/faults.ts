import type { ChildProcessEnd, ChildProcessOutcome } from '@rattlebell/child-process/child-process';
import type { BellError, BellResult } from '@rattlebell/contract/errors';

import type { CompilerCommandText } from '../host.ts';

import { formatChildProcessOutcome, hasSucceeded } from '@rattlebell/child-process/child-process';

// What the container runs, in the middle of a sentence of an error.
const PROGRAM_TEXT = 'the proof system';

const AMD64_EMULATION_COMMAND = 'docker run --privileged --rm tonistiigi/binfmt --install amd64';

export const buildDockerUnavailableError = (params: {
  outcome: ChildProcessOutcome;
  dockerCommandText: 'docker version' | 'docker image inspect' | 'docker pull' | 'docker run';
  commandText: CompilerCommandText;
  platform: string;
}): BellError =>
{
  const isLinux = params.platform === 'linux';

  if (params.outcome.kind === 'not-started' && params.outcome.errorCode === 'ENOENT')
  {
    return {
      code: 'docker-not-found',
      message: 'The Rattle compiler runs in Docker on this machine, and no `docker` is on the PATH.',
      fix: `Install ${
        isLinux ? 'Docker Engine' : 'Docker Desktop'
      }, so that \`docker\` is on the PATH, then run \`${params.commandText}\` again.`,
    };
  }

  return {
    code: 'docker-not-running',
    message: `\`${params.dockerCommandText}\` ${formatChildProcessOutcome(params.outcome)}`,
    fix: isLinux
      ? `Start the Docker engine and wait until \`docker version\` shows a Server. If Docker reports a permission denied on its socket, add the user to the group docker. Then run \`${params.commandText}\` again.`
      : `Start Docker Desktop and wait until \`docker version\` shows a Server. Then run \`${params.commandText}\` again.`,
  };
};

export const dockerProbeOutcomeToError = (params: {
  outcome: ChildProcessOutcome;
  commandText: CompilerCommandText;
  platform: string;
}): BellError | null =>
{
  if (hasSucceeded(params.outcome))
  {
    return null;
  }

  return buildDockerUnavailableError({ ...params, dockerCommandText: 'docker version' });
};

// Whether the image is on the machine, by a look right after the engine answered: an exit code other than 0 says that it
// is not.
export const imageProbeOutcomeToPresence = (params: {
  outcome: ChildProcessOutcome;
  commandText: CompilerCommandText;
  platform: string;
}): BellResult<boolean> =>
{
  return params.outcome.kind === 'exited'
    ? { success: true, value: hasSucceeded(params.outcome) }
    : { success: false, error: buildDockerUnavailableError({ ...params, dockerCommandText: 'docker image inspect' }) };
};

// What an error calls the image.
export const COMPILER_IMAGE_TEXT = 'the Docker image the Rattle compiler runs in';

// For a command that downloads nothing.
export const buildMissingImageError = (commandText: CompilerCommandText): BellError =>
{
  return {
    code: 'docker-run-failed',
    message:
      `The Docker image the Rattle compiler runs in is not on this machine, and \`${commandText}\` downloads nothing.`,
    fix: `Run \`bell build\`, which downloads the image, then run \`${commandText}\` again.`,
  };
};

export const imagePullOutcomeToError = (params: {
  outcome: ChildProcessOutcome;
  // What the docker client wrote on stderr.
  errorLines: string[];
  commandText: CompilerCommandText;
  platform: string;
}): BellError | null =>
{
  if (hasSucceeded(params.outcome))
  {
    return null;
  }

  if (params.outcome.kind === 'not-started')
  {
    return buildDockerUnavailableError({ ...params, dockerCommandText: 'docker pull' });
  }

  const causeText = params.errorLines.map((line) => line.trim()).filter((line) => line !== '').join(' ');
  const endText = `Docker could not download the image the Rattle compiler runs in: \`docker pull\` ${
    formatChildProcessOutcome(params.outcome)
  }.`;

  return {
    code: 'docker-run-failed',
    message: causeText === '' ? endText : `${endText} Docker says: ${causeText}`,
    fix:
      `Mend what Docker names, such as the network, a proxy Docker does not know, or a full disk, then run \`${params.commandText}\` again.`,
  };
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

// The docker client prints it when a third signal ends it, and leaves its container running.
const FORCED_CLIENT_EXIT_LINE = 'got 3 SIGTERM/SIGINTs, forcefully exiting';

export const isForcedClientExitLine = (line: string): boolean =>
{
  return line === FORCED_CLIENT_EXIT_LINE;
};

const buildExecFormatError = (commandText: CompilerCommandText, platform: string): BellError =>
{
  return {
    code: 'host-unsupported',
    message:
      `Docker on this machine runs no x86-64 Linux program, so ${PROGRAM_TEXT} could not start in the container (exec format error).`,
    fix: platform === 'darwin'
      ? `Turn on Rosetta for x86-64/amd64 emulation in the settings of Docker Desktop, then run \`${commandText}\` again.`
      : `Register amd64 emulation for Docker with \`${AMD64_EMULATION_COMMAND}\`, then run \`${commandText}\` again.`,
  };
};

// Docker started no container, and from the next code up to the last one no program in it.
export const DOCKER_RUN_FAILED_EXIT_CODE = 125;
const DOCKER_RUN_FAILED_MAX_EXIT_CODE = 127;

export const buildRunRefusedError = (params: {
  commandText: CompilerCommandText;
  // What the container was to run, in the middle of the sentence.
  subject: string;
  exitCode: number;
}): BellError =>
{
  return {
    // docs/errors.md names a container Docker did not start for bell build as build-failed.
    code: params.commandText.startsWith('bell build') ? 'build-failed' : 'docker-run-failed',
    message:
      `Docker could not run ${params.subject} in the container: docker run exited with the code ${params.exitCode}.`,
    fix:
      `Read the Docker output ${params.commandText} reported before this error, fix its cause, then run \`${params.commandText}\` again.`,
  };
};

// How the program of a run ended, or the error that says why Docker never ran it.
export const dockerRunOutcomeToEnd = (params: {
  outcome: ChildProcessOutcome;
  // True when the run reported a line of isExecFormatErrorLine.
  hasExecFormatError: boolean;
  // True when the run reported a line of isForcedClientExitLine.
  hasForcedClientExit: boolean;
  commandText: CompilerCommandText;
  platform: string;
}): BellResult<ChildProcessEnd> =>
{
  if (params.outcome.kind === 'not-started')
  {
    return {
      success: false,
      error: buildDockerUnavailableError({
        outcome: params.outcome,
        dockerCommandText: 'docker run',
        commandText: params.commandText,
        platform: params.platform,
      }),
    };
  }

  if (params.outcome.kind !== 'exited' || params.outcome.exitCode === 0)
  {
    return { success: true, value: params.outcome };
  }

  // The exit code is the client's own, and SIGINT is the one signal bell passes on to it.
  if (params.hasForcedClientExit)
  {
    return { success: true, value: { kind: 'killed', signal: 'SIGINT' } };
  }

  if (params.hasExecFormatError)
  {
    return { success: false, error: buildExecFormatError(params.commandText, params.platform) };
  }

  if (
    params.outcome.exitCode >= DOCKER_RUN_FAILED_EXIT_CODE
    && params.outcome.exitCode <= DOCKER_RUN_FAILED_MAX_EXIT_CODE
  )
  {
    return {
      success: false,
      error: buildRunRefusedError({
        commandText: params.commandText,
        subject: PROGRAM_TEXT,
        exitCode: params.outcome.exitCode,
      }),
    };
  }

  return { success: true, value: params.outcome };
};

// 128 plus SIGILL, the status of a program the CPU refused an instruction.
const ILLEGAL_INSTRUCTION_EXIT_CODE = 132;

export const findIllegalInstructionError = (params: {
  // Of the program of the container.
  end: ChildProcessEnd;
  // True when that program said so of one it started itself, whose end the container does not show.
  hasIllegalInstructionBelow: boolean;
  commandText: CompilerCommandText;
  platform: string;
}): BellError | null =>
{
  const isProgramStopped = params.end.kind === 'exited' && params.end.exitCode === ILLEGAL_INSTRUCTION_EXIT_CODE;

  if (!isProgramStopped && !params.hasIllegalInstructionBelow)
  {
    return null;
  }

  const emulationFix = params.platform === 'darwin'
    ? `Turn on Rosetta for x86-64/amd64 emulation in Docker Desktop on macOS 15 or later, then run \`${params.commandText}\` again`
    : `Renew the amd64 emulation with \`${AMD64_EMULATION_COMMAND}\`, then run \`${params.commandText}\` again, since QEMU emulates AVX2 from version 7.2 on`;

  return {
    code: 'host-unsupported',
    message:
      `In the container, ${PROGRAM_TEXT} stopped on an instruction the emulated x86-64 CPU lacks, most likely AVX2.`,
    fix: `${emulationFix}; otherwise run \`${params.commandText}\` on an x86-64 Linux machine with AVX2.`,
  };
};
