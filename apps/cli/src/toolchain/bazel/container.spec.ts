import { beforeEach, describe, expect, it } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';

import type { CommandEvent } from '../../command.ts';
import type { Bazel } from './bazel.ts';

import { createHash } from 'node:crypto';
import { mkdir, readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';

import { getSpecValue } from '../../testing/bell-result.ts';
import { createSpecDocker } from '../../testing/docker.ts';
import { SPEC_LOCKED_TOOLCHAIN } from '../../testing/project-crates.ts';
import { createTemporaryFolder } from '../../testing/temporary-folder.ts';
import { planDockerRun } from '../docker/run.ts';
import { buildBazelDockerRun, buildFileReadDockerRun } from './container-plan.ts';
import { createContainerBazel } from './container.ts';

const SPEC_USER = { userId: 501, groupId: 20 };

type SpecContainerBazel = {
  // The environment the Bazel holds and reads at each run.
  env: Record<string, string>;
  created: BellResult<Bazel>;
  events: CommandEvent[];
};

describe('createContainerBazel', () =>
{
  let treePath: string;
  let checkFolderPath: string;
  let workspaceFolderPath: string;

  beforeEach(async () =>
  {
    treePath = await createTemporaryFolder();
    checkFolderPath = await createTemporaryFolder();
    workspaceFolderPath = join(checkFolderPath, 'workspace');
    await mkdir(workspaceFolderPath);
  });

  const createSpecContainerBazel = async (pathVariable: string): Promise<SpecContainerBazel> =>
  {
    const events: CommandEvent[] = [];
    const env = { PATH: pathVariable };
    const created = await createContainerBazel({
      workspaceFolderPath: workspaceFolderPath,
      tree: { kind: 'in-store', folderPath: treePath, toolchain: SPEC_LOCKED_TOOLCHAIN },
      user: SPEC_USER,
      platform: 'darwin',
      env: env,
      timeout: null,
      commandText: 'bell check',
      report: (event) =>
      {
        events.push(event);
      },
    });

    return { env: env, created: created, events: events };
  };

  // The Bazel over a fake docker whose run is the script.
  const createSpecBazel = async (runScript: string): Promise<{
    env: Record<string, string>;
    bazel: Bazel;
    callsPath: string;
  }> =>
  {
    const docker = await createSpecDocker(runScript);
    const spec = await createSpecContainerBazel(`${docker.folderPath}:/usr/bin:/bin`);

    return { env: spec.env, bazel: getSpecValue(spec.created), callsPath: docker.callsPath };
  };

  it('answers docker-not-found without an activity when the PATH holds no docker', async () =>
  {
    const spec = await createSpecContainerBazel('/nowhere');

    expect(spec.created).toMatchObject({ success: false, error: { code: 'docker-not-found' } });
    expect(spec.events).toEqual([]);
  });

  it('reports one activity that names Docker and the download, and starts no container by itself', async () =>
  {
    const docker = await createSpecDocker('exit 0');
    const spec = await createSpecContainerBazel(`${docker.folderPath}:/usr/bin:/bin`);

    expect(spec.created.success).toBe(true);
    expect(spec.events).toEqual([
      { kind: 'activity', label: 'Starting a container of Docker; the first run downloads its image', progress: null },
    ]);
    expect(await readFile(docker.callsPath, 'utf8')).toBe('version --format {{.Server.Version}}\n');
  });

  it('runs a command of Bazel in the container of the workspace, with the tree read-only', async () =>
  {
    const spec = await createSpecBazel('echo out; exit 3');
    const lines: string[] = [];
    const end = await spec.bazel.run({
      command: ['bazel', 'build'],
      timeout: null,
      onLine: (stream, line) =>
      {
        lines.push(`${stream} ${line}`);
      },
    });
    const digest = createHash('sha256').update(workspaceFolderPath).digest('hex').slice(0, 12);
    const [, ...dockerArguments] = planDockerRun(buildBazelDockerRun({
      command: ['bazel', 'build'],
      containerName: `rattlebell-check-501-${digest}`,
      workspaceFolderPath: workspaceFolderPath,
      bindMounts: [
        { kind: 'bind', source: await realpath(treePath), containerPath: treePath, isReadOnly: true },
        { kind: 'bind', source: await realpath(checkFolderPath), containerPath: checkFolderPath, isReadOnly: false },
      ],
      user: SPEC_USER,
    }));
    const calls = (await readFile(spec.callsPath, 'utf8')).trimEnd().split('\n');

    expect(end).toEqual({ success: true, value: { kind: 'exited', exitCode: 3 } });
    expect(lines).toEqual(['stdout out']);
    expect(calls.at(-1)).toBe(dockerArguments.join(' '));
  });

  it('stops a run at the timeout of that run', async () =>
  {
    const spec = await createSpecBazel('exec sleep 30');
    const end = await spec.bazel.run({
      command: ['bazel', 'build'],
      timeout: { afterMs: 50, graceMs: 1000 },
      onLine: () => undefined,
    });

    expect(end).toMatchObject({ success: true, value: { kind: 'timed-out' } });
  });

  it('answers docker-run-failed when Docker refuses the container', async () =>
  {
    const spec = await createSpecBazel('exit 125');
    const end = await spec.bazel.run({ command: ['bazel', '--version'], timeout: null, onLine: () => undefined });

    expect(end).toMatchObject({ success: false, error: { code: 'docker-run-failed' } });
  });

  it('runs the script of a trial with its arguments in the container of the workspace', async () =>
  {
    const spec = await createSpecBazel('exit 1');
    const end = await spec.bazel.runTrial({
      scriptPath: '/project/trial.sh',
      scriptArguments: ['--only', 'max'],
      onLine: () => undefined,
    });
    const calls = (await readFile(spec.callsPath, 'utf8')).trimEnd().split('\n');

    expect(end).toEqual({ success: true, value: { kind: 'exited', exitCode: 1 } });
    expect(calls.at(-1)).toContain('/project/trial.sh');
    expect(calls.at(-1)).toMatch(/--only max$/u);
  });

  it.each([126, 127])('names the script of a trial Docker ends with %d, and not Bazel', async (exitCode) =>
  {
    const spec = await createSpecBazel(`exit ${exitCode}`);
    const end = await spec.bazel.runTrial({
      scriptPath: '/project/trial.sh',
      scriptArguments: [],
      onLine: () => undefined,
    });

    expect(end).toEqual({
      success: false,
      error: {
        code: 'build-failed',
        message:
          `Docker could not run the trial script /project/trial.sh in the container: docker run exited with the code ${exitCode}.`,
        fix:
          'Read the Docker output bell check reported before this error. The script lies in the folder of the project, and a file system mounted noexec starts no program. If that is the cause, mount it without noexec or move the project to another file system, then run `bell check` again.',
      },
    });
  });

  it('reads the bytes of a file that are no UTF-8 unchanged', async () =>
  {
    const bytes = Buffer.from([0xff, 0x00, 0x0a, 0xc3, 0x28]);
    const spec = await createSpecBazel(`printf '%s' '${bytes.toString('base64')}'`);
    const read = await spec.bazel.loadFileStart('/var/tmp/home/stderr', 64);
    const [, ...dockerArguments] = planDockerRun(
      buildFileReadDockerRun({ path: '/var/tmp/home/stderr', byteCount: 64, user: SPEC_USER }),
    );
    const calls = (await readFile(spec.callsPath, 'utf8')).trimEnd().split('\n');

    expect(read).toEqual(bytes);
    expect(calls.at(-1)).toBe(dockerArguments.join(' '));
  });

  it.each([
    { title: 'the reader fails after it printed a part', runScript: 'echo QUJD; exit 1' },
    { title: 'Docker runs no reader', runScript: 'exit 125' },
  ])('answers null when $title', async (testCase) =>
  {
    const spec = await createSpecBazel(testCase.runScript);

    expect(await spec.bazel.loadFileStart('/var/tmp/home/stderr', 64)).toBeNull();
  });

  it('answers null for a path no process takes as an argument', async () =>
  {
    const spec = await createSpecBazel('echo QUJD');

    expect(await spec.bazel.loadFileStart(`/var/tmp/${String.fromCodePoint(0)}`, 64)).toBeNull();
  });

  it('rethrows an error without a code of the system while it starts the reader', async () =>
  {
    const spec = await createSpecBazel('echo QUJD');

    Object.defineProperty(spec.env, 'SPEC_BROKEN', {
      enumerable: true,
      get: () =>
      {
        throw new Error('a bug');
      },
    });

    await expect(spec.bazel.loadFileStart('/var/tmp/home/stderr', 64)).rejects.toThrow('a bug');
  });
});
