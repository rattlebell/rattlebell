import { describe, expect, it, vi } from 'vitest';

import type { CommandContext } from '../command.ts';
import type { SpecCompilerProject, SpecProofSystem } from '../testing/proof-system.ts';
import type { PythonProbe } from './host.ts';

import { fakeRegistry, UNREACHABLE_ANSWER } from '@rattlebell/contract/client.fixtures';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import {
  listSpecNoticeTexts,
  SPEC_CONTAINER_HOST,
  SPEC_SUPPORTED_HOST,
  SPEC_UNSUPPORTED_HOST,
} from '../testing/command-context.ts';
import { SPEC_NO_AVX2_CPU_INFO_TEXT } from '../testing/compiler-host.ts';
import { specLockedRelease } from '../testing/compiler-release.ts';
import { createSpecDocker } from '../testing/docker.ts';
import { specAppLockfile, specAppManifest } from '../testing/project-crates.ts';
import { createSpecProofSystem, setUpSpecCompilerProject } from '../testing/proof-system.ts';
import { openBuildRun, openProofRun } from './project-run.ts';

vi.mock('../lib/project.ts', { spy: true });
vi.mock('../lib/project-files.ts', { spy: true });

const TOO_OLD_PYTHON: PythonProbe = { kind: 'too-old', versionText: '3.10.12' };

const HOST_WITH_OLD_PYTHON: CommandContext['host'] = {
  ...SPEC_SUPPORTED_HOST,
  loadPythonProbe: () => Promise.resolve(TOO_OLD_PYTHON),
};

const HOST_WITHOUT_AVX2: CommandContext['host'] = {
  ...HOST_WITH_OLD_PYTHON,
  loadCpuInfoText: () => Promise.resolve(SPEC_NO_AVX2_CPU_INFO_TEXT),
};

// The PATH of a machine without docker.
const NO_DOCKER_ENV = { PATH: '/nowhere' };

const setUp = async (
  params: Omit<Parameters<typeof setUpSpecCompilerProject>[0], 'proofSystem'> = {},
): Promise<SpecCompilerProject & { proofSystem: SpecProofSystem; }> =>
{
  const proofSystem = createSpecProofSystem({});

  return { ...await setUpSpecCompilerProject({ ...params, proofSystem: proofSystem }), proofSystem: proofSystem };
};

const createDockerEnv = async (): Promise<Record<string, string>> =>
{
  return { PATH: `${(await createSpecDocker('exit 1')).folderPath}:/usr/bin:/bin` };
};

describe('openProofRun', () =>
{
  it('opens the run on the native route with the release of the store and every crate of the project', async () =>
  {
    const project = await setUp();
    const folderPath = project.compilers.getFolderPath(specLockedRelease);

    const opened = getSpecValue(await openProofRun({ context: project.context, commandText: 'bell check' }));

    expect(project.proofSystem.starts).toEqual([
      { route: { kind: 'native', pythonPath: '/usr/bin/python3' }, commandText: 'bell check' },
    ]);
    expect(opened.isProgramRunnable).toBe(true);
    expect(opened.run.toolchain).toMatchObject({ buildFolderPath: folderPath, proofKitFolderPath: folderPath });
    expect(opened.run.project.crates.map((crate) => crate.name)).toEqual(['geometry', 'app']);
  });

  it('reports each line of the run as output of the compiler', async () =>
  {
    const project = await setUp();

    const opened = getSpecValue(await openProofRun({ context: project.context, commandText: 'bell check' }));
    opened.run.reportLine('proving geometry');

    expect(project.reportedEvents).toEqual([
      { kind: 'compiler-output', stream: 'stderr', line: 'proving geometry' },
    ]);
  });
});

describe('openBuildRun', () =>
{
  it('takes the build alone', async () =>
  {
    const project = await setUp();

    const opened = getSpecValue(await openBuildRun({ context: project.context, commandText: 'bell build' }));

    expect(opened.run.toolchain.integrities.proofKitIntegrity).toBeNull();
  });

  it('answers toolchain-not-pinned with the command that pins one', async () =>
  {
    const project = await setUp({ projectManifest: { ...specAppManifest, rattle: null } });

    const error = getSpecError(await openBuildRun({ context: project.context, commandText: 'bell build' }));

    expect(error).toEqual({
      code: 'toolchain-not-pinned',
      message: 'rattlebell.json of app pins no toolchain, and bell build needs one.',
      fix:
        `Run \`bell toolchain install\` in ${project.projectFolderPath}, which pins the newest toolchain, then run \`bell build\` again.`,
    });
  });

  it('answers toolchain-not-installed with bell install for a pin the lockfile does not hold', async () =>
  {
    const project = await setUp({ lockfile: { formatVersion: 2, packages: specAppLockfile.packages } });

    const error = getSpecError(await openBuildRun({ context: project.context, commandText: 'bell build' }));

    expect(error).toEqual({
      code: 'toolchain-not-installed',
      message: 'rattlebell.json pins rattle-foundation@0.1.0-preview.3, which rattlebell.lock does not lock.',
      fix: `Run \`bell install\` in ${project.projectFolderPath}, then run \`bell build\` again.`,
    });
  });

  it('answers not-installed for a crate the lockfile does not hold, before it asks the machine', async () =>
  {
    const project = await setUp({
      lockfile: { formatVersion: 2, packages: {}, toolchain: specLockedRelease },
      host: SPEC_UNSUPPORTED_HOST,
    });

    const error = getSpecError(await openBuildRun({ context: project.context, commandText: 'bell build' }));

    expect(error.code).toBe('not-installed');
  });

  it('downloads nothing on a machine that cannot run the compiler', async () =>
  {
    fakeRegistry.reset();
    const project = await setUp({ host: SPEC_UNSUPPORTED_HOST, fetch: fakeRegistry.fetch });

    const error = getSpecError(await openBuildRun({ context: project.context, commandText: 'bell build' }));

    expect(error.code).toBe('host-unsupported');
    expect(fakeRegistry.requests).toEqual([]);
  });

  it('asks the registry for a toolchain the store lacks, and passes on its failure', async () =>
  {
    fakeRegistry.reset();
    fakeRegistry.answerRoute('GET /api/v1/toolchain-list', [UNREACHABLE_ANSWER]);
    const project = await setUp({ fetch: fakeRegistry.fetch });

    const error = getSpecError(await openBuildRun({ context: project.context, commandText: 'bell build' }));

    expect(error.code).toBe('registry-unreachable');
    expect(project.proofSystem.starts).toEqual([]);
  });

  it('runs in a container on another platform, without a notice, and says that the program does not run here', async () =>
  {
    const project = await setUp({ host: SPEC_CONTAINER_HOST, env: await createDockerEnv() });

    const opened = getSpecValue(await openBuildRun({ context: project.context, commandText: 'bell build' }));

    expect(opened.isProgramRunnable).toBe(false);
    expect(project.proofSystem.starts).toEqual([{
      route: { kind: 'container', user: { userId: 501, groupId: 20 }, cause: 'other-platform' },
      commandText: 'bell build',
    }]);
    expect(project.reportedEvents).toEqual([]);
  });

  it('answers the fault of Docker on another platform', async () =>
  {
    const project = await setUp({ host: SPEC_CONTAINER_HOST, env: NO_DOCKER_ENV });

    const error = getSpecError(await openBuildRun({ context: project.context, commandText: 'bell build' }));

    expect(error.code).toBe('docker-not-found');
  });

  it('runs in a container on x86-64 Linux with too old a Python, and says why', async () =>
  {
    const project = await setUp({ host: HOST_WITH_OLD_PYTHON, env: await createDockerEnv() });

    const opened = getSpecValue(await openBuildRun({ context: project.context, commandText: 'bell build' }));

    expect(opened.isProgramRunnable).toBe(true);
    expect(project.proofSystem.starts).toMatchObject([{ route: { kind: 'container', cause: 'python-missing' } }]);
    expect(listSpecNoticeTexts(project.reportedEvents)).toEqual([
      expect.stringContaining('is Python 3.10.12, so bell build runs it in Docker'),
    ]);
  });

  it('names Python and Docker where neither answers', async () =>
  {
    const project = await setUp({ host: HOST_WITH_OLD_PYTHON, env: NO_DOCKER_ENV });

    const error = getSpecError(await openBuildRun({ context: project.context, commandText: 'bell build' }));

    expect(error.code).toBe('host-unsupported');
    expect(error.fix).toContain('or install and start Docker');
  });

  it('refuses a CPU without AVX2 before it asks Docker, whose containers share it', async () =>
  {
    const project = await setUp({ host: HOST_WITHOUT_AVX2, env: NO_DOCKER_ENV });

    const error = getSpecError(await openBuildRun({ context: project.context, commandText: 'bell build' }));

    expect(error.message).toContain('without AVX2');
  });
});
