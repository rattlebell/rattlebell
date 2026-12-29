import { mkdir, symlink } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { ChildProcessTimeout } from '@rattlebell/child-process/child-process';

import type { DockerRun } from './run.ts';

import { runInterruptibly } from '@rattlebell/child-process/interrupt';
import { createSpecProgram } from '@rattlebell/child-process/program.fixtures';

import { createSpecDocker, loadSpecDockerCalls } from '../../testing/docker.ts';
import { createTemporaryFolder } from '../../testing/temporary-folder.ts';
import {
  DOCKER_PROBE_TIMEOUT_MS,
  loadMounts,
  openDockerEngine,
  probeDockerEngine,
  probeDockerImage,
  pullDockerImage,
  runDockerContainer,
} from './client.ts';
import { isolatedDockerReach } from './run.ts';

const CONTAINER_NAME = 'rattlebell-spec';
const REMOVE_CALL = `rm --force ${CONTAINER_NAME}`;

type SpecContainerRun = {
  end: Awaited<ReturnType<typeof runDockerContainer>>;
  stdoutLines: string[];
  stderrLines: string[];
};

const runSpecContainer = async (params: {
  dockerFolderPath: string;
  timeout?: ChildProcessTimeout;
  onLine?: () => void;
}): Promise<SpecContainerRun> =>
{
  const stdoutLines: string[] = [];
  const stderrLines: string[] = [];
  const run: DockerRun = {
    image: 'example.com/image',
    imagePull: 'missing',
    containerName: CONTAINER_NAME,
    user: { userId: 1000, groupId: 1000 },
    env: {},
    // Of the container alone, so the docker client may not start in it.
    folderPath: '/rattlebell/spec',
    mounts: [],
    reach: isolatedDockerReach,
    command: ['/bin/tool'],
  };

  const end = await runDockerContainer({
    run: run,
    commandText: 'bell check',
    platform: 'linux',
    folderPath: await createTemporaryFolder(),
    // No folder of the system, which may hold a real docker.
    env: { PATH: params.dockerFolderPath },
    timeout: params.timeout ?? null,
    onLine: (stream, line) =>
    {
      const lines = stream === 'stdout' ? stdoutLines : stderrLines;

      lines.push(line);
      params.onLine?.();
    },
  });

  return { end: end, stdoutLines: stdoutLines, stderrLines: stderrLines };
};

// The subcommand of each call, and of a removal the whole call.
const loadSpecCalls = async (callsPath: string): Promise<string[]> =>
{
  return (await loadSpecDockerCalls(callsPath)).map((call) =>
  {
    return call.startsWith('run ') ? 'run' : call;
  });
};

describe('probeDockerEngine', () =>
{
  it('returns null when the engine answers', async () =>
  {
    const docker = await createSpecDocker('exit 1');

    const result = await probeDockerEngine({
      commandText: 'bell check',
      platform: 'linux',
      folderPath: docker.folderPath,
      env: { PATH: docker.folderPath },
      timeoutMs: DOCKER_PROBE_TIMEOUT_MS,
    });

    expect(result).toEqual({ answered: true, fault: null });
    expect(await loadSpecCalls(docker.callsPath)).toEqual(['version --format {{.Server.Os}}']);
  });

  it('answers docker-not-running for an engine that runs containers of Windows', async () =>
  {
    const dockerFolderPath = await createSpecProgram('docker', 'echo windows');

    const { fault, answered } = await probeDockerEngine({
      commandText: 'bell check',
      platform: 'win32',
      folderPath: dockerFolderPath,
      env: { PATH: dockerFolderPath },
      timeoutMs: DOCKER_PROBE_TIMEOUT_MS,
    });

    expect(answered).toBe(true);
    expect(fault?.code).toBe('docker-not-running');
    expect(fault?.fix).toContain('docker desktop engine use linux');
  });

  it('answers docker-not-found when the PATH holds no docker', async () =>
  {
    const emptyFolderPath = await createTemporaryFolder();

    const { fault, answered } = await probeDockerEngine({
      commandText: 'bell check',
      platform: 'linux',
      folderPath: emptyFolderPath,
      env: { PATH: emptyFolderPath },
      timeoutMs: DOCKER_PROBE_TIMEOUT_MS,
    });

    expect(answered).toBe(false);
    expect(fault?.code).toBe('docker-not-found');
    expect(fault?.fix).toContain('bell check');
  });
});

describe('probeDockerImage', () =>
{
  it.each([
    { kind: 'present', title: 'an image on the machine', script: 'exit 0' },
    { kind: 'missing', title: 'one that is not', script: 'exit 1' },
  ])('answers $kind for $title, and asks for that image alone', async (testCase) =>
  {
    const docker = await createSpecDocker(testCase.script);

    const state = await probeDockerImage({
      image: 'example.com/image',
      commandText: 'bell run serve',
      platform: 'linux',
      folderPath: docker.folderPath,
      env: { PATH: docker.folderPath },
      timeoutMs: DOCKER_PROBE_TIMEOUT_MS,
    });

    expect(state).toEqual({ kind: testCase.kind });
    expect(await loadSpecCalls(docker.callsPath)).toEqual(['image inspect --format {{.Id}} example.com/image']);
  });
});

describe('pullDockerImage', () =>
{
  const pullSpecImage = (dockerFolderPath: string): ReturnType<typeof pullDockerImage> =>
  {
    return pullDockerImage({
      image: 'example.com/image',
      commandText: 'bell fetch',
      platform: 'linux',
      folderPath: dockerFolderPath,
      env: { PATH: dockerFolderPath },
    });
  };

  it('downloads the image for the platform of the compiler', async () =>
  {
    const docker = await createSpecDocker('exit 0');

    expect(await pullSpecImage(docker.folderPath)).toBeNull();
    expect(await loadSpecCalls(docker.callsPath)).toEqual(['pull --platform linux/amd64 example.com/image']);
  });

  it('answers what Docker says of a download that failed', async () =>
  {
    const docker = await createSpecDocker('echo "Pulling"; echo "no space left on device" >&2; exit 1');

    const fault = await pullSpecImage(docker.folderPath);

    expect(fault?.code).toBe('docker-run-failed');
    expect(fault?.message).toContain('Docker says: no space left on device');
    expect(fault?.message).not.toContain('Pulling');
  });

  it('answers docker-not-found when the PATH holds no docker', async () =>
  {
    expect((await pullSpecImage(await createTemporaryFolder()))?.code).toBe('docker-not-found');
  });
});

describe('openDockerEngine', () =>
{
  it.each([
    { script: '[ "$*" = "-a Docker" ]', isOpening: true },
    { script: 'exit 1', isOpening: false },
  ])('answers $isOpening for the script $script in the place of open', async (testCase) =>
  {
    const folderPath = await createSpecProgram('open', testCase.script);

    expect(
      await openDockerEngine({
        folderPath: folderPath,
        env: { PATH: folderPath },
        command: ['open', '-a', 'Docker'],
        timeoutMs: DOCKER_PROBE_TIMEOUT_MS,
      }),
    ).toBe(testCase.isOpening);
  });
});

describe('loadMounts', () =>
{
  it('takes the real path of a link as the source, and keeps a volume, the paths in the container, and the order', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const targetPath = join(folderPath, 'target');
    const linkPath = join(folderPath, 'link');

    await mkdir(targetPath);
    await symlink(targetPath, linkPath);

    const mounts = await loadMounts([
      { kind: 'path', path: linkPath, containerPath: linkPath, isReadOnly: true },
      { kind: 'volume', volumeName: 'spec-toolchain', containerPath: '/rattlebell/toolchain', isReadOnly: true },
      { kind: 'path', path: folderPath, containerPath: '/rattlebell/work', isReadOnly: false },
    ]);

    expect(mounts).toEqual({
      success: true,
      value: [
        { kind: 'bind', sourcePath: targetPath, containerPath: linkPath, isReadOnly: true },
        { kind: 'volume', volumeName: 'spec-toolchain', containerPath: '/rattlebell/toolchain', isReadOnly: true },
        { kind: 'bind', sourcePath: folderPath, containerPath: '/rattlebell/work', isReadOnly: false },
      ],
    });
  });

  it('answers file-system-failed naming a folder that is missing', async () =>
  {
    const missingPath = join(await createTemporaryFolder(), 'missing');

    const mounts = await loadMounts([
      { kind: 'path', path: missingPath, containerPath: '/rattlebell/work', isReadOnly: true },
    ]);

    expect(mounts).toMatchObject({ success: false, error: { code: 'file-system-failed' } });
    expect(mounts.success ? '' : mounts.error.message).toContain(missingPath);
  });
});

describe('runDockerContainer', () =>
{
  it('reports every line of both streams', async () =>
  {
    const docker = await createSpecDocker(`echo 'out one'
echo 'error one' >&2
echo 'out two'
echo 'error two' >&2
exit 3`);

    const result = await runSpecContainer({ dockerFolderPath: docker.folderPath });

    expect(result).toEqual({
      end: { success: true, value: { kind: 'exited', exitCode: 3 } },
      stdoutLines: ['out one', 'out two'],
      stderrLines: ['error one', 'error two'],
    });
  });

  it('removes a container of the name before the run, and not after a client that exited', async () =>
  {
    const docker = await createSpecDocker('exit 137');

    const result = await runSpecContainer({ dockerFolderPath: docker.folderPath });

    expect(result.end).toEqual({ success: true, value: { kind: 'exited', exitCode: 137 } });
    expect(await loadSpecCalls(docker.callsPath)).toEqual([REMOVE_CALL, 'run']);
  });

  it('removes the container again after a timeout', async () =>
  {
    const docker = await createSpecDocker('exec /bin/sleep 30');

    const result = await runSpecContainer({
      dockerFolderPath: docker.folderPath,
      timeout: { afterMs: 1000, graceMs: 200 },
    });

    expect(result.end).toEqual({ success: true, value: { kind: 'timed-out', exitCode: null } });
    expect(await loadSpecCalls(docker.callsPath)).toEqual([REMOVE_CALL, 'run', REMOVE_CALL]);
  });

  it('removes nothing after a timeout whose client exited by itself within the grace', async () =>
  {
    const docker = await createSpecDocker(`trap 'kill $pid; exit 3' INT
/bin/sleep 30 > /dev/null 2>&1 &
pid=$!
wait $pid`);

    const result = await runSpecContainer({
      dockerFolderPath: docker.folderPath,
      timeout: { afterMs: 1000, graceMs: 10_000 },
    });

    expect(result.end).toEqual({ success: true, value: { kind: 'timed-out', exitCode: 3 } });
    expect(await loadSpecCalls(docker.callsPath)).toEqual([REMOVE_CALL, 'run']);
  });

  it('removes the container again after a signal ended the client', async () =>
  {
    const docker = await createSpecDocker('kill -KILL $$');

    const result = await runSpecContainer({ dockerFolderPath: docker.folderPath });

    expect(result.end).toEqual({ success: true, value: { kind: 'killed', signal: 'SIGKILL' } });
    expect(await loadSpecCalls(docker.callsPath)).toEqual([REMOVE_CALL, 'run', REMOVE_CALL]);
  });

  it.each(['SIGTERM', 'SIGHUP'] as const)('hands %s to Docker and removes the container', async (signal) =>
  {
    const listeners = process.listenerCount(signal);
    const docker = await createSpecDocker('echo ready; exec /bin/sleep 1');

    const result = await runSpecContainer({
      dockerFolderPath: docker.folderPath,
      onLine: () =>
      {
        process.emit(signal, signal);
      },
    });

    expect(result.end).toEqual({ success: true, value: { kind: 'killed', signal: signal } });
    expect(await loadSpecCalls(docker.callsPath)).toEqual([REMOVE_CALL, 'run', REMOVE_CALL]);
    expect(process.listenerCount(signal)).toBe(listeners);
  });

  it('removes the container again after an interrupt of the scope the run belongs to', async () =>
  {
    const abortController = new AbortController();
    const docker = await createSpecDocker('echo started; exec /bin/sleep 30');

    const result = await runInterruptibly(abortController.signal, () =>
    {
      return runSpecContainer({
        dockerFolderPath: docker.folderPath,
        onLine: () =>
        {
          abortController.abort();
        },
      });
    });

    expect(result.end).toEqual({ success: true, value: { kind: 'killed', signal: 'SIGINT' } });
    expect(await loadSpecCalls(docker.callsPath)).toEqual([REMOVE_CALL, 'run', REMOVE_CALL]);
  });

  it('removes the container again after a third SIGINT made the client exit without it', async () =>
  {
    const docker = await createSpecDocker(`echo 'got 3 SIGTERM/SIGINTs, forcefully exiting' >&2
exit 1`);

    const result = await runSpecContainer({ dockerFolderPath: docker.folderPath });

    expect(result.end).toEqual({ success: true, value: { kind: 'killed', signal: 'SIGINT' } });
    expect(await loadSpecCalls(docker.callsPath)).toEqual([REMOVE_CALL, 'run', REMOVE_CALL]);
  });

  it.each([
    { line: '[FATAL tini (7)] exec /bin/tool failed: Exec format error', exitCode: 1 },
    { line: '[FATAL tini (7)] exec /bin/tool failed: No such file or directory', exitCode: 127 },
  ])('answers host-unsupported after "$line" on stderr, and reports it', async ({ line, exitCode }) =>
  {
    const docker = await createSpecDocker(`echo '${line}' >&2
exit ${exitCode}`);

    const result = await runSpecContainer({ dockerFolderPath: docker.folderPath });

    expect(result.end).toMatchObject({ success: false, error: { code: 'host-unsupported' } });
    expect(result.stderrLines).toEqual([line]);
  });

  it('takes an exec format error on stdout for output of the program', async () =>
  {
    const docker = await createSpecDocker(`echo 'exec /bin/tool: exec format error'
exit 1`);

    const result = await runSpecContainer({ dockerFolderPath: docker.folderPath });

    expect(result.end).toEqual({ success: true, value: { kind: 'exited', exitCode: 1 } });
  });

  it('answers docker-not-found when docker is missing at the run', async () =>
  {
    const result = await runSpecContainer({ dockerFolderPath: '/nowhere' });

    expect(result.end).toMatchObject({ success: false, error: { code: 'docker-not-found' } });
    expect(result.stderrLines).toEqual([]);
  });

  it('reports the stderr of a removal that fails and runs the container all the same', async () =>
  {
    const dockerFolderPath = await createSpecProgram(
      'docker',
      `if [ "$1" = rm ]
then
  echo 'removal output'
  echo 'cannot remove the container' >&2
  exit 1
fi
echo 'ran'
`,
    );

    const result = await runSpecContainer({ dockerFolderPath: dockerFolderPath });

    expect(result).toEqual({
      end: { success: true, value: { kind: 'exited', exitCode: 0 } },
      stdoutLines: ['ran'],
      stderrLines: ['cannot remove the container'],
    });
  });

  it('starts no run after a SIGINT during the removal, though the docker client catches it', async () =>
  {
    const listenerCount = process.listenerCount('SIGINT');
    const dockerFolderPath = await createSpecProgram(
      'docker',
      `printf '%s\\n' "$*" >> "\${0%/*}/calls"
if [ "$1" = rm ]
then
  trap 'kill $pid; exit 1' INT
  /bin/sleep 30 > /dev/null 2>&1 &
  pid=$!
  kill -INT $PPID
  wait $pid
fi
`,
    );

    const result = await runSpecContainer({ dockerFolderPath: dockerFolderPath });

    expect(result.end).toEqual({ success: true, value: { kind: 'killed', signal: 'SIGINT' } });
    expect(await loadSpecCalls(join(dockerFolderPath, 'calls'))).toEqual([REMOVE_CALL]);
    expect(process.listenerCount('SIGINT')).toBe(listenerCount);
  });
});
