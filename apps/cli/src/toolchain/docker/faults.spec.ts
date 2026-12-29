import { describe, expect, it } from 'vitest';

import type { ChildProcessEnd, ChildProcessOutcome } from '@rattlebell/child-process/child-process';
import type { BellError } from '@rattlebell/contract/errors';

import type { CompilerCommandText } from '../host.ts';

import {
  buildImageMissingError,
  dockerProbeOutcomeToError,
  dockerRunOutcomeToEnd,
  dockerTaskOutcomeToError,
  findIllegalInstructionError,
  findUnansweredRunError,
  imageProbeOutcomeToState,
  isExecFormatErrorLine,
  isForcedClientExitLine,
} from './faults.ts';

describe('dockerProbeOutcomeToError', () =>
{
  it.each([[['linux']], [[]]])('returns null when docker version exits with 0 and writes %j', (outputLines) =>
  {
    expect(dockerProbeOutcomeToError({
      outcome: { kind: 'exited', exitCode: 0 },
      outputLines: outputLines,
      commandText: 'bell check',
      platform: 'linux',
    })).toBeNull();
  });

  it('names the switch to Linux containers for an engine that runs those of Windows', () =>
  {
    expect(dockerProbeOutcomeToError({
      outcome: { kind: 'exited', exitCode: 0 },
      outputLines: ['windows'],
      commandText: 'bell check',
      platform: 'win32',
    })).toEqual({
      code: 'docker-not-running',
      message:
        '`bell check` needs an engine of Docker for Linux containers, and the one that answers is for Windows containers.',
      fix:
        'Switch Docker to Linux containers, with the entry "Switch to Linux containers..." in the menu of the Docker Desktop icon in the taskbar or with `docker desktop engine use linux`, then run `bell check` again.',
    });
  });

  it.each([
    { platform: 'darwin', product: 'Docker Desktop', otherWay: '' },
    { platform: 'linux', product: 'Docker Engine', otherWay: '' },
    {
      platform: 'win32',
      product: 'Docker Desktop with its WSL2 engine',
      otherWay:
        ' Linux in WSL2 on this machine needs no Docker: `wsl --install -d Ubuntu-24.04` installs it, and https://rattlebell.com/docs/windows#the-compiler-in-wsl2 shows the way from there.',
    },
  ])('answers docker-not-found on $platform with $product when docker is not on the PATH', (testCase) =>
  {
    expect(dockerProbeOutcomeToError({
      outcome: { kind: 'not-started', errorCode: 'ENOENT' },
      outputLines: [],
      commandText: 'bell check',
      platform: testCase.platform,
    })).toEqual({
      code: 'docker-not-found',
      message: '`bell check` needs Docker on this machine, and no `docker` is on the PATH.',
      fix:
        `Install ${testCase.product}, so that \`docker\` is on the PATH, then run \`bell check\` again.${testCase.otherWay}`,
    });
  });

  it.each<{ outcome: ChildProcessOutcome; text: string; }>([
    { outcome: { kind: 'exited', exitCode: 1 }, text: 'exited with the code 1' },
    { outcome: { kind: 'killed', signal: 'SIGTERM' }, text: 'was killed by the signal SIGTERM' },
    { outcome: { kind: 'timed-out', exitCode: null }, text: 'was stopped by its timeout' },
    { outcome: { kind: 'not-started', errorCode: 'EACCES' }, text: 'could not start: EACCES' },
  ])('answers docker-not-running when docker version $text', (testCase) =>
  {
    expect(dockerProbeOutcomeToError({
      outcome: testCase.outcome,
      outputLines: [],
      commandText: 'bell check',
      platform: 'darwin',
    })).toEqual({
      code: 'docker-not-running',
      message: `\`docker version\` ${testCase.text}`,
      fix: 'Start Docker Desktop and wait until `docker version` shows a Server. Then run `bell check` again.',
    });
  });

  it.each([
    {
      platform: 'linux',
      fix:
        'Start the Docker engine and wait until `docker version` shows a Server. If Docker reports a permission denied on its socket, add the user to the group docker. Then run `bell check` again.',
    },
    {
      platform: 'win32',
      fix:
        'Start Docker Desktop with its WSL2 engine and wait until `docker version` shows a Server. Then run `bell check` again.',
    },
  ])('names what to start on $platform, and the group docker on Linux alone', (testCase) =>
  {
    expect(
      dockerProbeOutcomeToError({
        outcome: { kind: 'exited', exitCode: 1 },
        outputLines: [],
        commandText: 'bell check',
        platform: testCase.platform,
      })?.fix,
    ).toBe(testCase.fix);
  });
});

describe('imageProbeOutcomeToState', () =>
{
  it.each([
    { exitCode: 0, kind: 'present' },
    { exitCode: 1, kind: 'missing' },
  ])('answers $kind for the exit code $exitCode', (testCase) =>
  {
    expect(imageProbeOutcomeToState({
      outcome: { kind: 'exited', exitCode: testCase.exitCode },
      commandText: 'bell run serve',
      platform: 'darwin',
    })).toEqual({ kind: testCase.kind });
  });

  it('says nothing of the image where Docker gave no answer', () =>
  {
    expect(imageProbeOutcomeToState({
      outcome: { kind: 'timed-out', exitCode: null },
      commandText: 'bell run serve',
      platform: 'darwin',
    })).toMatchObject({
      kind: 'unavailable',
      error: { code: 'docker-not-running', message: '`docker image inspect` was stopped by its timeout' },
    });
  });
});

describe('buildImageMissingError', () =>
{
  it('sends a person to the build that downloads the image, then to the whole call', () =>
  {
    expect(buildImageMissingError('bell run --release serve')).toEqual({
      code: 'docker-run-failed',
      message:
        'This machine does not hold the Docker image the Rattle compiler runs in, and `bell run --release serve` downloads nothing.',
      fix: 'Run `bell build`, which downloads the image, then run `bell run --release serve` again.',
    });
  });
});

describe('dockerTaskOutcomeToError', () =>
{
  const specPull = {
    task: 'image-pull',
    dockerCommandName: 'pull',
    commandText: 'bell fetch',
    platform: 'linux',
  } as const;

  it('returns null when docker pull exits with 0, whatever it wrote', () =>
  {
    expect(dockerTaskOutcomeToError({
      ...specPull,
      outcome: { kind: 'exited', exitCode: 0 },
      errorLines: ['a warning'],
    })).toBeNull();
  });

  it.each([
    {
      title: 'with the words of Docker',
      errorLines: ['', ' no route to host '],
      end: ' Docker says: no route to host',
    },
    { title: 'alone where Docker wrote none', errorLines: [], end: '' },
  ])('names the failed download $title', ({ errorLines, end }) =>
  {
    expect(dockerTaskOutcomeToError({
      ...specPull,
      outcome: { kind: 'exited', exitCode: 1 },
      errorLines: errorLines,
    })).toEqual({
      code: 'docker-run-failed',
      message:
        `Docker could not download the image the Rattle compiler runs in: \`docker pull\` exited with the code 1.${end}`,
      fix:
        'Mend what Docker names, such as the network, a proxy Docker does not know, or a full disk, then run `bell fetch` again.',
    });
  });

  it('answers docker-not-found where no docker is on the PATH', () =>
  {
    expect(
      dockerTaskOutcomeToError({
        ...specPull,
        outcome: { kind: 'not-started', errorCode: 'ENOENT' },
        errorLines: [],
      })?.code,
    ).toBe('docker-not-found');
  });
});

describe('isExecFormatErrorLine', () =>
{
  it.each([
    '[FATAL tini (7)] exec /bin/true failed: Exec format error',
    'exec /bin/true: exec format error',
    '[FATAL tini (7)] exec /usr/bin/python3 failed: No such file or directory',
  ])('counts the line "%s" of Docker', (line) =>
  {
    expect(isExecFormatErrorLine(line, '/usr/bin/python3')).toBe(true);
  });

  it.each([
    'bash: line 1: ./tool: cannot execute binary file: Exec format error',
    'ERROR: exec /bin/tool: exec format error',
    'step: [FATAL tini (7)] exec /bin/true failed: Exec format error',
    'exec /bin/true: exec format error in step 3',
    'exec format error',
    // Of a program of the project, and not of the one the container starts.
    '[FATAL tini (7)] exec /work/app/tool failed: No such file or directory',
    'step: [FATAL tini (7)] exec /usr/bin/python3 failed: No such file or directory',
    '[FATAL tini (7)] exec /usr/bin/python3 failed: Permission denied',
    '/usr/bin/python3: No such file or directory',
    '',
  ])('does not count the line "%s"', (line) =>
  {
    expect(isExecFormatErrorLine(line, '/usr/bin/python3')).toBe(false);
  });
});

describe('isForcedClientExitLine', () =>
{
  it('counts the line the docker client prints at its third signal', () =>
  {
    expect(isForcedClientExitLine('got 3 SIGTERM/SIGINTs, forcefully exiting')).toBe(true);
  });

  it.each([
    'step: got 3 SIGTERM/SIGINTs, forcefully exiting',
    'error: interrupted',
    '',
  ])('does not count the line "%s"', (line) =>
  {
    expect(isForcedClientExitLine(line)).toBe(false);
  });
});

describe('dockerRunOutcomeToEnd', () =>
{
  it.each<{ title: string; end: ChildProcessEnd; hasExecFormatError: boolean; }>([
    { title: 'exit 0', end: { kind: 'exited', exitCode: 0 }, hasExecFormatError: false },
    {
      title: 'exit 0 after a line of an exec format error',
      end: { kind: 'exited', exitCode: 0 },
      hasExecFormatError: true,
    },
    { title: 'exit 1', end: { kind: 'exited', exitCode: 1 }, hasExecFormatError: false },
    { title: 'exit 124', end: { kind: 'exited', exitCode: 124 }, hasExecFormatError: false },
    { title: 'exit 128', end: { kind: 'exited', exitCode: 128 }, hasExecFormatError: false },
    { title: 'a timeout', end: { kind: 'timed-out', exitCode: null }, hasExecFormatError: false },
    {
      title: 'a timeout after which docker exited with 125',
      end: { kind: 'timed-out', exitCode: 125 },
      hasExecFormatError: false,
    },
    { title: 'a kill', end: { kind: 'killed', signal: 'SIGKILL' }, hasExecFormatError: false },
  ])('passes on $title as the end of the program', (testCase) =>
  {
    const end = dockerRunOutcomeToEnd({
      outcome: testCase.end,
      hasExecFormatError: testCase.hasExecFormatError,
      hasForcedClientExit: false,
      commandText: 'bell check',
      platform: 'linux',
    });

    expect(end).toEqual({ success: true, value: testCase.end });
  });

  it.each<{ outcome: ChildProcessEnd; end: ChildProcessEnd; }>([
    { outcome: { kind: 'exited', exitCode: 1 }, end: { kind: 'killed', signal: 'SIGINT' } },
    { outcome: { kind: 'timed-out', exitCode: 1 }, end: { kind: 'timed-out', exitCode: 1 } },
  ])('answers $end.kind when the client left its container and $outcome.kind', (testCase) =>
  {
    const end = dockerRunOutcomeToEnd({
      outcome: testCase.outcome,
      hasExecFormatError: false,
      hasForcedClientExit: true,
      commandText: 'bell check',
      platform: 'linux',
    });

    expect(end).toEqual({ success: true, value: testCase.end });
  });

  it.each<{ commandText: CompilerCommandText; exitCode: number; code: BellError['code']; }>([
    { commandText: 'bell build', exitCode: 125, code: 'build-failed' },
    { commandText: 'bell build', exitCode: 126, code: 'build-failed' },
    { commandText: 'bell build', exitCode: 127, code: 'build-failed' },
    { commandText: 'bell build --release', exitCode: 125, code: 'build-failed' },
    { commandText: 'bell run --release', exitCode: 125, code: 'docker-run-failed' },
    { commandText: 'bell run --release serve', exitCode: 125, code: 'docker-run-failed' },
    { commandText: 'bell check', exitCode: 125, code: 'docker-run-failed' },
    { commandText: 'bell check', exitCode: 126, code: 'docker-run-failed' },
    { commandText: 'bell prove', exitCode: 127, code: 'docker-run-failed' },
  ])('answers the code $code of $commandText when docker run exits with $exitCode', (testCase) =>
  {
    const end = dockerRunOutcomeToEnd({
      outcome: { kind: 'exited', exitCode: testCase.exitCode },
      hasExecFormatError: false,
      hasForcedClientExit: false,
      commandText: testCase.commandText,
      platform: 'darwin',
    });

    expect(end).toEqual({
      success: false,
      error: {
        code: testCase.code,
        message:
          `Docker could not run the proof system in the container: docker run exited with the code ${testCase.exitCode}.`,
        fix:
          `Read the Docker output ${testCase.commandText} reported before this error, fix its cause, then run \`${testCase.commandText}\` again.`,
      },
    });
  });

  it.each([
    {
      platform: 'darwin',
      exitCode: 1,
      fix: 'Turn on Rosetta for x86-64/amd64 emulation in the settings of Docker Desktop, then run `bell check` again.',
    },
    {
      platform: 'linux',
      exitCode: 255,
      fix:
        'Register amd64 emulation for Docker with `docker run --privileged --rm tonistiigi/binfmt --install amd64`, then run `bell check` again.',
    },
    {
      platform: 'linux',
      exitCode: 126,
      fix:
        'Register amd64 emulation for Docker with `docker run --privileged --rm tonistiigi/binfmt --install amd64`, then run `bell check` again.',
    },
  ])('answers host-unsupported on $platform for exit $exitCode after an exec format error', (testCase) =>
  {
    const end = dockerRunOutcomeToEnd({
      outcome: { kind: 'exited', exitCode: testCase.exitCode },
      hasExecFormatError: true,
      hasForcedClientExit: false,
      commandText: 'bell check',
      platform: testCase.platform,
    });

    expect(end).toEqual({
      success: false,
      error: {
        code: 'host-unsupported',
        message:
          'Docker on this machine runs no x86-64 Linux program, so the proof system could not start in the container (exec format error).',
        fix: testCase.fix,
      },
    });
  });

  it('answers docker-not-found when the client is missing at the run', () =>
  {
    const end = dockerRunOutcomeToEnd({
      outcome: { kind: 'not-started', errorCode: 'ENOENT' },
      hasExecFormatError: false,
      hasForcedClientExit: false,
      commandText: 'bell build',
      platform: 'linux',
    });

    expect(end).toMatchObject({ success: false, error: { code: 'docker-not-found' } });
  });

  it('answers docker-not-running, naming docker run, when the client could not start for another reason', () =>
  {
    const end = dockerRunOutcomeToEnd({
      outcome: { kind: 'not-started', errorCode: 'EACCES' },
      hasExecFormatError: false,
      hasForcedClientExit: false,
      commandText: 'bell build',
      platform: 'linux',
    });

    expect(end).toMatchObject({ success: false, error: { code: 'docker-not-running' } });
    expect(end.success ? '' : end.error.message).toContain('`docker run` could not start: EACCES');
  });
});

describe('findUnansweredRunError', () =>
{
  it.each([0, 1, 124, 128, 132])('returns null for the exit code %i, which Docker never ends with itself', (exitCode) =>
  {
    expect(findUnansweredRunError({ exitCode: exitCode, commandText: 'bell x', platform: 'linux' })).toBeNull();
  });

  it.each([125, 126])('answers docker-run-failed for the exit code %i', (exitCode) =>
  {
    expect(findUnansweredRunError({ exitCode: exitCode, commandText: 'bell x', platform: 'linux' })).toEqual({
      code: 'docker-run-failed',
      message: `Docker could not run the program in the container: docker run exited with the code ${exitCode}.`,
      fix: 'Read the Docker output bell x reported before this error, fix its cause, then run `bell x` again.',
    });
  });

  it('names a folder on a drive on Windows, where Docker may refuse the one of a network share', () =>
  {
    expect(findUnansweredRunError({ exitCode: 125, commandText: 'bell x', platform: 'win32' })?.fix).toBe(
      'Read the Docker output bell x reported before this error, fix its cause, then run `bell x` again. Where Docker refuses to mount a folder, such as one of a network share, take one on a drive of this machine in its place; RATTLEBELL_HOME names the folder of bell itself.',
    );
  });

  it.each([
    {
      platform: 'darwin',
      fix: 'Turn on Rosetta for x86-64/amd64 emulation in the settings of Docker Desktop, then run `bell x` again.',
    },
    {
      platform: 'linux',
      fix:
        'Register amd64 emulation for Docker with `docker run --privileged --rm tonistiigi/binfmt --install amd64`, then run `bell x` again.',
    },
  ])('names the emulation to turn on for 127 on $platform', (testCase) =>
  {
    expect(findUnansweredRunError({ exitCode: 127, commandText: 'bell x', platform: testCase.platform })).toEqual({
      code: 'host-unsupported',
      message:
        'Docker on this machine runs no x86-64 Linux program, so the program could not start in the container (exec format error).',
      fix: testCase.fix,
    });
  });
});

describe('findIllegalInstructionError', () =>
{
  it.each<{ title: string; end: ChildProcessEnd; }>([
    { title: 'a success', end: { kind: 'exited', exitCode: 0 } },
    { title: 'the exit code 131', end: { kind: 'exited', exitCode: 131 } },
    { title: 'the exit code 133', end: { kind: 'exited', exitCode: 133 } },
    { title: 'a timeout', end: { kind: 'timed-out', exitCode: null } },
  ])('returns null for $title', (testCase) =>
  {
    expect(findIllegalInstructionError({
      subject: 'the proof system',
      end: testCase.end,
      hasIllegalInstructionBelow: false,
      commandText: 'bell check',
      platform: 'linux',
    })).toBeNull();
  });

  it.each([
    {
      title: 'the program itself',
      subject: 'the program' as const,
      platform: 'darwin',
      exitCode: 132,
      hasIllegalInstructionBelow: false,
      fix:
        'Turn on Rosetta for x86-64/amd64 emulation in Docker Desktop on macOS 15 or later, then run `bell check` again; otherwise run `bell check` on an x86-64 Linux machine with AVX2.',
    },
    {
      title: 'a program it started',
      subject: 'the proof system' as const,
      platform: 'linux',
      exitCode: 102,
      hasIllegalInstructionBelow: true,
      fix:
        'Renew the amd64 emulation with `docker run --privileged --rm tonistiigi/binfmt --install amd64`, then run `bell check` again, since QEMU emulates AVX2 from version 7.2 on; otherwise run `bell check` on an x86-64 Linux machine with AVX2.',
    },
  ])('answers host-unsupported on $platform for an illegal instruction of $title', (testCase) =>
  {
    expect(findIllegalInstructionError({
      subject: testCase.subject,
      end: { kind: 'exited', exitCode: testCase.exitCode },
      hasIllegalInstructionBelow: testCase.hasIllegalInstructionBelow,
      commandText: 'bell check',
      platform: testCase.platform,
    })).toEqual({
      code: 'host-unsupported',
      message:
        `In the container, ${testCase.subject} stopped on an instruction the emulated x86-64 CPU lacks, most likely AVX2.`,
      fix: testCase.fix,
    });
  });

  it('names the processor and no emulation on Windows', () =>
  {
    expect(findIllegalInstructionError({
      subject: 'the program',
      end: { kind: 'exited', exitCode: 132 },
      hasIllegalInstructionBelow: false,
      commandText: 'bell x',
      platform: 'win32',
    })).toEqual({
      code: 'host-unsupported',
      message:
        'In the container, the program stopped on an instruction the processor of this machine lacks, most likely AVX2.',
      fix:
        'Run `bell x` on a machine whose x86-64 processor has AVX2: a container shares the processor of this one, so no setting of Docker helps.',
    });
  });
});
