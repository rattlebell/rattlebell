import { Readable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';

import type { CompilerTarget } from '@rattlebell/contract/compilers';
import type { BellResult } from '@rattlebell/contract/errors';
import type { ProofOutcome } from '@rattlebell/proof-system/proof-system';

import type { CommandContext } from '../command.ts';
import type { InstalledProjectFiles } from '../lib/project-files.ts';
import type { SpecCompilerProject, SpecProofSystem } from '../testing/proof-system.ts';
import type { PythonProbe } from './host.ts';

import { writeFolderFiles } from '@rattlebell/archive/folder-files';
import { createSpecProgram } from '@rattlebell/child-process/program.fixtures';
import { fakeRegistry, UNREACHABLE_ANSWER } from '@rattlebell/contract/client.fixtures';
import { loadProofProject } from '@rattlebell/proof-system/proof-crate';
import { buildSpecInternalCrate, buildSpecProgram } from '@rattlebell/proof-system/proof-crate.fixtures';

import { toLockedBuild } from '../lib/compiler-store.ts';
import { listLockedRegistryVersions } from '../lib/locked-packages.ts';
import { buildNamedRunCommand } from '../resolve/build-command.ts';
import { buildCrateLinkFolderPath } from '../resolve/crate-links.ts';
import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import {
  buildSpecPerson,
  listSpecNoticeTexts,
  SPEC_CONTAINER_HOST,
  SPEC_INTEL_MAC_HOST,
  SPEC_MAC_HOST,
  SPEC_SUPPORTED_HOST,
  SPEC_UNSUPPORTED_HOST,
  SPEC_WINDOWS_HOST,
} from '../testing/command-context.ts';
import { SPEC_NO_AVX2_CPU_INFO_TEXT } from '../testing/compiler-host.ts';
import {
  SPEC_COMPILER_TEXT,
  specBuildBytes,
  specLockedMacBuild,
  specLockedRelease,
} from '../testing/compiler-release.ts';
import { createSpecDocker, listSpecDockerVolumes, loadSpecDockerCalls } from '../testing/docker.ts';
import { createSpecLocalCompiler, SPEC_LOCAL_COMMIT } from '../testing/local-compiler.ts';
import { specOfflineRun } from '../testing/offline-run.ts';
import {
  buildSpecManifestCrate,
  specAppLockfile,
  specAppMacLockfile,
  specAppManifest,
  specGeometryManifest,
  specPulledAppLockfile,
} from '../testing/project-crates.ts';
import { createSpecProofSystem, setUpSpecCompilerProject } from '../testing/proof-system.ts';
import { SPEC_TOOLCHAIN_LIST_ROUTE } from '../testing/served-answers.ts';
import { buildToolchainVolumeNames } from './docker/toolchain-volume.ts';
import {
  loadInstalledRunProject,
  openBuildRun,
  openFormatRun,
  openLockedProofRun,
  openProgramBuild,
  openProofRun,
  openStoredBuildRun,
  openStoredProgramBuild,
  openStoredToolchain,
} from './project-run.ts';

type SpecBuildRun = ReturnType<typeof openBuildRun>;

vi.mock('@rattlebell/proof-system/proof-crate', { spy: true });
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

const toOfflineProject = <TProject extends SpecCompilerProject>(project: TProject): TProject =>
{
  return { ...project, context: { ...project.context, offline: specOfflineRun } };
};

const openSpecBuildRun = (context: CommandContext): SpecBuildRun =>
{
  return openBuildRun({ context: context, commandText: 'bell build', target: 'x86_64-linux' });
};

const openSpecMacBuildRun = (context: CommandContext): SpecBuildRun =>
{
  return openBuildRun({
    context: context,
    commandText: 'bell build --target aarch64-darwin',
    target: 'aarch64-darwin',
  });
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

describe('loadInstalledRunProject', () =>
{
  it('loads the internal crates of the project and of each locked package behind its link, and the programs of the project alone', async () =>
  {
    const { projectFolderPath } = await setUp();
    const linkFolderPath = buildCrateLinkFolderPath(projectFolderPath, specGeometryManifest.name);

    await writeFolderFiles(projectFolderPath, {
      'src/main.rt': 'use app___codec::decode;\n',
      'crates/codec/src/lib.rt': 'use app___text::trim;\n',
      'crates/text/src/lib.rt': '',
      'bins/serve/src/main.rt': 'use app___text::trim;\n',
    });
    await writeFolderFiles(linkFolderPath, {
      'src/lib.rt': 'use geometry___codec::decode;\n',
      'crates/codec/src/lib.rt': '',
      'bins/draw/src/main.rt': '',
    });

    const { proofProject } = getSpecValue(await loadInstalledRunProject(projectFolderPath, 'bell build'));

    expect(proofProject).toEqual({
      crates: [
        {
          ...buildSpecManifestCrate(specGeometryManifest, linkFolderPath),
          usedCrateNames: ['geometry___codec'],
          internalCrates: { found: [buildSpecInternalCrate('geometry___codec')], faults: [] },
        },
        {
          ...buildSpecManifestCrate(specAppManifest, projectFolderPath),
          usedCrateNames: ['app___codec'],
          internalCrates: {
            found: [buildSpecInternalCrate('app___text'), buildSpecInternalCrate('app___codec', ['app___text'])],
            faults: [],
          },
        },
      ],
      programs: { found: [buildSpecProgram('serve', ['app___text'])], faults: [] },
    });
  });

  it('answers a fault below crates/ with its crate, as no error, and takes a longer name from another package', async () =>
  {
    const { projectFolderPath } = await setUp();
    const folderName = 'c'.repeat(60);

    await writeFolderFiles(projectFolderPath, { [`crates/${folderName}/src/lib.rt`]: '' });
    await writeFolderFiles(buildCrateLinkFolderPath(projectFolderPath, specGeometryManifest.name), {
      [`crates/${folderName}/src/lib.rt`]: '',
      'crates/codec/lib.rt': '',
    });

    const { proofProject } = getSpecValue(await loadInstalledRunProject(projectFolderPath, 'bell build'));

    expect(proofProject.crates.map((crate) => crate.internalCrates)).toEqual([
      {
        found: [buildSpecInternalCrate(`geometry___${folderName}`)],
        faults: [expect.stringContaining('"crates/codec" holds no regular file at src/lib.rt')],
      },
      { found: [], faults: [expect.stringContaining('which has 66 characters, and at most 64 are allowed')] },
    ]);
  });

  it('names a package without its manifest before it reads any source', async () =>
  {
    const { projectFolderPath } = await setUp({ crateManifests: {} });

    vi.mocked(loadProofProject).mockClear();

    expect(getSpecError(await loadInstalledRunProject(projectFolderPath, 'bell build')).code).toBe('not-installed');
    expect(loadProofProject).not.toHaveBeenCalled();
  });

  it('answers an error of the file system with the folder of the package', async () =>
  {
    const { projectFolderPath } = await setUp();

    vi.mocked(loadProofProject).mockImplementationOnce((params) =>
    {
      const [source = params.root] = params.dependencies;

      return Promise.resolve({ kind: 'unread', source: source, part: 'internal-crates', code: 'EIO' });
    });

    expect(getSpecError(await loadInstalledRunProject(projectFolderPath, 'bell build'))).toMatchObject({
      code: 'file-system-failed',
      message: `rattlebell could not read the internal crates of ${
        buildCrateLinkFolderPath(projectFolderPath, specGeometryManifest.name)
      }: the file system answered EIO.`,
    });
  });
});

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
      answer: {
        success: true,
        value: {
          programs: [],
          crates: [],
          findings: { entries: [], isComplete: true },
          proofInputDigest: null,
          takenCrates: [],
        },
      },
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

  it('reports the routine lines of the failed run alone where runs before it answered', async () =>
  {
    const proofSystem = createSpecProofSystem({
      proveProject: (run) =>
      {
        const runNumber = proofSystem.proofRuns.length;

        run.reportLine(`proving in run ${runNumber}`, true);

        return Promise.resolve(
          runNumber === 1
            ? { success: true, value: { crates: [] } }
            : { success: false, error: { code: 'build-failed', message: 'The disk is full.', fix: 'Free some.' } },
        );
      },
    });
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });
    const opened = getSpecValue(await openProofRun({ context: project.context, commandText: 'bell check' }));
    const proofRun = { ...opened.run, workFolderPath: '/work', timeoutSeconds: null };

    await opened.proofSystem.proveProject(proofRun);
    await opened.proofSystem.proveProject(proofRun);

    expect(project.reportedEvents).toEqual([
      { kind: 'compiler-output', stream: 'stderr', line: 'proving in run 2' },
    ]);
  });
});

describe('openBuildRun', () =>
{
  // The two lines of build-without-c-compiler in the recorded runs for preview.3 and preview.4.
  const missingCompiler =
    'the program calls foreign code through `getpid`, so linking it needs a C compiler (`cc`, `gcc` or `clang`), and none is in PATH';
  const installHelp =
    'help: install one (Debian and Ubuntu: `apt install gcc`; Fedora: `dnf install gcc`; Alpine: `apk add gcc musl-dev`) and build again';

  it.each([
    { container: true, reportsRoutineLines: false },
    { container: true, reportsRoutineLines: true },
    { container: false, reportsRoutineLines: false },
  ])('explains a missing C compiler on the route of the build ($container, $reportsRoutineLines)', async (testCase) =>
  {
    const failure = {
      code: 'build-failed',
      message:
        `cargo-rattle build failed for a cause outside the sources of the project: ${missingCompiler}\n${installHelp}`,
      fix: 'Fix the cause it names on this machine or in the toolchain, then run the same command again.',
    } as const;
    const proofSystem = createSpecProofSystem({
      buildProject: (run) =>
      {
        run.reportLine(`error: ${missingCompiler}`, false);
        run.reportLine(installHelp, false);
        run.reportLine('help: check the other library', false);

        return Promise.resolve({ success: false, error: failure });
      },
    });
    const project = await setUpSpecCompilerProject({
      proofSystem: proofSystem,
      ...(testCase.container ? { host: SPEC_CONTAINER_HOST, env: await createDockerEnv() } : {}),
    });
    const opened = getSpecValue(
      await openSpecBuildRun({ ...project.context, reportsRoutineLines: testCase.reportsRoutineLines }),
    );
    const error = getSpecError(
      await opened.proofSystem.buildProject({
        ...opened.run,
        mode: 'development',
        workFolderPath: '/work',
        timeoutSeconds: null,
      }),
    );
    const lines = project.reportedEvents.flatMap((event) => event.kind === 'compiler-output' ? [event.line] : []);

    expect(lines).toContain(`error: ${missingCompiler}`);
    expect(lines).toContain('help: check the other library');
    expect(lines.includes(installHelp)).toBe(!testCase.container || testCase.reportsRoutineLines);

    if (testCase.container)
    {
      expect(error.code).toBe('build-failed');
      expect(error.message).toContain('getpid');
      expect(error.message).not.toContain('apt install');
      expect(error.fix).toContain('Docker image');
      expect(error.fix).toContain('x86-64 Linux');
      expect(error.fix).toContain('PATH');
    }
    else
    {
      expect(error).toEqual(failure);
    }
  });

  it('takes the build alone', async () =>
  {
    const project = await setUp();

    const opened = getSpecValue(await openSpecBuildRun(project.context));

    expect(opened.run.toolchain.integrities.proofKitIntegrity).toBeNull();
  });

  it('answers toolchain-not-pinned with the command that pins one', async () =>
  {
    const project = await setUp({ projectManifest: { ...specAppManifest, rattle: null } });

    const error = getSpecError(await openSpecBuildRun(project.context));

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

    const error = getSpecError(await openSpecBuildRun(project.context));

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

    const error = getSpecError(await openSpecBuildRun(project.context));

    expect(error.code).toBe('not-installed');
  });

  it('answers not-installed for a stale install before a request goes out and before it asks Docker', async () =>
  {
    fakeRegistry.reset();
    const project = await setUp({
      lockfile: specPulledAppLockfile,
      installedLockfile: specAppLockfile,
      host: SPEC_CONTAINER_HOST,
      env: noDockerEnv,
      fetch: fakeRegistry.fetch,
    });

    const error = getSpecError(await openSpecBuildRun(project.context));

    expect(error.code).toBe('not-installed');
    expect(fakeRegistry.requests).toEqual([]);
  });

  it('downloads nothing on a machine that cannot run the compiler', async () =>
  {
    fakeRegistry.reset();
    const project = await setUp({ host: SPEC_UNSUPPORTED_HOST, fetch: fakeRegistry.fetch });

    const error = getSpecError(await openSpecBuildRun(project.context));

    expect(error.code).toBe('host-unsupported');
    expect(fakeRegistry.requests).toEqual([]);
  });

  it('asks the registry for a toolchain the store lacks, and passes on its failure', async () =>
  {
    fakeRegistry.reset();
    fakeRegistry.answerRoute(SPEC_TOOLCHAIN_LIST_ROUTE, [UNREACHABLE_ANSWER]);
    const project = await setUp({ fetch: fakeRegistry.fetch });

    const error = getSpecError(await openSpecBuildRun(project.context));

    expect(error.code).toBe('registry-unreachable');
    expect(project.proofSystem.starts).toEqual([]);
  });

  it.each([
    {
      title: 'without emulation',
      script: 'echo "exec /lib64/ld-linux-x86-64.so.2: exec format error" >&2; exit 126',
      reason: 'exec format error',
    },
    { title: 'where an instruction stops the loader', script: 'exit 132', reason: 'instruction' },
    {
      title: 'where the processor advertises AVX2 but the loader cannot use it',
      script:
        'echo "x86.cpu_features.features[0x1].cpuid[0x1]=0x239ca7eb"; echo "x86.cpu_features.features[0x1].active[0x1]=0x218c0309"',
      reason: 'AVX2',
    },
  ])('asks for no toolchain on Apple silicon $title', async ({ script, reason }) =>
  {
    fakeRegistry.reset();
    const docker = await createSpecDocker(`[ "$1" = image ] && exit 0
${script}`);
    const project = await setUp({
      host: SPEC_MAC_HOST,
      env: { PATH: `${docker.folderPath}:/usr/bin:/bin` },
      fetch: fakeRegistry.fetch,
    });

    const error = getSpecError(await openSpecBuildRun(project.context));

    expect(error.code).toBe('host-unsupported');
    expect(error.message).toContain(reason);
    expect(error.fix).toContain('Rosetta');
    expect(error.fix).toContain('bell build');
    expect(fakeRegistry.requests).toEqual([]);
    expect(project.proofSystem.starts).toEqual([]);
    const calls = await loadSpecDockerCalls(docker.callsPath);
    const run = calls.find((call) => call.startsWith('run '));
    expect(run).toContain('--pull never --platform linux/amd64 --network none');
    expect(run).toContain('--entrypoint /lib64/ld-linux-x86-64.so.2');
    expect(run).toContain('--list-diagnostics');
    expect(run).not.toContain('--mount');
  });

  it('ends a failed check before a download and removes its own container alone', async () =>
  {
    fakeRegistry.reset();
    const docker = await createSpecDocker(`[ "$1" = image ] && exit 0
echo "x86.cpu_features.features[0x1].active[0x1]=0x0"
kill -KILL $$`);
    const project = await setUp({
      host: SPEC_MAC_HOST,
      env: { PATH: `${docker.folderPath}:/usr/bin:/bin` },
      fetch: fakeRegistry.fetch,
    });

    const error = getSpecError(await openSpecBuildRun(project.context));

    expect(error.code).toBe('docker-run-failed');
    expect(error.message).not.toContain('x86.cpu_features');
    expect(fakeRegistry.requests).toEqual([]);
    const calls = await loadSpecDockerCalls(docker.callsPath);
    const name = /--name (\S+)/u.exec(calls[2] ?? '')?.[1];
    expect(name).toMatch(/^rattlebell-/u);
    expect(calls.slice(3)).toEqual([`rm --force ${name}`]);
  });

  it('checks the emulation on Arm Linux before downloading a missing proof kit alone', async () =>
  {
    fakeRegistry.reset();
    const docker = await createSpecDocker('echo "x86.cpu_features.features[0x1].active[0x1]=0x0"');
    const project = await setUp({
      host: { ...SPEC_SUPPORTED_HOST, arch: 'arm64' },
      env: { PATH: `${docker.folderPath}:/usr/bin:/bin` },
      fetch: fakeRegistry.fetch,
    });
    getSpecValue(
      await project.compilers.addBuild({
        key: toLockedBuild(specLockedRelease),
        archive: Readable.from([specBuildBytes]),
        expectedSizeBytes: specBuildBytes.length,
      }),
    );

    getSpecValue(await openSpecBuildRun(project.context));
    const error = getSpecError(await openProofRun({ context: project.context, commandText: 'bell check' }));

    expect(error.code).toBe('host-unsupported');
    expect(error.fix).toContain('amd64');
    expect(error.fix).toContain('bell check');
    expect(fakeRegistry.requests).toEqual([]);
    expect((await loadSpecDockerCalls(docker.callsPath)).filter((call) => call.startsWith('run '))).toHaveLength(1);
  });

  it('asks Docker for no emulation on an Intel Mac, even before a download', async () =>
  {
    fakeRegistry.reset();
    fakeRegistry.answerRoute(SPEC_TOOLCHAIN_LIST_ROUTE, [UNREACHABLE_ANSWER]);
    const docker = await createSpecDocker('exit 1');
    const project = await setUp({
      host: SPEC_INTEL_MAC_HOST,
      env: { PATH: `${docker.folderPath}:/usr/bin:/bin` },
      fetch: fakeRegistry.fetch,
    });

    expect(getSpecError(await openSpecBuildRun(project.context)).code).toBe('registry-unreachable');
    expect(await loadSpecDockerCalls(docker.callsPath)).toEqual(['version --format {{.Server.Os}}']);
  });

  it('runs in a container on another platform, without a notice, and sends the program there too', async () =>
  {
    const project = await setUp({ host: SPEC_CONTAINER_HOST, env: await createDockerEnv() });

    const opened = getSpecValue(await openSpecBuildRun(project.context));

    expect(opened.programRoute).toEqual({
      kind: 'container',
      user: { userId: 501, groupId: 20 },
      imagePull: 'missing',
      hostSystem: 'posix',
    });
    expect(project.proofSystem.starts).toEqual([{
      route: {
        kind: 'container',
        user: { userId: 501, groupId: 20 },
        imagePull: 'missing',
        toolchainPlace: 'folder',
        pythonFault: null,
      },
      commandText: 'bell build',
    }]);
    expect(project.reportedEvents).toEqual([]);
  });

  it('copies the toolchain into a volume on Windows before the first run alone, and says so', async () =>
  {
    const docker = await createSpecDocker('exit 0');
    const project = await setUp({ host: SPEC_WINDOWS_HOST, env: { PATH: `${docker.folderPath}:/usr/bin:/bin` } });

    const opened = getSpecValue(await openSpecBuildRun(project.context));
    const names = buildToolchainVolumeNames(opened.run.toolchain.folderPath);

    getSpecValue(await openSpecBuildRun(project.context));

    expect(await listSpecDockerVolumes(docker)).toEqual([names.toolchain, names.whole]);
    expect(project.reportedEvents).toEqual([
      {
        kind: 'activity',
        label: 'Copying the toolchain into a Docker volume, once for this toolchain',
        progress: null,
      },
    ]);
    expect(opened.programRoute).toMatchObject({ kind: 'container', hostSystem: 'windows' });
  });

  it('starts no proof system where Docker does not take the copy of the toolchain', async () =>
  {
    const docker = await createSpecDocker('exit 1');
    const project = await setUp({ host: SPEC_WINDOWS_HOST, env: { PATH: `${docker.folderPath}:/usr/bin:/bin` } });

    expect(getSpecError(await openSpecBuildRun(project.context)).code).toBe('docker-run-failed');
    expect(project.proofSystem.starts).toEqual([]);
  });

  it('answers the fault of Docker on another platform', async () =>
  {
    const project = await setUp({ host: SPEC_CONTAINER_HOST, env: noDockerEnv });

    const error = getSpecError(await openSpecBuildRun(project.context));

    expect(error.code).toBe('docker-not-found');
    expect(error.message).toBe('`bell build` needs Docker on this machine, and no `docker` is on the PATH.');
  });

  it('opens Docker for a person on a Mac, and goes on once its engine answers', async () =>
  {
    const docker = await createStoppedDocker();
    const project = await setUp({ host: SPEC_CONTAINER_HOST, env: docker.env });
    const person = buildSpecPerson('');

    const opened = getSpecValue(
      await openSpecBuildRun({ ...project.context, askPerson: person.askPerson }),
    );

    expect(person.questions).toHaveLength(1);
    expect(opened.programRoute.kind).toBe('container');
    expect(project.reportedEvents).toEqual([{ kind: 'activity', label: 'Waiting for Docker', progress: null }]);
  });

  it('answers docker-not-running without a person', async () =>
  {
    const project = await setUp({ host: SPEC_CONTAINER_HOST, env: (await createStoppedDocker()).env });

    const error = getSpecError(await openSpecBuildRun(project.context));

    expect(error).toEqual({
      code: 'docker-not-running',
      message: '`docker version` exited with the code 1',
      fix: 'Start Docker Desktop and wait until `docker version` shows a Server. Then run `bell build` again.',
    });
  });

  it('runs in a container on x86-64 Linux with too old a Python, and says why', async () =>
  {
    const project = await setUp({ host: hostWithOldPython, env: await createDockerEnv() });

    const opened = getSpecValue(await openSpecBuildRun(project.context));

    expect(opened.programRoute).toEqual({ kind: 'native' });
    expect(project.proofSystem.starts).toMatchObject([{ route: { kind: 'container', pythonFault: tooOldPython } }]);
    expect(listSpecNoticeTexts(project.reportedEvents)).toEqual([
      expect.stringContaining('is Python 3.10.12, so bell build runs it in Docker'),
    ]);
  });

  it('names Python and Docker where neither answers', async () =>
  {
    const project = await setUp({ host: hostWithOldPython, env: noDockerEnv });

    const error = getSpecError(await openSpecBuildRun(project.context));

    expect(error.code).toBe('host-unsupported');
    expect(error.fix).toContain('or install and start Docker');
  });

  it('refuses a CPU without AVX2 before it asks Docker, whose containers share it', async () =>
  {
    const project = await setUp({ host: hostWithoutAvx2, env: noDockerEnv });

    const error = getSpecError(await openSpecBuildRun(project.context));

    expect(error.message).toContain('without AVX2');
  });
});

describe('a run of the compiler offline', () =>
{
  it('names the image and each archive that is absent in one error, before it sends or starts anything', async () =>
  {
    fakeRegistry.reset();
    const project = toOfflineProject(
      await setUp({ host: SPEC_CONTAINER_HOST, env: await createDockerEnv(), fetch: fakeRegistry.fetch }),
    );

    const proof = getSpecError(await openProofRun({ context: project.context, commandText: 'bell check' }));
    const build = getSpecError(await openSpecBuildRun(project.context));

    expect(proof.code).toBe('not-stored');
    expect(proof.message).toContain(
      `does not hold the Docker image the Rattle compiler runs in, the toolchain of ${SPEC_COMPILER_TEXT}, and the proof kit of ${SPEC_COMPILER_TEXT}.`,
    );
    expect(build.message).toContain(
      `does not hold the Docker image the Rattle compiler runs in and the toolchain of ${SPEC_COMPILER_TEXT}.`,
    );
    expect(fakeRegistry.requests).toEqual([]);
    expect(project.proofSystem.starts).toEqual([]);
  });

  it('keeps Docker from downloading the image where nothing is absent', async () =>
  {
    const docker = await createSpecDocker('[ "$1" = image ]');
    const project = toOfflineProject(
      await setUp({ host: SPEC_CONTAINER_HOST, env: { PATH: `${docker.folderPath}:/usr/bin:/bin` } }),
    );

    const opened = getSpecValue(await openProofRun({ context: project.context, commandText: 'bell check' }));

    expect(opened.programRoute).toMatchObject({ kind: 'container', imagePull: 'never' });
    expect(project.proofSystem.starts).toMatchObject([{ route: { kind: 'container', imagePull: 'never' } }]);
  });

  it('answers proof-kit-not-found where the lockfile locks none, which no network mends', async () =>
  {
    const project = toOfflineProject(
      await setUp({
        lockfile: { ...specAppLockfile, toolchain: { ...specLockedRelease, proofKitIntegrity: null } },
        fetch: fakeRegistry.fetch,
      }),
    );

    const error = getSpecError(await openProofRun({ context: project.context, commandText: 'bell check' }));

    expect(error.code).toBe('proof-kit-not-found');
  });
});

describe('openStoredBuildRun', () =>
{
  const openSpecStoredRun = (
    project: SpecCompilerProject,
    target: CompilerTarget = 'x86_64-linux',
  ): SpecBuildRun =>
  {
    const command = buildNamedRunCommand({
      variant: { mode: 'development', target: target, compilerFolderPath: null },
      options: {},
      words: ['serve'],
    });

    return openStoredBuildRun({ context: project.context, commandText: command.text, target: target });
  };

  it('opens the run of the project with the build of the store', async () =>
  {
    const project = await setUp();

    const opened = getSpecValue(await openSpecStoredRun(project));

    expect(opened.run.project.crates.map((crate) => crate.name)).toEqual(['geometry', 'app']);
    expect(opened.run.toolchain).toMatchObject({
      folderPath: project.compilers.getFolderPath(toLockedBuild(specLockedRelease)),
      integrities: { proofKitIntegrity: null },
    });
    expect(opened.project.folderPath).toBe(project.projectFolderPath);
    expect(opened.programRoute).toEqual({ kind: 'native' });
  });

  it.each<{
    host: CommandContext['host'];
    target: CompilerTarget;
    callText: string;
    toolchainText: string;
    installCall: string;
  }>([
    {
      host: SPEC_SUPPORTED_HOST,
      target: 'x86_64-linux',
      callText: 'bell run serve',
      toolchainText: SPEC_COMPILER_TEXT,
      installCall: 'bell toolchain install',
    },
    {
      host: SPEC_MAC_HOST,
      target: 'aarch64-darwin',
      callText: 'bell run --target aarch64-darwin serve',
      toolchainText: `${SPEC_COMPILER_TEXT} for macOS on Apple silicon`,
      installCall: 'bell toolchain install --target aarch64-darwin',
    },
  ])('names $installCall for an empty store, without a request', async (testCase) =>
  {
    fakeRegistry.reset();
    const project = await setUp({
      lockfile: specAppMacLockfile,
      host: testCase.host,
      fetch: fakeRegistry.fetch,
    });

    expect(getSpecError(await openSpecStoredRun(project, testCase.target))).toEqual({
      code: 'toolchain-not-installed',
      message:
        `The store does not hold the toolchain of ${testCase.toolchainText}, and \`${testCase.callText}\` downloads nothing.`,
      fix: `Run \`${testCase.installCall}\` in ${project.projectFolderPath}, then run \`${testCase.callText}\` again.`,
    });
    expect(fakeRegistry.requests).toEqual([]);
    expect(project.proofSystem.starts).toEqual([]);
  });

  it('answers not-stored in a run offline, as every other run does', async () =>
  {
    const project = await setUp({ fetch: fakeRegistry.fetch });

    const error = getSpecError(await openSpecStoredRun(toOfflineProject(project)));

    expect(error.code).toBe('not-stored');
    expect(error.message).toContain(`does not hold the toolchain of ${SPEC_COMPILER_TEXT}.`);
  });

  it('keeps Docker from downloading the image, for the compiler and for the program', async () =>
  {
    const docker = await createSpecDocker('[ "$1" = image ]');
    const project = await setUp({ host: SPEC_CONTAINER_HOST, env: { PATH: `${docker.folderPath}:/usr/bin:/bin` } });

    const opened = getSpecValue(await openSpecStoredRun(project));

    expect(opened.programRoute).toMatchObject({ kind: 'container', imagePull: 'never' });
    expect(project.proofSystem.starts).toMatchObject([{ route: { kind: 'container', imagePull: 'never' } }]);
  });

  it('ends before the proof system where the image is not on the machine', async () =>
  {
    const project = await setUp({ host: SPEC_CONTAINER_HOST, env: await createDockerEnv() });

    const error = getSpecError(await openSpecStoredRun(project));

    expect(error).toEqual({
      code: 'docker-run-failed',
      message:
        'This machine does not hold the Docker image the Rattle compiler runs in, and `bell run serve` downloads nothing.',
      fix: 'Run `bell build`, which downloads the image, then run `bell run serve` again.',
    });
    expect(project.proofSystem.starts).toEqual([]);
  });

  it('refuses a target this machine does not run before it asks for an install', async () =>
  {
    const project = await setUp({ lockfile: { formatVersion: 2, packages: {}, toolchain: specLockedRelease } });

    const error = getSpecError(await openSpecStoredRun(project, 'aarch64-darwin'));

    expect(error.code).toBe('host-unsupported');
    expect(error.message).toContain('bell run --target aarch64-darwin serve runs on a Mac');
  });
});

describe('openStoredToolchain', () =>
{
  const openSpecToolchain = (
    project: SpecCompilerProject,
    files: Partial<InstalledProjectFiles> = {},
  ): ReturnType<typeof openStoredToolchain> =>
  {
    return openStoredToolchain({
      context: project.context,
      commandText: 'bell update',
      files: {
        project: { folderPath: project.projectFolderPath, manifest: specAppManifest },
        lockfile: specAppLockfile,
        ...files,
      },
      getLeftSeconds: () => 20,
    });
  };

  it('opens the toolchain of the files it is given, whatever the project holds', async () =>
  {
    const project = await setUp({ lockfile: { formatVersion: 2, packages: {} } });

    const opened = getSpecValue(await openSpecToolchain(project));

    expect(opened.run.toolchain).toMatchObject({
      folderPath: project.compilers.getFolderPath(toLockedBuild(specLockedRelease)),
    });
    expect(project.proofSystem.starts).toMatchObject([{ commandText: 'bell capabilities' }]);
  });

  it('shows neither a notice nor a line of the compiler, also where routine lines count', async () =>
  {
    const docker = await createSpecDocker('[ "$1" = image ]');
    const project = await setUp({ host: hostWithOldPython, env: { PATH: `${docker.folderPath}:/usr/bin:/bin` } });

    const opened = getSpecValue(
      await openSpecToolchain({ ...project, context: { ...project.context, reportsRoutineLines: true } }),
    );
    opened.run.reportLine('a line of the compiler', false);
    opened.run.reportLine('a routine line', true);

    expect(project.reportedEvents).toEqual([]);
  });

  it('names what is absent for a store without the toolchain, and sends no request', async () =>
  {
    fakeRegistry.reset();
    const project = await setUp({ fetch: fakeRegistry.fetch });

    expect(getSpecError(await openSpecToolchain(project))).toEqual({
      code: 'toolchain-not-installed',
      message:
        `The store does not hold the toolchain of ${SPEC_COMPILER_TEXT}, and \`bell update\` downloads nothing for this.`,
      fix: `Run \`bell capabilities\` in ${project.projectFolderPath}, which downloads it.`,
    });
    expect(fakeRegistry.requests).toEqual([]);
  });

  it('names the image where the machine lacks it', async () =>
  {
    const project = await setUp({ host: SPEC_CONTAINER_HOST, env: await createDockerEnv() });

    expect(getSpecError(await openSpecToolchain(project))).toEqual({
      code: 'docker-run-failed',
      message:
        'This machine does not hold the Docker image the Rattle compiler runs in, and `bell update` downloads nothing for this.',
      fix: `Run \`bell capabilities\` in ${project.projectFolderPath}, which downloads it.`,
    });
  });

  it('copies no toolchain into a volume on Windows, and takes the copy another command made', async () =>
  {
    const docker = await createSpecDocker('exit 0');
    const project = await setUp({ host: SPEC_WINDOWS_HOST, env: { PATH: `${docker.folderPath}:/usr/bin:/bin` } });

    expect(getSpecError(await openSpecToolchain(project))).toEqual({
      code: 'toolchain-not-installed',
      message: 'Docker holds no copy of the toolchain yet, and `bell update` makes none for this.',
      fix: `Run \`bell capabilities\` in ${project.projectFolderPath}, which makes it.`,
    });
    expect(await listSpecDockerVolumes(docker)).toEqual([]);
    expect(project.reportedEvents).toEqual([]);

    getSpecValue(await openSpecBuildRun(project.context));

    expect((await openSpecToolchain(project)).success).toBe(true);
  });

  it('asks nobody to open Docker', async () =>
  {
    const person = buildSpecPerson('');
    const project = await setUp({ host: SPEC_CONTAINER_HOST, ...await createStoppedDocker() });

    const error = getSpecError(
      await openSpecToolchain({ ...project, context: { ...project.context, askPerson: person.askPerson } }),
    );

    expect(error.code).toBe('docker-not-running');
    expect(error.fix).toContain('Then run `bell capabilities` again.');
    expect(person.questions).toEqual([]);
  });

  it('leads to bell capabilities for a project without a pin', async () =>
  {
    const project = await setUp();
    const manifest = { ...specAppManifest, rattle: null };

    const error = getSpecError(
      await openSpecToolchain(project, { project: { folderPath: '/work/app', manifest: manifest } }),
    );

    expect(error.code).toBe('toolchain-not-pinned');
    expect(error.message).toContain('bell capabilities needs one');
    expect(error.fix).toContain('then run `bell capabilities` again');
  });
});

describe('openFormatRun', () =>
{
  const openSpecFormatRun = (context: CommandContext): ReturnType<typeof openFormatRun> =>
  {
    return openFormatRun({ context: context, commandText: 'bell fmt' });
  };

  it('opens the run of a project whose install is stale, with the release of the store', async () =>
  {
    const project = await setUp({ lockfile: specPulledAppLockfile, installedLockfile: specAppLockfile });

    const opened = getSpecValue(await openSpecFormatRun(project.context));

    expect(project.proofSystem.starts).toEqual([
      { route: { kind: 'native', pythonPath: '/usr/bin/python3' }, commandText: 'bell fmt' },
    ]);
    expect(opened.project.folderPath).toBe(project.projectFolderPath);
    expect(opened.run.toolchain.folderPath).toBe(project.compilers.getFolderPath(specLockedRelease));
  });

  it('names a missing pin before the fault of the machine, and that one before a download', async () =>
  {
    fakeRegistry.reset();
    const unpinned = await setUp({
      projectManifest: { ...specAppManifest, rattle: null },
      host: SPEC_UNSUPPORTED_HOST,
      fetch: fakeRegistry.fetch,
    });

    expect(getSpecError(await openSpecFormatRun(unpinned.context)).code).toBe('toolchain-not-pinned');

    const pinned = await setUp({ host: SPEC_UNSUPPORTED_HOST, fetch: fakeRegistry.fetch });

    expect(getSpecError(await openSpecFormatRun(pinned.context)).code).toBe('host-unsupported');
    expect(fakeRegistry.requests).toEqual([]);
  });

  it('names no proof kit among what is absent offline, since it formats without one', async () =>
  {
    fakeRegistry.reset();
    const project = toOfflineProject(await setUp({ fetch: fakeRegistry.fetch }));

    const error = getSpecError(await openSpecFormatRun(project.context));

    expect(error.code).toBe('not-stored');
    expect(error.message).toContain(`does not hold the toolchain of ${SPEC_COMPILER_TEXT}.`);
    expect(fakeRegistry.requests).toEqual([]);
  });

  it('takes the release of the store offline, and keeps Docker from downloading the image', async () =>
  {
    const docker = await createSpecDocker('[ "$1" = image ]');
    const project = toOfflineProject(
      await setUp({ host: SPEC_CONTAINER_HOST, env: { PATH: `${docker.folderPath}:/usr/bin:/bin` } }),
    );

    const opened = getSpecValue(await openSpecFormatRun(project.context));

    expect(opened.run.toolchain.folderPath).toBe(project.compilers.getFolderPath(specLockedRelease));
    expect(project.proofSystem.starts).toMatchObject([{ route: { kind: 'container', imagePull: 'never' } }]);
  });
});

describe('openLockedProofRun', () =>
{
  // The project asks for geometry 1.2.0, and its last install left 1.0.0.
  const setUpStale = (params: Parameters<typeof setUp>[0] = {}): ReturnType<typeof setUp> =>
  {
    return setUp({ ...params, lockfile: specPulledAppLockfile, installedLockfile: specAppLockfile });
  };

  const openSpecLockedRun = (project: SpecCompilerProject): ReturnType<typeof openLockedProofRun> =>
  {
    return openLockedProofRun({
      context: project.context,
      commandText: 'bell x',
      files: {
        project: { folderPath: project.projectFolderPath, manifest: specAppManifest },
        lockfile: specPulledAppLockfile,
      },
      versions: listLockedRegistryVersions(specPulledAppLockfile),
    });
  };

  it('opens the run of a project whose install is stale, with the release of the store', async () =>
  {
    const project = await setUpStale();

    const opened = getSpecValue(await openSpecLockedRun(project));

    expect(project.proofSystem.starts).toEqual([
      { route: { kind: 'native', pythonPath: '/usr/bin/python3' }, commandText: 'bell x' },
    ]);
    expect(opened.run.toolchain.folderPath).toBe(project.compilers.getFolderPath(specLockedRelease));
  });

  it('names each missing package and archive in one error offline, before it sends or starts anything', async () =>
  {
    fakeRegistry.reset();
    const project = toOfflineProject(await setUpStale({ fetch: fakeRegistry.fetch }));

    const error = getSpecError(await openSpecLockedRun(project));

    expect(error.code).toBe('not-stored');
    expect(error.message).toContain(
      `does not hold the tarball of geometry@1.2.0, the toolchain of ${SPEC_COMPILER_TEXT}, and the proof kit of ${SPEC_COMPILER_TEXT}.`,
    );
    expect(fakeRegistry.requests).toEqual([]);
    expect(project.proofSystem.starts).toEqual([]);
  });
});

describe.each([
  { name: 'openProgramBuild', open: openProgramBuild },
  { name: 'openStoredProgramBuild', open: openStoredProgramBuild },
])('$name with a compiler of a folder', ({ open }) =>
{
  const openLocalRun = (context: CommandContext, compilerFolderPath: string): ReturnType<typeof openProgramBuild> =>
  {
    return open({
      context: context,
      commandText: 'bell build --target aarch64-darwin',
      target: 'aarch64-darwin',
      compilerFolderPath: compilerFolderPath,
    });
  };

  it.each([
    { title: 'pins no toolchain', manifest: { ...specAppManifest, rattle: null }, lockfile: specAppLockfile },
    { title: 'locks another one for a Mac', manifest: specAppManifest, lockfile: specAppMacLockfile },
  ])('takes it in a project that $title, without a request, and says so', async ({ manifest, lockfile }) =>
  {
    const compilerFolderPath = await createSpecLocalCompiler();
    const project = await setUp({
      projectManifest: manifest,
      lockfile: lockfile,
      host: SPEC_MAC_HOST,
      env: noDockerEnv,
    });

    const opened = getSpecValue(await openLocalRun(project.context, compilerFolderPath));

    expect(opened.run.toolchain).toMatchObject({
      compiler: { commit: SPEC_LOCAL_COMMIT, target: 'aarch64-darwin' },
      folderPath: compilerFolderPath,
      integrities: null,
    });
    expect(opened.programRoute).toEqual({ kind: 'native' });
    expect(listSpecNoticeTexts(project.reportedEvents)).toEqual([
      `Using the local compiler in ${compilerFolderPath}. Its VERSION file names Rattle Foundation 0.1.0-ci at commit ${SPEC_LOCAL_COMMIT}. This build skips the registry integrity check and leaves the lockfile unchanged.`,
    ]);
  });

  it('refuses a folder without one and never falls back to the locked toolchain', async () =>
  {
    const project = await setUp({ lockfile: specAppMacLockfile, host: SPEC_MAC_HOST });

    const error = getSpecError(await openLocalRun(project.context, project.projectFolderPath));

    expect(error.code).toBe('invalid-request');
    expect(project.proofSystem.starts).toEqual([]);
  });
});

describe('openBuildRun for a Mac', () =>
{
  it('runs the compiler of a Mac itself, with its own toolchain and without Docker', async () =>
  {
    const project = await setUp({ lockfile: specAppMacLockfile, host: SPEC_MAC_HOST, env: noDockerEnv });

    const opened = getSpecValue(await openSpecMacBuildRun(project.context));

    expect(project.proofSystem.starts).toEqual([{
      route: { kind: 'native', pythonPath: '/opt/homebrew/bin/python3' },
      commandText: 'bell build --target aarch64-darwin',
    }]);
    expect(opened.programRoute).toEqual({ kind: 'native' });
    expect(opened.run.toolchain).toMatchObject({
      compiler: specLockedMacBuild.compiler,
      folderPath: project.compilers.getFolderPath(specLockedMacBuild),
    });
    expect(project.reportedEvents).toEqual([]);
  });

  it('refuses any other machine before it reads the project', async () =>
  {
    const project = await setUp({ projectManifest: { ...specAppManifest, rattle: null } });

    const error = getSpecError(await openSpecMacBuildRun(project.context));

    expect(error.code).toBe('host-unsupported');
    expect(error.message).toContain('this machine is linux/x64');
  });

  it('names the command that locks one where the project has the toolchain of x86-64 Linux alone', async () =>
  {
    const project = await setUp({ host: SPEC_MAC_HOST });

    expect(getSpecError(await openSpecMacBuildRun(project.context))).toEqual({
      code: 'toolchain-not-installed',
      message: 'rattlebell.lock locks no toolchain rattle-foundation@0.1.0-preview.3 for macOS on Apple silicon.',
      fix:
        `Run \`bell toolchain install --target aarch64-darwin\` in ${project.projectFolderPath}, then run \`bell build --target aarch64-darwin\` again.`,
    });
  });

  it('downloads nothing without a Python, and sends nobody to Docker', async () =>
  {
    fakeRegistry.reset();
    const project = await setUp({
      lockfile: specAppMacLockfile,
      host: { ...SPEC_MAC_HOST, loadPythonProbe: () => Promise.resolve(tooOldPython) },
      env: noDockerEnv,
      fetch: fakeRegistry.fetch,
    });

    const error = getSpecError(await openSpecMacBuildRun(project.context));

    expect(error.code).toBe('host-unsupported');
    expect(error.message).toContain('is Python 3.10.12');
    expect(error.fix).toBe(
      'Install Python 3.11 or later as `python3`, then run `bell build --target aarch64-darwin` again. Without --target, `bell` builds for x86-64 Linux in Docker and needs no Python.',
    );
    expect(fakeRegistry.requests).toEqual([]);
  });
});
