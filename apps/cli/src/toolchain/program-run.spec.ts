import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { UnboundedProcessEnd } from '@rattlebell/child-process/foreground-process';
import type { CompilerTarget } from '@rattlebell/contract/compilers';
import type { BellResult } from '@rattlebell/contract/errors';

import type { CommandContext, CommandEvent } from '../command.ts';
import type { ProgramRoute } from './host.ts';
import type { PreparedProgramRoute } from './program-run.ts';

import { createSpecProgram } from '@rattlebell/child-process/program.fixtures';

import { getSpecError } from '../testing/bell-result.ts';
import {
  buildSpecCommandContextFromFetch,
  listSpecNoticeTexts,
  SPEC_CONTAINER_HOST,
  SPEC_SUPPORTED_HOST,
} from '../testing/command-context.ts';
import { toSpecName } from '../testing/dependency-commands.ts';
import { createSpecDocker } from '../testing/docker.ts';
import { specOfflineRun } from '../testing/offline-run.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { compilerImage } from './compiler-image.ts';
import { prepareProgramRoute, runBuiltProgram } from './program-run.ts';

type PreparedRoute = {
  route: BellResult<PreparedProgramRoute>;
  events: CommandEvent[];
};

const containerRoute: ProgramRoute = {
  kind: 'container',
  user: { userId: 501, groupId: 20 },
  imagePull: 'missing',
  hostSystem: 'posix',
};

const prepareSpecRoute = async (params: {
  host: CommandContext['host'];
  target: CompilerTarget;
  // Of the folder that holds `docker`; null for a machine without one.
  dockerFolderPath: string | null;
  isOffline?: boolean;
}): Promise<PreparedRoute> =>
{
  const events: CommandEvent[] = [];
  const folderPath = await createTemporaryFolder();
  const context = buildSpecCommandContextFromFetch({
    cwd: folderPath,
    env: { PATH: params.dockerFolderPath === null ? '/nowhere' : `${params.dockerFolderPath}:/usr/bin:/bin` },
    fetch: () => Promise.reject(new Error('A route needs no request.')),
    host: params.host,
    report: (event) =>
    {
      events.push(event);
    },
  });
  const route = await prepareProgramRoute({
    context: { ...context, offline: params.isOffline === true ? specOfflineRun : null },
    commandText: 'bell x',
    target: params.target,
    folderPath: folderPath,
  });

  return { route: route, events: events };
};

describe('prepareProgramRoute', () =>
{
  it.each<{ title: string; host: CommandContext['host']; target: CompilerTarget; }>([
    { title: 'the proved file on x86-64 Linux', host: SPEC_SUPPORTED_HOST, target: 'x86_64-linux' },
    { title: 'a build for a Mac on that Mac', host: SPEC_CONTAINER_HOST, target: 'aarch64-darwin' },
  ])('asks no Docker for $title', async (testCase) =>
  {
    const prepared = await prepareSpecRoute({ ...testCase, dockerFolderPath: null });

    expect(prepared).toEqual({
      route: { success: true, value: { route: { kind: 'native' }, isImageAbsent: false } },
      events: [],
    });
  });

  it('says nothing where the image is on the machine already', async () =>
  {
    const docker = await createSpecDocker('exit 0');
    const prepared = await prepareSpecRoute({
      host: SPEC_CONTAINER_HOST,
      target: 'x86_64-linux',
      dockerFolderPath: docker.folderPath,
    });

    expect(prepared).toEqual({
      route: { success: true, value: { route: containerRoute, isImageAbsent: false } },
      events: [],
    });
  });

  it('says that a first run downloads the image, and lets it', async () =>
  {
    const docker = await createSpecDocker('exit 1');
    const prepared = await prepareSpecRoute({
      host: SPEC_CONTAINER_HOST,
      target: 'x86_64-linux',
      dockerFolderPath: docker.folderPath,
    });

    expect(prepared.route).toEqual({ success: true, value: { route: containerRoute, isImageAbsent: true } });
    expect(listSpecNoticeTexts(prepared.events)).toEqual([
      `bell x runs the program in Docker, which first downloads the image ${compilerImage.reference}, once for this machine.`,
    ]);
  });

  it('announces no download of the image offline', async () =>
  {
    const docker = await createSpecDocker('exit 1');
    const prepared = await prepareSpecRoute({
      host: SPEC_CONTAINER_HOST,
      target: 'x86_64-linux',
      dockerFolderPath: docker.folderPath,
      isOffline: true,
    });

    expect(prepared).toEqual({
      route: { success: true, value: { route: containerRoute, isImageAbsent: true } },
      events: [],
    });
  });

  it('answers the fault of a machine without Docker', async () =>
  {
    const prepared = await prepareSpecRoute({
      host: SPEC_CONTAINER_HOST,
      target: 'x86_64-linux',
      dockerFolderPath: null,
    });

    expect(getSpecError(prepared.route).code).toBe('docker-not-found');
    expect(prepared.events).toEqual([]);
  });

  it('answers the fault of an engine that stops before it is asked for the image', async () =>
  {
    const docker = await createSpecDocker('kill -KILL $$');
    const prepared = await prepareSpecRoute({
      host: SPEC_CONTAINER_HOST,
      target: 'x86_64-linux',
      dockerFolderPath: docker.folderPath,
    });

    expect(getSpecError(prepared.route).code).toBe('docker-not-running');
    expect(prepared.events).toEqual([]);
  });
});

// Runs a program that ends with the exit code, whichever way it runs.
const runSpecBuiltProgram = async (
  route: ProgramRoute,
  exitCode: number,
): Promise<{ end: BellResult<UnboundedProcessEnd>; events: CommandEvent[]; }> =>
{
  const events: CommandEvent[] = [];
  const docker = await createSpecDocker(`[ "$1" = run ] && exit ${exitCode}; exit 1`);
  const folderPath = await createTemporaryFolder();
  const context = buildSpecCommandContextFromFetch({
    cwd: folderPath,
    env: { PATH: `${docker.folderPath}:/usr/bin:/bin` },
    fetch: () => Promise.reject(new Error('A run needs no request.')),
    host: route.kind === 'native' ? SPEC_SUPPORTED_HOST : SPEC_CONTAINER_HOST,
    report: (event) =>
    {
      events.push(event);
    },
  });
  const end = await runBuiltProgram({
    context: context,
    commandText: 'bell x',
    route: route,
    folderPath: folderPath,
    packageName: toSpecName('acme__http'),
    target: 'x86_64-linux',
    programPath: join(await createSpecProgram('http', `exit ${exitCode}`), 'http'),
    programArguments: [],
  });

  return { end: end, events: events };
};

describe('runBuiltProgram', () =>
{
  it('says what the processor lacks where a program in Docker ends with 132, and passes the status on', async () =>
  {
    const { end, events } = await runSpecBuiltProgram(containerRoute, 132);

    expect(end).toEqual({ success: true, value: { kind: 'exited', exitCode: 132 } });
    expect(listSpecNoticeTexts(events)).toEqual([
      'In the container, the program stopped on an instruction the emulated x86-64 CPU lacks, most likely AVX2. Turn on Rosetta for x86-64/amd64 emulation in Docker Desktop on macOS 15 or later, then run `bell x` again; otherwise run `bell x` on an x86-64 Linux machine with AVX2.',
    ]);
  });

  it.each<{ title: string; route: ProgramRoute; exitCode: number; }>([
    { title: '132 of a program this machine runs itself', route: { kind: 'native' }, exitCode: 132 },
    { title: 'another status in Docker', route: containerRoute, exitCode: 3 },
  ])('says nothing for $title', async (testCase) =>
  {
    expect(await runSpecBuiltProgram(testCase.route, testCase.exitCode)).toEqual({
      end: { success: true, value: { kind: 'exited', exitCode: testCase.exitCode } },
      events: [],
    });
  });
});
