import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join, sep } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { BellError } from '@rattlebell/contract/errors';

import type { SpecDocker } from '../../testing/docker.ts';
import type { ImagePull } from '../host.ts';

import { createSpecProgram } from '@rattlebell/child-process/program.fixtures';

import { runInClaimedFolder } from '../../lib/folder-claim.ts';
import {
  addSpecDockerVolumes,
  createSpecDocker,
  listSpecDockerVolumes,
  loadSpecDockerCalls,
} from '../../testing/docker.ts';
import { createTemporaryFolder } from '../../testing/temporary-folder.ts';
import { buildToolchainVolumeNames, prepareToolchainVolume } from './toolchain-volume.ts';

const IMAGE = 'example.com/image@sha256:abc';
const LIST_CALL = 'volume ls --quiet --filter label=com.rattlebell.toolchain';

// A toolchain in a store, alone in its parent folder.
const createSpecToolchain = async (): Promise<{ storeFolderPath: string; folderPath: string; }> =>
{
  const storeFolderPath = await createTemporaryFolder();
  const folderPath = join(storeFolderPath, 'digest');

  await mkdir(folderPath);
  await writeFile(join(folderPath, 'rattle'), 'a program');

  return { storeFolderPath: storeFolderPath, folderPath: folderPath };
};

type SpecPreparation = {
  error: BellError | null;
  copyCount: number;
};

const prepareSpecVolume = async (params: {
  dockerFolderPath: string;
  toolchainFolderPath: string;
  imagePull?: ImagePull;
}): Promise<SpecPreparation> =>
{
  let copyCount = 0;
  const error = await prepareToolchainVolume({
    commandText: 'bell build',
    platform: 'win32',
    folderPath: params.dockerFolderPath,
    // No folder of the system, which may hold a real docker.
    env: { PATH: params.dockerFolderPath },
    toolchainFolderPath: params.toolchainFolderPath,
    image: IMAGE,
    imagePull: params.imagePull ?? 'missing',
    reportCopy: () =>
    {
      copyCount += 1;
    },
    onLine: () => undefined,
  });

  return { error: error, copyCount: copyCount };
};

const listCopyCalls = (toolchainFolderPath: string): string[] =>
{
  const names = buildToolchainVolumeNames(toolchainFolderPath);
  const containerName = `${names.toolchain}-copy`;
  const createCall = `volume create --label com.rattlebell.toolchain=${toolchainFolderPath}`;

  return [
    `rm --force ${containerName}`,
    `volume rm --force ${names.whole} ${names.toolchain}`,
    `${createCall} ${names.toolchain}`,
    `create --name ${containerName} --quiet --platform linux/amd64 --network none --mount type=volume,source=${names.toolchain},target=/rattlebell/toolchain ${IMAGE}`,
    `cp ${toolchainFolderPath}${sep}. ${containerName}:/rattlebell/toolchain/`,
    `rm --force ${containerName}`,
    `${createCall} ${names.whole}`,
  ];
};

const listLastCalls = async (docker: SpecDocker, count: number): Promise<string[]> =>
{
  return (await loadSpecDockerCalls(docker.callsPath)).slice(-count);
};

describe('buildToolchainVolumeNames', () =>
{
  it('names the volumes of each folder apart from those of another', () =>
  {
    const names = buildToolchainVolumeNames('D:\\bell\\compilers\\one');

    expect(names.toolchain).toMatch(/^rattlebell-toolchain-[0-9a-f]{12}$/u);
    expect(names.whole).toBe(`${names.toolchain}-whole`);
    expect(buildToolchainVolumeNames('D:\\bell\\compilers\\two').toolchain).not.toBe(names.toolchain);
  });
});

describe('prepareToolchainVolume', () =>
{
  it('copies the toolchain into a new volume, then marks it as whole, and leaves the store as it was', async () =>
  {
    const toolchain = await createSpecToolchain();
    const names = buildToolchainVolumeNames(toolchain.folderPath);
    // The claim stands beside the toolchain by now, so the volume and the toolchain hold none.
    const docker = await createSpecDocker(`[ "$1" = cp ] && echo "${toolchain.storeFolderPath}"/* >> "$folder/seen"
exit 0`);

    const preparation = await prepareSpecVolume({
      dockerFolderPath: docker.folderPath,
      toolchainFolderPath: toolchain.folderPath,
    });

    expect(preparation).toEqual({ error: null, copyCount: 1 });
    expect(await loadSpecDockerCalls(docker.callsPath)).toEqual([
      LIST_CALL,
      LIST_CALL,
      ...listCopyCalls(toolchain.folderPath),
    ]);
    expect(await listSpecDockerVolumes(docker)).toEqual([names.toolchain, names.whole]);
    expect(await readdir(toolchain.storeFolderPath)).toEqual(['digest']);
    expect(await readdir(toolchain.folderPath)).toEqual(['rattle']);
    expect(await loadSpecDockerCalls(join(docker.folderPath, 'seen'))).toEqual([
      expect.stringContaining(`${toolchain.folderPath}.claim-`),
    ]);
  });

  it('only looks where both volumes stand', async () =>
  {
    const toolchain = await createSpecToolchain();
    const names = buildToolchainVolumeNames(toolchain.folderPath);
    const docker = await createSpecDocker('exit 1');

    await addSpecDockerVolumes(docker, [names.toolchain, names.whole]);

    expect(
      await prepareSpecVolume({ dockerFolderPath: docker.folderPath, toolchainFolderPath: toolchain.folderPath }),
    ).toEqual({ error: null, copyCount: 0 });
    expect(await loadSpecDockerCalls(docker.callsPath)).toEqual([LIST_CALL]);
  });

  it.each([
    { title: 'the volume alone, which may hold a part', toVolumeNames: (name: string) => [name] },
    { title: 'the mark alone', toVolumeNames: (name: string) => [`${name}-whole`] },
    { title: 'a longer name that begins as the mark', toVolumeNames: (name: string) => [name, `${name}-whole-2`] },
  ])('copies anew where Docker holds $title', async (testCase) =>
  {
    const toolchain = await createSpecToolchain();
    const names = buildToolchainVolumeNames(toolchain.folderPath);
    const docker = await createSpecDocker('exit 0');

    await addSpecDockerVolumes(docker, testCase.toVolumeNames(names.toolchain));

    expect(
      await prepareSpecVolume({ dockerFolderPath: docker.folderPath, toolchainFolderPath: toolchain.folderPath }),
    ).toEqual({ error: null, copyCount: 1 });
    expect(await listLastCalls(docker, 7)).toEqual(listCopyCalls(toolchain.folderPath));
  });

  it('keeps Docker from downloading the image where the run may not', async () =>
  {
    const docker = await createSpecDocker('exit 0');

    await prepareSpecVolume({
      dockerFolderPath: docker.folderPath,
      toolchainFolderPath: (await createSpecToolchain()).folderPath,
      imagePull: 'never',
    });

    expect(await loadSpecDockerCalls(docker.callsPath)).toContainEqual(
      expect.stringMatching(/^create .* --pull never .*$/u),
    );
  });

  it.each([
    { title: 'the copy', command: 'cp', dockerCommandText: 'docker cp' },
    { title: 'the container', command: 'create', dockerCommandText: 'docker create' },
  ])('answers what Docker says where $title fails, and leaves no volume', async (testCase) =>
  {
    const toolchain = await createSpecToolchain();
    const names = buildToolchainVolumeNames(toolchain.folderPath);
    const docker = await createSpecDocker(
      `[ "$1" = ${testCase.command} ] && { echo 'no space left on device' >&2; exit 1; }; exit 0`,
    );

    const { error } = await prepareSpecVolume({
      dockerFolderPath: docker.folderPath,
      toolchainFolderPath: toolchain.folderPath,
    });

    expect(error).toEqual({
      code: 'docker-run-failed',
      message:
        `Docker could not copy the toolchain into a volume: \`${testCase.dockerCommandText}\` exited with the code 1. Docker says: no space left on device`,
      fix:
        'Mend what Docker names, such as a full disk of Docker, or the network where it downloads its image, then run `bell build` again.',
    });
    expect(await listSpecDockerVolumes(docker)).toEqual([]);
    expect(await listLastCalls(docker, 2)).toEqual([
      `rm --force ${names.toolchain}-copy`,
      `volume rm --force ${names.whole} ${names.toolchain}`,
    ]);
    expect(await readdir(toolchain.storeFolderPath)).toEqual(['digest']);
  });

  it('ends at a SIGINT during the copy, also where the docker client exits well, and leaves no volume', async () =>
  {
    const listenerCount = process.listenerCount('SIGINT');
    const toolchain = await createSpecToolchain();
    const docker = await createSpecDocker(`[ "$1" = cp ] && { trap 'exit 0' INT; kill -INT $PPID; /bin/sleep 1; }
exit 0`);

    const { error } = await prepareSpecVolume({
      dockerFolderPath: docker.folderPath,
      toolchainFolderPath: toolchain.folderPath,
    });

    expect(error).toEqual({
      code: 'docker-run-failed',
      message: 'Docker could not copy the toolchain into a volume: `docker cp` was killed by the signal SIGINT.',
      fix: 'Run `bell build` again.',
    });
    expect(await listSpecDockerVolumes(docker)).toEqual([]);
    expect(await readdir(toolchain.storeFolderPath)).toEqual(['digest']);
    expect(process.listenerCount('SIGINT')).toBe(listenerCount);
  });

  it('names the process that copies the same toolchain, and touches nothing of it', async () =>
  {
    const toolchain = await createSpecToolchain();
    const docker = await createSpecDocker('exit 0');
    let error: BellError | null = null;

    await runInClaimedFolder({
      folderPath: toolchain.folderPath,
      held: { code: 'toolchain-busy', holderClause: 'The spec', rerunText: 'it' },
      run: async () =>
      {
        ({ error } = await prepareSpecVolume({
          dockerFolderPath: docker.folderPath,
          toolchainFolderPath: toolchain.folderPath,
        }));

        return { success: true, value: null };
      },
    });

    expect(error).toMatchObject({
      code: 'toolchain-busy',
      message: `Another bell copies the toolchain into its Docker volume, the process ${process.pid}.`,
      fix: expect.stringMatching(/^Wait until it has ended, then run `bell build` again\. /u) as unknown,
    });
    expect(await loadSpecDockerCalls(docker.callsPath)).toEqual([LIST_CALL]);
  });

  it('copies nothing where another bell ended its copy since the first look', async () =>
  {
    const toolchain = await createSpecToolchain();
    const names = buildToolchainVolumeNames(toolchain.folderPath);
    // Answers from the second look on that both volumes stand.
    const dockerFolderPath = await createSpecProgram(
      'docker',
      `folder="\${0%/*}"
[ -e "$folder/calls" ] && printf '%s\\n' '${names.toolchain}' '${names.whole}'
printf '%s\\n' "$*" >> "$folder/calls"`,
    );

    expect(await prepareSpecVolume({ dockerFolderPath: dockerFolderPath, toolchainFolderPath: toolchain.folderPath }))
      .toEqual({ error: null, copyCount: 0 });
    expect(await loadSpecDockerCalls(join(dockerFolderPath, 'calls'))).toEqual([LIST_CALL, LIST_CALL]);
  });

  it('answers docker-not-found where no docker is on the PATH', async () =>
  {
    const toolchain = await createSpecToolchain();

    const { error } = await prepareSpecVolume({
      dockerFolderPath: await createTemporaryFolder(),
      toolchainFolderPath: toolchain.folderPath,
    });

    expect(error?.code).toBe('docker-not-found');
  });
});
