import { describe, expect, it } from 'vitest';

import type { CompilerTarget } from '@rattlebell/contract/compilers';
import type { BellResult } from '@rattlebell/contract/errors';

import type { CommandContext, CommandEvent } from '../command.ts';
import type { ProgramRoute } from './host.ts';

import { getSpecError } from '../testing/bell-result.ts';
import {
  buildSpecCommandContextFromFetch,
  listSpecNoticeTexts,
  SPEC_CONTAINER_HOST,
  SPEC_SUPPORTED_HOST,
} from '../testing/command-context.ts';
import { createSpecDocker } from '../testing/docker.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { compilerImage } from './compiler-image.ts';
import { prepareProgramRoute } from './program-run.ts';

type PreparedRoute = {
  route: BellResult<ProgramRoute>;
  events: CommandEvent[];
};

const containerRoute: ProgramRoute = {
  kind: 'container',
  user: { userId: 501, groupId: 20 },
  imagePull: 'missing',
};

const prepareSpecRoute = async (params: {
  host: CommandContext['host'];
  target: CompilerTarget;
  // Of the folder that holds `docker`; null for a machine without one.
  dockerFolderPath: string | null;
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
    context: context,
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

    expect(prepared).toEqual({ route: { success: true, value: { kind: 'native' } }, events: [] });
  });

  it('says nothing where the image is on the machine already', async () =>
  {
    const docker = await createSpecDocker('exit 0');
    const prepared = await prepareSpecRoute({
      host: SPEC_CONTAINER_HOST,
      target: 'x86_64-linux',
      dockerFolderPath: docker.folderPath,
    });

    expect(prepared).toEqual({ route: { success: true, value: containerRoute }, events: [] });
  });

  it('says that a first run downloads the image, and lets it', async () =>
  {
    const docker = await createSpecDocker('exit 1');
    const prepared = await prepareSpecRoute({
      host: SPEC_CONTAINER_HOST,
      target: 'x86_64-linux',
      dockerFolderPath: docker.folderPath,
    });

    expect(prepared.route).toEqual({ success: true, value: containerRoute });
    expect(listSpecNoticeTexts(prepared.events)).toEqual([
      `bell x runs the program in Docker, which first downloads the image ${compilerImage.reference}, once for this machine.`,
    ]);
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
