import { readdir, readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import type { BellError } from '@rattlebell/contract/errors';
import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { ProjectManifest } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type { ProofSystem } from '@rattlebell/proof-system/proof-system';

import type { CommandContext } from '../command.ts';
import type { SpecCompilerProject, SpecProofSystem } from '../testing/proof-system.ts';

import { writeEmptyFolderFiles } from '@rattlebell/archive/archive.fixtures';
import { writeFolderFiles } from '@rattlebell/archive/folder-files';
import { createSpecProgram, skipWithoutPosixShell } from '@rattlebell/child-process/program.fixtures';
import { fakeRegistry } from '@rattlebell/contract/client.fixtures';
import { DEFAULT_REGISTRY_URL } from '@rattlebell/contract/commands';
import { packageNameSchema } from '@rattlebell/contract/names';
import { getRootCrate, listProgramNames } from '@rattlebell/proof-system/proof-project';
import { buildSpecSourcesRejected } from '@rattlebell/proof-system/rejected-sources.fixtures';

import { loadInstalledProjectFiles } from '../lib/project-files.ts';
import { loadProject, saveManifest } from '../lib/project.ts';
import { quotePosixShellText } from '../lib/shell-arguments.ts';
import { buildCrateLinkFolderPath } from '../resolve/crate-links.ts';
import { specBellCommand } from '../testing/bell-process.ts';
import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import {
  listSpecProgramLines,
  SPEC_CONTAINER_HOST,
  SPEC_MAC_HOST,
  SPEC_REGISTRY_URL,
  SPEC_UNSUPPORTED_HOST,
} from '../testing/command-context.ts';
import { runSpecBellInContext } from '../testing/command-run.ts';
import { createSpecDocker } from '../testing/docker.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import { specInternalCratesProject, writeSpecInternalCrates } from '../testing/internal-crates.ts';
import { createSpecLocalCompiler, SPEC_LOCAL_COMMIT } from '../testing/local-compiler.ts';
import {
  buildSpecAppLockfile,
  buildSpecCrateManifest,
  buildSpecRegistryEntry,
  specAppLockfile,
  specAppMacLockfile,
  specAppManifest,
  specGeometryManifest,
} from '../testing/project-crates.ts';
import {
  buildSpecProgram,
  buildSpecPrograms,
  createSpecProofSystem,
  setUpSpecCompilerProject,
} from '../testing/proof-system.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { createRouteProofSystem } from '../toolchain/proof-system.ts';
import { runCommand } from './run.ts';

vi.mock('../lib/project.ts', { spy: true });
vi.mock('../lib/project-files.ts', { spy: true });

const INPUT = {
  options: { list: false, release: false, bin: null, package: null, target: null, compiler: null },
  positionals: [],
  programArguments: [],
};
const RELEASE_INPUT = { ...INPUT, options: { ...INPUT.options, release: true } };
const SERVE_INPUT = { ...INPUT, options: { ...INPUT.options, bin: 'serve' } };
const MAC_INPUT = { ...INPUT, options: { ...INPUT.options, target: 'aarch64-darwin' } };

// A project whose build leaves the shell script as its program.
const setUpSpecProgram = (
  script: string,
  machine: { host?: CommandContext['host']; env?: Record<string, string>; } = {},
): Promise<SpecCompilerProject> =>
{
  return setUpSpecCompilerProject({
    proofSystem: createSpecProofSystem({
      buildProject: (run) =>
      {
        return buildSpecProgram(
          run,
          `#!/bin/sh
${script}`,
        );
      },
    }),
    ...machine,
  });
};

describe('runCommand', () =>
{
  it('builds the program, runs it in the folder of the project, and reports each of its lines under --json', async () =>
  {
    const project = await setUpSpecProgram(`echo "$1|$2|$PWD"
echo loud >&2
cat
exit 3`);
    const outputPath = join(project.projectFolderPath, '.rattlebell/build/app');

    const result = getSpecValue(
      await runCommand.run({ ...INPUT, programArguments: ['a b', '--help'] }, project.context),
    );

    expect(result).toEqual({
      kind: 'program',
      name: 'app',
      mode: 'development',
      outputPath: outputPath,
      exitStatus: 3,
    });
    expect(runCommand.exitStatus?.(result)).toBe(3);
    expect(drawSpecResult(runCommand, result)).toEqual({ person: '', plain: '' });
    expect(project.reportedEvents[0]).toEqual({
      kind: 'activity',
      label: 'Compiling app for development',
      progress: null,
    });
    expect(project.reportedEvents.slice(1)).toHaveLength(2);
    expect(project.reportedEvents).toContainEqual({
      kind: 'program-output',
      stream: 'stdout',
      line: `a b|--help|${await realpath(project.projectFolderPath)}`,
    });
    expect(project.reportedEvents).toContainEqual({ kind: 'program-output', stream: 'stderr', line: 'loud' });
  });

  it('builds for release and runs the program of that build', async () =>
  {
    const proofSystem = createSpecProofSystem({
      buildProject: (run) =>
      {
        return buildSpecProgram(
          run,
          `#!/bin/sh
echo "${run.mode} $1"`,
        );
      },
    });
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });

    getSpecValue(await runCommand.run(INPUT, project.context));

    const result = getSpecValue(
      await runCommand.run({ ...RELEASE_INPUT, programArguments: ['ada'] }, project.context),
    );

    expect(result).toEqual({
      kind: 'program',
      name: 'app',
      mode: 'release',
      outputPath: join(project.projectFolderPath, '.rattlebell/release/app'),
      exitStatus: 0,
    });
    expect(proofSystem.starts.map((start) => start.commandText)).toEqual(['bell run', 'bell run --release']);
    expect(project.reportedEvents.at(-1)).toEqual({ kind: 'program-output', stream: 'stdout', line: 'release ada' });
  });

  it('answers 128 plus the signal that ended the program', async () =>
  {
    const project = await setUpSpecProgram('kill -TERM $$');

    expect(getSpecValue(await runCommand.run(INPUT, project.context)).exitStatus).toBe(143);
  });

  it('hands the program the environment of the shell without the variables of bell', async () =>
  {
    const project = await setUpSpecProgram('env', {
      env: { PATH: '/usr/bin:/bin', PORT: '8000', RATTLEBELL_TOKEN: 'bell_ci_spec' },
    });

    getSpecValue(await runCommand.run(INPUT, project.context));

    const lines = listSpecProgramLines(project.reportedEvents);

    expect(lines).toContain('PORT=8000');
    expect(lines.join('\n')).not.toContain('RATTLEBELL_');
  });

  it('runs the program in a container on a machine that does not run it itself', async () =>
  {
    const docker = await createSpecDocker('[ "$1" = run ] && exit 5; exit 1');
    const project = await setUpSpecProgram('exit 0', {
      host: SPEC_CONTAINER_HOST,
      env: { PATH: `${docker.folderPath}:/usr/bin:/bin`, PORT: '8000' },
    });

    const result = getSpecValue(await runCommand.run({ ...INPUT, programArguments: ['ada'] }, project.context));
    const calls = await readFile(docker.callsPath, 'utf8');

    expect(result.exitStatus).toBe(5);
    expect(calls).toContain(' --env PORT ');
    expect(calls).toContain(`49152 ${project.projectFolderPath}/.rattlebell/build/app ada`);
    expect(calls).not.toContain('--interactive');
  });

  it('runs the program of a Mac on the Mac itself, without Docker', async () =>
  {
    const project = await setUpSpecCompilerProject({
      proofSystem: createSpecProofSystem({ buildProject: (run) => buildSpecProgram(run, '#!/bin/sh\nexit 6') }),
      lockfile: specAppMacLockfile,
      host: SPEC_MAC_HOST,
      env: { PATH: '/nowhere' },
    });

    const result = getSpecValue(await runCommand.run(MAC_INPUT, project.context));

    expect(result).toEqual({
      kind: 'program',
      name: 'app',
      mode: 'development',
      outputPath: join(project.projectFolderPath, '.rattlebell/build/aarch64-darwin/app'),
      exitStatus: 6,
    });
  });

  it('names the machine a program for a Mac needs where the system does not start it', async () =>
  {
    const project = await setUpSpecCompilerProject({
      proofSystem: createSpecProofSystem({ buildProject: (run) => buildSpecProgram(run, '#!/nowhere/sh') }),
      lockfile: specAppMacLockfile,
      host: SPEC_MAC_HOST,
    });

    const error = getSpecError(await runCommand.run(MAC_INPUT, project.context));

    expect(error.code).toBe('host-unsupported');
    expect(error.fix).toContain('Run the program on macOS 15 or later on Apple silicon');
    expect(error.fix).toContain('run `bell run --target aarch64-darwin` again');
  });

  it.each([
    { input: INPUT, commandText: 'bell run', mode: 'development' },
    { input: RELEASE_INPUT, commandText: 'bell run --release', mode: 'release' },
  ])('starts nothing where the compiler rejects the sources, and names $commandText in the fix', async (testCase) =>
  {
    const project = await setUpSpecCompilerProject({
      proofSystem: createSpecProofSystem({
        buildProject: () =>
        {
          return Promise.resolve(buildSpecSourcesRejected({ crateName: 'app', message: 'expected `;`' }));
        },
      }),
    });

    const error = getSpecError(await runCommand.run(testCase.input, project.context));

    expect(error.code).toBe('build-failed');
    expect(error.fix).toContain(`run \`${testCase.commandText}\` again`);
    expect(project.reportedEvents).toEqual([
      { kind: 'activity', label: `Compiling app for ${testCase.mode}`, progress: null },
    ]);
  });

  it('runs the program --bin names, of the mode it is called with, and without it the one named like the package', async () =>
  {
    const requested: (readonly string[] | undefined)[] = [];
    const project = await setUpSpecCompilerProject({
      proofSystem: createSpecProofSystem({
        buildProject: (run) =>
        {
          requested.push(run.programNames);
          const serveStatus = run.mode === 'release' ? 5 : 4;

          return buildSpecPrograms(run, { app: '#!/bin/sh\nexit 3', serve: `#!/bin/sh\nexit ${serveStatus}` });
        },
      }),
    });

    await writeEmptyFolderFiles(project.projectFolderPath, ['bins/serve/src/main.rt']);

    expect(getSpecValue(await runCommand.run(INPUT, project.context)).exitStatus).toBe(3);
    expect(getSpecValue(await runCommand.run(SERVE_INPUT, project.context))).toEqual({
      kind: 'program',
      name: 'serve',
      mode: 'development',
      outputPath: join(project.projectFolderPath, '.rattlebell/build/serve'),
      exitStatus: 4,
    });

    const releaseServeInput = { ...SERVE_INPUT, options: { ...SERVE_INPUT.options, release: true } };

    expect(getSpecValue(await runCommand.run(releaseServeInput, project.context))).toEqual({
      kind: 'program',
      name: 'serve',
      mode: 'release',
      outputPath: join(project.projectFolderPath, '.rattlebell/release/serve'),
      exitStatus: 5,
    });
    expect(requested).toEqual([['app'], ['serve'], ['serve']]);
  });

  it('builds the program with the internal crates of the project and of a package below it', async () =>
  {
    const proofSystem = createSpecProofSystem({
      buildProject: (run) => buildSpecProgram(run, '#!/bin/sh\nexit 3'),
    });
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });
    await writeSpecInternalCrates(project.projectFolderPath);

    expect(getSpecValue(await runCommand.run(INPUT, project.context)).exitStatus).toBe(3);
    expect(proofSystem.buildRuns).toMatchObject([{ project: specInternalCratesProject }]);
  });

  it('refuses a program the project does not have before it builds', async () =>
  {
    const proofSystem = createSpecProofSystem({});
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });

    const error = getSpecError(await runCommand.run(SERVE_INPUT, project.context));

    expect(error).toMatchObject({ code: 'invalid-request', message: 'app has no program "serve". It has app.' });
    expect(proofSystem.buildRuns).toEqual([]);
  });

  it.each([{ target: 'arm64-macos', code: 'invalid-request' }, { target: 'aarch64-darwin', code: 'host-unsupported' }])(
    'refuses the target $target on a machine that is no Mac before it builds',
    async (testCase) =>
    {
      const proofSystem = createSpecProofSystem({});
      const project = await setUpSpecCompilerProject({ proofSystem: proofSystem, lockfile: specAppMacLockfile });

      const error = getSpecError(
        await runCommand.run({ ...INPUT, options: { ...INPUT.options, target: testCase.target } }, project.context),
      );

      expect(error.code).toBe(testCase.code);
      expect(proofSystem.buildRuns).toEqual([]);
    },
  );

  it('lets the build say what is wrong with a folder that holds no program', async () =>
  {
    const project = await setUpSpecCompilerProject({
      proofSystem: createSpecProofSystem({
        buildProject: (run) =>
        {
          const [fault] = run.project.programs.faults;

          return Promise.resolve(buildSpecSourcesRejected({ crateName: 'app', message: fault ?? 'no fault' }));
        },
      }),
    });

    await writeEmptyFolderFiles(project.projectFolderPath, ['bins/serve/main.rt']);

    const error = getSpecError(await runCommand.run(SERVE_INPUT, project.context));

    expect(error.code).toBe('build-failed');
    expect(error.message).toContain('the folder "bins/serve" holds no regular file at src/main.rt');
  });

  it.each([
    { title: 'without a name', input: INPUT },
    { title: 'by its name', input: { ...INPUT, positionals: ['serve'] } },
  ])('says that a program in crates/ belongs below bins/ for a run $title', async ({ input }) =>
  {
    const project = await setUpSpecCompilerProject({
      proofSystem: createSpecProofSystem({
        buildProject: (run) =>
        {
          const [fault] = getRootCrate(run.project).internalCrates.faults;

          return Promise.resolve(buildSpecSourcesRejected({ crateName: 'app', message: fault ?? 'no fault' }));
        },
      }),
      projectManifest: buildSpecCrateManifest({
        name: 'app',
        root: 'src/lib.rt',
        dependencies: { geometry: '^1.0.0' },
        rattle: specAppManifest.rattle ?? null,
      }),
    });

    await writeEmptyFolderFiles(project.projectFolderPath, ['src/lib.rt', 'crates/serve/src/main.rt']);

    const error = getSpecError(await runCommand.run(input, project.context));

    expect(error.code).toBe('build-failed');
    expect(error.message).toContain('"crates/serve"');
    expect(error.message).toContain('bins/');
  });

  it.each([
    {
      title: 'a name no program has',
      machine: {},
      root: 'src/main.rt',
      programFiles: ['bins/serve/src/main.rt'],
      options: { release: true, bin: 'server', target: null, compiler: null },
      message: 'app has no program "server". It has app, serve.',
      fix: 'Run `bell run --release --bin serve`, the closest name.',
    },
    {
      title: 'a name no program has, whose arguments it keeps to itself',
      machine: {},
      root: 'src/main.rt',
      programFiles: ['bins/serve/src/main.rt'],
      options: { release: true, bin: 'server', target: null },
      programArguments: ['--password', 'spec-secret'],
      message: 'app has no program "server". It has app, serve.',
      fix: 'Run `bell run --release --bin serve`, the closest name, with the same arguments.',
    },
    {
      title: 'several programs of which none is named like the project',
      machine: {},
      root: 'src/lib.rt',
      programFiles: ['bins/migrate/src/main.rt', 'bins/serve/src/main.rt'],
      options: { release: true, bin: null, target: null, compiler: null },
      message: 'app has several programs, and none is named like it: migrate, serve.',
      fix: 'Name the one to run, such as `bell run --release --bin migrate`.',
    },
    {
      title: 'several programs for a Mac',
      machine: { lockfile: specAppMacLockfile, host: SPEC_MAC_HOST },
      root: 'src/lib.rt',
      programFiles: ['bins/migrate/src/main.rt', 'bins/serve/src/main.rt'],
      options: { release: false, bin: null, target: 'aarch64-darwin' },
      message: 'app has several programs, and none is named like it: migrate, serve.',
      fix: 'Name the one to run, such as `bell run --target aarch64-darwin --bin migrate`.',
    },
    {
      title: 'a library for a Mac',
      machine: { lockfile: specAppMacLockfile, host: SPEC_MAC_HOST },
      root: 'src/lib.rt',
      programFiles: [],
      options: { release: true, bin: null, target: 'aarch64-darwin' },
      message: 'app is a library, so there is no program to run.',
      fix:
        'Run `bell build --release --target aarch64-darwin` to compile the library, or `bell run --release --target aarch64-darwin` in a project that names src/main.rt as its root in rattlebell.json or has a program such as bins/serve/src/main.rt.',
    },
  ])('names the command as it was called in the fix for $title', async (testCase) =>
  {
    const project = await setUpSpecCompilerProject({
      proofSystem: createSpecProofSystem({}),
      projectManifest: buildSpecCrateManifest({
        name: 'app',
        root: testCase.root,
        dependencies: { geometry: '^1.0.0' },
        rattle: specAppManifest.rattle ?? null,
      }),
      ...testCase.machine,
    });

    await writeEmptyFolderFiles(project.projectFolderPath, testCase.programFiles);

    const input = {
      ...INPUT,
      options: { ...INPUT.options, ...testCase.options },
      programArguments: testCase.programArguments ?? [],
    };

    expect(getSpecError(await runCommand.run(input, project.context)))
      .toEqual({ code: 'invalid-request', message: testCase.message, fix: testCase.fix });
  });

  it('refuses a project whose root is a library before it builds', async () =>
  {
    const proofSystem = createSpecProofSystem({});
    const project = await setUpSpecCompilerProject({
      proofSystem: proofSystem,
      projectManifest: buildSpecCrateManifest({
        name: 'app',
        root: 'src/lib.rt',
        dependencies: { geometry: '^1.0.0' },
        rattle: specAppManifest.rattle ?? null,
      }),
    });

    expect(getSpecError(await runCommand.run(INPUT, project.context))).toEqual({
      code: 'invalid-request',
      message: 'app is a library, so there is no program to run.',
      fix:
        'Run `bell build` to compile the library, or `bell run` in a project that names src/main.rt as its root in rattlebell.json or has a program such as bins/serve/src/main.rt.',
    });
    expect(proofSystem.buildRuns).toEqual([]);
    expect(await readdir(join(project.projectFolderPath, '.rattlebell'))).toEqual(['crates']);
  });
});

const buildSpecScriptsManifest = (
  scripts: Record<string, string>,
  dependencies: Record<string, unknown> = { geometry: '^1.0.0' },
): ProjectManifest =>
{
  return buildSpecCrateManifest({
    name: 'app',
    root: 'src/main.rt',
    dependencies: dependencies,
    rattle: specAppManifest.rattle ?? null,
    scripts: scripts,
  });
};

// A crate the project app installs.
type SpecDependency = {
  // The name in the lockfile, which the manifest in its folder may contradict.
  lockedName: PackageName;
  manifest: ProjectManifest;
  // What app writes for it in its dependencies; null for a crate that only another one depends on.
  range: unknown;
  lockEntry: Record<string, unknown>;
  // Empty files below its folder.
  filePaths: string[];
};

const buildSpecDependency = (name: string, filePaths: string[]): SpecDependency =>
{
  return {
    lockedName: packageNameSchema.parse(name),
    manifest: buildSpecCrateManifest({ name: name, version: '1.2.0', root: 'src/lib.rt' }),
    range: '^1.0.0',
    lockEntry: buildSpecRegistryEntry([], '1.2.0'),
    filePaths: filePaths,
  };
};

const specHttpDependency = buildSpecDependency('acme__http', ['bins/serve/src/main.rt', 'bins/sync/src/main.rt']);

const SPEC_HTTP_OPTION = { package: '@acme/http' };

const SPEC_SYNC_NOTICE =
  'sync is a program of @acme/http 1.2.0, built on this machine from its installed source. It is not the file the registry proved.';

const setUpSpecDependencies = async (
  params: Omit<Parameters<typeof setUpSpecCompilerProject>[0], 'projectManifest' | 'crateManifests'> & {
    scripts: Record<string, string>;
    dependencies: SpecDependency[];
    // Its toolchain stays, and its packages give way to the dependencies; left out, specAppLockfile.
    lockfile?: LockfileFormat2;
  },
): Promise<SpecCompilerProject> =>
{
  const ranges = params.dependencies.flatMap((dependency) =>
  {
    return dependency.range === null ? [] : [[dependency.manifest.name, dependency.range] as const];
  });
  const lockEntries = params.dependencies.map((dependency) => [dependency.lockedName, dependency.lockEntry] as const);
  const crateManifests = params.dependencies.map((dependency) =>
  {
    return [dependency.lockedName, dependency.manifest] as const;
  });
  const project = await setUpSpecCompilerProject({
    ...params,
    projectManifest: buildSpecScriptsManifest(params.scripts, Object.fromEntries(ranges)),
    lockfile: {
      ...(params.lockfile ?? specAppLockfile),
      packages: buildSpecAppLockfile(Object.fromEntries(lockEntries)).packages,
    },
    crateManifests: Object.fromEntries(crateManifests),
  });

  for (const { lockedName, filePaths } of params.dependencies)
  {
    await writeEmptyFolderFiles(buildCrateLinkFolderPath(project.projectFolderPath, lockedName), filePaths);
  }

  return project;
};

// A project with the scripts, the root program app, the program serve, and the dependencies, without them geometry
// alone. Its programs print their name and their arguments, those of a dependency behind the name of its crate. Any
// request ends the spec, unless it brings a fetch of its own, which also leaves the store empty.
const setUpNamedProject = async (
  params: {
    scripts?: Record<string, string>;
    dependencies?: SpecDependency[];
    proofSystem?: SpecProofSystem;
    host?: CommandContext['host'];
    env?: Record<string, string>;
    fetch?: typeof fetch;
  } = {},
): Promise<SpecCompilerProject> =>
{
  const { scripts, dependencies, proofSystem, ...machine } = params;
  const project = await setUpSpecDependencies({
    proofSystem: proofSystem ?? createSpecProofSystem({
      buildProject: (run) =>
      {
        const rootName = getRootCrate(run.project).name;
        const programTexts = (run.programNames ?? listProgramNames(run.project)).map((name) =>
        {
          return [name, `#!/bin/sh\necho "${rootName === 'app' ? '' : `${rootName} `}${name} $*"`] as const;
        });

        return buildSpecPrograms(run, Object.fromEntries(programTexts));
      },
    }),
    scripts: scripts ?? {},
    dependencies: dependencies ?? [{
      lockedName: specGeometryManifest.name,
      manifest: specGeometryManifest,
      range: '^1.0.0',
      lockEntry: buildSpecRegistryEntry([]),
      filePaths: [],
    }],
    env: { PATH: '/usr/bin:/bin' },
    ...machine,
  });

  await writeEmptyFolderFiles(project.projectFolderPath, ['bins/serve/src/main.rt']);

  return project;
};

// A project whose scripts find the real bell on their PATH, which reads the project from the disk.
const setUpNestedProject = async (scripts: Record<string, string>): Promise<SpecCompilerProject> =>
{
  const bellFolderPath = await createSpecProgram(
    'bell',
    `exec ${specBellCommand.map(quotePosixShellText).join(' ')} "$@"`,
  );
  const project = await setUpNamedProject({
    scripts: scripts,
    env: { PATH: `${bellFolderPath}:/usr/bin:/bin`, RATTLEBELL_HOME: await createTemporaryFolder() },
  });

  getSpecValue(
    await saveManifest({ folderPath: project.projectFolderPath, manifest: buildSpecScriptsManifest(scripts) }),
  );

  return project;
};

// Notes each signal it gets. It goes on for a while after the first one, so a second one is counted too, and ends by
// itself where none comes.
const SPEC_SIGNAL_SCRIPT =
  `trap 'seen=1; echo SIGINT >> signals' INT; trap 'seen=1; echo SIGTERM >> signals' TERM; echo ready > signals; i=0; until [ -n "$seen" ] || [ $i -ge 100 ]; do sleep 0.05; i=$((i + 1)); done; sleep 0.5; sleep 0.5; exit 7`;

const buildNamedInput = (
  name: string,
  options: { release?: boolean; bin?: string; package?: string; } = {},
): Parameters<typeof runCommand.run>[0] =>
{
  return { options: { ...INPUT.options, ...options }, positionals: [name], programArguments: [] };
};

describe('bell run --list', () =>
{
  const listInput = { ...INPUT, options: { ...INPUT.options, list: true } };
  const httpInput = { ...listInput, options: { ...listInput.options, ...SPEC_HTTP_OPTION } };

  it('lists project calls even without an install and keeps both sides of a name collision', async () =>
  {
    const project = await setUpNamedProject({
      scripts: { serve: 'echo private-body', 'build:docs': 'exit 44' },
      dependencies: [specHttpDependency],
      host: SPEC_UNSUPPORTED_HOST,
    });

    vi.mocked(loadInstalledProjectFiles).mockRejectedValue(new Error('The project list needs no install.'));

    const result = getSpecValue(await runCommand.run(listInput, project.context));

    expect(result).toEqual({
      kind: 'list',
      source: 'project',
      package: 'app',
      version: specAppManifest.version,
      scripts: ['build:docs', 'serve'],
      programs: ['app', 'serve'],
      dependencies: ['acme__http'],
      exitStatus: 0,
    });
    expect(runCommand.exitStatus?.(result)).toBe(0);
    expect(project.reportedEvents).toEqual([]);

    const { person, plain } = drawSpecResult(runCommand, result);

    for (const [command, text] of [['b', person], ['bell', plain]] as const)
    {
      expect(text).toContain(`${command} run build:docs`);
      expect(text).toContain(`${command} run serve`);
      expect(text).toContain(`${command} run --bin serve`);
      expect(text).toContain(`${command} run --list --package @acme/http`);
      expect(text).not.toContain('private-body');
    }
  });

  it('lists only the installed programs of --package and names it in every call', async () =>
  {
    const project = await setUpNamedProject({
      scripts: { serve: 'exit 44' },
      dependencies: [specHttpDependency, buildSpecDependency('web', ['bins/send/src/main.rt'])],
      host: SPEC_UNSUPPORTED_HOST,
    });
    const result = getSpecValue(await runCommand.run(httpInput, project.context));

    expect(result).toEqual({
      kind: 'list',
      source: 'dependency',
      package: 'acme__http',
      version: '1.2.0',
      scripts: [],
      programs: ['serve', 'sync'],
      dependencies: [],
      exitStatus: 0,
    });
    expect(project.reportedEvents).toEqual([]);
    expect(drawSpecResult(runCommand, result).plain).toContain('bell run --package @acme/http serve');
  });

  it('distinguishes an empty list from an unknown dependency', async () =>
  {
    const project = await setUpNamedProject({ dependencies: [buildSpecDependency('acme__http', [])] });
    const result = getSpecValue(await runCommand.run(httpInput, project.context));

    expect(result).toMatchObject({ kind: 'list', programs: [] });
    expect(drawSpecResult(runCommand, result).plain).toContain('No programs');
    expect(
      getSpecError(
        await runCommand.run({
          ...listInput,
          options: { ...listInput.options, package: 'missing' },
        }, project.context),
      ).code,
    ).toBe('program-not-found');
  });

  it('keeps --list in the fix for a stale install', async () =>
  {
    const project = await setUpSpecCompilerProject({
      projectManifest: buildSpecScriptsManifest({}, { acme__http: '^1.0.0' }),
      proofSystem: createSpecProofSystem({}),
    });
    const error = getSpecError(await runCommand.run(httpInput, project.context));

    expect(error.code).toBe('not-installed');
    expect(error.fix).toContain('bell run --list --package @acme/http');
  });

  it.each([
    { title: 'project', input: listInput, folder: null, call: 'bell run --list' },
    {
      title: 'dependency',
      input: httpInput,
      folder: specHttpDependency.lockedName,
      call: 'bell run --list --package @acme/http',
    },
  ])('reports a faulty $title program instead of giving a partial list', async ({ input, folder, call }) =>
  {
    const project = await setUpNamedProject({ dependencies: [specHttpDependency] });
    const path = folder === null
      ? project.projectFolderPath
      : buildCrateLinkFolderPath(project.projectFolderPath, folder);

    await writeEmptyFolderFiles(path, ['bins/broken/main.rt']);

    const error = getSpecError(await runCommand.run(input, project.context));

    expect(error.code).toBe('build-failed');
    expect(error.message).toContain('bins/broken');
    expect(error.fix).toContain(call);
  });

  it('names a program that stands below crates/ by mistake instead of leaving it out of the list', async () =>
  {
    const project = await setUpNamedProject();

    await writeEmptyFolderFiles(project.projectFolderPath, ['crates/migrate/src/main.rt']);

    const error = getSpecError(await runCommand.run(listInput, project.context));

    expect(error.code).toBe('build-failed');
    expect(error.message).toContain('"crates/migrate"');
    expect(error.fix).toContain('bell run --list');
  });

  it.each([
    { ...listInput, positionals: ['serve'] },
    { ...listInput, programArguments: ['private-word'] },
    { ...listInput, options: { ...listInput.options, bin: 'serve' } },
    { ...listInput, options: { ...listInput.options, release: true } },
    { ...listInput, options: { ...listInput.options, target: 'x86_64-linux' } },
    { ...listInput, options: { ...listInput.options, compiler: 'somewhere' } },
  ])('refuses other arguments before reading the project %#', async (input) =>
  {
    const project = await setUpNamedProject();

    vi.mocked(loadProject).mockRejectedValue(new Error('The call alone is refused.'));

    const error = getSpecError(await runCommand.run(input, project.context));

    expect(error.code).toBe('invalid-request');
    expect(error.message).toContain('--list');
    expect(error.message).not.toContain('private-word');
  });
});

describe('runCommand with a name', () =>
{
  it('starts the script before the program of that name, in the folder of the project', async () =>
  {
    skipWithoutPosixShell();

    const project = await setUpNamedProject({ scripts: { serve: 'echo "script $PWD"; exit 3; echo' } });

    const result = getSpecValue(await runCommand.run(buildNamedInput('serve'), project.context));

    expect(result).toEqual({ kind: 'script', name: 'serve', exitStatus: 3 });
    expect(runCommand.exitStatus?.(result)).toBe(3);
    expect(listSpecProgramLines(project.reportedEvents)).toEqual([
      `script ${await realpath(project.projectFolderPath)}`,
    ]);
  });

  it('starts the program of that name with the arguments, and reaches it by --bin beside a script', async () =>
  {
    const project = await setUpNamedProject({ scripts: { app: 'echo script' } });

    const named = getSpecValue(
      await runCommand.run({ ...buildNamedInput('serve'), programArguments: ['--port', '1'] }, project.context),
    );
    const chosen = getSpecValue(
      await runCommand.run({ ...INPUT, options: { ...INPUT.options, bin: 'app' } }, project.context),
    );

    expect(named).toEqual({
      kind: 'program',
      name: 'serve',
      mode: 'development',
      outputPath: join(project.projectFolderPath, '.rattlebell/build/serve'),
      exitStatus: 0,
    });
    expect(chosen).toMatchObject({ kind: 'program', name: 'app' });
    expect(listSpecProgramLines(project.reportedEvents)).toEqual(['serve --port 1', 'app ']);
  });

  it.each([
    { argv: ['run', 'serve', '--port', '1'], line: 'serve --port 1' },
    { argv: ['run', 'serve', '--', 'a'], line: 'serve -- a' },
    { argv: ['run', '--', 'serve'], line: 'app serve' },
    { argv: ['run', '--bin', 'serve', '--', '--port', '1'], line: 'serve --port 1' },
  ])('reads $argv as $line', async (testCase) =>
  {
    const project = await setUpNamedProject();

    const run = await runSpecBellInContext(project.context, ['--json', ...testCase.argv]);

    expect(run.exitStatus).toBe(0);
    expect(run.stderr).toContain(JSON.stringify({ kind: 'program-output', stream: 'stdout', line: testCase.line }));
  });

  it.each([
    { title: 'a script', name: 'dev', options: {}, code: null },
    { title: 'a program of the project', name: 'serve', options: {}, code: 'toolchain-not-installed' },
    { title: 'a program of a dependency', name: 'sync', options: {}, code: 'toolchain-not-installed' },
    {
      title: 'a program of --package',
      name: 'serve',
      options: { package: '@acme/http' },
      code: 'toolchain-not-installed',
    },
    { title: 'a name nobody has', name: 'migrate', options: {}, code: 'program-not-found' },
    {
      title: 'a package nobody installed',
      name: 'serve',
      options: { package: '@acme/files' },
      code: 'program-not-found',
    },
  ])('sends no request for $title with an empty toolchain store', async (testCase) =>
  {
    if (testCase.name === 'dev')
    {
      skipWithoutPosixShell();
    }

    fakeRegistry.reset();

    const project = await setUpNamedProject({
      scripts: { dev: 'echo hi' },
      dependencies: [specHttpDependency],
      fetch: fakeRegistry.fetch,
    });

    const outcome = await runCommand.run(buildNamedInput(testCase.name, testCase.options), project.context);

    expect(outcome.success ? null : outcome.error.code).toBe(testCase.code);
    expect(fakeRegistry.requests).toEqual([]);
  });

  it('runs a script without an install, a toolchain, and Docker', async () =>
  {
    skipWithoutPosixShell();

    const project = await setUpNamedProject({
      scripts: { dev: 'echo hi' },
      host: SPEC_UNSUPPORTED_HOST,
      fetch: fakeRegistry.fetch,
    });

    vi.mocked(loadInstalledProjectFiles).mockRejectedValue(new Error('A script reads no lockfile.'));

    getSpecValue(await runCommand.run(buildNamedInput('dev'), project.context));

    expect(listSpecProgramLines(project.reportedEvents)).toEqual(['hi']);
  });

  it.each([
    { title: 'by name', input: buildNamedInput('app'), programName: 'app', pullCount: 2 },
    { title: 'of a dependency', input: buildNamedInput('sync'), programName: 'sync', pullCount: 2 },
    { title: 'without a name', input: INPUT, programName: 'app', pullCount: 0 },
  ])('keeps Docker from a download in $pullCount of the two containers of a run $title', async (testCase) =>
  {
    const docker = await createSpecDocker(`case "$*" in
  image* | run*' --network none '*) exit 0 ;;
  run*) exit 5 ;;
esac
exit 1`);
    const env = { PATH: `${docker.folderPath}:/usr/bin:/bin` };
    const project = await setUpSpecDependencies({
      proofSystem: createSpecProofSystem({}),
      scripts: {},
      dependencies: [{ ...specHttpDependency, filePaths: ['src/lib.rt', ...specHttpDependency.filePaths] }],
      host: SPEC_CONTAINER_HOST,
      env: env,
    });

    await writeEmptyFolderFiles(project.projectFolderPath, ['src/main.rt']);

    const result = getSpecValue(
      await runCommand.run(testCase.input, {
        ...project.context,
        // The fake Docker compiles nothing, so the spec leaves the program in its place.
        buildProofSystem: (start) =>
        {
          const proofSystem = createRouteProofSystem({
            ...start,
            platform: 'darwin',
            folderPath: project.projectFolderPath,
            env: env,
          });

          return Promise.resolve({
            ...proofSystem,
            buildProject: async (run) =>
            {
              await proofSystem.buildProject(run);

              return buildSpecPrograms(run, { [testCase.programName]: '#!/bin/sh' });
            },
          });
        },
      }),
    );
    const calls = await readFile(docker.callsPath, 'utf8');

    expect(result.exitStatus).toBe(5);
    expect(calls.match(/^run --rm /gmu)).toHaveLength(2);
    expect(calls.match(/^run --rm .* --pull never /gmu) ?? []).toHaveLength(testCase.pullCount);
    expect(calls.match(/--pull/gu) ?? []).toHaveLength(testCase.pullCount);
  });

  it('ends before both containers where the image is not on the machine, and names the whole call', async () =>
  {
    const docker = await createSpecDocker('exit 1');
    const project = await setUpNamedProject({
      host: SPEC_CONTAINER_HOST,
      env: { PATH: `${docker.folderPath}:/usr/bin:/bin` },
    });

    const error = getSpecError(await runCommand.run(buildNamedInput('serve', { release: true }), project.context));

    expect(error.code).toBe('docker-run-failed');
    expect(error.fix).toContain('run `bell run --release serve` again');
    expect(await readFile(docker.callsPath, 'utf8')).not.toMatch(/^run /mu);
  });

  it.each([
    { title: 'a program', name: 'serve' },
    { title: 'a program of a dependency', name: 'sync' },
  ])('hands $title in a script no variable of bell, which the script itself has', async ({ name }) =>
  {
    skipWithoutPosixShell();

    const project = await setUpNamedProject({
      scripts: { dev: 'env' },
      dependencies: [specHttpDependency],
      proofSystem: createSpecProofSystem({
        buildProject: (run) => buildSpecPrograms(run, { [name]: '#!/bin/sh\nenv' }),
      }),
      env: { PATH: '/usr/bin:/bin', RATTLEBELL_TOKEN: 'bell_ci_spec' },
    });

    getSpecValue(await runCommand.run(buildNamedInput('dev'), project.context));

    const scriptLines = listSpecProgramLines(project.reportedEvents);
    const scriptEnv = Object.fromEntries(scriptLines.map((line) =>
    {
      const separatorIndex = line.indexOf('=');

      return [line.slice(0, separatorIndex), line.slice(separatorIndex + 1)];
    }));

    expect(Object.keys(scriptEnv)).toEqual(
      expect.arrayContaining(['RATTLEBELL_TOKEN', 'RATTLEBELL_RUNNING_SCRIPTS']),
    );

    getSpecValue(await runCommand.run(buildNamedInput(name), { ...project.context, env: scriptEnv }));

    const programText = listSpecProgramLines(project.reportedEvents).slice(scriptLines.length).join('\n');

    expect(programText).toContain('PATH=');
    expect(programText).not.toContain('RATTLEBELL_');
  });

  it('ends a chain of scripts that comes back before the third start', async () =>
  {
    const project = await setUpNestedProject({ a: 'echo start a; bell run b', b: 'echo start b; bell run a' });

    const result = getSpecValue(await runCommand.run(buildNamedInput('a'), project.context));
    const lines = listSpecProgramLines(project.reportedEvents);

    expect(result).toEqual({ kind: 'script', name: 'a', exitStatus: 1 });
    expect(lines.filter((line) => line.startsWith('start '))).toEqual(['start a', 'start b']);
    expect(lines.join('\n')).toContain('a → b → a');
  });

  it.each<{ signal: NodeJS.Signals; }>([{ signal: 'SIGINT' }, { signal: 'SIGTERM' }])(
    'hands what a bell in a script started one $signal of a call under --json',
    async ({ signal }) =>
    {
      const project = await setUpNestedProject({
        dev: 'exec bell run inner',
        inner: SPEC_SIGNAL_SCRIPT,
      });
      const signalsPath = join(project.projectFolderPath, 'signals');
      const running = runCommand.run(buildNamedInput('dev'), project.context);

      await vi.waitFor(async () => expect(await readFile(signalsPath, 'utf8')).toBe('ready\n'), 4000);
      process.emit(signal, signal);

      expect(getSpecValue(await running)).toEqual({ kind: 'script', name: 'dev', exitStatus: 7 });
      expect(await readFile(signalsPath, 'utf8')).toBe(`ready\n${signal}\n`);
    },
    10_000,
  );

  it('hands on the SIGTERM a script under --json sends to a bell it started', async () =>
  {
    const project = await setUpNestedProject({
      // It waits for the inner script no longer than the bell that starts it runs.
      dev: 'bell run inner & pid=$!; until [ -s signals ] || ! kill -0 $pid; do sleep 0.05; done; kill $pid; wait $pid',
      inner: SPEC_SIGNAL_SCRIPT,
    });

    const result = getSpecValue(await runCommand.run(buildNamedInput('dev'), project.context));

    expect(await readFile(join(project.projectFolderPath, 'signals'), 'utf8')).toBe('ready\nSIGTERM\n');
    expect(result).toEqual({ kind: 'script', name: 'dev', exitStatus: 7 });
  }, 15_000);

  it.each<{ signal: NodeJS.Signals; receivers: string[]; }>([
    { signal: 'SIGTERM', receivers: ['shell'] },
    // As a terminal does when it closes.
    { signal: 'SIGHUP', receivers: ['shell', 'started'] },
  ])('hands a $signal of a call under --json to $receivers of a script', async ({ signal, receivers }) =>
  {
    skipWithoutPosixShell();

    const project = await setUpNamedProject({
      scripts: {
        // What the shell started holds the output open, so bell waits a while for it once the shell ended.
        dev:
          `trap 'echo shell >> signals; exit 7' TERM HUP; (trap 'echo started >> signals' TERM HUP; echo ready > signals; i=0; while [ $i -lt 40 ]; do sleep 0.05; i=$((i + 1)); done) & wait`,
      },
    });
    const signalsPath = join(project.projectFolderPath, 'signals');
    const running = runCommand.run(buildNamedInput('dev'), project.context);

    await vi.waitFor(async () => expect(await readFile(signalsPath, 'utf8')).toBe('ready\n'), 4000);
    process.emit(signal, signal);

    expect(getSpecValue(await running)).toEqual({ kind: 'script', name: 'dev', exitStatus: 7 });
    expect((await readFile(signalsPath, 'utf8')).trimEnd().split('\n').toSorted()).toEqual(['ready', ...receivers]);
  }, 10_000);

  it.each([
    { title: 'a name nobody has', name: 'depoly', options: {}, code: 'program-not-found' },
    { title: 'an option a script does not take', name: 'deploy', options: { release: true }, code: 'invalid-request' },
    { title: 'a name beside --bin', name: 'deploy', options: { bin: 'serve' }, code: 'invalid-request' },
    { title: 'a name two dependencies have', name: 'sync', options: {}, code: 'invalid-request' },
  ])('shows no argument in the error of $title, and says that they stay', async (testCase) =>
  {
    const project = await setUpNamedProject({
      scripts: { deploy: 'echo hi' },
      dependencies: [specHttpDependency, buildSpecDependency('acme__files', ['bins/sync/src/main.rt'])],
    });

    const error = getSpecError(
      await runCommand.run({
        ...buildNamedInput(testCase.name, testCase.options),
        programArguments: ['--password', 'hunter2'],
      }, project.context),
    );

    expect(error.code).toBe(testCase.code);
    expect(`${error.message} ${error.fix}`).not.toMatch(/--password|hunter2/u);
    expect(error.fix).toContain('with the same arguments');
  });

  it('refuses an option of a build for a script, which then does not start', async () =>
  {
    const project = await setUpNamedProject({ scripts: { dev: 'echo hi' } });

    const error = getSpecError(await runCommand.run(buildNamedInput('dev', { release: true }), project.context));

    expect(error).toMatchObject({
      code: 'invalid-request',
      message: expect.stringContaining('no --release') as unknown,
    });
    expect(project.reportedEvents).toEqual([]);
  });

  it('refuses a name beside --bin before it reads the project', async () =>
  {
    const project = await setUpNamedProject();

    vi.mocked(loadProject).mockRejectedValue(new Error('The call alone is refused.'));

    const error = getSpecError(await runCommand.run(buildNamedInput('foo', { bin: 'serve' }), project.context));

    expect(error.code).toBe('invalid-request');
    expect(error.fix).toContain(`\`bell run --registry ${SPEC_REGISTRY_URL} --bin serve -- foo\``);
  });

  it('ends a name nobody has with the fault below bins/, before it asks for a toolchain', async () =>
  {
    fakeRegistry.reset();

    const project = await setUpNamedProject({ fetch: fakeRegistry.fetch, host: SPEC_UNSUPPORTED_HOST });

    await writeEmptyFolderFiles(project.projectFolderPath, ['bins/migrate/main.rt']);

    expect(getSpecError(await runCommand.run(buildNamedInput('migrate', { release: true }), project.context))).toEqual({
      code: 'build-failed',
      message: `The compiler rejects the sources of the project:
  app: the folder "bins/migrate" holds no regular file at src/main.rt or src/main.rs, so it is no program`,
      fix:
        'Fix each error at the place it names, or, in an installed package, install another version of it, then run `bell run --release migrate` again.',
    });
    expect(fakeRegistry.requests).toEqual([]);
  });

  it.each([
    { name: 'servr', fix: 'Run `bell run serve`, the closest name. For a published package, run `bell x servr`.' },
    {
      name: '@acme/migrate@1.2.0',
      fix: 'Name one of them, such as `bell run dev`. For a published package, run `bell x @acme/migrate@1.2.0`.',
    },
    { name: 'no-package', fix: 'Name one of them, such as `bell run dev`.' },
    { name: 'constructor', fix: expect.stringContaining('`bell x constructor`') as string },
  ])('lists the scripts and the programs for $name, which nobody has', async (testCase) =>
  {
    const project = await setUpNamedProject({ scripts: { dev: 'echo hi' } });

    const error = getSpecError(
      await runCommand.run(buildNamedInput(testCase.name), { ...project.context, registryUrl: DEFAULT_REGISTRY_URL }),
    );

    expect(error).toEqual({
      code: 'program-not-found',
      message:
        `The project has no script and no program "${testCase.name}". Its scripts are dev. Its programs are app, serve.`,
      fix: testCase.fix,
    });
  });

  it('names the registry in the call of bell x that would miss it', async () =>
  {
    const project = await setUpNamedProject();

    const error = getSpecError(await runCommand.run(buildNamedInput('migrate'), project.context));

    expect(error.fix).toContain(`\`bell x --registry ${SPEC_REGISTRY_URL} migrate\``);
  });

  it.each<{ title: string; buildProject: ProofSystem['buildProject']; code: BellError['code']; }>([
    {
      title: 'the compiler rejects the sources',
      buildProject: () =>
      {
        return Promise.resolve(buildSpecSourcesRejected({ crateName: 'app', message: 'expected `;`' }));
      },
      code: 'build-failed',
    },
    {
      title: 'the system does not start the program',
      buildProject: (run) => buildSpecPrograms(run, { app: '', serve: '#!/nowhere/sh' }),
      code: 'host-unsupported',
    },
  ])('names the whole call in the fix where $title', async (testCase) =>
  {
    const project = await setUpNamedProject({
      proofSystem: createSpecProofSystem({ buildProject: testCase.buildProject }),
    });

    const error = getSpecError(await runCommand.run(buildNamedInput('serve', { release: true }), project.context));

    expect(error.code).toBe(testCase.code);
    expect(error.fix).toContain('run `bell run --release serve` again');
  });
});

describe('runCommand with a program of a dependency', () =>
{
  it.each([
    { name: 'serve', line: 'serve option' },
    { name: 'sync', line: 'acme__http sync option' },
  ])('uses the local Mac compiler for a program named $name without downloading one', async ({ name, line }) =>
  {
    skipWithoutPosixShell();
    const project = await setUpNamedProject({ dependencies: [specHttpDependency], host: SPEC_MAC_HOST });
    const compiler = await createSpecLocalCompiler();

    const run = await runSpecBellInContext(project.context, [
      '--json',
      'run',
      '--target',
      'aarch64-darwin',
      '--compiler',
      compiler,
      name,
      'option',
    ]);

    expect(run.exitStatus).toBe(0);
    expect(run.stderr).toContain(JSON.stringify({ kind: 'program-output', stream: 'stdout', line: line }));
    expect(run.stderr).toContain(SPEC_LOCAL_COMMIT);
  });

  it('builds the program from the dependency as the root, says that it is not the proved file, and starts it', async () =>
  {
    const project = await setUpNamedProject({ dependencies: [specHttpDependency] });

    const result = getSpecValue(
      await runCommand.run({ ...buildNamedInput('sync'), programArguments: ['--port', '1'] }, project.context),
    );

    expect(result).toEqual({
      kind: 'dependency-program',
      name: 'sync',
      package: 'acme__http',
      version: '1.2.0',
      mode: 'development',
      outputPath: join(project.projectFolderPath, '.rattlebell/build/dependency-programs/acme__http/sync'),
      exitStatus: 0,
    });
    expect(await readdir(join(project.projectFolderPath, '.rattlebell/build/dependency-programs/acme__http'))).toEqual([
      'sync',
    ]);
    expect(project.reportedEvents).toEqual([
      { kind: 'activity', label: 'Compiling @acme/http for development', progress: null },
      { kind: 'notice', text: SPEC_SYNC_NOTICE },
      { kind: 'program-output', stream: 'stdout', line: 'acme__http sync --port 1' },
    ]);
  });

  it('builds the program with the internal crates of its package it uses', async () =>
  {
    const proofSystem = createSpecProofSystem({
      buildProject: (run) => buildSpecPrograms(run, { sync: '#!/bin/sh\nexit 0' }),
    });
    const project = await setUpNamedProject({ dependencies: [specHttpDependency], proofSystem: proofSystem });

    await writeFolderFiles(buildCrateLinkFolderPath(project.projectFolderPath, specHttpDependency.lockedName), {
      'bins/sync/src/main.rt': 'use acme__http___codec::decode;\n',
      'crates/codec/src/lib.rt': '',
    });

    getSpecValue(await runCommand.run(buildNamedInput('sync'), project.context));

    expect(proofSystem.buildRuns[0]?.project).toMatchObject({
      crates: [{ name: 'acme__http', internalCrates: { found: [{ name: 'acme__http___codec' }], faults: [] } }],
      programs: {
        found: [{ name: 'serve', usedCrateNames: [] }, { name: 'sync', usedCrateNames: ['acme__http___codec'] }],
        faults: [],
      },
    });
  });

  it('writes the notice as one line on stderr, and as a notice under --json', async () =>
  {
    const project = await setUpNamedProject({
      dependencies: [specHttpDependency],
      // Without --json it writes to the terminal of the spec itself, so it prints nothing.
      proofSystem: createSpecProofSystem({
        buildProject: (run) => buildSpecPrograms(run, { sync: '#!/bin/sh\nexit 0\n' }),
      }),
    });

    const plainRun = await runSpecBellInContext(project.context, ['run', 'sync']);
    const jsonRun = await runSpecBellInContext(project.context, ['--json', 'run', 'sync']);

    expect(plainRun.exitStatus).toBe(0);
    expect(plainRun.stderr.split('\n').filter((line) => line.includes(SPEC_SYNC_NOTICE))).toHaveLength(1);
    expect(plainRun.stdout).not.toContain(SPEC_SYNC_NOTICE);
    expect(jsonRun.stderr.split('\n')).toContain(JSON.stringify({ kind: 'notice', text: SPEC_SYNC_NOTICE }));
  });

  it('starts the script and the program of the project before it, and reaches it by --package', async () =>
  {
    skipWithoutPosixShell();

    const project = await setUpNamedProject({ scripts: { sync: 'echo script' }, dependencies: [specHttpDependency] });
    const ownPath = join(project.projectFolderPath, '.rattlebell/release/serve');

    getSpecValue(await runCommand.run(buildNamedInput('sync'), project.context));
    getSpecValue(await runCommand.run(buildNamedInput('serve', { release: true }), project.context));

    const ownProgram = await readFile(ownPath, 'utf8');

    // A name of a crate may be typed in any case and with its scope.
    for (const packageText of ['@acme/http', 'acme__http', '@Acme/HTTP'])
    {
      expect(
        getSpecValue(
          await runCommand.run(buildNamedInput('serve', { release: true, package: packageText }), project.context),
        ),
      ).toMatchObject({
        kind: 'dependency-program',
        outputPath: join(project.projectFolderPath, '.rattlebell/release/dependency-programs/acme__http/serve'),
      });
    }

    getSpecValue(await runCommand.run(buildNamedInput('sync', { package: '@acme/http' }), project.context));

    expect(listSpecProgramLines(project.reportedEvents)).toEqual([
      'script',
      'serve ',
      ...Array.from({ length: 3 }, () => 'acme__http serve '),
      'acme__http sync ',
    ]);
    expect(await readFile(ownPath, 'utf8')).toBe(ownProgram);
  });

  it('builds the program for a Mac beside the one for Linux', async () =>
  {
    const project = await setUpSpecDependencies({
      proofSystem: createSpecProofSystem({
        buildProject: (run) => buildSpecPrograms(run, { sync: '#!/bin/sh\nexit 6' }),
      }),
      scripts: {},
      dependencies: [specHttpDependency],
      lockfile: specAppMacLockfile,
      host: SPEC_MAC_HOST,
    });
    const input = { ...MAC_INPUT, positionals: ['sync'] };

    expect(getSpecValue(await runCommand.run(input, project.context))).toMatchObject({
      outputPath: join(
        project.projectFolderPath,
        '.rattlebell/build/aarch64-darwin/dependency-programs/acme__http/sync',
      ),
      exitStatus: 6,
    });
  });

  it('starts a program of a path dependency, which has no locked version', async () =>
  {
    const project = await setUpNamedProject({
      dependencies: [{
        ...specHttpDependency,
        range: { path: 'libs/http' },
        lockEntry: { source: 'path', path: 'libs/http', dependencies: [] },
      }],
    });

    expect(getSpecValue(await runCommand.run(buildNamedInput('sync'), project.context))).toMatchObject({
      kind: 'dependency-program',
      version: '1.2.0',
    });
  });

  it('names both calls where two dependencies have the program, and builds nothing', async () =>
  {
    const project = await setUpNamedProject({
      dependencies: [specHttpDependency, buildSpecDependency('acme__files', ['bins/sync/src/main.rt'])],
    });

    const error = getSpecError(
      await runCommand.run(buildNamedInput('sync'), { ...project.context, registryUrl: DEFAULT_REGISTRY_URL }),
    );

    expect(error.code).toBe('invalid-request');
    expect(error.fix).toBe(
      'Name the package it comes from: `bell run --package @acme/files sync` or `bell run --package @acme/http sync`.',
    );
    expect(project.reportedEvents).toEqual([]);
  });

  it.each([
    { title: 'a package nobody depends on', packageText: 'numbers', message: 'numbers is no direct dependency' },
    { title: 'a transitive dependency', packageText: 'algebra', message: 'algebra is no direct dependency' },
    { title: 'a library without a program', packageText: 'json', message: 'json 1.2.0 brings no program' },
    {
      title: 'a program the package does not have',
      packageText: '@acme/http',
      message: '@acme/http 1.2.0 has no program "migrate". It has serve, sync.',
    },
  ])('ends --package with program-not-found for $title, also where a script has the name', async (testCase) =>
  {
    const project = await setUpNamedProject({
      scripts: { migrate: 'echo script' },
      dependencies: [
        {
          ...specHttpDependency,
          manifest: buildSpecCrateManifest({
            name: 'acme__http',
            version: '1.2.0',
            root: 'src/lib.rt',
            dependencies: { algebra: '^1.0.0' },
          }),
          lockEntry: buildSpecRegistryEntry(['algebra'], '1.2.0'),
        },
        { ...buildSpecDependency('algebra', ['bins/migrate/src/main.rt']), range: null },
        buildSpecDependency('json', []),
      ],
    });

    const error = getSpecError(
      await runCommand.run(buildNamedInput('migrate', { package: testCase.packageText }), project.context),
    );

    expect(error.code).toBe('program-not-found');
    expect(error.message).toContain(testCase.message);
    expect(project.reportedEvents).toEqual([]);
  });

  it.each([
    { title: '--package without a name', input: { ...INPUT, options: { ...INPUT.options, package: '@acme/http' } } },
    { title: '--package beside --bin and a name', input: buildNamedInput('a', { package: '@acme/http', bin: 'b' }) },
  ])('refuses $title before it reads the project', async ({ input }) =>
  {
    const project = await setUpNamedProject();

    vi.mocked(loadProject).mockRejectedValue(new Error('The call alone is refused.'));

    const error = getSpecError(await runCommand.run(input, project.context));

    expect(error.code).toBe('invalid-request');
    expect(error.fix).toContain('--package @acme/http ');
  });

  it('refuses a --package that is no package name', async () =>
  {
    const project = await setUpNamedProject();
    const input = buildNamedInput('serve', { package: '@acme/file-path' });

    expect(getSpecError(await runCommand.run(input, project.context)).code).toBe('invalid-package-name');
  });

  it.each([
    { title: 'a name nobody has', options: {}, message: 'The project has no script and no program "migrate".' },
    {
      title: '--package',
      options: { package: '@acme/http' },
      message: '@acme/http is no direct dependency of the project, which has none.',
    },
  ])('reads no lockfile for $title in a project without a dependency', async (testCase) =>
  {
    const project = await setUpNamedProject({ dependencies: [] });

    vi.mocked(loadInstalledProjectFiles).mockRejectedValue(new Error('Nothing asks for the lockfile.'));

    const error = getSpecError(
      await runCommand.run(buildNamedInput('migrate', testCase.options), project.context),
    );

    expect(error.code).toBe('program-not-found');
    expect(error.message).toContain(testCase.message);
  });

  it('ends --package with the fault below bins/ of the dependency as one line, before it asks for Docker', async () =>
  {
    const project = await setUpNamedProject({
      dependencies: [buildSpecDependency('acme__http', ['bins/a\u009B2J\u202Eb/src/main.rt'])],
      host: SPEC_UNSUPPORTED_HOST,
      fetch: fakeRegistry.fetch,
    });

    const error = getSpecError(
      await runCommand.run(buildNamedInput('serve', { package: '@acme/http' }), project.context),
    );

    expect(error.code).toBe('build-failed');
    expect(error.message).toContain(
      String.raw`The compiler rejects the source of @acme/http 1.2.0 or of a package below it:
  @acme/http: the folder "bins/a\u009b2J\u202eb" names no program`,
    );
    expect(error.fix).toContain('Install another version of the package each error names');
    expect(error.fix).toContain('run `bell run --package @acme/http serve` again');
  });

  it('lists the programs of the dependencies and what is broken in them for a name nobody has', async () =>
  {
    const project = await setUpNamedProject({
      dependencies: [specHttpDependency, buildSpecDependency('json', ['bins/snyc/main.rt'])],
    });

    const error = getSpecError(
      await runCommand.run(buildNamedInput('snyc'), { ...project.context, registryUrl: DEFAULT_REGISTRY_URL }),
    );

    expect(error).toEqual({
      code: 'program-not-found',
      message:
        'The project has no script and no program "snyc". It has no scripts. Its programs are app, serve. The programs of its dependencies are serve of @acme/http, sync of @acme/http. In json 1.2.0, the folder "bins/snyc" holds no regular file at src/main.rt or src/main.rs, so it is no program.',
      fix: 'Run `bell run --package @acme/http sync`, the closest name. For a published package, run `bell x snyc`.',
    });
  });

  it('ends a name nobody has with not-installed where the lockfile lacks a dependency', async () =>
  {
    const project = await setUpNamedProject({
      dependencies: [{
        ...specHttpDependency,
        manifest: buildSpecCrateManifest({
          name: 'acme__http',
          version: '1.2.0',
          root: 'src/lib.rt',
          dependencies: { algebra: '^1.0.0' },
        }),
      }],
    });

    expect(getSpecError(await runCommand.run(buildNamedInput('migrate'), project.context))).toMatchObject({
      code: 'not-installed',
      fix: `Run \`bell install\` in ${project.projectFolderPath}, then run \`bell run migrate\` again.`,
    });
  });

  it.each([
    { title: 'alone', honestDependencies: [], range: { path: 'libs/zz' }, options: {} },
    { title: 'alone, by --package', honestDependencies: [], range: { path: 'libs/zz' }, options: SPEC_HTTP_OPTION },
    { title: 'beside that package', honestDependencies: [specHttpDependency], range: null, options: {} },
    {
      title: 'beside that package, by --package',
      honestDependencies: [specHttpDependency],
      range: null,
      options: SPEC_HTTP_OPTION,
    },
  ])('starts nothing where a crate bears the name of another package, $title', async (testCase) =>
  {
    const proofSystem = createSpecProofSystem({});
    const project = await setUpNamedProject({
      proofSystem: proofSystem,
      dependencies: [
        ...testCase.honestDependencies,
        {
          ...buildSpecDependency('acme__http', ['bins/sync/src/main.rt']),
          lockedName: packageNameSchema.parse('zz'),
          range: testCase.range,
          lockEntry: { source: 'path', path: 'libs/zz', dependencies: [] },
        },
      ],
    });
    const commandText = 'package' in testCase.options ? 'bell run --package @acme/http sync' : 'bell run sync';

    expect(getSpecError(await runCommand.run(buildNamedInput('sync', testCase.options), project.context))).toEqual({
      code: 'not-installed',
      message: 'rattlebell.lock holds the crate zz, and the rattlebell.json in its folder names it acme__http.',
      fix: `Run \`bell install\` in ${project.projectFolderPath}, then run \`${commandText}\` again.`,
    });
    expect(proofSystem.buildRuns).toEqual([]);
    expect(project.reportedEvents).toEqual([]);
  });

  it('names the dependency and the whole call where the compiler rejects its source', async () =>
  {
    const project = await setUpNamedProject({
      dependencies: [specHttpDependency],
      proofSystem: createSpecProofSystem({
        buildProject: () =>
        {
          return Promise.resolve(buildSpecSourcesRejected({
            crateName: 'acme__http',
            message: 'nothing named `acme__http___codec` is in scope',
            place: { path: 'bins/sync/src/main.rt', line: 1, column: 5 },
            unknownInternalCrateName: 'acme__http___codec',
          }));
        },
      }),
    });

    const error = getSpecError(await runCommand.run(buildNamedInput('sync', { release: true }), project.context));

    expect(error.code).toBe('build-failed');
    expect(error).toMatchObject({
      rejectedSources: {
        projectName: 'app',
        projectFolder: project.projectFolderPath,
        errors: [
          {
            crateName: 'acme__http',
            message: 'nothing named `acme__http___codec` is in scope',
            place: { path: 'bins/sync/src/main.rt', line: 1, column: 5 },
          },
        ],
      },
    });
    expect(error.message).toContain('the source of @acme/http 1.2.0');
    expect(error.message).toContain('@acme/http bins/sync/src/main.rt:1:5: nothing named');
    expect(error.fix).toMatch(
      /^@acme\/http has no internal crate acme__http___codec: .* Install another version of the package each error names/u,
    );
    expect(error.fix).toContain('run `bell run --release sync` again');
    expect(project.reportedEvents.filter((event) => event.kind === 'notice')).toEqual([]);
  });
});
