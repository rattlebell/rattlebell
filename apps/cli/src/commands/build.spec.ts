import { mkdir, readdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';

import { writeEmptyFolderFiles } from '@rattlebell/archive/archive.fixtures';
import { checkedBuildJsonDocumentSchema } from '@rattlebell/contract/build-command';
import { packageNameSchema, programNameSchema } from '@rattlebell/contract/names';
import { buildSpecSourcesRejected } from '@rattlebell/proof-system/rejected-sources.fixtures';

import type { SpecCompilerProject, SpecProofSystem } from '../testing/proof-system.ts';
import type { BuildResult } from './build.ts';

import { quoteShellArgument } from '../lib/shell-arguments.ts';
import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { SPEC_MAC_HOST, SPEC_SUPPORTED_HOST, SPEC_UNSUPPORTED_HOST } from '../testing/command-context.ts';
import { runSpecBellInContext } from '../testing/command-run.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import { specInternalCratesProject, writeSpecInternalCrates } from '../testing/internal-crates.ts';
import { createSpecLocalCompiler } from '../testing/local-compiler.ts';
import { isPathPresent } from '../testing/path-presence.ts';
import { loadPermissionBits } from '../testing/permission-bits.ts';
import { buildSpecCrateManifest, specAppMacLockfile, specAppManifest } from '../testing/project-crates.ts';
import {
  buildSpecProgram,
  buildSpecPrograms,
  buildStoreWorkFolderPattern,
  createSpecProofSystem,
  setUpSpecCompilerProject,
  specFunctionCounts,
} from '../testing/proof-system.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { buildCommand } from './build.ts';

vi.mock('../lib/project.ts', { spy: true });
vi.mock('../lib/project-files.ts', { spy: true });

const INPUT = { options: { bin: null, check: false, release: false, target: null, compiler: null }, positionals: [] };
const RELEASE_INPUT = {
  options: { bin: null, check: false, release: true, target: null, compiler: null },
  positionals: [],
};
const MAC_INPUT = {
  options: { bin: null, check: false, release: false, target: 'aarch64-darwin', compiler: null },
  positionals: [],
};
const MAC_RELEASE_INPUT = {
  options: { bin: null, check: false, release: true, target: 'aarch64-darwin', compiler: null },
  positionals: [],
};
const APP = packageNameSchema.parse('app');

const dockerProgramResult: BuildResult = {
  name: APP,
  mode: 'development',
  target: 'x86_64-linux',
  compilerFolderPath: null,
  outputPath: '/app/.rattlebell/build/app',
  programs: [{ name: programNameSchema.parse('app'), outputPath: '/app/.rattlebell/build/app' }],
  isRunnableOnHost: false,
  assurance: null,
  durationMs: 58_900,
  functions: specFunctionCounts,
};

const releaseProgramResult: BuildResult = {
  ...dockerProgramResult,
  mode: 'release',
  outputPath: '/app/.rattlebell/release/app',
  programs: [{ name: programNameSchema.parse('app'), outputPath: '/app/.rattlebell/release/app' }],
  isRunnableOnHost: true,
  functions: null,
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
      mode: 'development',
      target: 'x86_64-linux',
      compilerFolderPath: null,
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
      mode: 'development',
      workFolderPath: expect.stringMatching(buildStoreWorkFolderPattern('build')) as unknown,
      timeoutSeconds: null,
      project: { crates: [{ name: 'geometry' }, { name: 'app' }] },
      toolchain: { integrities: { proofKitIntegrity: null } },
    }]);
    expect(await readdir(join(project.projectFolderPath, '.rattlebell/build'))).toEqual(['app']);
    expect(project.reportedEvents).toEqual([
      { kind: 'activity', label: 'Compiling app for development', progress: null },
    ]);
  });

  it('builds for release in the same work folder and puts the program beside the one for development', async () =>
  {
    const proofSystem = createSpecProofSystem({ buildProject: (run) => buildSpecProgram(run, run.mode) });
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });
    const developmentPath = join(project.projectFolderPath, '.rattlebell/build/app');
    const releasePath = join(project.projectFolderPath, '.rattlebell/release/app');

    getSpecValue(await buildCommand.run(INPUT, project.context));

    const result = getSpecValue(await buildCommand.run(RELEASE_INPUT, project.context));

    expect(result).toMatchObject({ name: 'app', mode: 'release', outputPath: releasePath });
    expect(await readFile(releasePath, 'utf8')).toBe('release');
    expect(await loadPermissionBits(releasePath)).toBe(0o755);
    expect(await readFile(developmentPath, 'utf8')).toBe('development');
    expect(proofSystem.buildRuns.map((run) => run.mode)).toEqual(['development', 'release']);
    expect(proofSystem.buildRuns[1]?.workFolderPath).toBe(proofSystem.buildRuns[0]?.workFolderPath);
    expect(proofSystem.starts.map((start) => start.commandText)).toEqual(['bell build', 'bell build --release']);
    expect(project.reportedEvents.at(-1)).toEqual({
      kind: 'activity',
      label: 'Compiling app for release',
      progress: null,
    });
  });

  it.each([
    { input: INPUT, folderPath: '.rattlebell/build' },
    { input: RELEASE_INPUT, folderPath: '.rattlebell/release' },
  ])('refuses a link in the place of $folderPath and writes nothing behind it', async (testCase) =>
  {
    const proofSystem = createSpecProofSystem({});
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });
    const outsideFolderPath = await createTemporaryFolder();
    await symlink(outsideFolderPath, join(project.projectFolderPath, testCase.folderPath));

    expect(getSpecError(await buildCommand.run(testCase.input, project.context)).code).toBe('project-folder-linked');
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

  it('refuses a second build of either mode while the first one runs, and builds again after it', async () =>
  {
    const outcomesMeanwhile: BellResult<BuildResult>[] = [];
    const proofSystem: SpecProofSystem = createSpecProofSystem({
      buildProject: async (run) =>
      {
        if (proofSystem.buildRuns.length === 1)
        {
          outcomesMeanwhile.push(await buildCommand.run(INPUT, project.context));
          outcomesMeanwhile.push(await buildCommand.run(RELEASE_INPUT, project.context));
        }

        return buildSpecProgram(run, 'program');
      },
    });
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });

    getSpecValue(await buildCommand.run(INPUT, project.context));

    expect(outcomesMeanwhile).toMatchObject([
      {
        success: false,
        error: { code: 'project-busy', fix: expect.stringContaining('`bell build` again') as unknown },
      },
      {
        success: false,
        error: { code: 'project-busy', fix: expect.stringContaining('`bell build --release` again') as unknown },
      },
    ]);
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
      mode: 'development',
      target: 'x86_64-linux',
      compilerFolderPath: null,
      outputPath: null,
      programs: [],
      durationMs: 2100,
      functions: null,
    });
    expect(drawSpecResult(buildCommand, result)).toEqual({
      person: `
  ✓ Built app for development   2.1 s

  Next   b check   prove the contracts
`,
      plain: `Built app for development  2.1 s
  a library, so there is no program
`,
    });
  });

  it('checks a program without creating a build folder or promising a program to run', async () =>
  {
    const proofSystem = createSpecProofSystem({
      buildProject: () =>
        Promise.resolve({ success: true, value: { kind: 'built', programs: [], functionCounts: null } }),
    });
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });
    const result = await runSpecBellInContext(project.context, ['build', '--check', '--plain']);

    expect(result.exitStatus).toBe(0);
    expect(result.stdout).toContain('Checked the sources of app');
    expect(result.stdout).toContain('No program built and no proof run');
    expect(result.stdout).not.toContain('library');
    expect(proofSystem.starts.map((start) => start.commandText)).toEqual(['bell build --check']);
    expect(proofSystem.buildRuns).toMatchObject([{
      checkOnly: true,
      mode: 'development',
      toolchain: { integrities: { proofKitIntegrity: null } },
    }]);
    expect(await isPathPresent(join(project.projectFolderPath, '.rattlebell/build'))).toBe(false);
  });

  it('keeps the previous release of the chosen program when checking its sources', async () =>
  {
    const proofSystem = createSpecProofSystem({
      buildProject: () =>
        Promise.resolve({ success: true, value: { kind: 'built', programs: [], functionCounts: null } }),
    });
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });
    const folder = join(project.projectFolderPath, '.rattlebell/release');

    await writeEmptyFolderFiles(project.projectFolderPath, ['bins/serve/src/main.rt', 'bins/worker/src/main.rt']);
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, 'serve'), 'previous serve');

    const run = await runSpecBellInContext(project.context, ['build', '--json', '--check', '--release', '--bin=serve']);

    expect(run.exitStatus).toBe(0);
    expect(checkedBuildJsonDocumentSchema.parse(JSON.parse(run.stdout))).toMatchObject({
      ok: true,
      result: { checkOnly: true, mode: 'release', selectedProgram: 'serve', programs: [], outputPath: null },
    });
    expect(proofSystem.buildRuns).toMatchObject([{ checkOnly: true, programNames: ['serve'] }]);
    expect(await readdir(folder)).toEqual(['serve']);
    expect(await readFile(join(folder, 'serve'), 'utf8')).toBe('previous serve');
  });

  it('keeps a check of one program in the retry for a rejected source', async () =>
  {
    const project = await setUpSpecCompilerProject({
      proofSystem: createSpecProofSystem({
        buildProject: () =>
          Promise.resolve(buildSpecSourcesRejected({ crateName: 'app', message: 'expected a pattern' })),
      }),
    });
    const input = { ...INPUT, options: { ...INPUT.options, check: true, bin: 'app' } };
    const error = getSpecError(await buildCommand.run(input, project.context));

    expect(error.code).toBe('build-failed');
    expect(error.fix).toContain('`bell build --check --bin app`');
    expect(await isPathPresent(join(project.projectFolderPath, '.rattlebell/build'))).toBe(false);
  });

  it('builds only --bin and names the same program in the call to run it', async () =>
  {
    const proofSystem = createSpecProofSystem({
      buildProject: (run) => buildSpecPrograms(run, { serve: 'new serve' }),
    });
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });
    const folder = join(project.projectFolderPath, '.rattlebell/release');
    const outputPath = join(folder, 'serve');

    await writeEmptyFolderFiles(project.projectFolderPath, ['bins/serve/src/main.rt', 'bins/worker/src/main.rt']);
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, 'app'), 'previous app');

    const input = { ...RELEASE_INPUT, options: { ...RELEASE_INPUT.options, bin: 'serve' } };
    const result = getSpecValue(await buildCommand.run(input, project.context));

    expect(proofSystem.buildRuns).toMatchObject([{ mode: 'release', programNames: ['serve'] }]);
    expect(result).toMatchObject({
      selectedProgram: 'serve',
      outputPath: outputPath,
      programs: [{ name: 'serve', outputPath: outputPath }],
    });
    expect(drawSpecResult(buildCommand, result).person).toContain('b run --release --bin serve');
    expect(await readFile(outputPath, 'utf8')).toBe('new serve');
    expect(await readFile(join(folder, 'app'), 'utf8')).toBe('previous app');
    expect(await isPathPresent(join(folder, 'worker'))).toBe(false);
  });

  it('takes the short name of the root but leaves the file under the whole package name', async () =>
  {
    const proofSystem = createSpecProofSystem({ buildProject: (run) => buildSpecProgram(run, 'root') });
    const project = await setUpSpecCompilerProject({
      proofSystem: proofSystem,
      projectManifest: buildSpecCrateManifest({
        name: 'acme__app',
        root: 'src/main.rt',
        dependencies: { geometry: '^1.0.0' },
        rattle: specAppManifest.rattle ?? null,
      }),
    });

    await writeEmptyFolderFiles(project.projectFolderPath, ['bins/other/src/main.rt']);
    const run = await runSpecBellInContext(project.context, ['build', '--json', '--bin=app']);

    expect(run.exitStatus).toBe(0);
    expect(proofSystem.buildRuns).toMatchObject([{ programNames: ['app'] }]);
    expect(JSON.parse(run.stdout)).toMatchObject({
      ok: true,
      result: {
        selectedProgram: 'app',
        outputPath: join(project.projectFolderPath, '.rattlebell/build/acme__app'),
      },
    });
  });

  it('suggests a close name with the original build options and starts no compilation', async () =>
  {
    const proofSystem = createSpecProofSystem({});
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });

    await writeEmptyFolderFiles(project.projectFolderPath, ['bins/serve/src/main.rt']);
    const input = { ...RELEASE_INPUT, options: { ...RELEASE_INPUT.options, bin: 'serv' } };
    const error = getSpecError(await buildCommand.run(input, project.context));

    expect(error.code).toBe('invalid-request');
    expect(error.message).toContain('has no program "serv"');
    expect(error.fix).toContain('`bell build --release --bin serve`');
    expect(proofSystem.buildRuns).toEqual([]);
    expect(await isPathPresent(join(project.projectFolderPath, '.rattlebell/release'))).toBe(false);
  });

  it('reports the faulty folder when it can explain a missing program', async () =>
  {
    const proofSystem = createSpecProofSystem({});
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });

    await writeEmptyFolderFiles(project.projectFolderPath, ['bins/serve/main.rt']);
    const input = { ...INPUT, options: { ...INPUT.options, bin: 'serve' } };
    const error = getSpecError(await buildCommand.run(input, project.context));

    expect(error.code).toBe('build-failed');
    expect(error.message).toContain('the folder "bins/serve" holds no regular file at src/main.rt');
    expect(error.fix).toContain('`bell build --bin serve`');
    expect(proofSystem.buildRuns).toEqual([]);
  });

  it('suggests a whole build for a library without programs', async () =>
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

    const input = { ...RELEASE_INPUT, options: { ...RELEASE_INPUT.options, bin: 'app' } };
    const error = getSpecError(await buildCommand.run(input, project.context));

    expect(error.code).toBe('invalid-request');
    expect(error.message).toContain('library without a program');
    expect(error.fix).toContain('`bell build --release`');
    expect(proofSystem.buildRuns).toEqual([]);
  });

  it('keeps --bin in the retry after the compiler rejects a source', async () =>
  {
    const project = await setUpSpecCompilerProject({
      proofSystem: createSpecProofSystem({
        buildProject: () =>
          Promise.resolve(buildSpecSourcesRejected({ crateName: 'app', message: 'expected a pattern' })),
      }),
    });
    const input = { ...RELEASE_INPUT, options: { ...RELEASE_INPUT.options, bin: 'app' } };

    const error = getSpecError(await buildCommand.run(input, project.context));

    expect(error.code).toBe('build-failed');
    expect(error.fix).toContain('`bell build --release --bin app`');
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
  ✓ Built @acme/app for development   0.0 s
    .rattlebell/build/acme__app · x86-64 Linux
    .rattlebell/build/serve · x86-64 Linux

  Next   b check   prove the contracts
         b run     run app
`,
      plain: `Built @acme/app for development  0.0 s
  .rattlebell/build/acme__app · x86-64 Linux
  .rattlebell/build/serve · x86-64 Linux
`,
    });
  });

  it.each([
    { input: INPUT, folderPath: '.rattlebell/build', runText: 'b run --bin <program>' },
    { input: RELEASE_INPUT, folderPath: '.rattlebell/release', runText: 'b run --release --bin <program>' },
  ])('answers no output path where no program is the one to run, and names $runText', async (testCase) =>
  {
    const project = await setUpSpecCompilerProject({
      proofSystem: createSpecProofSystem({
        buildProject: (run) => buildSpecPrograms(run, { migrate: 'first', serve: 'second' }),
      }),
    });
    const outputFolderPath = join(project.projectFolderPath, testCase.folderPath);

    const result = getSpecValue(await buildCommand.run(testCase.input, project.context));
    const drawn = drawSpecResult(buildCommand, result);

    expect(result).toMatchObject({
      outputPath: null,
      programs: [
        { name: 'migrate', outputPath: `${outputFolderPath}/migrate` },
        { name: 'serve', outputPath: `${outputFolderPath}/serve` },
      ],
    });
    expect(await readFile(join(outputFolderPath, 'serve'), 'utf8')).toBe('second');
    expect(drawn.person).toContain(`${testCase.runText}   run one of them\n`);
    expect(drawn.plain).toContain(`${testCase.folderPath}/serve · x86-64 Linux\n`);
  });

  it('lists every error of the compiler with its crate and its place, and leaves no program', async () =>
  {
    const proofSystem = createSpecProofSystem({
      buildProject: () =>
      {
        return Promise.resolve(buildSpecSourcesRejected(
          {
            crateName: 'geometry',
            message: 'expected `;`\nfound `}`',
            place: { path: 'src/lib.rt', line: 3, column: 7 },
          },
          { crateName: 'app', message: 'no such crate' },
        ));
      },
    });
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });

    const error = getSpecError(await buildCommand.run(INPUT, project.context));

    expect(error).toEqual({
      code: 'build-failed',
      rejectedSources: {
        projectName: 'app',
        projectFolder: project.projectFolderPath,
        errors: [
          {
            crateName: 'geometry',
            message: 'expected `;`\nfound `}`',
            place: { path: 'src/lib.rt', line: 3, column: 7 },
          },
          { crateName: 'app', message: 'no such crate', place: null },
        ],
      },
      message: `The compiler rejects the sources of the project:
  geometry src/lib.rt:3:7: expected \`;\`
    found \`}\`
  app: no such crate`,
      fix:
        'Fix each error at the place it names, or, in an installed package, install another version of it, then run `bell build` again.',
    });
    expect(await isPathPresent(join(project.projectFolderPath, '.rattlebell/build/app'))).toBe(false);
  });

  it('builds the internal crates of the project and of a package below it, and lists programs alone', async () =>
  {
    const proofSystem = createSpecProofSystem({ buildProject: (run) => buildSpecProgram(run, 'program') });
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });
    await writeSpecInternalCrates(project.projectFolderPath);

    const result = getSpecValue(await buildCommand.run(INPUT, project.context));

    expect(proofSystem.buildRuns).toMatchObject([{ project: specInternalCratesProject }]);
    expect(result.programs.map((program) => program.name)).toEqual(['app']);
  });

  it('shows an error of an internal crate at its place, and why one is not in reach before the fix', async () =>
  {
    const project = await setUpSpecCompilerProject({
      proofSystem: createSpecProofSystem({
        buildProject: () =>
        {
          return Promise.resolve(buildSpecSourcesRejected(
            {
              crateName: 'app',
              message: 'expected `;`',
              place: { path: 'crates/codec/src/lib.rt', line: 4, column: 5 },
            },
            {
              crateName: 'app',
              message: 'nothing named `geometry___codec` is in scope',
              place: { path: 'src/net.rt', line: 1, column: 5 },
              unknownInternalCrateName: 'geometry___codec',
            },
          ));
        },
      }),
    });
    await writeSpecInternalCrates(project.projectFolderPath);

    expect(getSpecError(await buildCommand.run(INPUT, project.context))).toEqual({
      code: 'build-failed',
      rejectedSources: {
        projectName: 'app',
        projectFolder: project.projectFolderPath,
        errors: [
          { crateName: 'app', message: 'expected `;`', place: { path: 'crates/codec/src/lib.rt', line: 4, column: 5 } },
          {
            crateName: 'app',
            message: 'nothing named `geometry___codec` is in scope',
            place: { path: 'src/net.rt', line: 1, column: 5 },
          },
        ],
      },
      message: `The compiler rejects the sources of the project:
  app crates/codec/src/lib.rt:4:5: expected \`;\`
  app src/net.rt:1:5: nothing named \`geometry___codec\` is in scope`,
      fix:
        'The crate geometry___codec is internal to geometry: only that package can use it, and any other one uses what the main crate geometry offers. Fix each error at the place it names, or, in an installed package, install another version of it, then run `bell build` again.',
    });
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

  it.each(
    [
      {
        code: 'build-failed',
        fix: 'Mend it. Where only the release build fails, leave out `--release` to build for development.',
      },
      // Of a machine, whatever the mode.
      { code: 'host-unsupported', fix: 'Mend it.' },
    ] as const,
  )('answers a release build that fails as $code with the fix "$fix"', async (testCase) =>
  {
    const proofSystem = createSpecProofSystem({
      buildProject: () =>
      {
        return Promise.resolve({
          success: false,
          error: { code: testCase.code, message: 'The build failed.', fix: 'Mend it.' },
        });
      },
    });
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });

    expect(getSpecError(await buildCommand.run(RELEASE_INPUT, project.context))).toEqual({
      code: testCase.code,
      message: 'The build failed.',
      fix: testCase.fix,
    });
  });

  it('creates no folder on a machine that cannot run the compiler', async () =>
  {
    const project = await setUpSpecCompilerProject({
      proofSystem: createSpecProofSystem({}),
      host: SPEC_UNSUPPORTED_HOST,
    });

    expect(getSpecError(await buildCommand.run(INPUT, project.context)).code).toBe('host-unsupported');
    expect(await readdir(join(project.projectFolderPath, '.rattlebell'))).toEqual(['crates']);
  });

  it('shows a program with what stands behind its functions, and where it runs', () =>
  {
    expect(drawSpecResult(buildCommand, dockerProgramResult, { platform: 'darwin' })).toEqual({
      person: `
  ✓ Built app for development   58.9 s
    .rattlebell/build/app · x86-64 Linux

  No proof behind this build

  ╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱■■■■■■■■■■■■■■■■■■■■■■■

  ━ proved                    0     0 %
  ╱ contract, no proof    1,606    43 %
  ■ no contract           2,145    57 %

  Next   b check   prove the contracts
         b run     run it in Docker, macOS cannot run it directly
`,
      plain: `Built app for development  58.9 s
  .rattlebell/build/app · x86-64 Linux, which this machine does not run
No proof behind this build
proved                  0   0 %
contract, no proof  1,606  43 %
no contract         2,145  57 %
`,
    });
  });

  it('says of a release build that it is one, and names the command that runs its program', () =>
  {
    expect(drawSpecResult(buildCommand, releaseProgramResult)).toEqual({
      person: `
  ✓ Built app for release   58.9 s
    .rattlebell/release/app · x86-64 Linux

  Next   b check           prove the contracts
         b run --release   run it
`,
      plain: `Built app for release  58.9 s
  .rattlebell/release/app · x86-64 Linux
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
  ✓ Built app for development   58.9 s
    .rattlebell/build/app · x86-64 Linux

  Next   b check   prove the contracts
         b run     run it in Docker, macOS cannot run it directly
`,
      plain: `Built app for development  58.9 s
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
  ✓ Built app for development   58.9 s
    .rattlebell/build/app · x86-64 Linux

  A proof behind 1 of 4 functions of this build

  ━━━━━━━━━━╱╱╱╱╱╱╱╱╱╱■■■■■■■■■■══════════

  ━ proved                1    25 %
  ╱ contract, no proof    1    25 %
  ■ no contract           1    25 %
  ═ foreign               1    25 %

  Next   b check   prove the contracts
         b run     run it
`,
      plain: `Built app for development  58.9 s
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
      mode: 'development',
      target: 'aarch64-darwin',
      compilerFolderPath: null,
      outputPath: outputPath,
      programs: [{ name: 'app', outputPath: outputPath }],
      isRunnableOnHost: true,
      assurance: 'tested-not-proved',
      durationMs: 0,
      functions: specFunctionCounts,
    });
    expect(await readFile(outputPath, 'utf8')).toBe('of the Mac');
    expect(project.proofSystem.buildRuns).toMatchObject([{
      workFolderPath: expect.stringMatching(buildStoreWorkFolderPattern('build-aarch64-darwin')) as unknown,
      toolchain: { compiler: { target: 'aarch64-darwin' } },
    }]);
    expect(drawSpecResult(buildCommand, { ...result, functions: null }, { platform: 'darwin' })).toEqual({
      person: `
  ✓ Built app for development   0.0 s
    .rattlebell/build/aarch64-darwin/app · macOS on Apple silicon

  Tested, not proved: a proof covers the program for x86-64 Linux alone

  Next   b check                         prove the contracts
         b run --target aarch64-darwin   run it
`,
      plain: `Built app for development  0.0 s
  .rattlebell/build/aarch64-darwin/app · macOS on Apple silicon
Tested, not proved: a proof covers the program for x86-64 Linux alone
`,
    });
  });

  it('builds for release in the same work folder, beside the program for development, and keeps both options', async () =>
  {
    const project = await setUpMacProject(['for development', 'for release']);
    const outputPath = join(project.projectFolderPath, '.rattlebell/release/aarch64-darwin/app');

    getSpecValue(await buildCommand.run(MAC_INPUT, project.context));

    const result = getSpecValue(await buildCommand.run(MAC_RELEASE_INPUT, project.context));
    const [developmentRun, releaseRun] = project.proofSystem.buildRuns;

    expect(result).toMatchObject({ mode: 'release', target: 'aarch64-darwin', outputPath: outputPath });
    expect(await readFile(outputPath, 'utf8')).toBe('for release');
    expect(await readFile(join(project.projectFolderPath, '.rattlebell/build/aarch64-darwin/app'), 'utf8'))
      .toBe('for development');
    expect(releaseRun).toMatchObject({ mode: 'release', toolchain: { compiler: { target: 'aarch64-darwin' } } });
    expect(releaseRun?.workFolderPath).toBe(developmentRun?.workFolderPath);
    expect(drawSpecResult(buildCommand, { ...result, functions: null }, { platform: 'darwin' })).toEqual({
      person: `
  ✓ Built app for release   0.0 s
    .rattlebell/release/aarch64-darwin/app · macOS on Apple silicon

  Tested, not proved: a proof covers the program for x86-64 Linux alone

  Next   b check                                   prove the contracts
         b run --release --target aarch64-darwin   run it
`,
      plain: `Built app for release  0.0 s
  .rattlebell/release/aarch64-darwin/app · macOS on Apple silicon
Tested, not proved: a proof covers the program for x86-64 Linux alone
`,
    });
  });

  it('keeps the target and the selected name together in the next step', async () =>
  {
    const project = await setUpMacProject(['of the Mac']);
    const input = { ...MAC_RELEASE_INPUT, options: { ...MAC_RELEASE_INPUT.options, bin: 'app' } };

    const result = getSpecValue(await buildCommand.run(input, project.context));

    expect(project.proofSystem.buildRuns).toMatchObject([{ programNames: ['app'], mode: 'release' }]);
    expect(result).toMatchObject({ selectedProgram: 'app', assurance: 'tested-not-proved' });
    expect(drawSpecResult(buildCommand, result).person).toContain('b run --release --target aarch64-darwin --bin app');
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

  it('names the compiler of a folder in the result and in the call that runs the program', async () =>
  {
    const project = await setUpMacProject(['program']);
    const compilerFolderPath = await createSpecLocalCompiler();
    const compilerText = relative(project.projectFolderPath, compilerFolderPath);
    const input = { options: { ...MAC_INPUT.options, compiler: compilerText }, positionals: [] };

    const result = getSpecValue(await buildCommand.run(input, project.context));

    expect(result).toMatchObject({ compilerFolderPath: compilerFolderPath, assurance: 'tested-not-proved' });
    expect(drawSpecResult(buildCommand, result).person).toContain(
      `b run --target aarch64-darwin --compiler ${quoteShellArgument(compilerFolderPath)}   run it`,
    );
  });

  it('refuses an empty --compiler instead of taking the current folder', async () =>
  {
    const project = await setUpMacProject([]);
    const input = { options: { ...MAC_INPUT.options, compiler: '' }, positionals: [] };

    expect(getSpecError(await buildCommand.run(input, project.context))).toMatchObject({
      code: 'invalid-request',
      message: '--compiler needs the path of a compiler folder.',
    });
    expect(project.proofSystem.starts).toEqual([]);
  });

  it('refuses a target bell does not know before it reads the project', async () =>
  {
    const project = await setUpMacProject([]);

    const error = getSpecError(
      await buildCommand.run(
        {
          options: { bin: null, check: false, release: false, target: 'arm64-macos', compiler: null },
          positionals: [],
        },
        project.context,
      ),
    );

    expect(error.code).toBe('invalid-request');
    expect(project.proofSystem.starts).toEqual([]);
  });
});
