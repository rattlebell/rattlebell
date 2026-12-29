import type { ChildProcessEnd, ChildProcessOutcome } from '@rattlebell/child-process/child-process';
import type { BellError, BellResult } from '@rattlebell/contract/errors';

import type { CompilerCommandText } from '../host.ts';

import { formatChildProcessOutcome, hasSucceeded } from '@rattlebell/child-process/child-process';
import { PRODUCTION_ORIGIN } from '@rattlebell/contract/site';

// What the container runs, in the middle of a sentence of an error: the compiler with its tool, or a program of a person.
type ContainerSubject = 'the proof system' | 'the program';

const AMD64_EMULATION_COMMAND = 'docker run --privileged --rm tonistiigi/binfmt --install amd64';

const formatDockerProduct = (platform: string): string =>
{
  switch (platform)
  {
    case 'linux':
      return 'Docker Engine';
    case 'win32':
      return 'Docker Desktop with its WSL2 engine';
    default:
      return 'Docker Desktop';
  }
};

const formatDockerStartFix = (platform: string, commandText: CompilerCommandText): string =>
{
  return platform === 'linux'
    ? `Start the Docker engine and wait until \`docker version\` shows a Server. If Docker reports a permission denied on its socket, add the user to the group docker. Then run \`${commandText}\` again.`
    : `Start ${
      formatDockerProduct(platform)
    } and wait until \`docker version\` shows a Server. Then run \`${commandText}\` again.`;
};

const WSL2_WAY =
  `Linux in WSL2 on this machine needs no Docker: \`wsl --install -d Ubuntu-24.04\` installs it, and ${PRODUCTION_ORIGIN}/docs/windows#the-compiler-in-wsl2 shows the way from there.`;

export const buildDockerUnavailableError = (params: {
  outcome: ChildProcessOutcome;
  // As DockerCommand names it.
  dockerCommandName: string;
  commandText: CompilerCommandText;
  platform: string;
}): BellError =>
{
  if (params.outcome.kind === 'not-started' && params.outcome.errorCode === 'ENOENT')
  {
    const installFix = `Install ${
      formatDockerProduct(params.platform)
    }, so that \`docker\` is on the PATH, then run \`${params.commandText}\` again.`;

    return {
      code: 'docker-not-found',
      message: `\`${params.commandText}\` needs Docker on this machine, and no \`docker\` is on the PATH.`,
      fix: params.platform === 'win32' ? `${installFix} ${WSL2_WAY}` : installFix,
    };
  }

  return {
    code: 'docker-not-running',
    message: `\`docker ${params.dockerCommandName}\` ${formatChildProcessOutcome(params.outcome)}`,
    fix: formatDockerStartFix(params.platform, params.commandText),
  };
};

// What `docker version` names as the system of an engine that runs containers of Windows alone.
const WINDOWS_ENGINE_SYSTEM = 'windows';

export const dockerProbeOutcomeToError = (params: {
  outcome: ChildProcessOutcome;
  // What the docker client wrote on stdout, the system of the engine.
  outputLines: string[];
  commandText: CompilerCommandText;
  platform: string;
}): BellError | null =>
{
  if (!hasSucceeded(params.outcome))
  {
    return buildDockerUnavailableError({ ...params, dockerCommandName: 'version' });
  }

  if (!params.outputLines.some((line) => line.trim() === WINDOWS_ENGINE_SYSTEM))
  {
    return null;
  }

  return {
    code: 'docker-not-running',
    message:
      `\`${params.commandText}\` needs an engine of Docker for Linux containers, and the one that answers is for Windows containers.`,
    fix:
      `Switch Docker to Linux containers, with the entry "Switch to Linux containers..." in the menu of the Docker Desktop icon in the taskbar or with \`docker desktop engine use linux\`, then run \`${params.commandText}\` again.`,
  };
};

type DockerImagePresent = {
  kind: 'present';
};

type DockerImageMissing = {
  kind: 'missing';
};

// Docker did not say whether it holds the image.
type DockerImageUnavailable = {
  kind: 'unavailable';
  error: BellError;
};

export type DockerImageState = DockerImagePresent | DockerImageMissing | DockerImageUnavailable;

// Of a look at the image right after the engine answered, so an exit code other than 0 says that the image is not there.
export const imageProbeOutcomeToState = (params: {
  outcome: ChildProcessOutcome;
  commandText: CompilerCommandText;
  platform: string;
}): DockerImageState =>
{
  if (hasSucceeded(params.outcome))
  {
    return { kind: 'present' };
  }

  return params.outcome.kind === 'exited'
    ? { kind: 'missing' }
    : {
      kind: 'unavailable',
      error: buildDockerUnavailableError({ ...params, dockerCommandName: 'image inspect' }),
    };
};

// What an error calls the image.
export const COMPILER_IMAGE_TEXT = 'the Docker image the Rattle compiler runs in';

// The help that follows the missing C compiler diagnostic in preview.3 and preview.4 assumes a native build.
export const isHostCompilerHelp = (line: string): boolean =>
{
  return line.startsWith('help: install one (Debian and Ubuntu: `apt install gcc`');
};

export const explainContainerFailure = (error: BellError): BellError =>
{
  if (error.code !== 'build-failed' || !error.message.includes('so linking it needs a C compiler'))
  {
    return error;
  }

  return {
    ...error,
    message: error.message.split('\n').filter((line) => !isHostCompilerHelp(line)).join('\n'),
    fix:
      'The Docker image that runs the Rattle compiler has no C compiler. Build directly on x86-64 Linux with AVX2, Python 3.11 or later and `cc`, `gcc` or `clang` on PATH.',
  };
};

// What bell has Docker do beside its runs.
type DockerTask = 'image-pull' | 'emulation-check' | 'toolchain-copy';

const dockerTaskTexts: Record<DockerTask, { failure: string; causeExamples: string; }> = {
  'image-pull': {
    failure: 'Docker could not download the image the Rattle compiler runs in',
    causeExamples: 'the network, a proxy Docker does not know, or a full disk',
  },
  'emulation-check': {
    failure: 'Docker could not check the x86-64 emulation in the image the Rattle compiler runs in',
    causeExamples: 'the settings of the x86-64 emulation',
  },
  'toolchain-copy': {
    failure: 'Docker could not copy the toolchain into a volume',
    causeExamples: 'a full disk of Docker, or the network where it downloads its image',
  },
};

// Null once the command of docker did its part of the task.
export const dockerTaskOutcomeToError = (params: {
  task: DockerTask;
  // As DockerCommand names it.
  dockerCommandName: string;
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
    return buildDockerUnavailableError(params);
  }

  const taskTexts = dockerTaskTexts[params.task];
  const causeText = params.errorLines.map((line) => line.trim()).filter((line) => line !== '').join(' ');
  const outcomeText = formatChildProcessOutcome(params.outcome);
  const endText = `${taskTexts.failure}: \`docker ${params.dockerCommandName}\` ${outcomeText}.`;

  return {
    code: 'docker-run-failed',
    message: causeText === '' ? endText : `${endText} Docker says: ${causeText}`,
    // A signal, such as that of Ctrl+C, leaves nothing to mend.
    fix: params.outcome.kind === 'killed'
      ? `Run \`${params.commandText}\` again.`
      : `Mend what Docker names, such as ${taskTexts.causeExamples}, then run \`${params.commandText}\` again.`,
  };
};

// The init of Docker reports the first form, the runtime of Docker the second.
const execFormatErrorExpressions = [
  /^\[FATAL tini \(\d+\)\] exec .+ failed: exec format error$/iu,
  /^exec .+: exec format error$/iu,
];

// The init reports a program for another processor so too, where the image holds no shell the system could try it with.
const MISSING_PROGRAM_EXPRESSION = /^\[FATAL tini \(\d+\)\] exec (.+) failed: No such file or directory$/u;

// The program is the one the container starts, which its image holds, so Docker never misses its file.
export const isExecFormatErrorLine = (line: string, containerProgramPath: string): boolean =>
{
  return execFormatErrorExpressions.some((expression) => expression.test(line))
    || MISSING_PROGRAM_EXPRESSION.exec(line)?.[1] === containerProgramPath;
};

// The docker client prints it when a third signal ends it, and leaves its container running.
const FORCED_CLIENT_EXIT_LINE = 'got 3 SIGTERM/SIGINTs, forcefully exiting';

export const isForcedClientExitLine = (line: string): boolean =>
{
  return line === FORCED_CLIENT_EXIT_LINE;
};

const buildExecFormatError = (params: {
  subject: ContainerSubject;
  commandText: CompilerCommandText;
  platform: string;
}): BellError =>
{
  return {
    code: 'host-unsupported',
    message:
      `Docker on this machine runs no x86-64 Linux program, so ${params.subject} could not start in the container (exec format error).`,
    fix: params.platform === 'darwin'
      ? `Turn on Rosetta for x86-64/amd64 emulation in the settings of Docker Desktop, then run \`${params.commandText}\` again.`
      : `Register amd64 emulation for Docker with \`${AMD64_EMULATION_COMMAND}\`, then run \`${params.commandText}\` again.`,
  };
};

const PROGRAM_NOT_FOUND_EXIT_CODE = 127;

// Docker ends with them itself where it starts no container, or no program in it: 126 stands for one it may not start.
export const dockerRunFailedExitCodes = [125, 126, PROGRAM_NOT_FOUND_EXIT_CODE];

const isRunFailedExitCode = (exitCode: number): boolean =>
{
  return dockerRunFailedExitCodes.includes(exitCode);
};

const buildRunRefusedError = (params: {
  commandText: CompilerCommandText;
  platform: string;
  subject: ContainerSubject;
  exitCode: number;
}): BellError =>
{
  const outputFix =
    `Read the Docker output ${params.commandText} reported before this error, fix its cause, then run \`${params.commandText}\` again.`;

  return {
    // docs/errors.md names a container Docker did not start for bell build as build-failed.
    code: params.commandText.startsWith('bell build') ? 'build-failed' : 'docker-run-failed',
    message:
      `Docker could not run ${params.subject} in the container: docker run exited with the code ${params.exitCode}.`,
    fix: params.platform === 'win32'
      ? `${outputFix} Where Docker refuses to mount a folder, such as one of a network share, take one on a drive of this machine in its place; RATTLEBELL_HOME names the folder of bell itself.`
      : outputFix,
  };
};

// Why a container never ran the program of a person, whose launcher gave no answer; null for a status Docker never ends
// with itself. The image holds the launcher, so 127 means that Docker could not run it.
export const findUnansweredRunError = (params: {
  exitCode: number;
  commandText: CompilerCommandText;
  platform: string;
}): BellError | null =>
{
  if (!isRunFailedExitCode(params.exitCode))
  {
    return null;
  }

  return params.exitCode === PROGRAM_NOT_FOUND_EXIT_CODE
    ? buildExecFormatError({ ...params, subject: 'the program' })
    : buildRunRefusedError({ ...params, subject: 'the program' });
};

// How the proof system in a container ended, or the error that says why Docker never ran it.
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
        dockerCommandName: 'run',
        commandText: params.commandText,
        platform: params.platform,
      }),
    };
  }

  if (params.outcome.kind !== 'exited' || params.outcome.exitCode === 0)
  {
    return { success: true, value: params.outcome };
  }

  // This line from the client names no single signal. Count it as an interrupt as for a cancelled call.
  if (params.hasForcedClientExit)
  {
    return { success: true, value: { kind: 'killed', signal: 'SIGINT' } };
  }

  if (params.hasExecFormatError)
  {
    return { success: false, error: buildExecFormatError({ ...params, subject: 'the proof system' }) };
  }

  if (isRunFailedExitCode(params.outcome.exitCode))
  {
    return {
      success: false,
      error: buildRunRefusedError({
        commandText: params.commandText,
        platform: params.platform,
        subject: 'the proof system',
        exitCode: params.outcome.exitCode,
      }),
    };
  }

  return { success: true, value: params.outcome };
};

const formatEmulationFix = (params: { platform: string; commandText: CompilerCommandText; }): string =>
{
  const emulationFix = params.platform === 'darwin'
    ? `Turn on Rosetta for x86-64/amd64 emulation in Docker Desktop on macOS 15 or later, then run \`${params.commandText}\` again`
    : `Renew the amd64 emulation with \`${AMD64_EMULATION_COMMAND}\`, then run \`${params.commandText}\` again, since QEMU emulates AVX2 from version 7.2 on`;

  return `${emulationFix}; otherwise run \`${params.commandText}\` on an x86-64 Linux machine with AVX2.`;
};

export const buildEmulationAvx2Error = (params: { platform: string; commandText: CompilerCommandText; }): BellError =>
{
  return {
    code: 'host-unsupported',
    message:
      'In the Docker image of the compiler, the emulated x86-64 CPU lacks AVX2, which the Rattle compiler needs.',
    fix: formatEmulationFix(params),
  };
};

// 128 plus SIGILL, the status of a program the CPU refused an instruction.
const ILLEGAL_INSTRUCTION_EXIT_CODE = 132;

export const findIllegalInstructionError = (params: {
  subject: ContainerSubject;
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

  // On Windows bell starts a container on x86-64 alone, so nothing emulates the processor there.
  if (params.platform === 'win32')
  {
    return {
      code: 'host-unsupported',
      message:
        `In the container, ${params.subject} stopped on an instruction the processor of this machine lacks, most likely AVX2.`,
      fix:
        `Run \`${params.commandText}\` on a machine whose x86-64 processor has AVX2: a container shares the processor of this one, so no setting of Docker helps.`,
    };
  }

  return {
    code: 'host-unsupported',
    message:
      `In the container, ${params.subject} stopped on an instruction the emulated x86-64 CPU lacks, most likely AVX2.`,
    fix: formatEmulationFix(params),
  };
};
