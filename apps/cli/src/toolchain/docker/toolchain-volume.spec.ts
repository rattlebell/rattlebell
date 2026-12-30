import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join, sep } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { BellError } from '@rattlebell/contract/errors';

import type { SpecDocker } from '../../testing/docker.ts';
import type { ImagePull } from '../host.ts';
import type { OpeningBound } from './start.ts';

import { runInterruptibly } from '@rattlebell/child-process/interrupt';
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

type SpecToolchain = {
  storeFolderPath: string;
  folderPath: string;
};

const fillSpecToolchain = async (folderPath: string): Promise<void> =>
{
  await mkdir(folderPath);
  await writeFile(join(folderPath, 'rattle'), 'a program');
};

// A toolchain in a store, alone in its parent folder.
const createSpecToolchain = async (): Promise<SpecToolchain> =>
{
  const storeFolderPath = await createTemporaryFolder();
  const folderPath = join(storeFolderPath, 'digest');

  await fillSpecToolchain(folderPath);

  return { storeFolderPath: storeFolderPath, folderPath: folderPath };
};

const loadIdentityLabel = async (toolchainFolderPath: string): Promise<string> =>
{
  const stats = await stat(toolchainFolderPath, { bigint: true });

  return `com.rattlebell.toolchain-identity=${stats.ino}-${stats.birthtimeNs}`;
};

const buildListCall = async (toolchainFolderPath: string): Promise<string> =>
{
  return `volume ls --quiet --filter label=${await loadIdentityLabel(toolchainFolderPath)}`;
};

type SpecPreparation = {
  error: BellError | null;
  copyCount: number;
};

const prepareSpecVolume = async (params: {
  dockerFolderPath: string;
  toolchainFolderPath: string;
  imagePull: ImagePull;
  openingBound?: OpeningBound;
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
    imagePull: params.imagePull,
    openingBound: params.openingBound ?? null,
    reportCopy: () =>
    {
      copyCount += 1;
    },
    onLine: () => undefined,
  });

  return { error: error, copyCount: copyCount };
};

type SpecVolume = {
  toolchain: SpecToolchain;
  names: ReturnType<typeof buildToolchainVolumeNames>;
  docker: SpecDocker;
  prepare: (imagePull?: ImagePull) => Promise<SpecPreparation>;
};

// A toolchain, and a docker that runs the script for the container and the copy and keeps no volume yet.
const setUpVolume = async (
  toRunScript: (toolchain: SpecToolchain) => string = () => 'exit 0',
): Promise<SpecVolume> =>
{
  const toolchain = await createSpecToolchain();
  const docker = await createSpecDocker(toRunScript(toolchain));

  return {
    toolchain: toolchain,
    names: buildToolchainVolumeNames(toolchain.folderPath),
    docker: docker,
    prepare: (imagePull = 'missing') =>
    {
      return prepareSpecVolume({
        dockerFolderPath: docker.folderPath,
        toolchainFolderPath: toolchain.folderPath,
        imagePull: imagePull,
      });
    },
  };
};

const listCopyCalls = async (toolchainFolderPath: string): Promise<string[]> =>
{
  const names = buildToolchainVolumeNames(toolchainFolderPath);
  const containerName = `${names.toolchain}-copy`;
  const identityLabel = await loadIdentityLabel(toolchainFolderPath);
  const createCall = `volume create --label com.rattlebell.toolchain=${toolchainFolderPath} --label ${identityLabel}`;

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
    // The claim stands beside the toolchain by now, so the volume and the toolchain hold none.
    const { toolchain, names, docker, prepare } = await setUpVolume(({ storeFolderPath }) =>
    {
      return `[ "$1" = cp ] && echo "${storeFolderPath}"/* >> "$folder/seen"
exit 0`;
    });

    expect(await prepare()).toEqual({ error: null, copyCount: 1 });

    const listCall = await buildListCall(toolchain.folderPath);

    expect(await loadSpecDockerCalls(docker.callsPath)).toEqual([
      listCall,
      listCall,
      ...await listCopyCalls(toolchain.folderPath),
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
    const { toolchain, names, docker, prepare } = await setUpVolume(() => 'exit 1');

    await addSpecDockerVolumes(
      docker,
      [names.toolchain, names.whole],
      await loadIdentityLabel(toolchain.folderPath),
    );

    expect(await prepare()).toEqual({ error: null, copyCount: 0 });
    expect(await loadSpecDockerCalls(docker.callsPath)).toEqual([await buildListCall(toolchain.folderPath)]);
  });

  it('copies anew where the toolchain was installed again at the same path, and then only looks', async () =>
  {
    const { toolchain, docker, prepare } = await setUpVolume();

    await prepare();
    await rm(toolchain.folderPath, { recursive: true });
    await fillSpecToolchain(toolchain.folderPath);

    expect(await prepare()).toEqual({ error: null, copyCount: 1 });
    expect(await listLastCalls(docker, 7)).toEqual(await listCopyCalls(toolchain.folderPath));
    expect(await prepare()).toEqual({ error: null, copyCount: 0 });
  });

  it('answers an error of the file system for a toolchain folder that is gone, and asks no Docker', async () =>
  {
    const { toolchain, docker, prepare } = await setUpVolume();

    await rm(toolchain.folderPath, { recursive: true });

    const { error } = await prepare();

    expect(error?.code).toBe('file-system-failed');
    expect(error?.message).toContain(toolchain.folderPath);
    await expect(loadSpecDockerCalls(docker.callsPath)).rejects.toThrow('ENOENT');
  });

  it.each([
    { title: 'the volume alone, which may hold a part', toVolumeNames: (name: string) => [name] },
    { title: 'the mark alone', toVolumeNames: (name: string) => [`${name}-whole`] },
    { title: 'a longer name that begins as the mark', toVolumeNames: (name: string) => [name, `${name}-whole-2`] },
  ])('copies anew where Docker holds $title', async (testCase) =>
  {
    const { toolchain, names, docker, prepare } = await setUpVolume();

    await addSpecDockerVolumes(
      docker,
      testCase.toVolumeNames(names.toolchain),
      await loadIdentityLabel(toolchain.folderPath),
    );

    expect(await prepare()).toEqual({ error: null, copyCount: 1 });
    expect(await listLastCalls(docker, 7)).toEqual(await listCopyCalls(toolchain.folderPath));
  });

  it('keeps Docker from downloading the image where the run may not', async () =>
  {
    const { docker, prepare } = await setUpVolume();

    await prepare('never');

    expect(await loadSpecDockerCalls(docker.callsPath)).toContainEqual(
      expect.stringMatching(/^create .* --pull never .*$/u),
    );
  });

  it.each([
    { title: 'the copy', command: 'cp', dockerCommandText: 'docker cp' },
    { title: 'the container', command: 'create', dockerCommandText: 'docker create' },
  ])('answers what Docker says where $title fails, and leaves no volume', async (testCase) =>
  {
    const { toolchain, names, docker, prepare } = await setUpVolume(() =>
    {
      return `[ "$1" = ${testCase.command} ] && { echo 'no space left on device' >&2; exit 1; }; exit 0`;
    });

    const { error } = await prepare();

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
    const { toolchain, docker, prepare } = await setUpVolume(() =>
    {
      return `[ "$1" = cp ] && { trap 'exit 0' INT; kill -INT $PPID; /bin/sleep 1; }
exit 0`;
    });

    const { error } = await prepare();

    expect(error).toEqual({
      code: 'docker-run-failed',
      message: 'Docker could not copy the toolchain into a volume: `docker cp` was killed by the signal SIGINT.',
      fix: 'Run `bell build` again.',
    });
    expect(await listSpecDockerVolumes(docker)).toEqual([]);
    expect(await readdir(toolchain.storeFolderPath)).toEqual(['digest']);
    expect(process.listenerCount('SIGINT')).toBe(listenerCount);
  });

  it('starts nothing where the interrupt of the command came before', async () =>
  {
    const { docker, prepare } = await setUpVolume();

    const { error, copyCount } = await runInterruptibly(AbortSignal.abort(), () => prepare());

    expect(error).toMatchObject({ code: 'docker-run-failed' });
    expect(copyCount).toBe(0);
    await expect(loadSpecDockerCalls(docker.callsPath)).rejects.toThrow('ENOENT');
  });

  it('ends the copy at an interrupt of the scope it belongs to, and starts nothing after it but its clean-up', async () =>
  {
    const abortController = new AbortController();
    const { toolchain, names, docker, prepare } = await setUpVolume(() =>
    {
      return `[ "$1" = cp ] && exec /bin/sleep 30
exit 0`;
    });
    const copyCall = `cp ${toolchain.folderPath}${sep}. ${names.toolchain}-copy:/rattlebell/toolchain/`;
    const preparation = runInterruptibly(abortController.signal, () => prepare());

    await expect.poll(() => loadSpecDockerCalls(docker.callsPath).catch(() => []), { timeout: 4000 }).toContain(
      copyCall,
    );
    abortController.abort();

    expect((await preparation).error).toMatchObject({ code: 'docker-run-failed', fix: 'Run `bell build` again.' });
    expect(await listLastCalls(docker, 3)).toEqual([
      copyCall,
      `rm --force ${names.toolchain}-copy`,
      `volume rm --force ${names.whole} ${names.toolchain}`,
    ]);
    expect(await listSpecDockerVolumes(docker)).toEqual([]);
    expect(await readdir(toolchain.storeFolderPath)).toEqual(['digest']);
  });

  it('names the process that copies the same toolchain, and touches nothing of it', async () =>
  {
    const { toolchain, docker, prepare } = await setUpVolume();
    let error: BellError | null = null;

    await runInClaimedFolder({
      folderPath: toolchain.folderPath,
      held: { code: 'toolchain-busy', holderClause: 'The spec', rerunText: 'it' },
      run: async () =>
      {
        ({ error } = await prepare());

        return { success: true, value: null };
      },
    });

    expect(error).toMatchObject({
      code: 'toolchain-busy',
      message: `Another bell copies the toolchain into its Docker volume, the process ${process.pid}.`,
      fix: expect.stringMatching(/^Wait until it has ended, then run `bell build` again\. /u) as unknown,
    });
    expect(await loadSpecDockerCalls(docker.callsPath)).toEqual([await buildListCall(toolchain.folderPath)]);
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

    const preparation = await prepareSpecVolume({
      dockerFolderPath: dockerFolderPath,
      toolchainFolderPath: toolchain.folderPath,
      imagePull: 'missing',
    });

    expect(preparation).toEqual({ error: null, copyCount: 0 });

    const listCall = await buildListCall(toolchain.folderPath);

    expect(await loadSpecDockerCalls(join(dockerFolderPath, 'calls'))).toEqual([listCall, listCall]);
  });

  it('gives the look at the volumes the time a bounded opening has left, and makes no copy after it', async () =>
  {
    const toolchain = await createSpecToolchain();
    const copyRefusal: BellError = { code: 'toolchain-not-installed', message: 'No copy.', fix: 'Copy it.' };
    const prepareWithin = async (leftSeconds: number, script: string): Promise<SpecPreparation> =>
    {
      return prepareSpecVolume({
        dockerFolderPath: await createSpecProgram('docker', script),
        toolchainFolderPath: toolchain.folderPath,
        imagePull: 'missing',
        openingBound: { getLeftSeconds: () => leftSeconds, copyRefusal: copyRefusal },
      });
    };

    expect(await prepareWithin(20, 'exit 0')).toEqual({ error: copyRefusal, copyCount: 0 });

    const startedAtMs = performance.now();
    const { error } = await prepareWithin(0.2, 'exec /bin/sleep 8');

    expect(performance.now() - startedAtMs).toBeLessThan(5000);
    expect(error?.code).toBe('docker-run-failed');
  });

  it('answers docker-not-found where no docker is on the PATH', async () =>
  {
    const toolchain = await createSpecToolchain();

    const { error } = await prepareSpecVolume({
      dockerFolderPath: await createTemporaryFolder(),
      toolchainFolderPath: toolchain.folderPath,
      imagePull: 'missing',
    });

    expect(error?.code).toBe('docker-not-found');
  });
});
