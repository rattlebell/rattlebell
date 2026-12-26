import { mkdir, readdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';

import { packageNameSchema, programNameSchema } from '@rattlebell/contract/names';

import type { SpecCompilerProject, SpecProofSystem } from '../testing/proof-system.ts';
import type { BuildResult } from './build.ts';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { SPEC_MAC_HOST, SPEC_SUPPORTED_HOST, SPEC_UNSUPPORTED_HOST } from '../testing/command-context.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import { isPathPresent } from '../testing/path-presence.ts';
import { loadPermissionBits } from '../testing/permission-bits.ts';
import { buildSpecCrateManifest, specAppMacLockfile, specAppManifest } from '../testing/project-crates.ts';
import {
  buildSpecProgram,
  buildSpecPrograms,
  createSpecProofSystem,
  setUpSpecCompilerProject,
  specFunctionCounts,
} from '../testing/proof-system.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { buildCommand } from './build.ts';

vi.mock('../lib/project.ts', { spy: true });
vi.mock('../lib/project-files.ts', { spy: true });

const INPUT = { options: { target: null }, positionals: [] };
const MAC_INPUT = { options: { target: 'aarch64-darwin' }, positionals: [] };
const APP = packageNameSchema.parse('app');
const GEOMETRY = packageNameSchema.parse('geometry');

const dockerProgramResult: BuildResult = {
  name: APP,
  target: 'x86_64-linux',
  outputPath: '/app/.rattlebell/build/app',
  programs: [{ name: programNameSchema.parse('app'), outputPath: '/app/.rattlebell/build/app' }],
  isRunnableOnHost: false,
  assurance: null,
  durationMs: 58_900,
  functions: specFunctionCounts,
};

describe('buildCommand', () =>
{
  it('builds in the folder the store keeps for the project and puts the program into it, executable', async () =>
  {
    const proofSystem = createSpecProofSystem({ buildProject: (run) => buildSpecProgram(run, 'first') });
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });
    const outputPath = join(project.projectFolderPath, '.rattlebell/build/app');

    const result = getSpecValue(await buildCommand.run(INPUT, project.context));

    expect(result).toEqual({
      name: 'app',
      target: 'x86_64-linux',
      outputPath: outputPath,
      programs: [{ name: 'app', outputPath: outputPath }],
      isRunnableOnHost: true,
      assurance: null,
      durationMs: 0,
      functions: specFunctionCounts,
    });
    expect(await readFile(outputPath, 'utf8')).toBe('first');
    expect(await loadPermissionBits(outputPath)).toBe(0o755);
    expect(proofSystem.buildRuns).toMatchObject([{
      workFolderPath: expect.stringMatching(/\/\.work\/[0-9a-f]{64}\/build$/u) as unknown,
      timeoutSeconds: null,
      project: { crates: [{ name: 'geometry' }, { name: 'app' }] },
      toolchain: { integrities: { proofKitIntegrity: null } },
    }]);
    expect(await readdir(join(project.projectFolderPath, '.rattlebell/build'))).toEqual(['app']);
    expect(project.reportedEvents).toEqual([{ kind: 'activity', label: 'Compiling app', progress: null }]);
  });

  it('refuses a link in the place of its output folder and writes nothing behind it', async () =>
  {
    const proofSystem = createSpecProofSystem({});
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });
    const outsideFolderPath = await createTemporaryFolder();
    await mkdir(join(project.projectFolderPath, '.rattlebell'));
    await symlink(outsideFolderPath, join(project.projectFolderPath, '.rattlebell/build'));

    expect(getSpecError(await buildCommand.run(INPUT, project.context)).code).toBe('project-folder-linked');
    expect(await readdir(outsideFolderPath)).toEqual([]);
    expect(proofSystem.buildRuns).toEqual([]);
  });

  it('replaces a link in the place of the program and leaves what it leads to', async () =>
  {
    const proofSystem = createSpecProofSystem({ buildProject: (run) => buildSpecProgram(run, 'program') });
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });
    const outsideFilePath = join(await createTemporaryFolder(), 'profile');
    const outputPath = join(project.projectFolderPath, '.rattlebell/build/app');
    await writeFile(outsideFilePath, 'mine');
    await mkdir(dirname(outputPath), { recursive: true });
    await symlink(outsideFilePath, outputPath);

    getSpecValue(await buildCommand.run(INPUT, project.context));

    expect(await readFile(outsideFilePath, 'utf8')).toBe('mine');
    expect(await readFile(outputPath, 'utf8')).toBe('program');
  });

  it('replaces the program of the build before', async () =>
  {
    const contents = ['first', 'second'];
    const proofSystem = createSpecProofSystem({
      buildProject: (run) => buildSpecProgram(run, contents.shift() ?? 'none'),
    });
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });

    getSpecValue(await buildCommand.run(INPUT, project.context));
    getSpecValue(await buildCommand.run(INPUT, project.context));

    expect(await readFile(join(project.projectFolderPath, '.rattlebell/build/app'), 'utf8')).toBe('second');
  });

  it('refuses a second build of the project while the first one runs, and builds again after it', async () =>
  {
    const outcomesMeanwhile: BellResult<BuildResult>[] = [];
    const proofSystem: SpecProofSystem = createSpecProofSystem({
      buildProject: async (run) =>
      {
        if (proofSystem.buildRuns.length === 1)
        {
          outcomesMeanwhile.push(await buildCommand.run(INPUT, project.context));
        }

        return buildSpecProgram(run, 'program');
      },
    });
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });

    getSpecValue(await buildCommand.run(INPUT, project.context));

    expect(outcomesMeanwhile).toMatchObject([{ success: false, error: { code: 'project-busy' } }]);
    expect(proofSystem.buildRuns).toHaveLength(1);

    getSpecValue(await buildCommand.run(INPUT, project.context));

    expect(proofSystem.buildRuns).toHaveLength(2);
  });

  it('answers no program for a root that is a library', async () =>
  {
    const proofSystem = createSpecProofSystem({
      buildProject: () =>
      {
        return Promise.resolve({
          success: true,
          value: { kind: 'built', programs: [], functionCounts: null },
        });
      },
    });
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });
    const times = [new Date(1000), new Date(3100)];

    const result = getSpecValue(
      await buildCommand.run(INPUT, { ...project.context, now: () => times.shift() ?? new Date(0) }),
    );

    expect(result).toEqual({
      name: 'app',
      target: 'x86_64-linux',
      outputPath: null,
      programs: [],
      durationMs: 2100,
      functions: null,
    });
    expect(drawSpecResult(buildCommand, result)).toEqual({
      person: `
  ✓ Built app   2.1 s

  Next   b check   prove the contracts
`,
      plain: `Built app  2.1 s
  a library, so there is no program
`,
    });
  });

  it('puts each program into the project, the one of the root file under the whole name of the package', async () =>
  {
    const project = await setUpSpecCompilerProject({
      proofSystem: createSpecProofSystem({
        buildProject: (run) => buildSpecPrograms(run, { app: 'root', serve: 'beside' }),
      }),
      projectManifest: buildSpecCrateManifest({
        name: 'acme__app',
        root: 'src/main.rt',
        dependencies: { geometry: '^1.0.0' },
        rattle: specAppManifest.rattle ?? null,
      }),
    });
    const outputFolderPath = join(project.projectFolderPath, '.rattlebell/build');

    const result = getSpecValue(await buildCommand.run(INPUT, project.context));

    expect(result).toMatchObject({
      outputPath: `${outputFolderPath}/acme__app`,
      programs: [
        { name: 'app', outputPath: `${outputFolderPath}/acme__app` },
        { name: 'serve', outputPath: `${outputFolderPath}/serve` },
      ],
    });
    expect(await readFile(join(outputFolderPath, 'acme__app'), 'utf8')).toBe('root');
    expect(await readFile(join(outputFolderPath, 'serve'), 'utf8')).toBe('beside');
    expect(drawSpecResult(buildCommand, { ...result, functions: null })).toEqual({
      person: `
  ✓ Built @acme/app   0.0 s
    .rattlebell/build/acme__app · x86-64 Linux
    .rattlebell/build/serve · x86-64 Linux

  Next   b check   prove the contracts
         b run     run app
`,
      plain: `Built @acme/app  0.0 s
  .rattlebell/build/acme__app · x86-64 Linux
  .rattlebell/build/serve · x86-64 Linux
`,
    });
  });

  it('answers no output path where no program is the one to run, and asks for its name', async () =>
  {
    const project = await setUpSpecCompilerProject({
      proofSystem: createSpecProofSystem({
        buildProject: (run) => buildSpecPrograms(run, { migrate: 'first', serve: 'second' }),
      }),
    });

    const result = getSpecValue(await buildCommand.run(INPUT, project.context));

    expect(result.outputPath).toBeNull();
    expect(result.programs.map((program) => program.name)).toEqual(['migrate', 'serve']);
    expect(drawSpecResult(buildCommand, result).person).toContain('b run --bin <program>   run one of them\n');
  });

  it('lists every error of the compiler with its crate and its place, and leaves no program', async () =>
  {
    const proofSystem = createSpecProofSystem({
      buildProject: () =>
      {
        return Promise.resolve({
          success: true,
          value: {
            kind: 'sources-rejected',
            errors: [
              {
                crateName: GEOMETRY,
                message: 'expected `;`\nfound `}`',
                place: { path: 'src/lib.rt', line: 3, column: 7 },
              },
              { crateName: APP, message: 'no such crate', place: null },
            ],
          },
        });
      },
    });
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });

    const error = getSpecError(await buildCommand.run(INPUT, project.context));

    expect(error).toEqual({
      code: 'build-failed',
      message: `The compiler rejects the sources of the project:
  geometry src/lib.rt:3:7: expected \`;\`
    found \`}\`
  app: no such crate`,
      fix:
        'Fix each error at the place it names, or, in an installed package, install another version of it, then run `bell build` again.',
    });
    expect(await isPathPresent(join(project.projectFolderPath, '.rattlebell/build/app'))).toBe(false);
  });

  it('passes on an error of the proof system', async () =>
  {
    const failure = { code: 'build-failed', message: 'The disk is full.', fix: 'Free some space.' } as const;
    const proofSystem = createSpecProofSystem({
      buildProject: () => Promise.resolve({ success: false, error: failure }),
    });
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });

    expect(await buildCommand.run(INPUT, project.context)).toEqual({ success: false, error: failure });
  });

  it('creates no folder on a machine that cannot run the compiler', async () =>
  {
    const project = await setUpSpecCompilerProject({
      proofSystem: createSpecProofSystem({}),
      host: SPEC_UNSUPPORTED_HOST,
    });

    expect(getSpecError(await buildCommand.run(INPUT, project.context)).code).toBe('host-unsupported');
    expect(await isPathPresent(join(project.projectFolderPath, '.rattlebell'))).toBe(false);
  });

  it('shows a program with what stands behind its functions, and where it runs', () =>
  {
    expect(drawSpecResult(buildCommand, dockerProgramResult, { platform: 'darwin' })).toEqual({
      person: `
  ✓ Built app   58.9 s
    .rattlebell/build/app · x86-64 Linux

  No proof behind this build

  ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  ■ proved                    0     0 %
  ■ contract, no proof    1,606    43 %
  ■ no contract           2,145    57 %

  Next   b check   prove the contracts
         b run     run it in Docker, macOS cannot run it directly
`,
      plain: `Built app  58.9 s
  .rattlebell/build/app · x86-64 Linux, which this machine does not run
No proof behind this build
proved                  0   0 %
contract, no proof  1,606  43 %
no contract         2,145  57 %
`,
    });
  });

  it('names Docker only where the machine needs it, and macOS only on macOS', () =>
  {
    const runnableResult: BuildResult = { ...dockerProgramResult, isRunnableOnHost: true };

    expect(drawSpecResult(buildCommand, runnableResult).person).toContain('b run     run it\n');
    expect(drawSpecResult(buildCommand, runnableResult).plain).toContain('· x86-64 Linux\n');
    expect(drawSpecResult(buildCommand, dockerProgramResult).person).toContain(
      'run it in Docker, this machine cannot run it directly\n',
    );
  });

  it('leaves the section out where the counts are missing', () =>
  {
    expect(drawSpecResult(buildCommand, { ...dockerProgramResult, functions: null }, { platform: 'darwin' })).toEqual({
      person: `
  ✓ Built app   58.9 s
    .rattlebell/build/app · x86-64 Linux

  Next   b check   prove the contracts
         b run     run it in Docker, macOS cannot run it directly
`,
      plain: `Built app  58.9 s
  .rattlebell/build/app · x86-64 Linux, which this machine does not run
`,
    });
  });

  it('counts foreign functions where there are any, and names a proof where one stands', () =>
  {
    const result: BuildResult = {
      ...dockerProgramResult,
      isRunnableOnHost: true,
      functions: { total: 4, proved: 1, contractWithoutProof: 1, withoutContract: 1, foreign: 1 },
    };

    expect(drawSpecResult(buildCommand, result)).toEqual({
      person: `
  ✓ Built app   58.9 s
    .rattlebell/build/app · x86-64 Linux

  A proof behind 1 of 4 functions of this build

  ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  ■ proved                1    25 %
  ■ contract, no proof    1    25 %
  ■ no contract           1    25 %
  ■ foreign               1    25 %

  Next   b check   prove the contracts
         b run     run it
`,
      plain: `Built app  58.9 s
  .rattlebell/build/app · x86-64 Linux
A proof behind 1 of 4 functions of this build
proved              1  25 %
contract, no proof  1  25 %
no contract         1  25 %
foreign             1  25 %
`,
    });
  });
});

describe('buildCommand --target aarch64-darwin', () =>
{
  const setUpMacProject = async (
    contents: string[],
  ): Promise<SpecCompilerProject & { proofSystem: SpecProofSystem; }> =>
  {
    const proofSystem = createSpecProofSystem({
      buildProject: (run) => buildSpecProgram(run, contents.shift() ?? 'none'),
    });
    const project = await setUpSpecCompilerProject({
      proofSystem: proofSystem,
      lockfile: specAppMacLockfile,
      host: SPEC_MAC_HOST,
    });

    return { ...project, proofSystem: proofSystem };
  };

  it('puts the program into a folder of its own, and calls it tested, not proved', async () =>
  {
    const project = await setUpMacProject(['of the Mac']);
    const outputPath = join(project.projectFolderPath, '.rattlebell/build/aarch64-darwin/app');

    const result = getSpecValue(await buildCommand.run(MAC_INPUT, project.context));

    expect(result).toEqual({
      name: 'app',
      target: 'aarch64-darwin',
      outputPath: outputPath,
      programs: [{ name: 'app', outputPath: outputPath }],
      isRunnableOnHost: true,
      assurance: 'tested-not-proved',
      durationMs: 0,
      functions: specFunctionCounts,
    });
    expect(await readFile(outputPath, 'utf8')).toBe('of the Mac');
    expect(project.proofSystem.buildRuns).toMatchObject([{
      workFolderPath: expect.stringMatching(/\/build-aarch64-darwin$/u) as unknown,
      toolchain: { compiler: { target: 'aarch64-darwin' } },
    }]);
    expect(drawSpecResult(buildCommand, { ...result, functions: null }, { platform: 'darwin' })).toEqual({
      person: `
  ✓ Built app   0.0 s
    .rattlebell/build/aarch64-darwin/app · macOS on Apple silicon

  Tested, not proved: a proof covers the program for x86-64 Linux alone

  Next   b check                         prove the contracts
         b run --target aarch64-darwin   run it
`,
      plain: `Built app  0.0 s
  .rattlebell/build/aarch64-darwin/app · macOS on Apple silicon
Tested, not proved: a proof covers the program for x86-64 Linux alone
`,
    });
  });

  it('leaves the program of x86-64 Linux as it is', async () =>
  {
    const project = await setUpMacProject(['of Linux', 'of the Mac']);
    const linuxContext = { ...project.context, host: SPEC_SUPPORTED_HOST };

    getSpecValue(await buildCommand.run(INPUT, linuxContext));
    getSpecValue(await buildCommand.run(MAC_INPUT, project.context));

    expect(await readFile(join(project.projectFolderPath, '.rattlebell/build/app'), 'utf8')).toBe('of Linux');
    expect(await readFile(join(project.projectFolderPath, '.rattlebell/build/aarch64-darwin/app'), 'utf8'))
      .toBe('of the Mac');
  });

  it('refuses a target bell does not know before it reads the project', async () =>
  {
    const project = await setUpMacProject([]);

    const error = getSpecError(
      await buildCommand.run({ options: { target: 'arm64-macos' }, positionals: [] }, project.context),
    );

    expect(error.code).toBe('invalid-request');
    expect(project.proofSystem.starts).toEqual([]);
  });
});
