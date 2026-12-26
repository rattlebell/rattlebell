import type { ChildProcessEnd } from '@rattlebell/child-process/child-process';
import type { CheckAnswer } from '@rattlebell/contract/checks';
import type { BellResult } from '@rattlebell/contract/errors';

import type { SamplePackage } from './cargo-rattle/sample-packages.fixtures.ts';
import type { StartTool } from './cargo-rattle/tool-run.ts';
import type { ProofOutcome, ProofRun, ProofSystem } from './proof-system.ts';

import { mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import { describe, expect, it } from 'vitest';

import { createCargoRattle } from './cargo-rattle.ts';
import { replayRecordedRun } from './cargo-rattle/recorded-runs.fixtures.ts';
import { appPackage, greetingPackage, shoutPackage } from './cargo-rattle/sample-packages.fixtures.ts';
import { createSampleRun, runSample, sampleRuns } from './cargo-rattle/sample-runs.fixtures.ts';

const PYTHON_PATH = '/usr/bin/python3';

const createReleaseFolder = async (): Promise<string> =>
{
  const releaseFolderPath = await createTemporaryFolder();

  await mkdir(join(releaseFolderPath, 'prove'));

  return releaseFolderPath;
};

const refuseToStart: StartTool = () =>
{
  throw new Error('No run starts the tool here.');
};

const createSpecProofSystem = (startTool: StartTool): ProofSystem =>
{
  return createCargoRattle({ pythonPath: PYTHON_PATH, pathVariable: '/usr/bin', startTool: startTool });
};

const createSpecRun = async (samplePackages: SamplePackage[]): Promise<ProofRun> =>
{
  return createSampleRun({
    packages: samplePackages,
    releaseFolderPath: await createReleaseFolder(),
    timeoutSeconds: 60,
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

describe('createCargoRattle', () =>
{
  for (const sampleRun of sampleRuns)
  {
    it(sampleRun.title, async () =>
    {
      const replayed = await replayRecordedRun(sampleRun.recordingName);
      const { result, expected } = await runSample({
        sampleRun: sampleRun,
        releaseFolderPath: await createReleaseFolder(),
        pythonPath: PYTHON_PATH,
        startTool: replayed.startTool,
      });

      expect(result).toEqual(expected);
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

  it('says that the proof kit cannot be read where the system answers more than its absence', async () =>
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
  });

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

describe('buildProject', () =>
{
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

    expect(result).toEqual({ success: true, value: { kind: 'built', programFilePath: null, functionCounts: null } });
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

    expect(result).toEqual({
      success: true,
      value: {
        kind: 'sources-rejected',
        errors: [{
          crateName: 'acme__app',
          message: 'it depends on acme__shout, which is a program, and a crate can depend on a library alone',
          place: null,
        }],
      },
    });
  });

  it.each<{ title: string; end: ChildProcessEnd; }>([
    { title: 'a signal', end: { kind: 'killed', signal: 'SIGKILL' } },
    { title: 'an interrupt the tool took itself', end: { kind: 'exited', exitCode: 130 } },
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
