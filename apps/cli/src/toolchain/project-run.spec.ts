import { describe, expect, it, vi } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';
import type { ProofOutcome } from '@rattlebell/proof-system/proof-system';

import type { CommandContext } from '../command.ts';
import type { SpecCompilerProject, SpecProofSystem } from '../testing/proof-system.ts';
import type { PythonProbe } from './host.ts';

import { createSpecProgram } from '@rattlebell/child-process/program.fixtures';
import { fakeRegistry, UNREACHABLE_ANSWER } from '@rattlebell/contract/client.fixtures';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import {
  buildSpecPerson,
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

const tooOldPython: PythonProbe = { kind: 'too-old', versionText: '3.10.12' };

const hostWithOldPython: CommandContext['host'] = {
  ...SPEC_SUPPORTED_HOST,
  loadPythonProbe: () => Promise.resolve(tooOldPython),
};

const hostWithoutAvx2: CommandContext['host'] = {
  ...hostWithOldPython,
  loadCpuInfoText: () => Promise.resolve(SPEC_NO_AVX2_CPU_INFO_TEXT),
};

// The PATH of a machine without docker.
const noDockerEnv = { PATH: '/nowhere' };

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

// A docker whose engine answers once the program `open` beside it ran.
const createStoppedDocker = async (): Promise<{ env: Record<string, string>; }> =>
{
  const openFolderPath = await createSpecProgram('open', ': > "${0%/*}/opened"');
  const dockerFolderPath = await createSpecProgram('docker', `[ -e '${openFolderPath}/opened' ]`);

  return { env: { PATH: `${dockerFolderPath}:${openFolderPath}:/usr/bin:/bin` } };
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
    expect(opened.programRoute).toEqual({ kind: 'native' });
    expect(opened.run.toolchain.folderPath).toBe(folderPath);
    expect(opened.run.project.crates.map((crate) => crate.name)).toEqual(['geometry', 'app']);
  });

  it('reports each line of the run as output of the compiler where routine lines count', async () =>
  {
    const project = await setUp();

    const opened = getSpecValue(
      await openProofRun({ context: { ...project.context, reportsRoutineLines: true }, commandText: 'bell check' }),
    );
    opened.run.reportLine('proving geometry', true);
    opened.run.reportLine('warning: unused', false);

    expect(project.reportedEvents).toEqual([
      { kind: 'compiler-output', stream: 'stderr', line: 'proving geometry' },
      { kind: 'compiler-output', stream: 'stderr', line: 'warning: unused' },
    ]);
  });

  it.each<{ title: string; answer: BellResult<ProofOutcome>; lines: string[]; }>([
    {
      title: 'holds a routine line back when the run answers',
      answer: { success: true, value: { programs: [], crates: [] } },
      lines: ['warning: unused'],
    },
    {
      title: 'reports the routine lines before the error when the run fails',
      answer: { success: false, error: { code: 'build-failed', message: 'The disk is full.', fix: 'Free some.' } },
      lines: ['warning: unused', 'proving geometry'],
    },
  ])('$title', async (testCase) =>
  {
    const proofSystem = createSpecProofSystem({
      proveProject: (run) =>
      {
        run.reportLine('proving geometry', true);
        run.reportLine('warning: unused', false);

        return Promise.resolve(testCase.answer);
      },
    });
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });
    const opened = getSpecValue(await openProofRun({ context: project.context, commandText: 'bell check' }));

    const outcome = await opened.proofSystem.proveProject({
      ...opened.run,
      workFolderPath: '/work',
      timeoutSeconds: null,
    });

    expect(outcome).toEqual(testCase.answer);
    expect(project.reportedEvents).toEqual(testCase.lines.map((line) =>
    {
      return { kind: 'compiler-output', stream: 'stderr', line: line };
    }));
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

  it('runs in a container on another platform, without a notice, and sends the program there too', async () =>
  {
    const project = await setUp({ host: SPEC_CONTAINER_HOST, env: await createDockerEnv() });

    const opened = getSpecValue(await openBuildRun({ context: project.context, commandText: 'bell build' }));

    expect(opened.programRoute).toEqual({ kind: 'container', user: { userId: 501, groupId: 20 } });
    expect(project.proofSystem.starts).toEqual([{
      route: { kind: 'container', user: { userId: 501, groupId: 20 }, pythonFault: null },
      commandText: 'bell build',
    }]);
    expect(project.reportedEvents).toEqual([]);
  });

  it('answers the fault of Docker on another platform', async () =>
  {
    const project = await setUp({ host: SPEC_CONTAINER_HOST, env: noDockerEnv });

    const error = getSpecError(await openBuildRun({ context: project.context, commandText: 'bell build' }));

    expect(error.code).toBe('docker-not-found');
  });

  it('opens Docker for a person on a Mac, and goes on once its engine answers', async () =>
  {
    const docker = await createStoppedDocker();
    const project = await setUp({ host: SPEC_CONTAINER_HOST, env: docker.env });
    const person = buildSpecPerson('');

    const opened = getSpecValue(
      await openBuildRun({ context: { ...project.context, askPerson: person.askPerson }, commandText: 'bell build' }),
    );

    expect(person.questions).toHaveLength(1);
    expect(opened.programRoute.kind).toBe('container');
    expect(project.reportedEvents).toEqual([{ kind: 'activity', label: 'Waiting for Docker', progress: null }]);
  });

  it('answers docker-not-running without a person', async () =>
  {
    const project = await setUp({ host: SPEC_CONTAINER_HOST, env: (await createStoppedDocker()).env });

    const error = getSpecError(await openBuildRun({ context: project.context, commandText: 'bell build' }));

    expect(error).toEqual({
      code: 'docker-not-running',
      message: '`docker version` exited with the code 1',
      fix: 'Start Docker Desktop and wait until `docker version` shows a Server. Then run `bell build` again.',
    });
  });

  it('runs in a container on x86-64 Linux with too old a Python, and says why', async () =>
  {
    const project = await setUp({ host: hostWithOldPython, env: await createDockerEnv() });

    const opened = getSpecValue(await openBuildRun({ context: project.context, commandText: 'bell build' }));

    expect(opened.programRoute).toEqual({ kind: 'native' });
    expect(project.proofSystem.starts).toMatchObject([{ route: { kind: 'container', pythonFault: tooOldPython } }]);
    expect(listSpecNoticeTexts(project.reportedEvents)).toEqual([
      expect.stringContaining('is Python 3.10.12, so bell build runs it in Docker'),
    ]);
  });

  it('names Python and Docker where neither answers', async () =>
  {
    const project = await setUp({ host: hostWithOldPython, env: noDockerEnv });

    const error = getSpecError(await openBuildRun({ context: project.context, commandText: 'bell build' }));

    expect(error.code).toBe('host-unsupported');
    expect(error.fix).toContain('or install and start Docker');
  });

  it('refuses a CPU without AVX2 before it asks Docker, whose containers share it', async () =>
  {
    const project = await setUp({ host: hostWithoutAvx2, env: noDockerEnv });

    const error = getSpecError(await openBuildRun({ context: project.context, commandText: 'bell build' }));

    expect(error.message).toContain('without AVX2');
  });
});
