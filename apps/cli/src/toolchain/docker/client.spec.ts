import { mkdir, readFile, realpath, symlink } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { ChildProcessTimeout } from '@rattlebell/child-process/child-process';

import type { DockerRun } from './run.ts';

import { createSpecProgram } from '@rattlebell/child-process/program.fixtures';

import { createSpecDocker } from '../../testing/docker.ts';
import { createTemporaryFolder } from '../../testing/temporary-folder.ts';
import { findDockerFault, loadBindMounts, runDockerContainer } from './client.ts';

const CONTAINER_NAME = 'rattlebell-spec';
const REMOVE_CALL = `rm --force ${CONTAINER_NAME}`;

type SpecContainerRun = {
  end: Awaited<ReturnType<typeof runDockerContainer>>;
  stdoutLines: string[];
  stderrLines: string[];
};

const runSpecContainer = async (params: {
  dockerFolderPath: string;
  containerName: string | null;
  timeout?: ChildProcessTimeout;
}): Promise<SpecContainerRun> =>
{
  const stdoutLines: string[] = [];
  const stderrLines: string[] = [];
  const run: DockerRun = {
    image: 'example.com/image',
    containerName: params.containerName,
    user: { userId: 1000, groupId: 1000 },
    network: 'none',
    env: {},
    folderPath: await createTemporaryFolder(),
    mounts: [],
    command: ['/bin/tool'],
  };

  const end = await runDockerContainer({
    run: run,
    commandText: 'bell check',
    programText: 'the tool',
    platform: 'linux',
    runFailedCode: 'docker-run-failed',
    // No folder of the system, which may hold a real docker.
    env: { PATH: params.dockerFolderPath },
    timeout: params.timeout ?? null,
    onLine: (stream, line) =>
    {
      const lines = stream === 'stdout' ? stdoutLines : stderrLines;

      lines.push(line);
    },
  });

  return { end: end, stdoutLines: stdoutLines, stderrLines: stderrLines };
};

// The subcommand of each call, and of a removal the whole call.
const loadSpecCalls = async (callsPath: string): Promise<string[]> =>
{
  const calls = (await readFile(callsPath, 'utf8')).trimEnd().split('\n');

  return calls.map((call) =>
  {
    return call.startsWith('run ') ? 'run' : call;
  });
};

describe('findDockerFault', () =>
{
  it('returns null when the engine answers', async () =>
  {
    const docker = await createSpecDocker('exit 1');

    const fault = await findDockerFault({
      commandText: 'bell check',
      folderPath: docker.folderPath,
      env: { PATH: docker.folderPath },
      timeout: null,
    });

    expect(fault).toBeNull();
    expect(await loadSpecCalls(docker.callsPath)).toEqual(['version --format {{.Server.Version}}']);
  });

  it('answers docker-not-found when the PATH holds no docker', async () =>
  {
    const emptyFolderPath = await createTemporaryFolder();

    const fault = await findDockerFault({
      commandText: 'bell check',
      folderPath: emptyFolderPath,
      env: { PATH: emptyFolderPath },
      timeout: null,
    });

    expect(fault?.code).toBe('docker-not-found');
    expect(fault?.message).toContain('bell check');
  });
});

describe('loadBindMounts', () =>
{
  it('takes the real path of a link as the source and keeps the path in the container', async () =>
  {
    const folderPath = await realpath(await createTemporaryFolder());
    const targetPath = join(folderPath, 'target');
    const linkPath = join(folderPath, 'link');

    await mkdir(targetPath);
    await symlink(targetPath, linkPath);

    const mounts = await loadBindMounts([
      { hostPath: linkPath, containerPath: linkPath, isReadOnly: true },
      { hostPath: folderPath, containerPath: '/work', isReadOnly: false },
    ]);

    expect(mounts).toEqual({
      success: true,
      value: [
        { kind: 'bind', source: targetPath, containerPath: linkPath, isReadOnly: true },
        { kind: 'bind', source: folderPath, containerPath: '/work', isReadOnly: false },
      ],
    });
  });

  it('answers file-system-failed naming a folder that is missing', async () =>
  {
    const missingPath = join(await createTemporaryFolder(), 'missing');

    const mounts = await loadBindMounts([{ hostPath: missingPath, containerPath: '/work', isReadOnly: true }]);

    expect(mounts).toMatchObject({ success: false, error: { code: 'file-system-failed' } });
    expect(mounts.success ? '' : mounts.error.message).toContain(missingPath);
  });
});

describe('runDockerContainer', () =>
{
  it('reports every line of both streams and removes nothing for a run without a name', async () =>
  {
    const docker = await createSpecDocker(`echo 'out one'
echo 'error one' >&2
echo 'out two'
echo 'error two' >&2
exit 3`);

    const result = await runSpecContainer({ dockerFolderPath: docker.folderPath, containerName: null });

    expect(result).toEqual({
      end: { success: true, value: { kind: 'exited', exitCode: 3 } },
      stdoutLines: ['out one', 'out two'],
      stderrLines: ['error one', 'error two'],
    });
    expect(await loadSpecCalls(docker.callsPath)).toEqual(['run']);
  });

  it('removes a container of the name before the run, and not after a client that exited', async () =>
  {
    const docker = await createSpecDocker('exit 137');

    const result = await runSpecContainer({ dockerFolderPath: docker.folderPath, containerName: CONTAINER_NAME });

    expect(result.end).toEqual({ success: true, value: { kind: 'exited', exitCode: 137 } });
    expect(await loadSpecCalls(docker.callsPath)).toEqual([REMOVE_CALL, 'run']);
  });

  it('removes the container again after a timeout', async () =>
  {
    const docker = await createSpecDocker('exec /bin/sleep 30');

    const result = await runSpecContainer({
      dockerFolderPath: docker.folderPath,
      containerName: CONTAINER_NAME,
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
      containerName: CONTAINER_NAME,
      timeout: { afterMs: 1000, graceMs: 10_000 },
    });

    expect(result.end).toEqual({ success: true, value: { kind: 'timed-out', exitCode: 3 } });
    expect(await loadSpecCalls(docker.callsPath)).toEqual([REMOVE_CALL, 'run']);
  });

  it('removes the container again after a signal ended the client', async () =>
  {
    const docker = await createSpecDocker('kill -KILL $$');

    const result = await runSpecContainer({ dockerFolderPath: docker.folderPath, containerName: CONTAINER_NAME });

    expect(result.end).toEqual({ success: true, value: { kind: 'killed', signal: 'SIGKILL' } });
    expect(await loadSpecCalls(docker.callsPath)).toEqual([REMOVE_CALL, 'run', REMOVE_CALL]);
  });

  it('removes the container again after a third SIGINT made the client exit without it', async () =>
  {
    const docker = await createSpecDocker(`echo 'got 3 SIGTERM/SIGINTs, forcefully exiting' >&2
exit 1`);

    const result = await runSpecContainer({ dockerFolderPath: docker.folderPath, containerName: CONTAINER_NAME });

    expect(result.end).toEqual({ success: true, value: { kind: 'killed', signal: 'SIGINT' } });
    expect(await loadSpecCalls(docker.callsPath)).toEqual([REMOVE_CALL, 'run', REMOVE_CALL]);
  });

  it('answers host-unsupported after an exec format error on stderr, and reports its line', async () =>
  {
    const line = '[FATAL tini (7)] exec /bin/tool failed: Exec format error';
    const docker = await createSpecDocker(`echo '${line}' >&2
exit 1`);

    const result = await runSpecContainer({ dockerFolderPath: docker.folderPath, containerName: null });

    expect(result.end).toMatchObject({ success: false, error: { code: 'host-unsupported' } });
    expect(result.stderrLines).toEqual([line]);
  });

  it('takes an exec format error on stdout for output of the program', async () =>
  {
    const docker = await createSpecDocker(`echo 'exec /bin/tool: exec format error'
exit 1`);

    const result = await runSpecContainer({ dockerFolderPath: docker.folderPath, containerName: null });

    expect(result.end).toEqual({ success: true, value: { kind: 'exited', exitCode: 1 } });
  });

  it('answers docker-not-found when docker is missing at the run', async () =>
  {
    const result = await runSpecContainer({ dockerFolderPath: '/nowhere', containerName: CONTAINER_NAME });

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

    const result = await runSpecContainer({ dockerFolderPath: dockerFolderPath, containerName: CONTAINER_NAME });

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

    const result = await runSpecContainer({ dockerFolderPath: dockerFolderPath, containerName: CONTAINER_NAME });

    expect(result.end).toEqual({ success: true, value: { kind: 'killed', signal: 'SIGINT' } });
    expect(await loadSpecCalls(join(dockerFolderPath, 'calls'))).toEqual([REMOVE_CALL]);
    expect(process.listenerCount('SIGINT')).toBe(listenerCount);
  });
});
