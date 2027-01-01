import type { ChildProcessEnd } from '@rattlebell/child-process/child-process';
import type { CheckAnswer } from '@rattlebell/contract/checks';
import type { BellResult } from '@rattlebell/contract/errors';

import type * as BuiltCrates from './cargo-rattle/built-crates.ts';
import type { SamplePackage } from './cargo-rattle/sample-packages.fixtures.ts';
import type { ContainerFolders } from './cargo-rattle/tool-places.ts';
import type { StartTool } from './cargo-rattle/tool-run.ts';
import type {
  BuildMode,
  BuildRun,
  BuiltCrate,
  ProofOutcome,
  ProofRun,
  ProofSystem,
  TestFunctionChoice,
  TestRun,
} from './proof-system.ts';

import { mkdir, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { zstdCompressSync } from 'node:zlib';

import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import { buildSpecAnthropicCompiler, buildSpecFoundationCompiler } from '@rattlebell/contract/compilers.fixtures';
import { programNameSchema, testFileNameSchema } from '@rattlebell/contract/names';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { cargoRattleFirstTestingVersion, createCargoRattle, getMadeCratesFolderPath } from './cargo-rattle.ts';
import { contractsSamples, expectRecordedDocument } from './cargo-rattle/contracts-samples.fixtures.ts';
import { recordedVersions, replayRecordedRun } from './cargo-rattle/recorded-runs.fixtures.ts';
import {
  addInternalCrates,
  addPrograms,
  appPackage,
  buildShoutPackage,
  greetingLintedPackage,
  greetingMainPackage,
  greetingPackage,
  greetingWithTestsPackage,
  shoutLintedPackage,
  shoutPackage,
  shoutWithProgramsPackage,
  shoutWithTestsPackage,
} from './cargo-rattle/sample-packages.fixtures.ts';
import {
  buildSampleToolchain,
  buildSpecHost,
  createReleaseFolder,
  createSampleRun,
  isSampleRunOfVersion,
  runSample,
  sampleRuns,
  specContainerFolders,
} from './cargo-rattle/sample-runs.fixtures.ts';
import { createSpecBuiltCrate } from './cargo-rattle/spec-project.fixtures.ts';
import { buildSpecSourcesRejected } from './rejected-sources.fixtures.ts';

// An empty file stands for the released tool, whose bytes no spec holds.
vi.mock('./cargo-rattle/built-crates.ts', async (importOriginal) =>
{
  const actual = await importOriginal<typeof BuiltCrates>();

  return { ...actual, crateTakingToolIntegrity: 'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=' };
});

const PYTHON_PATH = '/usr/bin/python3';

const refuseToStart: StartTool = () =>
{
  throw new Error('No run starts the tool here.');
};

const CRATE_TAKER_PATH = '/opt/take-crates.py';

const createSpecProofSystem = (startTool: StartTool, containerFolders: ContainerFolders | null = null): ProofSystem =>
{
  return createCargoRattle(buildSpecHost({
    pythonPath: PYTHON_PATH,
    containerFolders: containerFolders,
    crateTakerPath: CRATE_TAKER_PATH,
    startTool: startTool,
  }));
};

const createSpecRun = async (samplePackages: SamplePackage[]): Promise<ProofRun & BuildRun & TestRun> =>
{
  return createSampleRun({
    packages: samplePackages,
    toolchain: buildSampleToolchain(await createReleaseFolder()),
    buildMode: 'development',
    timeoutSeconds: 60,
  });
};

// With the internal crates codec, which the program serve uses, and spare, which nothing uses.
const addServeWithCodecAndSpare = (samplePackage: SamplePackage): SamplePackage =>
{
  const withProgram = addPrograms(samplePackage, {
    serve: `use ${samplePackage.manifest.name}___codec::size;\n\nfn main() -> u8 {\n    size()\n}\n`,
  });

  return addInternalCrates(withProgram, {
    codec: 'pub fn size() -> u8 {\n    1\n}\n',
    spare: 'pub fn spare() -> u8 {\n    1\n}\n',
  });
};

const getAnswers = (result: BellResult<ProofOutcome>): CheckAnswer[] =>
{
  if (!result.success)
  {
    throw new Error(`The proof system failed: ${result.error.message}`);
  }

  return result.value.crates.map((crate) => crate.answer);
};

const getProofRecordPath = (run: ProofRun): string =>
{
  return join(run.workFolderPath, 'target', 'prove', 'record.json');
};

describe.each(recordedVersions)('createCargoRattle with the output of %s', (version) =>
{
  for (const sampleRun of sampleRuns.filter((run) => isSampleRunOfVersion(run, version)))
  {
    it(sampleRun.title, async () =>
    {
      const replayed = await replayRecordedRun(sampleRun.recordingName, version);
      const { result, expected } = await runSample({
        sampleRun: sampleRun,
        toolchain: buildSampleToolchain(await createReleaseFolder(), version),
        pythonPath: PYTHON_PATH,
        tool: replayed,
      });

      expect(result).toEqual(expected);
      expect(replayed.listCommandNamesLeft()).toEqual([]);
    });
  }

  for (const sample of contractsSamples)
  {
    it(sample.title, async () =>
    {
      const replayed = await replayRecordedRun(sample.recordingName, version);

      await expectRecordedDocument({
        sample: sample,
        toolchain: buildSampleToolchain(await createReleaseFolder(), version),
        pythonPath: PYTHON_PATH,
        startTool: replayed.startTool,
      });

      expect(replayed.listCommandNamesLeft()).toEqual([]);
    });
  }
});

describe('proveProject', () =>
{
  it('answers a declared setting the tool does not check before it starts anything', async () =>
  {
    const run = await createSpecRun([
      greetingPackage,
      {
        ...shoutPackage,
        manifest: {
          ...shoutPackage.manifest,
          proof: { proved: true, unprovedModules: [], axioms: ['acme__shout-loudness'] },
        },
      },
      appPackage,
    ]);

    const result = await createSpecProofSystem(refuseToStart).proveProject(run);

    expect(getAnswers(result)).toEqual([
      { state: 'undecided', cause: { kind: 'not-reached' } },
      { state: 'uncheckable', cause: { kind: 'setting-unsupported', settings: ['axioms'] } },
      { state: 'uncheckable', cause: { kind: 'dependency-uncheckable', name: 'acme__shout', version: '1.2.0' } },
    ]);
  });

  it('refuses a crate whose package lacks its root file before it starts anything', async () =>
  {
    const run = await createSpecRun([greetingPackage, { ...shoutPackage, files: {} }]);

    const result = await createSpecProofSystem(refuseToStart).proveProject(run);

    expect(getAnswers(result)).toEqual([
      { state: 'undecided', cause: { kind: 'not-reached' } },
      {
        state: 'refused',
        cause: {
          kind: 'source-rejected',
          message: 'the package holds no regular file at src/lib.rt, which it names as its root',
          place: null,
        },
      },
    ]);
  });

  it('fails where the folder of the toolchain holds no proof kit', async () =>
  {
    const run = await createSpecRun([greetingPackage]);

    await rm(join(run.toolchain.folderPath, 'prove'), { recursive: true });

    const result = await createSpecProofSystem(refuseToStart).proveProject(run);

    expect(result).toMatchObject({ success: false, error: { code: 'proof-kit-not-installed' } });
  });

  it('fails where the proof kit is a link to a folder, which the tool refuses', async () =>
  {
    const run = await createSpecRun([greetingPackage]);
    const proofKitPath = join(run.toolchain.folderPath, 'prove');

    await rm(proofKitPath, { recursive: true });
    await symlink(await createTemporaryFolder(), proofKitPath);

    const result = await createSpecProofSystem(refuseToStart).proveProject(run);

    expect(result).toMatchObject({ success: false, error: { code: 'proof-kit-not-installed' } });
  });

  // Windows answers ENOENT for a path through a link to itself, so there it counts as a missing entry.
  it.skipIf(process.platform === 'win32')(
    'says that the proof kit cannot be read where the system answers more than its absence',
    async () =>
    {
      const run = await createSpecRun([greetingPackage]);
      const toolchainFolderPath = join(run.toolchain.folderPath, 'loop');
      const proofKitPath = join(toolchainFolderPath, 'prove');

      await symlink(toolchainFolderPath, toolchainFolderPath);

      const result = await createSpecProofSystem(refuseToStart).proveProject({
        ...run,
        toolchain: { ...run.toolchain, folderPath: toolchainFolderPath },
      });

      expect(result).toMatchObject({
        success: false,
        error: {
          code: 'file-system-failed',
          message: `rattlebell could not read the proof kit ${proofKitPath}: the file system answered ELOOP.`,
        },
      });
    },
  );

  it('accepts nothing where the record of the proof lacks a crate the verdict should cover', async () =>
  {
    const run = await createSpecRun([greetingPackage, shoutPackage]);
    const replayed = await replayRecordedRun('library-proved');
    const startTool: StartTool = async (params) =>
    {
      const end = await replayed.startTool(params);
      const recordText = await readFile(getProofRecordPath(run), 'utf8');

      await writeFile(getProofRecordPath(run), recordText.replace('"acme__greeting",', ''));

      return end;
    };

    const result = await createSpecProofSystem(startTool).proveProject(run);

    const answer: CheckAnswer = {
      state: 'undecided',
      cause: {
        kind: 'no-verdict',
        message: 'cargo-rattle says proved, but the record of the proof lacks acme__greeting',
      },
    };

    expect(getAnswers(result)).toEqual([answer, answer]);
  });

  it('never takes the record an earlier run left for its own', async () =>
  {
    const run = await createSpecRun([greetingPackage, shoutPackage]);

    await createSpecProofSystem((await replayRecordedRun('library-proved')).startTool).proveProject(run);
    await readFile(getProofRecordPath(run), 'utf8');

    const startTool: StartTool = (params) =>
    {
      params.onLine(
        'stdout',
        '{"reason":"prove-finished","version":1,"verdict":"proved","exit_status":0,"goals":0,"errors":0,"message":null}',
      );

      return Promise.resolve({ success: true, value: { kind: 'exited', exitCode: 0 } });
    };
    const result = await createSpecProofSystem(startTool).proveProject(run);

    const answer: CheckAnswer = {
      state: 'undecided',
      cause: {
        kind: 'no-verdict',
        message: 'cargo-rattle says proved, but the tool wrote no record of the proof',
      },
    };

    expect(getAnswers(result)).toEqual([answer, answer]);
  });

  it('fails where another compiler than the one of the toolchain proved the project', async () =>
  {
    const run = await createSpecRun([greetingPackage, shoutPackage]);
    const integrities = {
      ...run.toolchain.integrities,
      compilerIntegrity: run.toolchain.integrities.buildIntegrity,
    };

    const result = await createSpecProofSystem((await replayRecordedRun('library-proved')).startTool).proveProject({
      ...run,
      toolchain: { ...run.toolchain, integrities: integrities },
    });

    expect(result).toMatchObject({ success: false, error: { code: 'toolchain-not-installed' } });
  });

  it('hands each line the tool writes for a person on as it comes', async () =>
  {
    const run = await createSpecRun([greetingPackage, shoutPackage]);
    const lines: { text: string; isRoutine: boolean; }[] = [];

    await createSpecProofSystem((await replayRecordedRun('library-proved')).startTool).proveProject({
      ...run,
      reportLine: (line, isRoutine) =>
      {
        lines.push({ text: line, isRoutine: isRoutine });
      },
    });

    expect(lines).toContainEqual({ text: '     Proving acme__greeting v1.2.0 (acme__greeting)', isRoutine: true });
    expect(lines.every((line) => line.isRoutine)).toBe(true);
    expect(lines.some((line) => line.text.startsWith('{'))).toBe(false);
  });
});

describe('proveProject with built crates', () =>
{
  const provedAnswer = { state: 'accepted', cause: { kind: 'proved' } };

  // Of acme__shout above acme__greeting 1.2.0, with a toolchain whose tool takes built crates.
  const createTakingRun = async (): Promise<ProofRun> =>
  {
    const run = await createSpecRun([greetingPackage, shoutPackage]);

    await writeFile(join(run.toolchain.folderPath, 'cargo_rattle.py'), '');

    return run;
  };

  it('has the tool take the crates its orders name, and answers them without a digest', async () =>
  {
    const run = await createTakingRun();
    const builtCrate = await createSpecBuiltCrate('acme__greeting', '1.2.0');
    const replayed = await replayRecordedRun('library-proved');
    const commands: string[][] = [];
    const startTool: StartTool = (params) =>
    {
      commands.push(params.command);
      params.onLine('stdout', '{"reason":"crate-taken","version":1,"crate":"acme__greeting"}');

      // The recording is of a run that started the tool itself.
      return replayed.startTool({ ...params, command: params.command.toSpliced(2, 2, 'cargo-rattle') });
    };

    const result = await createSpecProofSystem(startTool).proveProject({ ...run, builtCrates: [builtCrate] });

    expect(commands.map((command) => command.slice(0, 5))).toEqual([
      [PYTHON_PATH, '-I', CRATE_TAKER_PATH, `${run.workFolderPath}/built/orders.json`, 'prove'],
    ]);
    expect(result).toMatchObject({
      success: true,
      value: {
        crates: [{ name: 'acme__greeting', answer: provedAnswer }, { name: 'acme__shout', answer: provedAnswer }],
        proofInputDigest: null,
      },
    });
  });

  it('names the orders, and each path in them, as a container shows them', async () =>
  {
    const run = await createTakingRun();
    const commands: string[][] = [];
    const startTool: StartTool = (params) =>
    {
      commands.push(params.command);

      return Promise.resolve({ success: true, value: { kind: 'exited', exitCode: 0 } });
    };

    await createSpecProofSystem(startTool, specContainerFolders).proveProject({
      ...run,
      builtCrates: [await createSpecBuiltCrate('acme__greeting', '1.2.0')],
    });

    const ordersText = await readFile(join(run.workFolderPath, 'built', 'orders.json'), 'utf8');

    expect(commands[0]?.slice(2, 4)).toEqual([CRATE_TAKER_PATH, '/in/work/built/orders.json']);
    expect(JSON.parse(ordersText)).toMatchObject({
      tool: { path: '/in/toolchain/cargo_rattle.py' },
      builtCratesFolderPath: '/in/work/built',
      crates: { acme__greeting: { files: { 'acme__greeting.rti': expect.any(String) as unknown } } },
    });
  });

  it.each<{
    title: string;
    // Of cargo_rattle.py; null for a toolchain without the file.
    toolText: string | null;
    crateTakerPath: string | null;
    cause: string;
  }>([
    {
      title: 'the tool is not the one that takes built crates',
      toolText: 'another tool',
      crateTakerPath: CRATE_TAKER_PATH,
      cause: 'the tool of this toolchain takes none',
    },
    {
      title: 'the toolchain lacks the file of the tool',
      toolText: null,
      crateTakerPath: CRATE_TAKER_PATH,
      cause: 'the tool of this toolchain takes none',
    },
    {
      title: 'the host has no program that takes them',
      toolText: '',
      crateTakerPath: null,
      cause: 'no program has the tool take them here',
    },
  ])('fails before it lays the project down where $title', async (testCase) =>
  {
    const run = await createTakingRun();
    const toolPath = join(run.toolchain.folderPath, 'cargo_rattle.py');
    const host = buildSpecHost({
      pythonPath: PYTHON_PATH,
      crateTakerPath: testCase.crateTakerPath,
      startTool: refuseToStart,
    });

    await (testCase.toolText === null ? rm(toolPath) : writeFile(toolPath, testCase.toolText));

    const result = await createCargoRattle(host).proveProject({
      ...run,
      builtCrates: [await createSpecBuiltCrate('acme__greeting', '1.2.0')],
    });

    expect(result).toMatchObject({
      success: false,
      error: {
        code: 'build-failed',
        message:
          `cargo-rattle prove failed for a cause outside the sources of the project: crates were handed over as built, and ${testCase.cause}`,
      },
    });
    await expect(readdir(run.workFolderPath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('answers sources that are refused before the tool starts as a run without built crates', async () =>
  {
    const run = await createSpecRun([greetingPackage, { ...shoutPackage, files: {} }]);

    await writeFile(join(run.toolchain.folderPath, 'cargo_rattle.py'), '');

    const builtCrate = await createSpecBuiltCrate('acme__greeting', '1.2.0');
    const proofSystem = createSpecProofSystem(refuseToStart);
    const result = await proofSystem.proveProject({ ...run, builtCrates: [builtCrate] });

    expect(result).toEqual(await proofSystem.proveProject(run));
    expect(getAnswers(result).map((answer) => answer.state)).toEqual(['undecided', 'refused']);
  });

  it.each<{
    title: string;
    crateTakerPath: string | null;
    builtCrates: BuiltCrate[] | undefined;
  }>([
    { title: 'names no built crates', crateTakerPath: CRATE_TAKER_PATH, builtCrates: undefined },
    { title: 'names an empty list of them', crateTakerPath: CRATE_TAKER_PATH, builtCrates: [] },
    { title: 'names an empty list on a host that takes none', crateTakerPath: null, builtCrates: [] },
  ])('starts the tool itself and takes nothing for a run that $title', async (testCase) =>
  {
    const run = await createTakingRun();
    const replayed = await replayRecordedRun('library-proved');
    const commands: string[][] = [];
    const host = buildSpecHost({
      pythonPath: PYTHON_PATH,
      crateTakerPath: testCase.crateTakerPath,
      startTool: (params) =>
      {
        commands.push(params.command);

        return replayed.startTool(params);
      },
    });

    const result = await createCargoRattle(host).proveProject({ ...run, builtCrates: testCase.builtCrates });

    expect(commands).toEqual([[
      PYTHON_PATH,
      '-I',
      `${run.toolchain.folderPath}/cargo-rattle`,
      'prove',
      '--no-unfold',
      '--no-values',
      '--message-format',
      'json',
      '--offline',
      '--compiler',
      run.toolchain.folderPath,
      '--target-dir',
      `${run.workFolderPath}/target`,
    ]]);
    expect(await readdir(run.workFolderPath)).not.toContain('built');
    expect(result).toMatchObject({
      success: true,
      value: {
        crates: [{ answer: provedAnswer }, { answer: provedAnswer }],
        proofInputDigest: expect.any(String) as unknown,
      },
    });
  });

  it.each<{
    title: string;
    versionText: string;
    changeFolder: (folderPath: string) => Promise<void>;
    code: string;
    message: string;
  }>([
    {
      title: 'a crate is of another version than the project has',
      versionText: '1.1.0',
      changeFolder: () => Promise.resolve(),
      code: 'build-failed',
      message:
        'cargo-rattle prove failed for a cause outside the sources of the project: the crate acme__greeting was handed over as built in the version 1.1.0, and the project has 1.2.0',
    },
    {
      title: 'a crate lacks a file',
      versionText: '1.2.0',
      changeFolder: (folderPath) => rm(join(folderPath, 'acme__greeting.rti.zst')),
      code: 'build-failed',
      message:
        'cargo-rattle prove failed for a cause outside the sources of the project: the built crate acme__greeting lacks the file acme__greeting.rti.zst',
    },
    {
      title: 'a file unpacks to other bytes than its integrity names',
      versionText: '1.2.0',
      changeFolder: (folderPath) =>
      {
        return writeFile(join(folderPath, 'acme__greeting.rti.zst'), zstdCompressSync('other bytes'));
      },
      code: 'integrity-mismatch',
      message: 'rattlebell got 11 bytes of the file acme__greeting.rti of the built crate acme__greeting, but ',
    },
    {
      title: 'a file is not packed',
      versionText: '1.2.0',
      changeFolder: (folderPath) => writeFile(join(folderPath, 'acme__greeting.rti.zst'), 'other bytes'),
      code: 'internal',
      message: 'Reading the file acme__greeting.rti of the built crate acme__greeting failed: ',
    },
  ])('fails before it starts the tool where $title', async (testCase) =>
  {
    const run = await createTakingRun();
    const builtCrate = await createSpecBuiltCrate('acme__greeting', testCase.versionText);

    await testCase.changeFolder(builtCrate.folderPath);

    const result = await createSpecProofSystem(refuseToStart).proveProject({ ...run, builtCrates: [builtCrate] });

    expect(result).toMatchObject({
      success: false,
      error: { code: testCase.code, message: expect.stringContaining(testCase.message) as unknown },
    });
  });
});

describe('proveProjectInDetail', () =>
{
  it.each<{ method: 'proveProject' | 'proveProjectInDetail'; options: string[]; }>([
    { method: 'proveProject', options: ['--no-unfold', '--no-values'] },
    { method: 'proveProjectInDetail', options: ['--no-unfold'] },
  ])('starts the tool for $method with its own options', async (testCase) =>
  {
    const run = await createSpecRun([greetingPackage]);
    const commands: string[][] = [];

    await createSpecProofSystem((params) =>
    {
      commands.push(params.command.slice(3, params.command.indexOf('--offline')));

      return Promise.resolve({ success: true, value: { kind: 'exited', exitCode: 0 } });
    })[testCase.method](run);

    expect(commands).toEqual([['prove', ...testCase.options, '--message-format', 'json']]);
  });
});

describe('buildProject', () =>
{
  it.each([
    { target: null, options: [] },
    { target: '2048', options: ['--bin', 'program'] },
  ])('checks the sources of $target without promising an executable', async ({ target, options }) =>
  {
    const run = await createSpecRun([greetingPackage, shoutWithProgramsPackage]);
    const commands: string[][] = [];
    const proofSystem = createSpecProofSystem((params) =>
    {
      commands.push(params.command.slice(3, params.command.indexOf('--offline')));

      return Promise.resolve({ success: true, value: { kind: 'exited', exitCode: 0 } });
    });
    const result = await proofSystem.buildProject({
      ...run,
      checkOnly: true,
      programNames: target === null ? undefined : [programNameSchema.parse(target)],
      mode: 'release',
    });

    expect(commands).toEqual([['check', '--release', ...options]]);
    expect(result).toMatchObject({ success: true, value: { kind: 'built', programs: [] } });
  });

  it.each([
    { name: '2048', crate: 'program' },
    { name: 'serve', crate: 'serve' },
  ])('links only the program $name by its crate name and leaves out its siblings', async ({ name, crate }) =>
  {
    const run = await createSpecRun([greetingPackage, shoutWithProgramsPackage]);
    const commands: string[][] = [];
    const proofSystem = createSpecProofSystem((params) =>
    {
      commands.push(params.command.slice(3, params.command.indexOf('--offline')));

      return Promise.resolve({ success: true, value: { kind: 'exited', exitCode: 0 } });
    });
    const result = await proofSystem.buildProject({
      ...run,
      programNames: [programNameSchema.parse(name)],
      mode: 'release',
    });

    expect(commands).toEqual([['build', '--release', '--bin', crate]]);
    expect(result).toMatchObject({
      success: true,
      value: {
        kind: 'built',
        programs: [{ name: name, filePath: join(run.workFolderPath, 'target', 'release', crate) }],
      },
    });
  });

  it('uses the scoped crate name of the root program', async () =>
  {
    const run = await createSpecRun([greetingPackage, shoutPackage, appPackage]);
    const commands: string[][] = [];
    const result = await createSpecProofSystem((params) =>
    {
      commands.push(params.command.slice(3, params.command.indexOf('--offline')));

      return Promise.resolve({ success: true, value: { kind: 'exited', exitCode: 0 } });
    }).buildProject({ ...run, programNames: [programNameSchema.parse('app')], mode: 'development' });

    expect(commands).toEqual([['build', '--bin', 'acme__app']]);
    expect(result).toMatchObject({
      success: true,
      value: { programs: [{ name: 'app', filePath: join(run.workFolderPath, 'target', 'debug', 'acme__app') }] },
    });
  });

  it.each<{ mode: BuildMode; toolArguments: string[]; }>([
    { mode: 'development', toolArguments: ['build'] },
    { mode: 'release', toolArguments: ['build', '--release'] },
  ])('starts the tool with the arguments of a $mode build', async (testCase) =>
  {
    const run = await createSpecRun([greetingPackage, shoutPackage, appPackage]);
    const commands: string[][] = [];
    const startTool: StartTool = (params) =>
    {
      commands.push(params.command);

      return Promise.resolve({ success: true, value: { kind: 'exited', exitCode: 0 } });
    };

    const result = await createSpecProofSystem(startTool).buildProject({ ...run, mode: testCase.mode });

    expect(result).toMatchObject({ success: true, value: { kind: 'built' } });
    expect(commands).toHaveLength(1);
    expect(commands[0]?.filter((argument) => ['build', '--release'].includes(argument))).toEqual(
      testCase.toolArguments,
    );
  });

  it('tells the lines a build always prints from a warning, and answers no counts where no line holds them', async () =>
  {
    const run = await createSpecRun([greetingPackage]);
    const lines: { text: string; isRoutine: boolean; }[] = [];
    const startTool: StartTool = (params) =>
    {
      params.onLine('stderr', '   Compiling acme__greeting v1.2.0 (/work)');
      params.onLine('stderr', 'warning: unused variable: `volume`');

      return Promise.resolve({ success: true, value: { kind: 'exited', exitCode: 0 } });
    };

    const result = await createSpecProofSystem(startTool).buildProject({
      ...run,
      reportLine: (line, isRoutine) =>
      {
        lines.push({ text: line, isRoutine: isRoutine });
      },
    });

    expect(result).toEqual({ success: true, value: { kind: 'built', programs: [], functionCounts: null } });
    expect(lines).toEqual([
      { text: '   Compiling acme__greeting v1.2.0 (/work)', isRoutine: true },
      { text: 'warning: unused variable: `volume`', isRoutine: false },
    ]);
  });

  it('rejects the sources of a project whose crate depends on a program', async () =>
  {
    const run = await createSpecRun([
      greetingPackage,
      {
        manifest: { ...shoutPackage.manifest, root: 'src/main.rt' },
        files: { 'src/main.rt': 'fn main() {}\n' },
      },
      appPackage,
    ]);

    const result = await createSpecProofSystem(refuseToStart).buildProject(run);

    expect(result).toEqual(buildSpecSourcesRejected({
      crateName: 'acme__app',
      message: 'it depends on acme__shout, which is a program, and a crate can depend on a library alone',
    }));
  });

  it.each<{ title: string; end: ChildProcessEnd; }>([
    { title: 'a signal', end: { kind: 'killed', signal: 'SIGKILL' } },
    { title: 'an interrupt the tool took itself', end: { kind: 'exited', exitCode: 130 } },
    { title: 'a shell reporting SIGHUP', end: { kind: 'exited', exitCode: 129 } },
    { title: 'a container reporting SIGTERM', end: { kind: 'exited', exitCode: 143 } },
  ])('fails where $title ended the build, and checks no sources after it', async (testCase) =>
  {
    const run = await createSpecRun([greetingPackage]);
    let startCount = 0;

    const result = await createSpecProofSystem(() =>
    {
      startCount += 1;

      return Promise.resolve({ success: true, value: testCase.end });
    }).buildProject(run);

    expect(result).toMatchObject({ success: false, error: { code: 'build-failed' } });
    expect(startCount).toBe(1);
  });

  it.each(
    [
      { name: 'serve', mode: 'development', options: ['--bin', 'serve'] },
      { name: '2048', mode: 'release', options: ['--release', '--bin', 'program'] },
    ] as const,
  )('checks the same program for diagnostics after a failed build of $name', async ({ name, mode, options }) =>
  {
    const run = await createSpecRun([greetingPackage, shoutWithProgramsPackage]);
    const commands: string[][] = [];
    const proofSystem = createSpecProofSystem((params) =>
    {
      commands.push(params.command.slice(3, params.command.indexOf('--offline')));

      return Promise.resolve({ success: true, value: { kind: 'exited', exitCode: 1 } });
    });

    await proofSystem.buildProject({ ...run, programNames: [programNameSchema.parse(name)], mode: mode });

    expect(commands).toEqual([
      ['build', ...options],
      ['check', ...options, '--warnings', 'allow', '--message-format', 'json'],
    ]);
  });

  it.each(['build', 'check'])('answers a timeout where %s does not end in time', async (slowCommandName) =>
  {
    const run = await createSpecRun([greetingPackage]);
    const startTool: StartTool = (params) =>
    {
      return Promise.resolve({
        success: true,
        value: params.command.includes(slowCommandName)
          ? { kind: 'timed-out', exitCode: null }
          : { kind: 'exited', exitCode: 101 },
      });
    };

    const result = await createSpecProofSystem(startTool).buildProject(run);

    expect(result).toEqual({ success: true, value: { kind: 'timed-out', timeoutSeconds: 60 } });
  });
});

describe('buildProject with a toolchain for a Mac', () =>
{
  const createMacRun = async (samplePackages: SamplePackage[]): Promise<ProofRun & BuildRun> =>
  {
    const run = await createSpecRun(samplePackages);
    const compiler = { ...run.toolchain.compiler, target: 'aarch64-darwin' as const };

    return { ...run, toolchain: { ...run.toolchain, compiler: compiler } };
  };

  // Hands each start on, and keeps the arguments of the tool that are of the command itself.
  const watchCommands = (startTool: StartTool): { startTool: StartTool; commands: string[][]; } =>
  {
    const commands: string[][] = [];

    return {
      startTool: (params) =>
      {
        commands.push(params.command.slice(3, params.command.indexOf('--offline')));

        return startTool(params);
      },
      commands: commands,
    };
  };

  const succeed: StartTool = () => Promise.resolve({ success: true, value: { kind: 'exited', exitCode: 0 } });

  it('can check the whole project on a Mac with one call, programs and libraries together', async () =>
  {
    const run = await createMacRun([greetingPackage, shoutWithProgramsPackage]);
    const watched = watchCommands(succeed);
    const result = await createSpecProofSystem(watched.startTool).buildProject({ ...run, checkOnly: true });

    expect(watched.commands).toEqual([['check']]);
    expect(result).toMatchObject({ success: true, value: { programs: [] } });
  });

  it('names the one program it builds, since the tool refuses to build a library, and answers its counts', async () =>
  {
    const run = await createMacRun([greetingPackage, shoutPackage, appPackage]);
    const watched = watchCommands((await replayRecordedRun('program-built')).startTool);

    const result = await createSpecProofSystem(watched.startTool).buildProject(run);

    expect(watched.commands).toEqual([['build', '--bin', 'acme__app']]);
    expect(result).toMatchObject({
      success: true,
      value: {
        kind: 'built',
        programs: [{ name: 'app', filePath: join(run.workFolderPath, 'target', 'debug', 'acme__app') }],
        functionCounts: { total: 3 },
      },
    });
  });

  it('starts the tool only for the programs a Mac needs to build, in the order requested', async () =>
  {
    const run = await createMacRun([greetingPackage, shoutWithProgramsPackage]);
    const watched = watchCommands(succeed);
    const proofSystem = createSpecProofSystem(watched.startTool);
    const serve = programNameSchema.parse('serve');
    const game = programNameSchema.parse('2048');

    const result = await proofSystem.buildProject({ ...run, programNames: [serve] });

    expect(watched.commands).toEqual([['build', '--bin', 'serve']]);
    expect(result).toMatchObject({
      success: true,
      value: { programs: [{ name: 'serve', filePath: join(run.workFolderPath, 'target', 'debug', 'serve') }] },
    });

    const second = await proofSystem.buildProject({ ...run, programNames: [serve, game] });

    expect(watched.commands.slice(1)).toEqual([['build', '--bin', 'serve'], ['build', '--bin', 'program']]);
    expect(second).toMatchObject({ success: true, value: { programs: [{ name: 'serve' }, { name: '2048' }] } });
  });

  it('builds several programs one after the other, by the names of their crates, and answers no counts', async () =>
  {
    const run = await createMacRun([greetingPackage, shoutWithProgramsPackage]);
    const watched = watchCommands((params) =>
    {
      params.onLine(
        'stderr',
        'note: of 1 function: 0 proved by `cargo rattle prove`, 0 with a contract that no proof covers, 1 with no contract, 0 foreign',
      );

      return succeed(params);
    });

    const result = await createSpecProofSystem(watched.startTool).buildProject(run);

    expect(watched.commands).toEqual([['build', '--bin', 'program'], ['build', '--bin', 'serve']]);
    expect(result).toEqual({
      success: true,
      value: {
        kind: 'built',
        programs: [
          { name: '2048', filePath: join(run.workFolderPath, 'target', 'debug', 'program') },
          { name: 'serve', filePath: join(run.workFolderPath, 'target', 'debug', 'serve') },
        ],
        functionCounts: null,
      },
    });
  });

  it('checks a library without a program, and says what the compiler warns of', async () =>
  {
    const run = await createMacRun([greetingPackage, shoutPackage]);
    const watched = watchCommands((params) =>
    {
      params.onLine('stderr', 'warning: unused variable: `volume`');

      return succeed(params);
    });
    const lines: string[] = [];

    const result = await createSpecProofSystem(watched.startTool).buildProject({
      ...run,
      reportLine: (line) =>
      {
        lines.push(line);
      },
    });

    expect(watched.commands).toEqual([['check']]);
    expect(result).toEqual({ success: true, value: { kind: 'built', programs: [], functionCounts: null } });
    expect(lines).toEqual(['warning: unused variable: `volume`']);
  });

  it('checks the project after its programs where an internal crate is reached by none of them', async () =>
  {
    const run = await createMacRun([greetingPackage, addServeWithCodecAndSpare(shoutPackage)]);
    const watched = watchCommands(succeed);

    const proofSystem = createSpecProofSystem(watched.startTool);

    const result = await proofSystem.buildProject(run);
    // A build of chosen programs leaves out what none of them links.
    await proofSystem.buildProject({ ...run, programNames: [programNameSchema.parse('serve')] });

    expect(watched.commands).toEqual([['build', '--bin', 'serve'], ['check'], ['build', '--bin', 'serve']]);
    expect(result).toMatchObject({ success: true, value: { kind: 'built', programs: [{ name: 'serve' }] } });
  });

  it('hands the option of a release build to each command, and answers the programs of that mode', async () =>
  {
    const programsRun = await createMacRun([greetingPackage, shoutWithProgramsPackage]);
    const libraryRun = await createMacRun([greetingPackage, shoutPackage]);
    const watched = watchCommands(succeed);
    const proofSystem = createSpecProofSystem(watched.startTool);

    const result = await proofSystem.buildProject({ ...programsRun, mode: 'release' });
    await proofSystem.buildProject({ ...libraryRun, mode: 'release' });

    expect(watched.commands).toEqual([
      ['build', '--release', '--bin', 'program'],
      ['build', '--release', '--bin', 'serve'],
      ['check', '--release'],
    ]);
    expect(result).toMatchObject({
      success: true,
      value: {
        programs: [
          { name: '2048', filePath: join(programsRun.workFolderPath, 'target', 'release', 'program') },
          { name: 'serve', filePath: join(programsRun.workFolderPath, 'target', 'release', 'serve') },
        ],
      },
    });
  });

  it('stops at the first program the compiler rejects, and names the errors of the sources', async () =>
  {
    const programs = { serve: 'fn main() -> u8 {\n    missing()\n}\n', ship: 'fn main() {}\n' };
    const run = await createMacRun([greetingPackage, addPrograms(shoutPackage, programs)]);
    const watched = watchCommands((await replayRecordedRun('build-library-program-rejected')).startTool);

    const result = await createSpecProofSystem(watched.startTool).buildProject(run);

    expect(watched.commands).toEqual([['build', '--bin', 'serve'], expect.arrayContaining(['check'])]);
    expect(result).toMatchObject({
      success: true,
      value: {
        kind: 'sources-rejected',
        errors: [{ crateName: 'acme__shout', place: { path: 'bins/serve/src/main.rt' } }],
      },
    });
  });

  it('gives all commands of a build one timeout', async () =>
  {
    const run = await createMacRun([greetingPackage, shoutWithProgramsPackage]);
    const timeouts: (number | undefined)[] = [];

    vi.useFakeTimers({ toFake: ['Date'] });
    onTestFinished(() =>
    {
      vi.useRealTimers();
    });

    await createSpecProofSystem((params) =>
    {
      timeouts.push(params.timeout?.afterMs);
      vi.setSystemTime(Date.now() + 1100);

      return succeed(params);
    }).buildProject(run);

    expect(timeouts).toEqual([60_000, 59_000]);
  });
});

describe('testProject', () =>
{
  const reportLine = JSON.stringify({ format: 1, proved: false, success: true, tests: [] });

  // Passes without a test, and keeps the arguments of the tool without those every command takes.
  const watchTests = (): { startTool: StartTool; commands: string[][]; timeouts: unknown[]; } =>
  {
    const commands: string[][] = [];
    const timeouts: unknown[] = [];

    return {
      startTool: (params) =>
      {
        const { command } = params;
        const ownIndex = command.indexOf('--offline');
        const trailingIndex = command.indexOf('--');

        commands.push([...command.slice(3, ownIndex), ...(trailingIndex === -1 ? [] : command.slice(trailingIndex))]);
        timeouts.push(params.timeout);
        if (command.includes('--list'))
        {
          params.onLine('stdout', command.includes('--doc') ? 'src/lib.rt - loud (line 1): test' : 'loud: test');
          params.onLine('stdout', '');
          params.onLine('stdout', '1 test, 0 benchmarks');
        }
        else
        {
          params.onLine('stdout', command.includes('--doc') ? 'cargo-rattle: no doc tests in /work' : reportLine);
        }

        return Promise.resolve({ success: true, value: { kind: 'exited', exitCode: 0 } });
      },
      commands: commands,
      timeouts: timeouts,
    };
  };

  it.each([
    { title: 'of a release before the first that tests', compiler: buildSpecFoundationCompiler('0.1.0-preview.3') },
    { title: 'without a version', compiler: buildSpecAnthropicCompiler() },
  ])('refuses a compiler $title before it writes or starts anything', async ({ compiler }) =>
  {
    const run = await createSpecRun([greetingPackage]);

    const result = await createSpecProofSystem(refuseToStart).testProject({
      ...run,
      toolchain: { ...run.toolchain, compiler: compiler },
    });

    expect(result).toMatchObject({ success: false, error: { code: 'toolchain-too-old' } });
    expect(result.success ? null : result.error.fix).toContain(cargoRattleFirstTestingVersion);
    expect(result.success ? null : result.error.fix).not.toContain('bell');
    await expect(readdir(join(run.workFolderPath, 'project'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('runs the functions of every target and then the examples of a library, without a timeout', async () =>
  {
    const run = await createSpecRun([greetingWithTestsPackage, shoutWithTestsPackage]);
    const watched = watchTests();

    const result = await createSpecProofSystem(watched.startTool).testProject(run);

    expect(result).toMatchObject({ success: true, value: { kind: 'tested', tests: [] } });
    expect(watched.commands).toEqual([
      ['test', '--no-fail-fast', '--json', '--no-doc'],
      ['test', '--doc'],
    ]);
    expect(watched.timeouts).toEqual([null, null]);
  });

  it.each([
    {
      index: 1,
      targets: [{ kind: 'library' }, { kind: 'program', name: 'serve' }],
      commands: [['test', '--lib', '--bin', 'serve', '--no-fail-fast', '--json', '--no-doc']],
    },
    {
      index: 2,
      targets: [{ kind: 'program', name: '2048' }, { kind: 'documentation' }],
      commands: [['test', '--bin', 'program', '--no-fail-fast', '--json', '--no-doc'], ['test', '--doc']],
    },
  ])(
    'runs only the groups of shard $index, by public name even where a tool name differs',
    async ({ index, targets, commands }) =>
    {
      const run = await createSpecRun([greetingPackage, shoutWithProgramsPackage]);
      const watched = watchTests();
      const shard = { index: index, count: 2 };
      const result = await createSpecProofSystem(watched.startTool).testProject({ ...run, shard: shard });

      expect(watched.commands).toEqual(commands);
      expect(result).toMatchObject({
        success: true,
        value: { kind: 'tested', shard: { ...shard, totalCount: 4, targets: targets } },
      });
    },
  );

  it('keeps all internal crates with their library and the examples in one separate group', async () =>
  {
    const run = await createSpecRun([greetingPackage, addServeWithCodecAndSpare(shoutPackage)]);
    const watched = watchTests();
    const shard = { index: 1, count: 2 };
    const result = await createSpecProofSystem(watched.startTool).testProject({ ...run, shard: shard, jobs: 1 });

    expect(watched.commands).toEqual([
      ['test', '--jobs', '1', '--lib', '--no-fail-fast', '--json', '--no-doc', '--', '--test-threads', '1'],
      ['test', '--jobs', '1', '--doc'],
    ]);
    expect(result).toMatchObject({
      success: true,
      value: { shard: { ...shard, totalCount: 3, targets: [{ kind: 'library' }, { kind: 'documentation' }] } },
    });
  });

  it('leaves examples out before it splits a filtered listing with a test file', async () =>
  {
    const run = await createSpecRun([greetingWithTestsPackage]);
    const watched = watchTests();
    const result = await createSpecProofSystem(watched.startTool).testProject({
      ...run,
      list: true,
      shard: { index: 2, count: 2 },
      skipFilters: ['slow'],
    });
    const target = { kind: 'test-file', name: 'below' };

    expect(watched.commands).toEqual([[
      'test',
      '--test',
      'below',
      '--no-fail-fast',
      '--no-doc',
      '--',
      '--skip',
      'slow',
      '--list',
    ]]);
    expect(result).toMatchObject({
      success: true,
      value: {
        kind: 'listed',
        shard: { index: 2, count: 2, totalCount: 2, targets: [target] },
        tests: [{ target: target, name: 'loud' }],
      },
    });
  });

  it('can list just the examples on the last shard', async () =>
  {
    const run = await createSpecRun([greetingPackage]);
    const watched = watchTests();
    const result = await createSpecProofSystem(watched.startTool).testProject({
      ...run,
      list: true,
      release: true,
      shard: { index: 2, count: 2 },
    });

    expect(watched.commands).toEqual([['test', '--release', '--doc', '--', '--list']]);
    expect(result).toMatchObject({
      success: true,
      value: { kind: 'listed', tests: [{ target: { kind: 'documentation' } }] },
    });
  });

  it.each([true, false])('starts nothing for a shard with no targets, list = %s', async (list) =>
  {
    const run = await createSpecRun([greetingPackage]);
    const watched = watchTests();
    const shard = { index: 2, count: 2 };
    const result = await createSpecProofSystem(watched.startTool).testProject({
      ...run,
      list: list,
      shard: shard,
      skipExamples: true,
    });

    expect(watched.commands).toEqual([]);
    expect(result).toMatchObject({
      success: true,
      value: { kind: list ? 'listed' : 'tested', tests: [], shard: { ...shard, totalCount: 1, targets: [] } },
    });
  });

  it('keeps the examples after passing functions when asked to stop at a failing target', async () =>
  {
    const run = await createSpecRun([greetingPackage]);
    const watched = watchTests();
    const result = await createSpecProofSystem(watched.startTool).testProject({ ...run, failFast: true, jobs: 1 });

    expect(result).toMatchObject({ success: true, value: { kind: 'tested', tests: [] } });
    expect(watched.commands).toEqual([
      ['test', '--jobs', '1', '--json', '--no-doc', '--', '--test-threads', '1'],
      ['test', '--jobs', '1', '--doc'],
    ]);
  });

  it.each([true, false])('runs the examples after a failed target only by default, failFast %s', async (failFast) =>
  {
    const run = await createSpecRun([greetingPackage]);
    const watched = watchTests();
    const commands: string[][] = [];
    const result = await createSpecProofSystem((params) =>
    {
      commands.push(params.command);

      if (params.command.includes('--doc'))
      {
        return watched.startTool(params);
      }

      params.onLine(
        'stdout',
        JSON.stringify({
          format: 1,
          proved: false,
          success: false,
          tests: [{
            target: 'acme__greeting',
            kind: 'lib',
            name: 'tests::hello',
            outcome: 'failed',
            output: '',
            note: 'failed',
          }],
        }),
      );

      return Promise.resolve({ success: true, value: { kind: 'exited', exitCode: 101 } });
    }).testProject({ ...run, ...(failFast ? { failFast: true } : {}) });

    expect(result).toMatchObject({
      success: true,
      value: { kind: 'tested', tests: [{ name: 'tests::hello', outcome: 'failed' }] },
    });
    expect(commands[0]?.includes('--no-fail-fast')).toBe(!failFast);
    expect(commands).toHaveLength(failFast ? 1 : 2);
    expect(watched.commands).toEqual(failFast ? [] : [['test', '--doc']]);
  });

  it('compiles both the test functions and examples for release', async () =>
  {
    const run = await createSpecRun([greetingWithTestsPackage, shoutWithTestsPackage]);
    const watched = watchTests();
    const result = await createSpecProofSystem(watched.startTool).testProject({ ...run, release: true });

    expect(result).toMatchObject({ success: true, value: { kind: 'tested', tests: [] } });
    expect(watched.commands).toEqual([
      ['test', '--release', '--no-fail-fast', '--json', '--no-doc'],
      ['test', '--release', '--doc'],
    ]);
  });

  it('bounds compiler threads, test functions and examples with the requested jobs', async () =>
  {
    const run = await createSpecRun([greetingPackage, shoutWithTestsPackage]);
    const watched = watchTests();
    const result = await createSpecProofSystem(watched.startTool).testProject({
      ...run,
      release: true,
      jobs: 1,
      ignored: 'include',
    });

    expect(result).toMatchObject({ success: true, value: { kind: 'tested' } });
    expect(watched.commands).toEqual([
      [
        'test',
        '--release',
        '--jobs',
        '1',
        '--no-fail-fast',
        '--json',
        '--no-doc',
        '--',
        '--include-ignored',
        '--test-threads',
        '1',
      ],
      ['test', '--release', '--jobs', '1', '--doc'],
    ]);
  });

  it('bounds compilation during discovery without asking the test program to run', async () =>
  {
    const run = await createSpecRun([greetingPackage]);
    const watched = watchTests();
    const result = await createSpecProofSystem(watched.startTool).testProject({
      ...run,
      jobs: 2,
      list: true,
      nameFilter: 'loud',
    });

    expect(result).toMatchObject({ success: true, value: { kind: 'listed' } });
    expect(watched.commands).toEqual([
      ['test', '--jobs', '2', 'loud', '--no-fail-fast', '--no-doc', '--', '--list'],
      ['test', '--jobs', '2', '--doc', 'loud', '--', '--list'],
    ]);
  });

  it('lists filtered tests in release mode, leaving --list for the test program', async () =>
  {
    const run = await createSpecRun([greetingPackage]);
    const watched = watchTests();
    const result = await createSpecProofSystem(watched.startTool).testProject({
      ...run,
      release: true,
      list: true,
      nameFilter: 'loud',
    });

    expect(result).toMatchObject({ success: true, value: { kind: 'listed' } });
    expect(watched.commands).toEqual([
      ['test', '--release', 'loud', '--no-fail-fast', '--no-doc', '--', '--list'],
      ['test', '--release', '--doc', 'loud', '--', '--list'],
    ]);
  });

  it('runs test functions across all targets without starting the examples', async () =>
  {
    const run = await createSpecRun([greetingWithTestsPackage, shoutWithTestsPackage]);
    const watched = watchTests();
    const result = await createSpecProofSystem(watched.startTool).testProject({ ...run, skipExamples: true });

    expect(result).toMatchObject({ success: true, value: { kind: 'tested', tests: [] } });
    expect(watched.commands).toEqual([['test', '--no-fail-fast', '--json', '--no-doc']]);
  });

  it('lists the functions alone without starting a second compiler call', async () =>
  {
    const run = await createSpecRun([greetingPackage]);
    const watched = watchTests();
    const result = await createSpecProofSystem(watched.startTool).testProject({
      ...run,
      list: true,
      nameFilter: 'loud',
      skipExamples: true,
    });

    expect(watched.commands).toEqual([['test', 'loud', '--no-fail-fast', '--no-doc', '--', '--list']]);
    expect(result).toMatchObject({
      success: true,
      value: { kind: 'listed', tests: [{ target: { kind: 'library' }, name: 'loud' }] },
    });
  });

  it('lists every target with --list in both invocations and reports no test result', async () =>
  {
    const run = await createSpecRun([greetingPackage]);
    const watched = watchTests();
    const result = await createSpecProofSystem(watched.startTool).testProject({
      ...run,
      list: true,
      nameFilter: 'loud',
    });

    expect(watched.commands).toEqual([
      ['test', 'loud', '--no-fail-fast', '--no-doc', '--', '--list'],
      ['test', '--doc', 'loud', '--', '--list'],
    ]);
    expect(result).toEqual({
      success: true,
      value: {
        kind: 'listed',
        tests: [
          { target: { kind: 'library' }, name: 'loud' },
          { target: { kind: 'documentation' }, name: 'src/lib.rt - loud (line 1)' },
        ],
      },
    });
  });

  it('keeps the target and filters when listing a test file', async () =>
  {
    const run = await createSpecRun([greetingWithTestsPackage, shoutWithTestsPackage]);
    const watched = watchTests();
    const target = { kind: 'test-file', name: testFileNameSchema.parse('From-Outside') } satisfies TestFunctionChoice;
    const result = await createSpecProofSystem(watched.startTool).testProject({
      ...run,
      list: true,
      nameFilter: 'loud',
      target: target,
      ignored: 'only',
      exact: true,
    });

    expect(watched.commands).toEqual([
      ['test', 'loud', '--test', 'From-Outside', '--no-fail-fast', '--no-doc', '--', '--ignored', '--exact', '--list'],
    ]);
    expect(result).toEqual({
      success: true,
      value: { kind: 'listed', tests: [{ target: target, name: 'loud' }] },
    });
  });

  it('runs only the examples when the call selects the docs, passing on the name filter', async () =>
  {
    const run = await createSpecRun([greetingWithTestsPackage, shoutWithTestsPackage]);
    const watched = watchTests();
    const result = await createSpecProofSystem(watched.startTool).testProject({
      ...run,
      target: { kind: 'documentation' },
      nameFilter: 'loud',
    });

    expect(result).toMatchObject({ success: true, value: { kind: 'tested', tests: [] } });
    expect(watched.commands).toEqual([['test', '--doc', 'loud']]);
    expect(watched.timeouts).toEqual([null]);
  });

  it('hands on the filter to both commands, and the ignored tests to the functions alone', async () =>
  {
    const run = await createSpecRun([greetingWithTestsPackage, shoutWithTestsPackage]);
    const watched = watchTests();

    await createSpecProofSystem(watched.startTool).testProject({ ...run, nameFilter: 'loud', ignored: 'include' });

    expect(watched.commands).toEqual([
      ['test', 'loud', '--no-fail-fast', '--json', '--no-doc', '--', '--include-ignored'],
      ['test', '--doc', 'loud'],
    ]);
  });

  it.each([true, false])('excludes each name before running or listing functions (list=%s)', async (list) =>
  {
    const run = await createSpecRun([greetingWithTestsPackage, shoutWithTestsPackage]);
    const watched = watchTests();

    await createSpecProofSystem(watched.startTool).testProject({
      ...run,
      list: list,
      nameFilter: 'loud',
      skipFilters: ['slow', 'integration::network'],
    });

    expect(watched.commands).toEqual([[
      'test',
      'loud',
      '--no-fail-fast',
      ...(list ? [] : ['--json']),
      '--no-doc',
      '--',
      '--skip',
      'slow',
      '--skip',
      'integration::network',
      ...(list ? ['--list'] : []),
    ]]);
  });

  it.each<{ exact: boolean; ignored: TestRun['ignored']; options: string[]; }>([
    { exact: true, ignored: 'exclude', options: ['--exact'] },
    { exact: false, ignored: 'only', options: ['--ignored'] },
    { exact: true, ignored: 'only', options: ['--ignored', '--exact'] },
    { exact: true, ignored: 'include', options: ['--include-ignored', '--exact'] },
  ])('passes $options to the functions without running examples', async ({ exact, ignored, options }) =>
  {
    const run = await createSpecRun([greetingWithTestsPackage, shoutWithTestsPackage]);
    const watched = watchTests();

    await createSpecProofSystem(watched.startTool).testProject({
      ...run,
      nameFilter: 'loud',
      exact: exact,
      ignored: ignored,
    });

    expect(watched.commands).toEqual([
      ['test', 'loud', '--no-fail-fast', '--json', '--no-doc', '--', ...options],
    ]);
  });

  it.each<{ target: TestFunctionChoice; options: string[]; }>([
    { target: { kind: 'library' }, options: ['--lib'] },
    { target: { kind: 'program', name: programNameSchema.parse('2048') }, options: ['--bin', 'program'] },
    {
      target: { kind: 'test-file', name: testFileNameSchema.parse('From-Outside') },
      options: ['--test', 'From-Outside'],
    },
  ])('runs the $target.kind alone where the run names it, and no example', async ({ target, options }) =>
  {
    const run = await createSpecRun([greetingWithTestsPackage, shoutWithTestsPackage]);
    const watched = watchTests();

    await createSpecProofSystem(watched.startTool).testProject({ ...run, target: target });

    expect(watched.commands).toEqual([['test', ...options, '--no-fail-fast', '--json', '--no-doc']]);
  });

  it('names the libraries of a package with internal crates by one option', async () =>
  {
    const run = await createSpecRun([greetingPackage, addServeWithCodecAndSpare(shoutPackage)]);
    const watched = watchTests();

    await createSpecProofSystem(watched.startTool).testProject({ ...run, target: { kind: 'library' } });

    expect(watched.commands).toEqual([['test', '--lib', '--no-fail-fast', '--json', '--no-doc']]);
  });

  it('runs the examples of the internal crates of a package that is a program', async () =>
  {
    const run = await createSpecRun([greetingPackage, shoutPackage, addServeWithCodecAndSpare(appPackage)]);
    const watched = watchTests();

    const proofSystem = createSpecProofSystem(watched.startTool);

    await proofSystem.testProject(run);
    await proofSystem.testProject({ ...run, target: { kind: 'documentation' } });

    expect(watched.commands).toEqual([
      ['test', '--no-fail-fast', '--json', '--no-doc'],
      ['test', '--doc'],
      ['test', '--doc'],
    ]);
  });

  it('runs no example of a package that is a program', async () =>
  {
    const run = await createSpecRun([greetingPackage, shoutPackage, appPackage]);
    const watched = watchTests();
    const proofSystem = createSpecProofSystem(watched.startTool);

    await proofSystem.testProject(run);

    expect(watched.commands).toEqual([['test', '--no-fail-fast', '--json', '--no-doc']]);
    await expect(proofSystem.testProject({ ...run, target: { kind: 'documentation' } })).rejects.toThrow('no library');
  });

  it('cuts the folder a container shows out of what the tool refuses', async () =>
  {
    const run = await createSpecRun([greetingPackage]);

    const result = await createSpecProofSystem((params) =>
    {
      params.onLine(
        'stderr',
        'cargo-rattle: two test programs are named `a`: /in/work/project/a.rt and /in/work/project/A.rt',
      );

      return Promise.resolve({ success: true, value: { kind: 'exited', exitCode: 1 } });
    }, specContainerFolders).testProject(run);

    expect(result).toMatchObject({
      success: true,
      value: { kind: 'sources-rejected', errors: [{ message: 'two test programs are named `a`: a.rt and A.rt' }] },
    });
  });

  it('starts nothing for a project with a fault of a program or of a test file', async () =>
  {
    const run = await createSpecRun([greetingPackage]);
    const project = { ...run.project, programs: { found: [], faults: ['bins/a holds no src/main.rt'] } };

    const result = await createSpecProofSystem(refuseToStart).testProject({
      ...run,
      project: project,
      testFiles: { found: [], faults: ['tests/a.rt is a link'] },
    });

    expect(result).toEqual(buildSpecSourcesRejected(
      { crateName: 'acme__greeting', message: 'bins/a holds no src/main.rt' },
      { crateName: 'acme__greeting', message: 'tests/a.rt is a link' },
    ));
  });

  it.each<{ title: string; end: ChildProcessEnd; line: string; message: string; }>([
    {
      title: 'a signal ended the tests',
      end: { kind: 'killed', signal: 'SIGKILL' },
      line: reportLine,
      message: 'killed by the signal SIGKILL',
    },
    {
      title: 'an interrupt ended the tests, which the tool took itself',
      end: { kind: 'exited', exitCode: 130 },
      line: reportLine,
      message: '130',
    },
    {
      title: 'the output has no form that is known',
      end: { kind: 'exited', exitCode: 0 },
      line: '{"format":2}',
      message: 'cannot be read',
    },
    {
      title: 'the status contradicts the output',
      end: { kind: 'exited', exitCode: 101 },
      line: reportLine,
      message: 'its output says that no test failed',
    },
  ])('fails where $title', async ({ end, line, message }) =>
  {
    const run = await createSpecRun([greetingPackage]);

    const result = await createSpecProofSystem((params) =>
    {
      params.onLine('stdout', line);

      return Promise.resolve({ success: true, value: end });
    }).testProject(run);

    expect(result).toMatchObject({ success: false, error: { code: 'build-failed' } });
    expect(result.success ? null : result.error.message).toContain(message);
  });

  it('tells the lines a run of tests always prints from a warning, and hands on none of stdout', async () =>
  {
    const run = await createSpecRun([greetingPackage]);
    const watched = watchTests();
    const lines: { text: string; isRoutine: boolean; }[] = [];

    await createSpecProofSystem((params) =>
    {
      params.onLine('stderr', '     Running tests/volume.rt');
      params.onLine('stderr', 'warning: unused variable: `volume`');

      return watched.startTool(params);
    }).testProject({
      ...run,
      target: { kind: 'library' },
      reportLine: (line, isRoutine) =>
      {
        lines.push({ text: line, isRoutine: isRoutine });
      },
    });

    expect(lines).toEqual([
      { text: '     Running tests/volume.rt', isRoutine: true },
      { text: 'warning: unused variable: `volume`', isRoutine: false },
    ]);
  });
});

describe('getMadeCratesFolderPath', () =>
{
  it('answers a folder below the target folder of the tool', () =>
  {
    expect(getMadeCratesFolderPath('/work/proof')).toBe(join('/work/proof', 'target', 'prove', 'crates'));
  });
});

describe('the digest of what a proof reads', () =>
{
  it('stands also in a proof that ends at an error of the project before it starts the tool', async () =>
  {
    const run = await createSpecRun([greetingPackage, shoutPackage]);

    const result = await createSpecProofSystem(refuseToStart).proveProject({
      ...run,
      project: { ...run.project, programs: { found: [], faults: ['a fault'] } },
    });

    expect(result).toMatchObject({ success: true, value: { proofInputDigest: expect.any(String) as unknown } });
  });

  it('is null for a proof that ends at a setting before it reads a source', async () =>
  {
    const run = await createSpecRun([{
      ...greetingPackage,
      manifest: {
        ...greetingPackage.manifest,
        proof: { proved: true, unprovedModules: [], axioms: ['acme__greeting-loudness'] },
      },
    }]);

    const result = await createSpecProofSystem(refuseToStart).proveProject(run);

    expect(result).toMatchObject({ success: true, value: { proofInputDigest: null } });
  });
});

describe('loadContracts', () =>
{
  it('answers a timeout where the run does not end in time', async () =>
  {
    const run = await createSpecRun([greetingPackage]);

    const result = await createSpecProofSystem(() =>
    {
      return Promise.resolve({ success: true, value: { kind: 'timed-out', exitCode: null } });
    }).loadContracts(run);

    expect(result).toEqual({ success: true, value: { kind: 'timed-out', timeoutSeconds: 60 } });
  });

  it('fails where the list of contracts was cut off', async () =>
  {
    const run = await createSpecRun([greetingPackage]);

    const result = await createSpecProofSystem(() =>
    {
      return Promise.resolve({ success: true, value: { kind: 'exited', exitCode: 0 } });
    }).loadContracts(run);

    expect(result).toMatchObject({ success: false, error: { code: 'build-failed' } });
  });

  it('fails where a source file it reads the doc comments from is gone after the run', async () =>
  {
    const run = await createSpecRun([greetingMainPackage]);
    const replayed = await replayRecordedRun('contracts-of-main-loaded');

    const result = await createSpecProofSystem(async (params) =>
    {
      await rm(join(run.workFolderPath, 'project', 'acme__greeting'), { recursive: true });

      return replayed.startTool(params);
    }).loadContracts(run);

    expect(result).toMatchObject({ success: false, error: { code: 'file-system-failed' } });
  });

  it('rejects a crate whose root file is a link, which it never follows', async () =>
  {
    const run = await createSpecRun([{ ...greetingPackage, files: { 'secret.rt': 'fn secret() {}\n' } }]);
    const packageFolderPath = run.project.crates[0]?.folderPath ?? '';

    await mkdir(join(packageFolderPath, 'src'));
    await symlink('../secret.rt', join(packageFolderPath, 'src', 'lib.rt'));

    const result = await createSpecProofSystem(refuseToStart).loadContracts(run);

    expect(result).toMatchObject({
      success: true,
      value: { kind: 'sources-rejected', errors: [{ crateName: 'acme__greeting' }] },
    });
  });
});

describe('measureStrength', () =>
{
  const fixed = JSON.stringify({
    crate: 'acme__shout___codec',
    function: 'size',
    place: 'src/lib.rt:1',
    verdict: 'fixed',
    why: null,
    witness: null,
    on_purpose: null,
    total: false,
  });

  it('keeps a loose marker on its function even when the tool repeats it on the next answer', async () =>
  {
    const source = [
      '// strength: loose: allow both',
      'pub fn choice() -> bool { true }',
      'pub fn adjacent() -> bool { false }',
    ].join('\r\n');
    const run = await createSpecRun([greetingPackage, buildShoutPackage(source)]);
    const answer = (name: string, line: number): string =>
      JSON.stringify({
        crate: 'acme__shout',
        function: name,
        place: `src/lib.rt:${line}`,
        verdict: 'loose',
        why: null,
        witness: { inputs: '', first: 'result = false', second: 'result = true' },
        on_purpose: 'allow both',
        total: false,
      });
    const system = createSpecProofSystem((params) =>
    {
      if (!params.command.includes('--function=adjacent'))
      {
        params.onLine('stdout', answer('choice', 2));
      }

      params.onLine('stdout', answer('adjacent', 3));
      return Promise.resolve({ success: true, value: { kind: 'exited', exitCode: 0 } });
    }, specContainerFolders);

    const adjacent = { name: 'adjacent', verdict: 'loose', markedLoose: null };

    expect(await system.measureStrength({ ...run, names: [] })).toMatchObject({
      success: true,
      value: {
        kind: 'measured',
        functions: [{ name: 'choice', markedLoose: 'allow both' }, adjacent],
      },
    });
    expect(await system.measureStrength({ ...run, names: ['adjacent'] })).toMatchObject({
      success: true,
      value: { kind: 'measured', functions: [adjacent] },
    });
  });

  it('asks only the root offline, passes all names, and locates functions within that package', async () =>
  {
    const run = await createSpecRun([greetingPackage, addServeWithCodecAndSpare(shoutPackage)]);
    const commands: string[][] = [];
    const start: StartTool = (params) =>
    {
      commands.push(params.command);
      params.onLine('stdout', fixed);

      return Promise.resolve({ success: true, value: { kind: 'exited', exitCode: 0 } });
    };
    const result = await createSpecProofSystem(start, specContainerFolders).measureStrength({
      ...run,
      names: ['size', 'Shape::size'],
    });

    expect(commands).toHaveLength(1);
    expect(commands[0]).toEqual(expect.arrayContaining([
      'strength',
      '--function=size',
      '--function=Shape::size',
      '--message-format',
      'json',
      '--offline',
    ]));
    expect(result).toMatchObject({
      success: true,
      value: {
        kind: 'measured',
        functions: [{ name: 'size', verdict: 'fixed', place: { path: 'crates/codec/src/lib.rt', line: 1 } }],
      },
    });
    const manifest = await readFile(join(run.workFolderPath, 'project', 'Rattle.json'), 'utf8');

    expect(JSON.parse(manifest)).toMatchObject({
      packages: { acme__greeting: { path: 'dependencies/acme__greeting' } },
    });
  });

  it('keeps errors in the logic of a contract even when a plain check could accept the source', async () =>
  {
    const run = await createSpecRun([greetingPackage, addServeWithCodecAndSpare(shoutPackage)]);
    const result = await createSpecProofSystem((params) =>
    {
      expect(params.command).toContain('strength');
      params.onLine('stdout', fixed);
      params.onLine('stderr', 'error: no such field');
      params.onLine('stderr', ' --> /in/work/project/crates/codec/src/lib.rt:4:31');
      params.onLine('stderr', 'error: unknown type');
      params.onLine('stderr', ' --> /in/work/project/dependencies/acme__greeting/src/lib.rt:2:7');
      params.onLine('stderr', 'error: unrelated');
      params.onLine('stderr', ' --> /in/work/project-other/src/lib.rt:5:13');

      return Promise.resolve({ success: true, value: { kind: 'exited', exitCode: 1 } });
    }, specContainerFolders).measureStrength({ ...run, names: [] });

    expect(result).toMatchObject({
      success: true,
      value: {
        kind: 'sources-rejected',
        errors: [
          {
            crateName: 'acme__shout',
            message: 'no such field',
            place: { path: 'crates/codec/src/lib.rt', line: 4, column: 31 },
          },
          { crateName: 'acme__greeting', message: 'unknown type', place: { path: 'src/lib.rt', line: 2, column: 7 } },
        ],
      },
    });
  });

  it('refuses an older compiler before starting a tool', async () =>
  {
    const run = await createSpecRun([greetingPackage]);
    const compiler = buildSpecFoundationCompiler('0.1.0-preview.3');
    const result = await createSpecProofSystem(refuseToStart).measureStrength({
      ...run,
      toolchain: { ...run.toolchain, compiler: compiler },
      names: [],
    });

    expect(result).toMatchObject({ success: false, error: { code: 'toolchain-too-old' } });
  });

  it.each([
    { title: 'an unreadable line', lines: [fixed, 'wrong'], exitCode: 0 },
    { title: 'a failed run', lines: [fixed], exitCode: 101 },
  ])('does not count a partial list after $title', async ({ lines, exitCode }) =>
  {
    const run = await createSpecRun([greetingPackage, addServeWithCodecAndSpare(shoutPackage)]);
    const result = await createSpecProofSystem((params) =>
    {
      lines.forEach((line) => params.onLine('stdout', line));

      return Promise.resolve({ success: true, value: { kind: 'exited', exitCode: exitCode } });
    }).measureStrength({ ...run, names: [] });

    expect(result).toMatchObject({ success: false, error: { code: 'build-failed' } });
  });
});

describe('lintProject', () =>
{
  const passCheck: StartTool = (params) =>
  {
    params.onLine('stdout', '{"reason":"check-finished","version":1,"verdict":"checks","exit_status":0}');

    return Promise.resolve({ success: true, value: { kind: 'exited', exitCode: 0 } });
  };

  // A step of the compiler that finds no lint. That for the contracts says so, and never ends with the code 0.
  const passStep: StartTool = (params) =>
  {
    const isContractStep = params.command.includes('theorem');

    if (isContractStep)
    {
      params.onLine('stderr', 'note: --lint-contracts found nothing to warn of');
    }

    return Promise.resolve({ success: true, value: { kind: 'exited', exitCode: isContractStep ? 1 : 0 } });
  };

  // The check of the sources passes, and each step of the compiler ends as the case says.
  const startAfterCheck = (startStep: StartTool): StartTool =>
  {
    return (params) => params.command.includes('check') ? passCheck(params) : startStep(params);
  };

  it.each([
    { title: 'has no proof kit', missingPath: 'prove', code: 'proof-kit-not-installed' },
    { title: 'has a proof kit without its recipe', missingPath: 'prove/recipe.json', code: 'toolchain-not-installed' },
  ])('fails before it starts anything where the toolchain $title, with its path on this machine', async (testCase) =>
  {
    const run = await createSpecRun([greetingPackage]);
    const missingPath = join(run.toolchain.folderPath, testCase.missingPath);

    await rm(missingPath, { recursive: true });

    const result = await createSpecProofSystem(refuseToStart, specContainerFolders).lintProject(run);

    expect(result).toMatchObject({ success: false, error: { code: testCase.code } });
    expect(result.success ? null : result.error.message).toContain(missingPath);
  });

  it('names no path of this machine to a step that runs in a container', async () =>
  {
    const run = await createSpecRun([greetingPackage, shoutPackage]);
    const commands: string[][] = [];

    const result = await createSpecProofSystem((params) =>
    {
      commands.push(params.command);

      if (params.command.includes('check'))
      {
        return passCheck(params);
      }

      const isContractStep = params.command.includes('theorem');

      if (isContractStep)
      {
        params.onLine('stderr', 'note: --lint-contracts found nothing to warn of');
      }

      return Promise.resolve({ success: true, value: { kind: 'exited', exitCode: isContractStep ? 1 : 0 } });
    }, specContainerFolders).lintProject(run);

    const commandArguments = commands.flat();

    expect(result).toEqual({ success: true, value: { kind: 'linted', lints: [] } });
    expect(commands.length).toBe(3);
    expect(commandArguments.join('\n')).not.toContain(run.toolchain.folderPath);
    expect(commandArguments.join('\n')).not.toContain(run.workFolderPath);
    expect(commandArguments).toContain('std=/in/toolchain/prove/source/antt/lib/src');
    expect(commandArguments).toContain('/in/work/target/check/acme__greeting.rti');
  });

  it.each<{ title: string; startTool: StartTool; message: string; }>([
    {
      title: 'in the last words of the check where it ends without a verdict',
      startTool: (params) =>
      {
        params.onLine('stderr', 'error: the disk is full');

        return Promise.resolve({ success: true, value: { kind: 'exited', exitCode: 1 } });
      },
      message: 'cargo-rattle check failed for a cause outside the sources of the project: error: the disk is full',
    },
    {
      title: 'with the step that ended without its count, and answers no part of the lints',
      startTool: startAfterCheck((params) =>
      {
        const isContractStep = params.command.includes('theorem');

        params.onLine(
          'stderr',
          isContractStep ? 'note: --lint-contracts found nothing to warn of' : "error: can't print the warnings",
        );

        return Promise.resolve({ success: true, value: { kind: 'exited', exitCode: 1 } });
      }),
      message: "rattle lint failed for a cause outside the sources of the project: can't print the warnings",
    },
    {
      title: 'where a signal ended a step',
      startTool: startAfterCheck(() =>
      {
        return Promise.resolve({ success: true, value: { kind: 'killed', signal: 'SIGKILL' } });
      }),
      message:
        'rattle theorem --lint-contracts failed for a cause outside the sources of the project: it was killed by the signal SIGKILL',
    },
  ])('fails $title', async ({ startTool, message }) =>
  {
    const run = await createSpecRun([greetingPackage]);

    const result = await createSpecProofSystem(startTool).lintProject(run);

    expect(result).toMatchObject({ success: false, error: { code: 'build-failed', message: message } });
  });

  it('lints every crate of the root, each with the sources of the crates below it alone', async () =>
  {
    const run = await createSpecRun([greetingPackage, addServeWithCodecAndSpare(shoutPackage)]);
    const linted: string[][] = [];

    await createSpecProofSystem(startAfterCheck((params) =>
    {
      if (!params.command.includes('theorem'))
      {
        linted.push(params.command.filter((argument) => /^\w+=|^\w+\/src\//u.test(argument)));
      }

      return passStep(params);
    })).lintProject(run);

    const greeting = 'acme__greeting=acme__greeting/src/lib.rt';
    const shout = 'acme__shout=acme__shout/src/lib.rt';

    expect(linted).toEqual([
      ['acme__shout/src/lib.rt', greeting],
      ['acme__shout___codec/src/lib.rt', greeting, shout],
      ['acme__shout___spare/src/lib.rt', greeting, shout],
      ['serve/src/main.rt', greeting, shout, 'acme__shout___codec=acme__shout___codec/src/lib.rt'],
    ]);
  });

  it('answers a timeout with the bound of the whole run where a step meets it', async () =>
  {
    const run = await createSpecRun([greetingPackage]);

    const startTool = startAfterCheck(() =>
    {
      return Promise.resolve({ success: true, value: { kind: 'timed-out', exitCode: null } });
    });
    const result = await createSpecProofSystem(startTool).lintProject(run);

    expect(result).toEqual({ success: true, value: { kind: 'timed-out', timeoutSeconds: 60 } });
  });

  it('hands on a line of a step that it does not know as one the answer does not hold', async () =>
  {
    const strayLine = 'WARNING: Error loading config file: permission denied';
    const run = await createSpecRun([greetingPackage]);
    const lines: { text: string; isRoutine: boolean; }[] = [];
    const startTool = startAfterCheck((params) =>
    {
      params.onLine('stderr', strayLine);

      return passStep(params);
    });

    const result = await createSpecProofSystem(startTool).lintProject({
      ...run,
      reportLine: (line, isRoutine) =>
      {
        lines.push({ text: line, isRoutine: isRoutine });
      },
    });

    expect(result).toEqual({ success: true, value: { kind: 'linted', lints: [] } });
    expect(lines).toEqual([
      { text: strayLine, isRoutine: false },
      { text: 'note: --lint-contracts found nothing to warn of', isRoutine: true },
      { text: strayLine, isRoutine: false },
    ]);
  });

  it('hands on each line of a step up to its answer, as one the answer holds too', async () =>
  {
    const run = await createSpecRun([greetingLintedPackage, shoutLintedPackage]);
    const lines: { text: string; isRoutine: boolean; }[] = [];

    await createSpecProofSystem((await replayRecordedRun('lints-found')).startTool).lintProject({
      ...run,
      reportLine: (line, isRoutine) =>
      {
        lines.push({ text: line, isRoutine: isRoutine });
      },
    });

    expect(lines).toContainEqual({ text: '7 |     ensures { ⊤ }', isRoutine: true });
    expect(lines.every((line) => line.isRoutine)).toBe(true);
    // The path that ends the step for the contracts makes it complain behind its closing line.
    expect(lines.filter((line) => line.text.includes('Not a directory'))).toEqual([]);
  });
});
