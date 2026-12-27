import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { BuildOutcome, BuildRun } from '@rattlebell/proof-system/proof-system';

import { packageNameSchema, programNameSchema } from '@rattlebell/contract/names';
import { noPackagePrograms } from '@rattlebell/proof-system/package-programs';

import type { BuildCommand } from '../resolve/build-command.ts';
import type { SpecCompilerProject, SpecProofSystem } from '../testing/proof-system.ts';
import type { ProjectBuild } from './project-build.ts';

import { buildNamedRunCommand } from '../resolve/build-command.ts';
import { buildDependencyProofProject } from '../resolve/proof-project.ts';
import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { SPEC_MAC_HOST, SPEC_SUPPORTED_HOST } from '../testing/command-context.ts';
import { specLockedRelease } from '../testing/compiler-release.ts';
import { buildSpecCrateManifest, specAppMacLockfile } from '../testing/project-crates.ts';
import { buildSpecPrograms, createSpecProofSystem, setUpSpecCompilerProject } from '../testing/proof-system.ts';
import { buildDependencySubject, buildOpenedProject, buildPrograms, buildProjectSubject } from './project-build.ts';
import { openBuildRun } from './project-run.ts';

vi.mock('../lib/project.ts', { spy: true });
vi.mock('../lib/project-files.ts', { spy: true });

// A release build of crates that belong to no project of the user.
const loadSpecBuildError = async (answer: BellResult<BuildOutcome>): Promise<BellError> =>
{
  const specProofSystem = createSpecProofSystem({ buildProject: () => Promise.resolve(answer) });
  const { compiler, ...integrities } = specLockedRelease;

  const built = await buildPrograms({
    proofSystem: specProofSystem.buildProofSystem({
      route: { kind: 'native', pythonPath: '/usr/bin/python3' },
      commandText: 'bell run',
    }),
    run: {
      project: { crates: [], programs: { found: [], faults: [] } },
      toolchain: { compiler: compiler, integrities: integrities, folderPath: '/toolchain' },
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
    const error = await loadSpecBuildError({
      success: true,
      value: {
        kind: 'sources-rejected',
        errors: [{ crateName: packageNameSchema.parse('serve'), message: 'expected `;`', place: null }],
      },
    });

    expect(error).toEqual({
      code: 'build-failed',
      message: 'The compiler rejects the source of serve 1.0.0:\n  serve: expected `;`',
      fix: 'Run it on x86-64 Linux.',
    });
  });

  it('passes on a failed release build where its caller has no other fix', async () =>
  {
    const failure = { code: 'build-failed', message: 'The disk is full.', fix: 'Free some space.' } as const;

    expect(await loadSpecBuildError({ success: false, error: failure })).toEqual(failure);
  });
});

const developmentCommand = buildNamedRunCommand({ mode: 'development', target: 'x86_64-linux' }, ['serve']);
const macReleaseCommand = buildNamedRunCommand({ mode: 'release', target: 'aarch64-darwin' }, ['serve']);

const httpManifest = buildSpecCrateManifest({
  name: 'acme__http',
  version: '1.2.0',
  dependencies: { numbers: '^1.0.0' },
});
const numbersManifest = buildSpecCrateManifest({ name: 'numbers' });

describe('the subject of a build', () =>
{
  it.each([
    {
      command: developmentCommand,
      project: { workFolderName: 'build', holderText: 'bell build' },
      dependency: { workFolderName: 'dependency-build/acme__http', holderText: 'bell run --package @acme/http' },
    },
    {
      command: macReleaseCommand,
      project: { workFolderName: 'build-aarch64-darwin', holderText: 'bell build --target aarch64-darwin' },
      dependency: {
        workFolderName: 'dependency-build-aarch64-darwin/acme__http',
        holderText: 'bell run --target aarch64-darwin --package @acme/http',
      },
    },
  ])('holds a work folder of its own for $command.target, under a text without the mode', (testCase) =>
  {
    expect(buildProjectSubject({ name: packageNameSchema.parse('app'), command: testCase.command }))
      .toMatchObject(testCase.project);
    expect(
      buildDependencySubject({
        name: httpManifest.name,
        version: httpManifest.version,
        command: testCase.command,
      }),
    ).toMatchObject(testCase.dependency);
  });
});

describe('buildOpenedProject with a dependency as its subject', () =>
{
  const buildDependency = async (
    project: SpecCompilerProject,
    command: BuildCommand,
  ): Promise<BellResult<ProjectBuild>> =>
  {
    const opened = getSpecValue(
      await openBuildRun({ context: project.context, commandText: command.text, target: command.target }),
    );
    const dependencyProject = getSpecValue(buildDependencyProofProject({
      installed: {
        project: opened.project,
        lockfile: specAppMacLockfile,
        crateManifests: { [httpManifest.name]: httpManifest, [numbersManifest.name]: numbersManifest },
        programs: noPackagePrograms,
      },
      name: httpManifest.name,
      programs: {
        found: [{ name: programNameSchema.parse('serve'), folderPath: 'bins/serve', rootFilePath: 'src/main.rt' }],
        faults: [],
      },
      rerunCommandLine: 'bell run serve',
    }));

    return buildOpenedProject({
      opened: { ...opened, run: { ...opened.run, project: dependencyProject } },
      context: project.context,
      command: command,
      subject: buildDependencySubject({ name: httpManifest.name, version: httpManifest.version, command: command }),
    });
  };

  const buildProjectItself = async (
    project: SpecCompilerProject,
    command: BuildCommand,
  ): Promise<BellResult<ProjectBuild>> =>
  {
    const opened = getSpecValue(
      await openBuildRun({ context: project.context, commandText: command.text, target: command.target }),
    );

    return buildOpenedProject({
      opened: opened,
      context: project.context,
      command: command,
      subject: buildProjectSubject({ name: opened.project.manifest.name, command: command }),
    });
  };

  const buildServe = (run: BuildRun): Promise<BellResult<BuildOutcome>> =>
  {
    return buildSpecPrograms(run, { serve: `of ${run.project.crates.at(-1)?.name ?? 'nobody'}` });
  };

  it.each([
    {
      command: developmentCommand,
      host: SPEC_SUPPORTED_HOST,
      outputFolderPath: '.rattlebell/build',
      workFolderExpression: /\/\.work\/[0-9a-f]{64}\/dependency-build\/acme__http$/u,
    },
    {
      command: macReleaseCommand,
      host: SPEC_MAC_HOST,
      outputFolderPath: '.rattlebell/release/aarch64-darwin',
      workFolderExpression: /\/\.work\/[0-9a-f]{64}\/dependency-build-aarch64-darwin\/acme__http$/u,
    },
  ])('builds it as the root for $command.mode, and leaves the programs of the project alone', async (testCase) =>
  {
    const proofSystem = createSpecProofSystem({ buildProject: buildServe });
    const project = await setUpSpecCompilerProject({
      proofSystem: proofSystem,
      lockfile: specAppMacLockfile,
      host: testCase.host,
    });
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
      workFolderPath: expect.stringMatching(testCase.workFolderExpression) as unknown,
      project: { crates: [{ name: 'numbers' }, { name: 'acme__http' }] },
    }]);
    expect(project.reportedEvents).toEqual([
      { kind: 'activity', label: `Compiling @acme/http for ${testCase.command.mode}`, progress: null },
    ]);
  });

  it('goes on beside a build of the project, and holds off a second one of the dependency', async () =>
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
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });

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

  it('names the dependency with its version where the compiler rejects its source', async () =>
  {
    const project = await setUpSpecCompilerProject({
      proofSystem: createSpecProofSystem({
        buildProject: () =>
        {
          return Promise.resolve({
            success: true,
            value: {
              kind: 'sources-rejected',
              errors: [{ crateName: httpManifest.name, message: 'expected `;`', place: null }],
            },
          });
        },
      }),
    });

    expect(getSpecError(await buildDependency(project, developmentCommand))).toEqual({
      code: 'build-failed',
      message: 'The compiler rejects the source of @acme/http 1.2.0:\n  @acme/http: expected `;`',
      fix:
        'Install another version of @acme/http, or, where it is a path dependency, fix each error at the place it names, then run `bell run serve` again.',
    });
  });
});
