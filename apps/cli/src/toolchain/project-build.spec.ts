import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { BuildOutcome, BuildRun } from '@rattlebell/proof-system/proof-system';

import { buildSpecProgram } from '@rattlebell/proof-system/proof-crate.fixtures';
import { getRootCrate } from '@rattlebell/proof-system/proof-project';
import { buildSpecSourcesRejected } from '@rattlebell/proof-system/rejected-sources.fixtures';

import type { BuildCommand } from '../resolve/build-command.ts';
import type { SpecCompilerProject, SpecProofSystem } from '../testing/proof-system.ts';
import type { ProjectBuild } from './project-build.ts';

import { buildNamedRunCommand } from '../resolve/build-command.ts';
import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { SPEC_MAC_HOST, SPEC_SUPPORTED_HOST } from '../testing/command-context.ts';
import { specLockedRelease } from '../testing/compiler-release.ts';
import {
  buildSpecAppLockfile,
  buildSpecCrateManifest,
  buildSpecRegistryEntry,
  specAppMacLockfile,
  specAppManifest,
} from '../testing/project-crates.ts';
import {
  buildSpecPrograms,
  buildStoreWorkFolderPattern,
  createSpecProofSystem,
  setUpSpecCompilerProject,
} from '../testing/proof-system.ts';
import { buildOpenedProject, buildPrograms } from './project-build.ts';
import { openProgramBuild, openStoredDependencyRun } from './project-run.ts';

vi.mock('../lib/project.ts', { spy: true });
vi.mock('../lib/project-files.ts', { spy: true });

// A release build of crates that belong to no project of the user.
const loadSpecBuildError = async (answer: BellResult<BuildOutcome>): Promise<BellError> =>
{
  const specProofSystem = createSpecProofSystem({ buildProject: () => Promise.resolve(answer) });
  const { compiler } = specLockedRelease;

  const built = await buildPrograms({
    proofSystem: await specProofSystem.buildProofSystem({
      route: { kind: 'native', pythonPath: '/usr/bin/python3' },
      commandText: 'bell run',
    }),
    run: {
      project: { crates: [], programs: { found: [], faults: [] } },
      toolchain: { compiler: compiler, folderPath: '/toolchain', integrities: null },
      reportLine: () => null,
    },
    mode: 'release',
    workFolderPath: '/work',
    sourcesText: 'the source of serve 1.0.0',
    rejectedFix: 'Run it on x86-64 Linux.',
    failedBuildFix: null,
  });

  return getSpecError(built);
};

describe('buildPrograms', () =>
{
  it('words rejected sources as its caller says', async () =>
  {
    const error = await loadSpecBuildError(
      buildSpecSourcesRejected({ crateName: 'serve', message: 'expected `;`' }),
    );

    expect(error).toEqual({
      code: 'build-failed',
      message: 'The compiler rejects the source of serve 1.0.0:\n  serve: expected `;`',
      fix: 'Run it on x86-64 Linux.',
    });
  });

  it('says why an internal crate is not in reach before the fix of its caller', async () =>
  {
    const error = await loadSpecBuildError(
      buildSpecSourcesRejected({
        crateName: 'serve',
        message: 'an error',
        unknownInternalCrateName: 'json___codec',
      }),
    );

    expect(error.fix).toBe(
      'The crate json___codec is internal to json: only that package can use it, and any other one uses what the main crate json offers. Run it on x86-64 Linux.',
    );
  });

  it('passes on a failed release build where its caller has no other fix', async () =>
  {
    const failure = { code: 'build-failed', message: 'The disk is full.', fix: 'Free some space.' } as const;

    expect(await loadSpecBuildError({ success: false, error: failure })).toEqual(failure);
  });
});

const developmentCommand = buildNamedRunCommand({
  variant: { mode: 'development', target: 'x86_64-linux', compilerFolderPath: null },
  options: {},
  words: ['serve'],
});
const macReleaseCommand = buildNamedRunCommand({
  variant: { mode: 'release', target: 'aarch64-darwin', compilerFolderPath: null },
  options: {},
  words: ['serve'],
});

const httpManifest = buildSpecCrateManifest({
  name: 'acme__http',
  version: '1.2.0',
  dependencies: { numbers: '^1.0.0' },
});
const numbersManifest = buildSpecCrateManifest({ name: 'numbers' });

// A project that depends on acme__http, for each target.
const setUpHttpProject = (
  params: Pick<Parameters<typeof setUpSpecCompilerProject>[0], 'proofSystem' | 'host'>,
): Promise<SpecCompilerProject> =>
{
  const { packages } = buildSpecAppLockfile({
    acme__http: buildSpecRegistryEntry(['numbers'], '1.2.0'),
    numbers: buildSpecRegistryEntry([]),
  });

  return setUpSpecCompilerProject({
    ...params,
    projectManifest: buildSpecCrateManifest({
      name: 'app',
      root: 'src/main.rt',
      dependencies: { acme__http: '^1.0.0' },
      rattle: specAppManifest.rattle ?? null,
    }),
    lockfile: { ...specAppMacLockfile, packages: packages },
    crateManifests: { acme__http: httpManifest, numbers: numbersManifest },
  });
};

describe('buildOpenedProject', () =>
{
  const buildDependency = async (
    project: SpecCompilerProject,
    command: BuildCommand,
  ): Promise<BellResult<ProjectBuild>> =>
  {
    const opened = getSpecValue(
      await openStoredDependencyRun({
        context: project.context,
        commandText: command.text,
        target: command.target,
        compilerFolderPath: command.compilerFolderPath,
        dependency: {
          name: httpManifest.name,
          version: httpManifest.version,
          programs: { found: [buildSpecProgram('serve')], faults: [] },
        },
      }),
    );

    return buildOpenedProject({ opened: opened, context: project.context, command: command });
  };

  const buildProjectItself = async (
    project: SpecCompilerProject,
    command: BuildCommand,
  ): Promise<BellResult<ProjectBuild>> =>
  {
    const opened = getSpecValue(
      await openProgramBuild({
        context: project.context,
        commandText: command.text,
        target: command.target,
        compilerFolderPath: command.compilerFolderPath,
      }),
    );

    return buildOpenedProject({ opened: opened, context: project.context, command: command });
  };

  const buildServe = (run: BuildRun): Promise<BellResult<BuildOutcome>> =>
  {
    return buildSpecPrograms(run, { serve: `of ${getRootCrate(run.project).name}` });
  };

  it.each([
    {
      build: buildProjectItself,
      command: developmentCommand,
      host: SPEC_SUPPORTED_HOST,
      workFolderName: 'build',
      holderText: 'bell build',
    },
    {
      build: buildProjectItself,
      command: macReleaseCommand,
      host: SPEC_MAC_HOST,
      workFolderName: 'build-aarch64-darwin',
      holderText: 'bell build --target aarch64-darwin',
    },
    {
      build: buildDependency,
      command: developmentCommand,
      host: SPEC_SUPPORTED_HOST,
      workFolderName: 'dependency-build/acme__http',
      holderText: 'bell run --package @acme/http',
    },
    {
      build: buildDependency,
      command: macReleaseCommand,
      host: SPEC_MAC_HOST,
      workFolderName: 'dependency-build-aarch64-darwin/acme__http',
      holderText: 'bell run --target aarch64-darwin --package @acme/http',
    },
  ])('holds the work folder $workFolderName as $holderText, which names no mode', async (testCase) =>
  {
    const messagesMeanwhile: string[] = [];
    const proofSystem = createSpecProofSystem({
      buildProject: async (run) =>
      {
        messagesMeanwhile.push(getSpecError(await testCase.build(project, testCase.command)).message);

        return buildServe(run);
      },
    });
    const project = await setUpHttpProject({ proofSystem: proofSystem, host: testCase.host });

    getSpecValue(await testCase.build(project, testCase.command));

    const [run] = proofSystem.buildRuns;

    expect(run?.workFolderPath).toMatch(buildStoreWorkFolderPattern(testCase.workFolderName));
    expect(messagesMeanwhile).toEqual([
      `Another \`${testCase.holderText}\` works on this project, the process ${process.pid}.`,
    ]);
  });

  it.each([
    {
      command: developmentCommand,
      host: SPEC_SUPPORTED_HOST,
      outputFolderPath: '.rattlebell/build',
    },
    {
      command: macReleaseCommand,
      host: SPEC_MAC_HOST,
      outputFolderPath: '.rattlebell/release/aarch64-darwin',
    },
  ])('builds a dependency for $command.mode, and leaves the programs of the project alone', async (testCase) =>
  {
    const proofSystem = createSpecProofSystem({ buildProject: buildServe });
    const project = await setUpHttpProject({ proofSystem: proofSystem, host: testCase.host });
    const outputFolderPath = join(project.projectFolderPath, testCase.outputFolderPath);
    const projectProgramPath = join(outputFolderPath, 'serve');
    const dependencyProgramPath = join(outputFolderPath, 'dependency-programs/acme__http/serve');

    await mkdir(dirname(projectProgramPath), { recursive: true });
    await writeFile(projectProgramPath, 'of the project');

    const build = getSpecValue(await buildDependency(project, testCase.command));

    expect(build.programs).toEqual([{ name: 'serve', path: dependencyProgramPath }]);
    expect(await readFile(dependencyProgramPath, 'utf8')).toBe('of acme__http');
    expect(await readFile(projectProgramPath, 'utf8')).toBe('of the project');
    expect(proofSystem.buildRuns).toMatchObject([{
      mode: testCase.command.mode,
      project: { crates: [{ name: 'numbers' }, { name: 'acme__http' }] },
    }]);
    expect(project.reportedEvents).toEqual([
      { kind: 'activity', label: `Compiling @acme/http for ${testCase.command.mode}`, progress: null },
    ]);
  });

  it('goes on with a dependency beside a build of the project, and holds off a second one of it', async () =>
  {
    const outcomesMeanwhile: BellResult<ProjectBuild>[] = [];
    const proofSystem: SpecProofSystem = createSpecProofSystem({
      buildProject: async (run) =>
      {
        if (proofSystem.buildRuns.length === 1)
        {
          outcomesMeanwhile.push(await buildProjectItself(project, developmentCommand));
          outcomesMeanwhile.push(await buildDependency(project, developmentCommand));
        }

        return buildServe(run);
      },
    });
    const project = await setUpHttpProject({ proofSystem: proofSystem });

    getSpecValue(await buildDependency(project, developmentCommand));

    const [dependencyRun, projectRun] = proofSystem.buildRuns;

    expect(outcomesMeanwhile).toMatchObject([
      { success: true },
      {
        success: false,
        error: {
          code: 'project-busy',
          message: `Another \`bell run --package @acme/http\` works on this project, the process ${process.pid}.`,
          fix: expect.stringContaining('`bell run serve` again') as unknown,
        },
      },
    ]);
    expect(proofSystem.buildRuns).toHaveLength(2);
    expect(projectRun?.workFolderPath).not.toBe(dependencyRun?.workFolderPath);
  });

  it.each([
    {
      title: 'the dependency itself',
      crateName: httpManifest.name,
      message:
        'The compiler rejects the source of @acme/http 1.2.0 or of a package below it:\n  @acme/http: expected `;`',
    },
    {
      title: 'a package below it',
      crateName: numbersManifest.name,
      message: 'The compiler rejects the source of @acme/http 1.2.0 or of a package below it:\n  numbers: expected `;`',
    },
  ])('names the dependency with its version where the compiler rejects its source, $title', async (testCase) =>
  {
    const project = await setUpHttpProject({
      proofSystem: createSpecProofSystem({
        buildProject: () =>
        {
          return Promise.resolve(
            buildSpecSourcesRejected({ crateName: testCase.crateName, message: 'expected `;`' }),
          );
        },
      }),
    });

    expect(getSpecError(await buildDependency(project, developmentCommand))).toEqual({
      code: 'build-failed',
      message: testCase.message,
      rejectedSources: {
        projectName: 'app',
        projectFolder: project.projectFolderPath,
        errors: [{ crateName: testCase.crateName, message: 'expected `;`', place: null }],
      },
      fix:
        'Install another version of the package each error names, or, where that one is a path dependency, fix the error at its place, then run `bell run serve` again.',
    });
  });
});
