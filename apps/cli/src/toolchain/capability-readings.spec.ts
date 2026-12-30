import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { CapabilityReading } from '@rattlebell/contract/capabilities';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { ProjectManifest } from '@rattlebell/contract/manifest';
import type { CrateFunction, CrateFunctionsOutcome, ProjectRun } from '@rattlebell/proof-system/proof-system';

import type { CommandContext } from '../command.ts';
import type { PackageReadings } from '../resolve/capabilities/package-reads.ts';
import type { LocalPackage } from '../resolve/resolve.ts';
import type { SpecCompilerProject, SpecProofSystem } from '../testing/proof-system.ts';
import type { LockedGraph, LockedGraphReadings, ProjectCapabilityReadings } from './capability-readings.ts';

import { writeFolderFiles } from '@rattlebell/archive/folder-files';
import { computeIntegrity } from '@rattlebell/archive/integrity';
import { createSpecProgram } from '@rattlebell/child-process/program.fixtures';
import { buildCapabilityReading } from '@rattlebell/contract/capabilities';
import { fakeRegistry } from '@rattlebell/contract/client.fixtures';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { listPackageNames, packageNameSchema } from '@rattlebell/contract/names';
import { buildSpecCrateFunction } from '@rattlebell/proof-system/crate-function.fixtures';
import { getRootCrate } from '@rattlebell/proof-system/proof-project';
import { buildSpecSourcesRejected } from '@rattlebell/proof-system/rejected-sources.fixtures';

import { loadInstalledManifest } from '../lib/project.ts';
import { listLockedSources } from '../resolve/capabilities/locked-sources.ts';
import { buildCrateLinkFolderPath } from '../resolve/crate-links.ts';
import { getSpecError, getSpecValue, specWriteError } from '../testing/bell-result.ts';
import { SPEC_CONTAINER_HOST } from '../testing/command-context.ts';
import { specLockedRelease } from '../testing/compiler-release.ts';
import {
  buildSpecAppLockfile,
  buildSpecCrateManifest,
  buildSpecRegistryEntry,
  specAppManifest,
} from '../testing/project-crates.ts';
import {
  buildSpecLoadedCrateFunctions,
  createSpecProofSystem,
  setUpSpecCompilerProject,
} from '../testing/proof-system.ts';
import { saveSpecStoredManifest, toSpecStoredVersion } from '../testing/stored-packages.ts';
import { loadLockedReadings, loadProjectReadings } from './capability-readings.ts';
import { openBuildRun } from './project-run.ts';

vi.mock('../lib/project.ts', { spy: true });
vi.mock('../lib/project-files.ts', { spy: true });

// A bound of one second and the grace of a probe, with room for a slow machine, and still below one sleep of docker.
const DOCKER_ENDED_WITHIN_MS = 5000;

const DOCKER_SPEC_TIMEOUT_MS = 30_000;

const machineError: BellError = { code: 'docker-run-failed', message: 'Docker refused.', fix: 'Start Docker.' };

const emptyReading: CapabilityReading = { uses: [], isComplete: true };

const buildIoFunction = (crateName: string): CrateFunction =>
{
  return buildSpecCrateFunction(`${crateName}::open`, { io: 'any' });
};

const buildIoReading = (crateName: string): CapabilityReading =>
{
  return buildCapabilityReading([buildIoFunction(crateName)]);
};

type LoadCrateFunctions = (run: ProjectRun) => Promise<BellResult<CrateFunctionsOutcome>>;

const listCrateNames = (run: Pick<ProjectRun, 'project'>): string[] =>
{
  return run.project.crates.map((crate) => crate.name);
};

// Every json does any IO, and no other package does.
const loadSpecFunctions: LoadCrateFunctions = (run) =>
{
  const functions = listCrateNames(run).includes('json') ? [buildIoFunction('json')] : [];

  return Promise.resolve({ success: true, value: buildSpecLoadedCrateFunctions(functions) });
};

// As a tool that Ctrl-C ended.
const interruptSpecRun: LoadCrateFunctions = () =>
{
  process.emit('SIGINT');

  return Promise.resolve({ success: false, error: machineError });
};

// Ctrl-C at the end of a run, which still answers.
const interruptAnsweredSpecRun: LoadCrateFunctions = (run) =>
{
  process.emit('SIGINT');

  return loadSpecFunctions(run);
};

const rejectSpecCrate = (crateName: string): LoadCrateFunctions =>
{
  return (run) =>
  {
    return listCrateNames(run).includes(crateName)
      ? Promise.resolve(buildSpecSourcesRejected({ crateName: crateName, message: 'expected `;`' }))
      : loadSpecFunctions(run);
  };
};

const listRootNames = (proofSystem: SpecProofSystem): string[] =>
{
  return proofSystem.crateFunctionsRuns.map((run) =>
  {
    const { name, version } = getRootCrate(run.project);

    return `${name} ${version}`;
  });
};

// The main crate of http uses codec, and nothing uses spare.
const httpFilesWithInternalCrates = {
  'src/lib.rt': 'use http___codec::decode;\n',
  'crates/codec/src/lib.rt': '',
  'crates/spare/src/lib.rt': '',
};

// By the root of each run that holds http.
const listHttpInternalCrates = (proofSystem: SpecProofSystem): [rootName: string, crateNames: string[]][] =>
{
  return proofSystem.crateFunctionsRuns.flatMap((run) =>
  {
    const http = run.project.crates.find((crate) => crate.name === httpManifest.name);

    return http === undefined
      ? []
      : [[getRootCrate(run.project).name, http.internalCrates.found.map((entry) => entry.name)]];
  });
};

// What stands for each package: its reading, or the code of its error.
const listOutcomes = (readings: PackageReadings): Record<string, CapabilityReading | string> =>
{
  return Object.fromEntries(
    [...readings].map(([name, result]) => [name, result.success ? result.value : result.error.code]),
  );
};

const findError = (readings: PackageReadings, name: string): BellError | null =>
{
  const result = readings.get(packageNameSchema.parse(name));

  return result === undefined || result.success ? null : result.error;
};

const listCapabilityRunFolders = async (context: CommandContext): Promise<string[]> =>
{
  return (await readdir(context.store.rootFolderPath)).filter((name) => name.startsWith('.capability-run-'));
};

const textManifest = buildSpecCrateManifest({ name: 'text' });
const jsonManifest = buildSpecCrateManifest({ name: 'json', dependencies: { text: '^1.0.0' } });
const httpManifest = buildSpecCrateManifest({ name: 'http', dependencies: { json: '^1.0.0' } });
const sqliteManifest = buildSpecCrateManifest({ name: 'sqlite' });
const chainManifests = [textManifest, jsonManifest, httpManifest, sqliteManifest];

const buildLockfile = (manifests: ProjectManifest[], further: Record<string, unknown> = {}): LockfileFormat2 =>
{
  return buildSpecAppLockfile({
    ...Object.fromEntries(manifests.map((manifest) =>
    {
      return [manifest.name, buildSpecRegistryEntry(Object.keys(manifest.dependencies), manifest.version)];
    })),
    ...further,
  });
};

const chainLockfile = buildLockfile(chainManifests);

describe('loadProjectReadings', () =>
{
  const appManifest = buildSpecCrateManifest({
    name: 'app',
    root: 'src/main.rt',
    dependencies: { http: '^1.0.0', sqlite: '^1.0.0' },
    rattle: specAppManifest.rattle,
  });

  const loadSpecProject = async (
    loadCrateFunctions: LoadCrateFunctions,
    httpFiles: Record<string, string> = {},
  ): Promise<{
    result: BellResult<ProjectCapabilityReadings>;
    proofSystem: SpecProofSystem;
    project: SpecCompilerProject;
  }> =>
  {
    const proofSystem = createSpecProofSystem({ loadCrateFunctions: loadCrateFunctions });
    const project = await setUpSpecCompilerProject({
      proofSystem: proofSystem,
      projectManifest: appManifest,
      lockfile: chainLockfile,
      crateManifests: Object.fromEntries(chainManifests.map((manifest) => [manifest.name, manifest])),
    });

    await writeFolderFiles(buildCrateLinkFolderPath(project.projectFolderPath, httpManifest.name), httpFiles);

    const opened = getSpecValue(
      await openBuildRun({ context: project.context, commandText: 'bell capabilities', target: 'x86_64-linux' }),
    );
    const result = await loadProjectReadings({
      context: project.context,
      opened: opened,
      sources: listLockedSources(chainLockfile, specLockedRelease.compilerIntegrity),
    });

    expect(proofSystem.crateFunctionsRuns[0]?.project).toBe(opened.run.project);

    return { result: result, proofSystem: proofSystem, project: project };
  };

  const readSpecProject = async (loadCrateFunctions: LoadCrateFunctions): Promise<{
    result: ProjectCapabilityReadings;
    proofSystem: SpecProofSystem;
    project: SpecCompilerProject;
  }> =>
  {
    const loaded = await loadSpecProject(loadCrateFunctions);

    return { ...loaded, result: getSpecValue(loaded.result) };
  };

  it('reads every package and the project in one run without a bound, and keeps what has a key', async () =>
  {
    const { result, proofSystem, project } = await readSpecProject(loadSpecFunctions);

    expect(listOutcomes(result.readings)).toEqual({
      app: emptyReading,
      http: emptyReading,
      json: buildIoReading('json'),
      sqlite: emptyReading,
      text: emptyReading,
    });
    expect(result.proofInputDigest).toBe(computeIntegrity(Buffer.from('the sources of the spec')));
    expect(proofSystem.crateFunctionsRuns.map((run) => run.timeoutSeconds)).toEqual([null]);
    expect(project.reportedEvents).toEqual([
      { kind: 'activity', label: 'Reading what the packages may do', progress: null },
    ]);
    expect(await readdir(join(project.context.store.rootFolderPath, '.capabilities'))).toEqual([
      'http',
      'json',
      'sqlite',
      'text',
    ]);
    expect(await listCapabilityRunFolders(project.context)).toEqual([]);
  });

  it('goes on below the project where the compiler rejects a package, and gives no digest then', async () =>
  {
    const { result, proofSystem } = await readSpecProject(rejectSpecCrate('json'));

    expect(listRootNames(proofSystem)).toEqual(['app 1.0.0', 'text 1.0.0', 'sqlite 1.0.0']);
    expect(listOutcomes(result.readings)).toEqual({
      app: 'build-failed',
      http: 'build-failed',
      json: 'build-failed',
      sqlite: emptyReading,
      text: emptyReading,
    });
    expect(result.proofInputDigest).toBeNull();
    expect(findError(result.readings, 'app')).toMatchObject({
      message: expect.stringContaining('The compiler rejects the sources of the project:\n  json') as unknown,
      fix: expect.stringContaining('then run `bell capabilities` again') as unknown,
    });
  });

  it('still reads each package where the project itself is rejected', async () =>
  {
    const { result, proofSystem } = await readSpecProject(rejectSpecCrate('app'));

    expect(listRootNames(proofSystem)).toEqual(['app 1.0.0', 'http 1.0.0', 'sqlite 1.0.0']);
    expect(listOutcomes(result.readings)).toMatchObject({ app: 'build-failed', json: buildIoReading('json') });
  });

  // The adapter takes no other internal crate of a package below the root either, so both runs read the same of http.
  it('starts a run from a package below the project with the internal crates alone that its main crate uses', async () =>
  {
    const { proofSystem } = await loadSpecProject(rejectSpecCrate('app'), httpFilesWithInternalCrates);

    expect(listHttpInternalCrates(proofSystem)).toEqual([
      ['app', ['http___codec', 'http___spare']],
      ['http', ['http___codec']],
    ]);
  });

  it('ends at a fault of the machine, with its error as it is', async () =>
  {
    const { result, proofSystem } = await readSpecProject(() =>
    {
      return Promise.resolve({ success: false, error: machineError });
    });

    expect(proofSystem.crateFunctionsRuns).toHaveLength(1);
    expect(result.readings.size).toBe(5);
    expect(findError(result.readings, 'text')).toEqual(machineError);
  });

  it.each([
    { title: 'ends the compiler', loadCrateFunctions: interruptSpecRun },
    { title: 'comes as the last run answers', loadCrateFunctions: interruptAnsweredSpecRun },
  ])('fails for an interrupt that $title', async ({ loadCrateFunctions }) =>
  {
    const { result, proofSystem } = await loadSpecProject(loadCrateFunctions);

    expect(getSpecError(result)).toEqual({
      code: 'build-failed',
      message: 'The reading of what the packages may do was interrupted.',
      fix: 'Run `bell capabilities` again.',
    });
    expect(proofSystem.crateFunctionsRuns).toHaveLength(1);
  });
});

describe('loadLockedReadings', () =>
{
  const laterJsonManifest = buildSpecCrateManifest({
    name: 'json',
    version: '1.1.0',
    dependencies: { text: '^1.0.0' },
  });
  const laterLockfile = buildLockfile([textManifest, laterJsonManifest, httpManifest, sqliteManifest]);

  type SpecReview = {
    context: CommandContext;
    project: SpecCompilerProject;
    proofSystem: SpecProofSystem;
    load: (changes?: Partial<SpecReviewCall>) => Promise<BellResult<LockedGraphReadings>>;
    // The readings of a load nobody interrupts.
    read: (changes?: Partial<SpecReviewCall>) => Promise<LockedGraphReadings>;
  };

  type SpecReviewCall = {
    context: CommandContext;
    names: string[];
    previousLockfile: LockfileFormat2;
    nextLockfile: LockfileFormat2;
    locals: Record<string, LocalPackage>;
    manifest: ProjectManifest;
    timeoutSeconds: number;
  };

  const buildGraph = (lockfile: LockfileFormat2, locals: LockedGraph['locals']): LockedGraph =>
  {
    return {
      packages: lockfile.packages,
      locals: locals,
      sources: listLockedSources(lockfile, lockfile.toolchain?.compilerIntegrity ?? null),
    };
  };

  // The store holds every version of both lockfiles, and any request ends the spec.
  const setUpReview = async (
    loadCrateFunctions: LoadCrateFunctions = loadSpecFunctions,
    params: Pick<Parameters<typeof setUpSpecCompilerProject>[0], 'env' | 'fetch' | 'host'> = {},
  ): Promise<SpecReview> =>
  {
    const proofSystem = createSpecProofSystem({ loadCrateFunctions: loadCrateFunctions });
    const project = await setUpSpecCompilerProject({ ...params, proofSystem: proofSystem, lockfile: chainLockfile });

    // Reads the manifests of the store itself again.
    vi.mocked(loadInstalledManifest).mockReset();

    for (const manifest of [...chainManifests, laterJsonManifest])
    {
      await saveSpecStoredManifest(project.context.store, manifest);
    }

    const load: SpecReview['load'] = (changes = {}) =>
    {
      const nextLockfile = changes.nextLockfile ?? laterLockfile;
      const locals = changes.locals ?? {};

      return loadLockedReadings({
        context: changes.context ?? project.context,
        commandText: 'bell update',
        files: {
          project: { folderPath: project.projectFolderPath, manifest: changes.manifest ?? specAppManifest },
          lockfile: nextLockfile,
        },
        names: (changes.names ?? ['json', 'http']).map((name) => packageNameSchema.parse(name)),
        previous: buildGraph(changes.previousLockfile ?? chainLockfile, locals),
        next: buildGraph(nextLockfile, locals),
        timeoutSeconds: changes.timeoutSeconds ?? 20,
      });
    };

    return {
      context: project.context,
      project: project,
      proofSystem: proofSystem,
      load: load,
      read: async (changes) => getSpecValue(await load(changes)),
    };
  };

  const interruptError: BellError = {
    code: 'build-failed',
    message: 'The reading of what the packages may do was interrupted, and `bell update` wrote no file of the project.',
    fix: 'Run `bell update` again.',
  };

  const toReadAgainFix = (review: SpecReview): string =>
  {
    return `Run \`bell capabilities\` in ${review.project.projectFolderPath}, which reads every package again.`;
  };

  beforeEach(() =>
  {
    fakeRegistry.reset();
  });

  it('reads the new graph, then the old one, the packages alone that were asked for, and in one folder', async () =>
  {
    const review = await setUpReview();

    const readings = await review.read();

    const expectedOutcomes = { http: emptyReading, json: buildIoReading('json') };
    expect(listOutcomes(readings.next)).toEqual(expectedOutcomes);
    expect(listOutcomes(readings.previous)).toEqual(expectedOutcomes);
    const runs = review.proofSystem.crateFunctionsRuns;
    expect(runs.map((run) => run.project.crates.map((crate) => crate.version))).toEqual([
      ['1.0.0', '1.1.0', '1.0.0'],
      ['1.0.0', '1.0.0', '1.0.0'],
    ]);
    expect(runs.map((run) => run.timeoutSeconds)).toEqual([20, 20]);
    expect(new Set(runs.map((run) => run.workFolderPath)).size).toBe(1);
    expect(review.project.reportedEvents).toEqual([
      { kind: 'activity', label: 'Reading what the packages may do', progress: null },
    ]);
    expect(await listCapabilityRunFolders(review.context)).toEqual([]);
  });

  it('answers a second call from the store, without the compiler and without an activity', async () =>
  {
    const review = await setUpReview();
    const readings = await review.read();
    review.project.reportedEvents.splice(0);

    expect(await review.read()).toEqual(readings);
    // Read with the others the first time, though nobody asked for it.
    expect(listOutcomes((await review.read({ names: ['text'] })).next)).toEqual({ text: emptyReading });
    expect(review.proofSystem.starts).toHaveLength(1);
    expect(review.project.reportedEvents).toEqual([]);
  });

  it('reads a damaged kept reading again, and drops a failure to keep one', async () =>
  {
    const review = await setUpReview();
    await review.read();

    const readingsFolderPath = join(review.context.store.rootFolderPath, '.capabilities', 'http');

    for (const path of await readdir(readingsFolderPath, { recursive: true }))
    {
      if (path.endsWith('.json'))
      {
        await writeFile(join(readingsFolderPath, path), '{');
      }
    }

    vi.spyOn(review.context.store, 'saveCapabilityReading').mockResolvedValue({
      success: false,
      error: specWriteError,
    });

    expect(listOutcomes((await review.read()).next)).toEqual({ http: emptyReading, json: buildIoReading('json') });
    expect(listRootNames(review.proofSystem)).toHaveLength(4);
  });

  it('leaves a package the old graph lacks out of its readings', async () =>
  {
    const review = await setUpReview();

    const readings = await review.read({ names: ['sqlite'], previousLockfile: buildLockfile([textManifest]) });

    expect(listOutcomes(readings.next)).toEqual({ sqlite: emptyReading });
    expect(listOutcomes(readings.previous)).toEqual({});
  });

  it('reads a path package from its folder with the manifest it is given, and keeps nothing above it', async () =>
  {
    const review = await setUpReview();
    const folderPath = join(review.project.projectFolderPath, 'libs', 'text');
    const nextLockfile = buildLockfile([jsonManifest], {
      text: { source: 'path', path: 'libs/text', dependencies: [] },
    });

    await mkdir(folderPath, { recursive: true });

    const readings = await review.read({
      names: ['json'],
      nextLockfile: nextLockfile,
      previousLockfile: buildLockfile([]),
      locals: { text: { manifest: textManifest, path: 'libs/text' } },
    });

    expect(listOutcomes(readings.next)).toEqual({ json: buildIoReading('json') });
    expect(review.proofSystem.crateFunctionsRuns[0]?.project.crates[0]).toMatchObject({
      name: 'text',
      folderPath: folderPath,
    });
    expect(await readdir(review.context.store.rootFolderPath)).not.toContain('.capabilities');
  });

  it('knows nothing of the packages above a path package that stood in another folder before', async () =>
  {
    const review = await setUpReview();
    const buildPathLockfile = (path: string): LockfileFormat2 =>
    {
      return buildLockfile([jsonManifest], { text: { source: 'path', path: path, dependencies: [] } });
    };

    await mkdir(join(review.project.projectFolderPath, 'libs', 'text'), { recursive: true });

    const readings = await review.read({
      names: ['json'],
      previousLockfile: buildPathLockfile('libs/old-text'),
      nextLockfile: buildPathLockfile('libs/text'),
      locals: { text: { manifest: textManifest, path: 'libs/text' } },
    });

    expect(listOutcomes(readings.next)).toEqual({ json: buildIoReading('json') });
    expect(findError(readings.previous, 'json')).toEqual({
      code: 'manifest-not-found',
      message: 'The project no longer reads text from libs/old-text.',
      fix: toReadAgainFix(review),
    });
    expect(review.proofSystem.crateFunctionsRuns).toHaveLength(1);
  });

  it('settles a package whose folder the system does not let it read, and reads the rest', async () =>
  {
    const review = await setUpReview();

    const readings = await review.read({
      names: ['json', 'sqlite'],
      previousLockfile: buildLockfile([]),
      nextLockfile: buildLockfile([jsonManifest, sqliteManifest], {
        text: { source: 'path', path: 'libs/text', dependencies: [] },
      }),
      locals: { text: { manifest: textManifest, path: 'libs/text' } },
    });

    expect(listOutcomes(readings.next)).toEqual({ json: 'file-system-failed', sqlite: emptyReading });
    expect(findError(readings.next, 'json')).toMatchObject({
      message: expect.stringContaining('could not read the internal crates of') as unknown,
      fix: toReadAgainFix(review),
    });
  });

  it('reads of a package the internal crates alone that its main crate uses, also where a run starts from it', async () =>
  {
    const review = await setUpReview();
    const httpFolderPath = review.context.store.getPackageFolderPath(toSpecStoredVersion(httpManifest));
    await writeFolderFiles(httpFolderPath, httpFilesWithInternalCrates);

    await review.read({ names: ['http'], previousLockfile: buildLockfile([]) });

    expect(listHttpInternalCrates(review.proofSystem)).toEqual([['http', ['http___codec']]]);
  });

  it('says of an internal crate the run left out that the package has it, where a macro names it', async () =>
  {
    const review = await setUpReview(() =>
    {
      return Promise.resolve(buildSpecSourcesRejected({
        crateName: 'http',
        message: 'nothing named `http___spare` is in scope',
        unknownInternalCrateName: 'http___spare',
      }));
    });
    const httpFolderPath = review.context.store.getPackageFolderPath(toSpecStoredVersion(httpManifest));
    await writeFolderFiles(httpFolderPath, httpFilesWithInternalCrates);

    const readings = await review.read({ names: ['http'], previousLockfile: buildLockfile([]) });

    expect(findError(readings.next, 'http')?.fix).toContain('http has the internal crate http___spare, and only');
  });

  it('leaves a package the old graph took from a path out of its readings', async () =>
  {
    const review = await setUpReview();

    const readings = await review.read({
      names: ['text'],
      previousLockfile: buildLockfile([], { text: { source: 'path', path: '../text', dependencies: [] } }),
      nextLockfile: buildLockfile([textManifest]),
    });

    expect(listOutcomes(readings.next)).toEqual({ text: emptyReading });
    expect(listOutcomes(readings.previous)).toEqual({});
  });

  it.each([
    { title: 'ends the compiler', loadCrateFunctions: interruptSpecRun },
    { title: 'comes as a run answers', loadCrateFunctions: interruptAnsweredSpecRun },
  ])('fails for an interrupt that $title, and starts no further run', async ({ loadCrateFunctions }) =>
  {
    const review = await setUpReview(loadCrateFunctions);

    expect(getSpecError(await review.load())).toEqual(interruptError);
    expect(review.proofSystem.crateFunctionsRuns).toHaveLength(1);
  });

  it('fails for an interrupt while the toolchain opens, and starts no run', async () =>
  {
    const review = await setUpReview();
    const { host } = review.context;
    const interruptedHost: CommandContext['host'] = {
      ...host,
      loadPythonProbe: () =>
      {
        process.emit('SIGINT');

        return host.loadPythonProbe();
      },
    };

    const loaded = await review.load({ context: { ...review.context, host: interruptedHost } });

    expect(getSpecError(loaded)).toEqual(interruptError);
    expect(review.proofSystem.crateFunctionsRuns).toEqual([]);
  });

  it('settles a version the store lacks or that is another package before the first run, and reads the rest', async () =>
  {
    const review = await setUpReview();
    const { store } = review.context;
    await rm(store.getPackageFolderPath(toSpecStoredVersion(jsonManifest)), { recursive: true });
    await saveSpecStoredManifest(store, sqliteManifest, toSpecStoredVersion(laterJsonManifest));

    const readings = await review.read({ names: ['json', 'http', 'text'] });

    expect(listOutcomes(readings.next)).toEqual({
      http: 'manifest-mismatch',
      json: 'manifest-mismatch',
      text: emptyReading,
    });
    expect(listOutcomes(readings.previous)).toEqual({
      http: 'manifest-not-found',
      json: 'manifest-not-found',
      text: emptyReading,
    });
    expect(findError(readings.next, 'http')).toEqual({
      code: 'manifest-mismatch',
      message: 'rattlebell.json of json 1.1.0 names sqlite 1.0.0.',
      fix: toReadAgainFix(review),
    });
    expect(listRootNames(review.proofSystem)).toEqual(['text 1.0.0', 'text 1.0.0']);
  });

  it('opens no compiler where no missing reading can be read', async () =>
  {
    const review = await setUpReview();
    const jsonFolderPath = review.context.store.getPackageFolderPath(toSpecStoredVersion(laterJsonManifest));
    await writeFile(join(jsonFolderPath, MANIFEST_FILE_NAME), '{');

    const readings = await review.read({ previousLockfile: buildLockfile([]) });

    expect(listOutcomes(readings.next)).toEqual({ http: 'invalid-manifest', json: 'invalid-manifest' });
    expect(review.proofSystem.starts).toEqual([]);
    expect(review.project.reportedEvents).toEqual([]);
  });

  it('gives packages that miss one or form a cycle their fault, and reads the rest', async () =>
  {
    const review = await setUpReview();
    const loopManifests = [
      buildSpecCrateManifest({ name: 'left', dependencies: { right: '^1.0.0' } }),
      buildSpecCrateManifest({ name: 'right', dependencies: { left: '^1.0.0' } }),
    ];

    for (const manifest of loopManifests)
    {
      await saveSpecStoredManifest(review.context.store, manifest);
    }

    const readings = await review.read({
      names: ['http', 'json', 'left', 'right', 'sqlite'],
      previousLockfile: buildLockfile([]),
      nextLockfile: buildLockfile([httpManifest, sqliteManifest, ...loopManifests], {
        json: buildSpecRegistryEntry([]),
      }),
    });

    expect(listOutcomes(readings.next)).toEqual({
      http: 'manifest-mismatch',
      json: 'manifest-mismatch',
      left: 'resolution-conflict',
      right: 'resolution-conflict',
      sqlite: emptyReading,
    });
    expect(findError(readings.next, 'json')).toEqual({
      code: 'manifest-mismatch',
      message: 'The packages below json do not fit together: json depends on text, which the lockfile does not list.',
      fix: toReadAgainFix(review),
    });
    expect(findError(readings.next, 'left')).toMatchObject({
      message: 'The crates depend on each other in a cycle: left → right → left.',
      fix: toReadAgainFix(review),
    });
    expect(listRootNames(review.proofSystem)).toEqual(['sqlite 1.0.0']);
  });

  it('leaves the rejected package and those above it unread, and reads on', async () =>
  {
    const review = await setUpReview(rejectSpecCrate('json'));

    const readings = await review.read({ names: ['http', 'json', 'text'] });

    const expectedOutcomes = { http: 'build-failed', json: 'build-failed', text: emptyReading };
    expect(listOutcomes(readings.next)).toEqual(expectedOutcomes);
    expect(listOutcomes(readings.previous)).toEqual(expectedOutcomes);
    // The first reading of text is kept, but the one of the old graph was looked for before.
    expect(listRootNames(review.proofSystem)).toEqual(['http 1.0.0', 'text 1.0.0', 'http 1.0.0', 'text 1.0.0']);
    expect(findError(readings.next, 'json')).toMatchObject({
      message: expect.stringContaining(
        'The compiler rejects the source of http 1.0.0 or of a package below it:',
      ) as unknown,
      fix: expect.stringContaining('then run `bell capabilities` again') as unknown,
    });
  });

  it.each([
    { title: 'a run is stopped by its timeout', secondsPerRun: 0, isStopped: true, runCount: 1 },
    { title: 'none is left for the next run', secondsPerRun: 21, isStopped: false, runCount: 1 },
  ])('ends every open package once the time is over, where $title', async (testCase) =>
  {
    let nowMs = 0;
    const review = await setUpReview((run) =>
    {
      nowMs += testCase.secondsPerRun * 1000;

      return testCase.isStopped
        ? Promise.resolve({ success: true, value: { kind: 'timed-out', timeoutSeconds: 20 } })
        : loadSpecFunctions(run);
    });
    const context = { ...review.context, now: () => new Date(nowMs) };

    const readings = await review.read({ context: context, names: ['http'] });

    expect(review.proofSystem.crateFunctionsRuns).toHaveLength(testCase.runCount);
    expect(findError(readings.previous, 'http')).toEqual({
      code: 'build-failed',
      message: 'The time of 20 seconds for reading the changed packages is over.',
      fix: 'Run `bell capabilities`, which reads without a bound.',
    });
    expect(listOutcomes(readings.next)).toEqual({ http: testCase.isStopped ? 'build-failed' : emptyReading });
  });

  it('gives a later run what the earlier ones left of the time', async () =>
  {
    let nowMs = 0;
    const review = await setUpReview((run) =>
    {
      nowMs += 7500;

      return loadSpecFunctions(run);
    });

    await review.read({ context: { ...review.context, now: () => new Date(nowMs) } });

    expect(review.proofSystem.crateFunctionsRuns.map((run) => run.timeoutSeconds)).toEqual([20, 12]);
  });

  it.each([
    { title: 'its engine does not answer', script: 'exec sleep 8' },
    { title: 'it does not say whether it holds the image', script: '[ "$1" = version ] || exec sleep 8' },
  ])('holds the opening of the toolchain in Docker to the time, where $title', async ({ script }) =>
  {
    const review = await setUpReview(loadSpecFunctions, {
      host: SPEC_CONTAINER_HOST,
      env: { PATH: `${await createSpecProgram('docker', script)}:/usr/bin:/bin` },
    });
    const startedAtMs = performance.now();

    const readings = await review.read({
      context: { ...review.context, now: () => new Date() },
      names: ['json'],
      timeoutSeconds: 1,
    });

    // First, so the time alone fails the case where nothing bounds the opening.
    expect(performance.now() - startedAtMs).toBeLessThan(DOCKER_ENDED_WITHIN_MS);

    for (const graphReadings of [readings.previous, readings.next])
    {
      expect(findError(graphReadings, 'json')).toEqual({
        code: 'build-failed',
        message: 'The time of 1 second for reading the changed packages is over.',
        fix: 'Run `bell capabilities`, which reads without a bound.',
      });
    }

    expect(review.proofSystem.starts).toEqual([]);
  }, DOCKER_SPEC_TIMEOUT_MS);

  it('ends both graphs at a fault of the machine, and leads to bell capabilities', async () =>
  {
    const review = await setUpReview(() => Promise.resolve({ success: false, error: machineError }));

    const readings = await review.read();

    expect(review.proofSystem.crateFunctionsRuns).toHaveLength(1);

    for (const graphReadings of [readings.previous, readings.next])
    {
      expect(findError(graphReadings, 'json')).toEqual({ ...machineError, fix: toReadAgainFix(review) });
    }
  });

  it('gives each package without a kept reading the fault of the toolchain, and sends no request', async () =>
  {
    const review = await setUpReview(loadSpecFunctions, { fetch: fakeRegistry.fetch });
    const { store } = review.context;
    const jsonKey = buildGraph(laterLockfile, {}).sources.get(jsonManifest.name)?.key ?? null;

    if (jsonKey === null)
    {
      throw new Error('The spec expected a key of json.');
    }

    getSpecValue(await store.saveCapabilityReading(jsonKey, emptyReading));

    const readings = await review.read();

    expect(listOutcomes(readings.next)).toEqual({ http: 'toolchain-not-installed', json: emptyReading });
    expect(listOutcomes(readings.previous)).toEqual({
      http: 'toolchain-not-installed',
      json: 'toolchain-not-installed',
    });
    expect(findError(readings.next, 'http')?.message).toContain('`bell update` downloads nothing for this');
    expect(fakeRegistry.requests).toEqual([]);
    expect(review.project.reportedEvents.filter((event) => event.kind !== 'activity')).toEqual([]);
  });

  it('names the missing pin of a project without one, whose packages no reading is kept of', async () =>
  {
    const review = await setUpReview();
    const nextLockfile: LockfileFormat2 = { formatVersion: 2, packages: laterLockfile.packages };

    const readings = await review.read({
      manifest: { ...specAppManifest, rattle: null },
      nextLockfile: nextLockfile,
      names: listPackageNames(nextLockfile.packages),
    });

    expect(new Set(Object.values(listOutcomes(readings.next)))).toEqual(new Set(['toolchain-not-pinned']));
    expect(findError(readings.next, 'http')?.message).toContain('bell capabilities needs one');
  });

  it('ends every open package where the store takes no work folder', async () =>
  {
    const review = await setUpReview();
    const filePath = join(review.project.projectFolderPath, 'a-file');
    await writeFile(filePath, 'text');

    const readings = await review.read({
      context: { ...review.context, store: { ...review.context.store, rootFolderPath: filePath } },
    });

    expect(findError(readings.next, 'json')).toMatchObject({
      code: 'file-system-failed',
      fix: toReadAgainFix(review),
    });
    expect(await readFile(filePath, 'utf8')).toBe('text');
  });
});
