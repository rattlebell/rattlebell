import { describe, expect, it } from 'vitest';

import type { ChildProcessEnd, ChildProcessOutcome } from '@rattlebell/child-process/child-process';

import type { CompilerCommandText } from '../host.ts';
import type { DockerRunFailedCode } from './faults.ts';

import { specCommandTexts } from '../../testing/compiler-host.ts';
import {
  dockerProbeOutcomeToError,
  dockerRunOutcomeToEnd,
  findIllegalInstructionError,
  isExecFormatErrorLine,
  isForcedClientExitLine,
} from './faults.ts';

const PROGRAM_TEXT = 'the compiler of the crate rattle-core';

describe('dockerProbeOutcomeToError', () =>
{
  describe.each(specCommandTexts)('for %s', (commandText) =>
  {
    it('returns null when docker version exits with 0', () =>
    {
      expect(dockerProbeOutcomeToError({ kind: 'exited', exitCode: 0 }, commandText)).toBeNull();
    });

    it('answers docker-not-found when docker is not on the PATH', () =>
    {
      expect(dockerProbeOutcomeToError({ kind: 'not-started', errorCode: 'ENOENT' }, commandText)).toEqual({
        code: 'docker-not-found',
        message:
          `${commandText} runs the Rattle compiler in Docker on this machine, and finds no \`docker\` on the PATH.`,
        fix:
          `Install Docker Desktop, or Docker Engine on Linux, so that \`docker\` is on the PATH, then run \`${commandText}\` again.`,
      });
    });

    it.each<{ outcome: ChildProcessOutcome; text: string; }>([
      { outcome: { kind: 'exited', exitCode: 1 }, text: 'exited with the code 1' },
      { outcome: { kind: 'killed', signal: 'SIGTERM' }, text: 'was killed by the signal SIGTERM' },
      { outcome: { kind: 'timed-out', exitCode: null }, text: 'was stopped by its timeout' },
      { outcome: { kind: 'not-started', errorCode: 'EACCES' }, text: 'could not start: EACCES' },
    ])('answers docker-not-running when docker version $text', (testCase) =>
    {
      const error = dockerProbeOutcomeToError(testCase.outcome, commandText);

      expect(error?.code).toBe('docker-not-running');
      expect(error?.message).toContain(`${commandText} runs the Rattle compiler in Docker`);
      expect(error?.message).toContain(`\`docker version\` ${testCase.text}`);
      expect(error?.fix).toContain('add the user to the group docker');
      expect(error?.fix).toContain(`Then run \`${commandText}\` again.`);
    });
  });
});

describe('isExecFormatErrorLine', () =>
{
  it.each([
    '[FATAL tini (7)] exec /bin/true failed: Exec format error',
    'exec /bin/true: exec format error',
  ])('counts the line "%s" of Docker', (line) =>
  {
    expect(isExecFormatErrorLine(line)).toBe(true);
  });

  it.each([
    'bash: line 1: ./tool: cannot execute binary file: Exec format error',
    'ERROR: exec /bin/tool: exec format error',
    'step: [FATAL tini (7)] exec /bin/true failed: Exec format error',
    'exec /bin/true: exec format error in step 3',
    'exec format error',
    '',
  ])('does not count the line "%s"', (line) =>
  {
    expect(isExecFormatErrorLine(line)).toBe(false);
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
    'Bazel caught interrupt signal; cancelling pending invocation.',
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
      programText: PROGRAM_TEXT,
      platform: 'linux',
      runFailedCode: 'docker-run-failed',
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
      programText: PROGRAM_TEXT,
      platform: 'linux',
      runFailedCode: 'docker-run-failed',
    });

    expect(end).toEqual({ success: true, value: testCase.end });
  });

  it.each<{ commandText: CompilerCommandText; exitCode: number; runFailedCode: DockerRunFailedCode; }>([
    { commandText: 'bell build', exitCode: 125, runFailedCode: 'build-failed' },
    { commandText: 'bell build', exitCode: 126, runFailedCode: 'build-failed' },
    { commandText: 'bell build', exitCode: 127, runFailedCode: 'build-failed' },
    { commandText: 'bell check', exitCode: 125, runFailedCode: 'docker-run-failed' },
    { commandText: 'bell check', exitCode: 126, runFailedCode: 'docker-run-failed' },
    { commandText: 'bell check', exitCode: 127, runFailedCode: 'docker-run-failed' },
  ])('answers the code $runFailedCode of $commandText when docker run exits with $exitCode', (testCase) =>
  {
    const end = dockerRunOutcomeToEnd({
      outcome: { kind: 'exited', exitCode: testCase.exitCode },
      hasExecFormatError: false,
      hasForcedClientExit: false,
      commandText: testCase.commandText,
      programText: PROGRAM_TEXT,
      platform: 'darwin',
      runFailedCode: testCase.runFailedCode,
    });

    expect(end).toEqual({
      success: false,
      error: {
        code: testCase.runFailedCode,
        message:
          `Docker could not run ${PROGRAM_TEXT} in the container: docker run exited with the code ${testCase.exitCode}.`,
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
      programText: PROGRAM_TEXT,
      platform: testCase.platform,
      runFailedCode: 'docker-run-failed',
    });

    expect(end).toEqual({
      success: false,
      error: {
        code: 'host-unsupported',
        message:
          `Docker on this machine runs no x86-64 Linux program, so ${PROGRAM_TEXT} could not start in the container (exec format error).`,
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
      programText: PROGRAM_TEXT,
      platform: 'linux',
      runFailedCode: 'build-failed',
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
      programText: PROGRAM_TEXT,
      platform: 'linux',
      runFailedCode: 'build-failed',
    });

    expect(end).toMatchObject({ success: false, error: { code: 'docker-not-running' } });
    expect(end.success ? '' : end.error.message).toContain('`docker run` could not start: EACCES');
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
      end: testCase.end,
      hasIllegalInstructionBelow: false,
      commandText: 'bell check',
      programText: PROGRAM_TEXT,
      platform: 'linux',
    })).toBeNull();
  });

  it.each([
    {
      title: 'the program itself',
      platform: 'darwin',
      exitCode: 132,
      hasIllegalInstructionBelow: false,
      fix:
        'Turn on Rosetta for x86-64/amd64 emulation in Docker Desktop on macOS 15 or later, then run `bell check` again; otherwise run `bell check` on an x86-64 Linux machine with AVX2.',
    },
    {
      title: 'a program it started',
      platform: 'linux',
      exitCode: 102,
      hasIllegalInstructionBelow: true,
      fix:
        'Renew the amd64 emulation with `docker run --privileged --rm tonistiigi/binfmt --install amd64`, then run `bell check` again, since QEMU emulates AVX2 from version 7.2 on; otherwise run `bell check` on an x86-64 Linux machine with AVX2.',
    },
  ])('answers host-unsupported on $platform for an illegal instruction of $title', (testCase) =>
  {
    expect(findIllegalInstructionError({
      end: { kind: 'exited', exitCode: testCase.exitCode },
      hasIllegalInstructionBelow: testCase.hasIllegalInstructionBelow,
      commandText: 'bell check',
      programText: PROGRAM_TEXT,
      platform: testCase.platform,
    })).toEqual({
      code: 'host-unsupported',
      message:
        `In the container, ${PROGRAM_TEXT} stopped on an instruction the emulated x86-64 CPU lacks, most likely AVX2.`,
      fix: testCase.fix,
    });
  });
});
