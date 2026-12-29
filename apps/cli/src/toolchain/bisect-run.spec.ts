import { readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

import { beforeEach, describe, expect, it } from 'vitest';

import type { CheckAnswer } from '@rattlebell/contract/checks';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { PackageDocument } from '@rattlebell/contract/package-document';

import type { CommandContext, CommandEvent } from '../command.ts';
import type { LockedRegistryVersion } from '../lib/locked-packages.ts';
import type { BisectOutcome, BisectResult } from '../resolve/bisect/bisect-result.ts';
import type { BisectInputs } from '../resolve/bisect/changes.ts';
import type { SpecMachine } from '../testing/locked-project.ts';
import type { SpecProofSystem } from '../testing/proof-system.ts';
import type { SpecVersions } from '../testing/version-prover.ts';

import { fakeRegistry, UNREACHABLE_ANSWER } from '@rattlebell/contract/client.fixtures';
import { SPEC_PIN } from '@rattlebell/contract/compilers.fixtures';
import { packageNameSchema } from '@rattlebell/contract/names';
import { buildTarballPath } from '@rattlebell/contract/registry-layout';
import { getRootCrate } from '@rattlebell/proof-system/proof-project';
import {
  buildContradictingDependencies,
  buildContradictingRootRanges,
} from '@rattlebell/resolver/contradicting-packages.fixtures';
import { memoizeLoad } from '@rattlebell/resolver/memoize-load';

import { buildSpecClause, buildSpecFunction } from '../resolve/contracts/contracts.fixtures.ts';
import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { listSpecNoticeTexts } from '../testing/command-context.ts';
import { specListedRelease, specLockedRelease } from '../testing/compiler-release.ts';
import { toSpecVersion } from '../testing/dependency-commands.ts';
import { loadSpecFolderContents } from '../testing/folder-contents.ts';
import { createSpecMachine } from '../testing/locked-project.ts';
import { isPathPresent } from '../testing/path-presence.ts';
import { buildSpecAppLockfile, buildSpecCrateManifest } from '../testing/project-crates.ts';
import { specAcceptedAnswer } from '../testing/proof-system.ts';
import { listLeftWorkFolders } from '../testing/resolved-packages.ts';
import { serveSpecArchives, serveSpecToolchainList, serveSpecVersions } from '../testing/served-answers.ts';
import { serveSpecTarball } from '../testing/tarballs.ts';
import { createTemporaryFolderOfFiles } from '../testing/temporary-folder.ts';
import {
  createSpecVersionProver,
  isSpecVersionAtLeast,
  specEmptyContracts,
  specRefusedAnswer,
  specUndecidedAnswer,
} from '../testing/version-prover.ts';
import { bisectProject } from './bisect-run.ts';

type SpecServedVersion = {
  version: string;
  dependencies?: Record<string, string>;
  // Those its crate names and the registry does not list.
  unlistedDependencies?: Record<string, string>;
  state?: 'unpublished';
};

type SpecMoves = {
  // The versions the registry lists of each package.
  packages: Record<string, SpecServedVersion[]>;
  // The version of each lockfile, by name.
  earlier: Record<string, string>;
  current: Record<string, string>;
  // Of the project, by name; left out, each package of the current lockfile in any version.
  dependencies?: Record<string, unknown>;
  // The path dependencies of the project, each with its folder relative to that of the project.
  locals?: Record<string, { path: string; dependencies: Record<string, string>; }>;
};

const timedOutAnswer: CheckAnswer = { state: 'undecided', cause: { kind: 'timed-out', timeoutSeconds: 90 } };

const machineError: BellError = { code: 'docker-run-failed', message: 'Docker refused.', fix: 'Start Docker.' };

const INTERRUPTED_REASON = 'The run was interrupted before this was known.';

const listServed = (...versions: string[]): SpecServedVersion[] =>
{
  return versions.map((version) => ({ version: version }));
};

const isSpecVersions = (versions: SpecVersions, expected: Record<string, string>): boolean =>
{
  return Object.entries(expected).every(([name, version]) => versions[name] === version);
};

const proveBroken = (isBroken: (versions: SpecVersions) => boolean): SpecProofSystem =>
{
  return createSpecVersionProver({
    answerProject: (versions) => isBroken(versions) ? specRefusedAnswer : specAcceptedAnswer,
  });
};

const serveSpecMoves = (packages: SpecMoves['packages']): LockedRegistryVersion[] =>
{
  return Object.entries(packages).flatMap(([name, versions]) =>
  {
    const served = versions.map(({ unlistedDependencies = {}, ...fields }) =>
    {
      const locked = serveSpecTarball({
        manifest: buildSpecCrateManifest({
          name: name,
          version: fields.version,
          root: 'src/lib.rt',
          dependencies: { ...fields.dependencies, ...unlistedDependencies },
        }),
        files: { 'src/lib.rt': `// ${name} ${fields.version}\n` },
      });

      return { ...fields, ...locked };
    });

    serveSpecVersions(served);

    return served;
  });
};

const buildSpecMovesLockfile = (params: {
  moves: SpecMoves;
  served: LockedRegistryVersion[];
  versions: Record<string, string>;
}): LockfileFormat2 =>
{
  const registryEntries = Object.entries(params.versions).map(([name, version]): [string, unknown] =>
  {
    const locked = params.served.find((candidate) => candidate.name === name && candidate.version === version);
    const fields = params.moves.packages[name]?.find((candidate) => candidate.version === version);

    return [name, {
      source: 'registry',
      version: version,
      integrity: locked?.integrity,
      dependencies: Object.keys(fields?.dependencies ?? {}),
    }];
  });
  const pathEntries = Object.entries(params.moves.locals ?? {}).map(([name, local]): [string, unknown] =>
  {
    return [name, { source: 'path', path: local.path, dependencies: Object.keys(local.dependencies) }];
  });

  return buildSpecAppLockfile(Object.fromEntries([...registryEntries, ...pathEntries]));
};

type SpecBisectRun = {
  isOffline?: boolean;
  timeoutSeconds?: number;
  // Runs right after each event.
  onEvent?: (event: CommandEvent) => void;
  // In the place of the one of the registry, where it answers one.
  loadDocument?: () => BellResult<PackageDocument> | null;
};

type SpecBisectProject = {
  machine: SpecMachine;
  proofSystem: SpecProofSystem;
  projectFolderPath: string;
  // Of the last run.
  events: CommandEvent[];
  getStore: () => CommandContext['store'];
  run: (moves: SpecMoves, options?: SpecBisectRun) => Promise<BellResult<BisectResult>>;
};

// A project with the program app, and a folder for each path dependency of the moves beside it.
const createSpecBisectProject = async (
  proofSystem: SpecProofSystem,
  files: Record<string, string> = {},
): Promise<SpecBisectProject> =>
{
  const workspacePath = await createTemporaryFolderOfFiles({ 'app/src/main.rt': 'fn main() {}\n', ...files });
  const projectFolderPath = join(workspacePath, 'app');
  const machine = await createSpecMachine({ cwd: projectFolderPath, proofSystem: proofSystem });
  const events: CommandEvent[] = [];

  return {
    machine: machine,
    proofSystem: proofSystem,
    projectFolderPath: projectFolderPath,
    events: events,
    getStore: () => machine.buildContext({ isOffline: false }).store,
    run: (moves, options = {}) =>
    {
      const served = serveSpecMoves(moves.packages);
      const context: CommandContext = {
        ...machine.buildContext({ isOffline: options.isOffline ?? false }),
        report: (event) =>
        {
          events.push(event);
          options.onEvent?.(event);
        },
      };
      const loadServedDocument = memoizeLoad((name) => context.registry.packages.getPackageDocument({ name: name }));
      const locals = Object.entries(moves.locals ?? {});
      const inputs: BisectInputs = {
        root: buildSpecCrateManifest({
          name: 'app',
          root: 'src/main.rt',
          dependencies: moves.dependencies ?? Object.fromEntries(Object.keys(moves.current).map((name) => [name, '*'])),
          rattle: SPEC_PIN,
        }),
        compiler: specLockedRelease.compiler,
        locals: Object.fromEntries(locals.map(([name, local]) =>
        {
          return [
            packageNameSchema.parse(name),
            {
              manifest: buildSpecCrateManifest({ name: name, root: 'src/lib.rt', dependencies: local.dependencies }),
              path: local.path,
            },
          ];
        })),
        loadDocument: async (name) => options.loadDocument?.() ?? loadServedDocument(name),
        now: context.now(),
        earlier: buildSpecMovesLockfile({ moves: moves, served: served, versions: moves.earlier }),
        current: buildSpecMovesLockfile({ moves: moves, served: served, versions: moves.current }),
      };

      events.splice(0);

      return bisectProject({
        context: context,
        projectFolderPath: projectFolderPath,
        inputs: inputs,
        earlierOrigin: { kind: 'file', path: '/earlier/rattlebell.lock' },
        loadToolchains: () => Promise.resolve({ success: true, value: [specListedRelease] }),
        registry: null,
        timeoutSeconds: options.timeoutSeconds ?? null,
      });
    },
  };
};

// geometry moves over two versions between, and the two others by one step.
const geometryAmongThree: SpecMoves = {
  packages: {
    geometry: listServed('1.0.0', '2.0.0', '2.1.0', '3.0.0'),
    json: listServed('1.0.0', '1.2.0'),
    parser: listServed('1.0.0', '1.1.0'),
  },
  earlier: { geometry: '1.0.0', json: '1.0.0', parser: '1.0.0' },
  current: { geometry: '3.0.0', json: '1.2.0', parser: '1.1.0' },
};

const geometryAlone: SpecMoves = {
  packages: { geometry: listServed('1.0.0', '2.0.0', '2.1.0', '3.0.0') },
  earlier: { geometry: '1.0.0' },
  current: { geometry: '3.0.0' },
};

const buildFiveMoves = (): SpecMoves =>
{
  const names = ['alpha', 'beta', 'delta', 'gamma', 'omega'];

  return {
    packages: Object.fromEntries(names.map((name) => [name, listServed('1.0.0', '1.1.0')])),
    earlier: Object.fromEntries(names.map((name) => [name, '1.0.0'])),
    current: Object.fromEntries(names.map((name) => [name, '1.1.0'])),
  };
};

const isGeometryBroken = (versions: SpecVersions): boolean =>
{
  return isSpecVersionAtLeast(versions['geometry'], '2.1.0');
};

// Without the one of a machine that downloads the toolchain first.
const listBisectNotices = (events: CommandEvent[]): string[] =>
{
  return listSpecNoticeTexts(events).filter((text) => !text.startsWith('This command needs the proof kit'));
};

const listProofLabels = (events: CommandEvent[]): string[] =>
{
  return events.flatMap((event) => event.kind === 'activity' && event.label.startsWith('Proof ') ? [event.label] : []);
};

const listProvedGraphs = (proofSystem: SpecProofSystem): string[] =>
{
  return proofSystem.proofRuns.map((run) =>
  {
    return run.project.crates.map((crate) => `${crate.name}@${crate.version}`).toSorted().join(' ');
  });
};

const getFoundOutcome = (result: BisectResult): Extract<BisectOutcome, { kind: 'found'; }> =>
{
  if (result.outcome.kind !== 'found')
  {
    throw new Error(`Expected a found package, and the search ended with ${result.outcome.kind}.`);
  }

  return result.outcome;
};

const expectNoWorkFolder = async (project: SpecBisectProject): Promise<void> =>
{
  expect(await listLeftWorkFolders(project.getStore())).toEqual([]);

  for (const run of project.proofSystem.proofRuns)
  {
    expect(await isPathPresent(run.workFolderPath)).toBe(false);
    expect(await isPathPresent(getRootCrate(run.project).folderPath)).toBe(false);
  }
};

const interruptProcess = (): void =>
{
  process.emit('SIGINT', 'SIGINT');
};

beforeEach(() =>
{
  fakeRegistry.reset();
  serveSpecToolchainList([specListedRelease]);
  serveSpecArchives(specListedRelease);
});

describe('bisectProject', () =>
{
  it('finds the one package at fault among several, with the version that broke the proof', async () =>
  {
    const scale = buildSpecFunction('geometry::scale');
    const guardedScale = buildSpecFunction('geometry::scale', { clauses: [buildSpecClause('requires', 'n > 0')] });
    const proofSystem = createSpecVersionProver({
      answerProject: (versions) => isGeometryBroken(versions) ? specRefusedAnswer : specAcceptedAnswer,
      loadContracts: (version) =>
      {
        const functions = version === '2.1.0' ? [guardedScale] : [scale];

        return { success: true, value: { kind: 'loaded', functions: functions, types: [] } };
      },
    });
    const project = await createSpecBisectProject(proofSystem, { 'app/rattlebell.json': '{}', 'app/notes.txt': 'n' });
    const contentsBefore = await loadSpecFolderContents(dirname(project.projectFolderPath));

    const result = getSpecValue(await project.run(geometryAmongThree, { timeoutSeconds: 90 }));

    expect(result).toMatchObject({
      compiler: specLockedRelease.compiler,
      earlier: { kind: 'file', path: '/earlier/rattlebell.lock' },
      laterStarts: [],
      outcome: {
        kind: 'found',
        culprits: [{
          packages: [{
            name: 'geometry',
            lastGoodVersion: '2.0.0',
            firstBadVersion: '2.1.0',
            comparison: {
              kind: 'compared',
              before: { version: '2.0.0', origin: 'version-build' },
              after: { version: '2.1.0', origin: 'version-build' },
              changes: [{ tier: 'weaker', path: 'geometry::scale' }],
            },
          }],
          unproved: [{ name: 'app', answer: specRefusedAnswer }],
          leftOut: [],
        }],
        openPartners: [],
        restore: { kind: 'command', command: 'bell add geometry@2.0.0', movesAlong: [] },
      },
    });
    expect(result.states).toHaveLength(6);
    expect(proofSystem.proofRuns.map((run) => run.timeoutSeconds)).toEqual([90, 90, 90, 90, 90, 90]);
    expect(new Set(listProvedGraphs(proofSystem)).size).toBe(6);
    expect(listBisectNotices(project.events)).toEqual([
      'At most 7 proofs where one package is at fault; packages that fail only together, and proofs without an answer, add more.',
    ]);
    expect(listProofLabels(project.events)).toEqual([
      'Proof 1 of at most 7: geometry 3.0.0, json 1.2.0, parser 1.1.0',
      'Proof 2 of at most 7: every package at its start',
      'Proof 3 of at most 7: geometry 3.0.0, json 1.2.0',
      'Proof 4 of at most 7: geometry 3.0.0',
      'Proof 5 of at most 7: geometry 2.1.0',
      'Proof 6 of at most 7: geometry 2.0.0',
    ]);
    expect(project.events).toContainEqual({
      kind: 'activity',
      label: 'Comparing the contracts of geometry 2.0.0 and 2.1.0',
      progress: null,
    });
    expect(await loadSpecFolderContents(dirname(project.projectFolderPath))).toEqual(contentsBefore);
    await expectNoWorkFolder(project);
  });

  it('finds two packages that fail only together, and says why it takes more proofs than announced', async () =>
  {
    const project = await createSpecBisectProject(
      proveBroken((versions) => isSpecVersions(versions, { alpha: '1.1.0', omega: '1.1.0' })),
    );

    const result = getSpecValue(await project.run(buildFiveMoves()));

    expect(getFoundOutcome(result)).toMatchObject({
      culprits: [{ packages: [{ name: 'omega' }] }, { packages: [{ name: 'alpha' }] }],
      openPartners: [],
    });
    expect(new Set(listProvedGraphs(project.proofSystem)).size).toBe(project.proofSystem.proofRuns.length);

    const [announced, ...furtherNotices] = listBisectNotices(project.events);
    const labels = listProofLabels(project.events);

    expect(announced).toMatch(/^At most 6 proofs /u);
    expect(furtherNotices).toEqual(['More proofs than announced: the packages at fault fail only together.']);
    expect(labels[0]).toBe('Proof 1 of at most 6: alpha 1.1.0, beta 1.1.0, delta 1.1.0, and 2 more');
    expect(labels[5]).toMatch(/^Proof 6 of at most 6: /u);
    expect(labels[6]).toMatch(/^Proof 7: alpha 1\.1\.0/u);
  });

  it('proves a graph once where two states lead to it', async () =>
  {
    // base stands in no graph of geometry 2.0.0 with parser 1.0.0, so a move of it changes nothing there.
    const project = await createSpecBisectProject(proveBroken((versions) => versions['geometry'] === '2.0.0'));

    const result = getSpecValue(
      await project.run({
        packages: {
          base: listServed('1.0.0', '1.1.0'),
          geometry: [{ version: '1.0.0', dependencies: { base: '*' } }, { version: '2.0.0' }],
          parser: [{ version: '1.0.0' }, { version: '1.1.0', dependencies: { base: '*' } }],
        },
        earlier: { base: '1.0.0', geometry: '1.0.0', parser: '1.0.0' },
        current: { base: '1.1.0', geometry: '2.0.0', parser: '1.1.0' },
        dependencies: { geometry: '*', parser: '*' },
      }),
    );

    expect(getFoundOutcome(result)).toMatchObject({
      culprits: [{ packages: [{ name: 'geometry' }] }],
      openPartners: [],
    });
    expect(listProvedGraphs(project.proofSystem)).toHaveLength(4);
    expect(new Set(listProvedGraphs(project.proofSystem)).size).toBe(4);
    expect(result.states).toHaveLength(4);
  });

  it('keeps the work folder of the run in the store, and each proof in a folder of its own', async () =>
  {
    const project = await createSpecBisectProject(proveBroken(isGeometryBroken));

    getSpecValue(await project.run(geometryAlone));

    const workFolderPaths = project.proofSystem.proofRuns.map((run) => run.workFolderPath);
    const runFolderPaths = [...new Set(workFolderPaths.map((path) => dirname(path)))];

    expect(new Set(workFolderPaths).size).toBe(workFolderPaths.length);
    expect(runFolderPaths.map((path) => dirname(path))).toEqual([project.getStore().rootFolderPath]);
    expect(runFolderPaths.map((path) => basename(path))).toEqual([expect.stringMatching(/^\.bisect-/u)]);
  });

  it('ends after one proof where nothing is broken', async () =>
  {
    const project = await createSpecBisectProject(proveBroken(() => false));

    const result = getSpecValue(await project.run(geometryAmongThree));

    expect(result.outcome).toEqual({ kind: 'nothing-broken' });
    expect(result.states).toMatchObject([{ kind: 'proved', answer: 'accepted', unproved: [] }]);
  });

  it('names the project where the earlier versions are refused too', async () =>
  {
    const project = await createSpecBisectProject(proveBroken(() => true));

    const result = getSpecValue(await project.run(geometryAmongThree));

    expect(result.outcome).toEqual({ kind: 'project' });
    expect(project.proofSystem.proofRuns).toHaveLength(2);
  });

  it('takes one proof where no package moved', async () =>
  {
    const project = await createSpecBisectProject(proveBroken(() => true));

    const result = getSpecValue(await project.run({ ...geometryAlone, earlier: geometryAlone.current }));

    expect(result.outcome).toEqual({ kind: 'project' });
    expect(result.states).toMatchObject([{ kind: 'proved', versions: [], answer: 'refused' }]);
    expect(listBisectNotices(project.events)).toEqual([
      'One proof, since no package has an earlier version to go back to.',
    ]);
    expect(listProofLabels(project.events)).toEqual(['Proof 1 of at most 1: the project as it stands']);
  });

  it.each<{ title: string; answer: CheckAnswer; text: string; }>([
    {
      title: 'an undecided version',
      answer: specUndecidedAnswer,
      text: 'app 1.0.0 is undecided, since the proof system ended without a verdict: the prover stopped.',
    },
    {
      title: 'a timeout',
      answer: timedOutAnswer,
      text: 'app 1.0.0 is undecided, since the timeout of 90 seconds stopped the proof.',
    },
  ])('steps over $title between, and names it beside the finding', async (testCase) =>
  {
    const project = await createSpecBisectProject(createSpecVersionProver({
      answerProject: (versions) =>
      {
        if (versions['geometry'] === '2.1.0')
        {
          return testCase.answer;
        }

        return versions['geometry'] === '3.0.0' ? specRefusedAnswer : specAcceptedAnswer;
      },
    }));

    const result = getSpecValue(await project.run(geometryAlone));

    expect(getFoundOutcome(result).culprits).toMatchObject([{
      packages: [{ lastGoodVersion: '2.0.0', firstBadVersion: '3.0.0' }],
      leftOut: [{ name: 'geometry', version: '2.1.0', reason: { kind: 'unanswered', text: testCase.text } }],
    }]);
  });

  it('says that states without an answer cost more proofs than announced', async () =>
  {
    const project = await createSpecBisectProject(createSpecVersionProver({
      answerProject: (versions) =>
      {
        if (versions['geometry'] === '3.0.0')
        {
          return specRefusedAnswer;
        }

        return versions['geometry'] === '1.0.0' ? specAcceptedAnswer : specUndecidedAnswer;
      },
    }));
    const versions = ['1.0.0', '1.1.0', '1.2.0', '1.3.0', '2.0.0', '3.0.0'];

    getSpecValue(await project.run({ ...geometryAlone, packages: { geometry: listServed(...versions) } }));

    expect(listBisectNotices(project.events)).toEqual([
      expect.stringMatching(/^At most 5 proofs /u),
      'More proofs than announced: some states gave no answer, and the packages at fault may fail only together.',
    ]);
    expect(listProofLabels(project.events).at(-1)).toMatch(/^Proof 6: geometry /u);
  });

  it.each([
    { title: 'current', version: '3.0.0', outcome: { kind: 'current-unanswered' }, proofCount: 1 },
    { title: 'earlier', version: '1.0.0', outcome: { kind: 'earlier-unanswered' }, proofCount: 2 },
  ])('finds nothing where the $title versions get no verdict', async (testCase) =>
  {
    const project = await createSpecBisectProject(createSpecVersionProver({
      answerProject: (versions) => versions['geometry'] === testCase.version ? specUndecidedAnswer : specRefusedAnswer,
    }));

    const result = getSpecValue(await project.run(geometryAlone));

    expect(result.outcome).toEqual(testCase.outcome);
    expect(project.proofSystem.proofRuns).toHaveLength(testCase.proofCount);
  });

  it.each<{ title: string; moves: SpecMoves; reason: string; }>([
    {
      title: 'the earlier versions fit into no graph',
      moves: {
        packages: { ...geometryAlone.packages, text: [{ version: '1.0.0', state: 'unpublished' }] },
        earlier: { geometry: '1.0.0', text: '1.0.0' },
        current: { geometry: '3.0.0', text: '1.0.0' },
      },
      reason: 'No versions of the other packages fit together with these.',
    },
    {
      title: 'the search for the graph of the earlier versions gave up',
      moves: {
        packages: {
          geometry: [{ version: '1.0.0', dependencies: buildContradictingRootRanges(13) }, { version: '3.0.0' }],
          ...Object.fromEntries(
            Object.entries(buildContradictingDependencies(13)).map(([name, versions]) =>
            {
              return [
                name,
                Object.entries(versions).map(([version, dependencies]) =>
                {
                  return { version: version, dependencies: dependencies };
                }),
              ];
            }),
          ),
        },
        earlier: geometryAlone.earlier,
        current: geometryAlone.current,
      },
      reason:
        'The search for versions of the other packages that fit together with these gave up, so nobody knows whether there are any.',
    },
  ])('records why no proof was possible where $title', async ({ moves, reason }) =>
  {
    const project = await createSpecBisectProject(proveBroken(() => true));

    const result = getSpecValue(await project.run(moves));

    expect(result.outcome).toEqual({ kind: 'earlier-unanswered' });
    expect(result.states).toMatchObject([
      { kind: 'proved', answer: 'refused' },
      { kind: 'not-proved', versions: [{ name: 'geometry', version: '1.0.0' }], reason: reason },
    ]);
  });

  it('steps over a version whose download fails', async () =>
  {
    const project = await createSpecBisectProject(proveBroken((versions) => versions['geometry'] === '3.0.0'));
    const geometryName = packageNameSchema.parse('geometry');

    const result = getSpecValue(
      await project.run(geometryAlone, {
        onEvent: () =>
        {
          fakeRegistry.answerRoute(`GET ${buildTarballPath(geometryName, toSpecVersion('2.1.0'))}`, [
            UNREACHABLE_ANSWER,
          ]);
        },
      }),
    );

    expect(getFoundOutcome(result).culprits).toMatchObject([{
      packages: [{ lastGoodVersion: '2.0.0', firstBadVersion: '3.0.0' }],
      leftOut: [{ version: '2.1.0', reason: { kind: 'unanswered', text: expect.stringMatching(/\.$/u) as unknown } }],
    }]);
    expect(listProofLabels(project.events)).toEqual([
      'Proof 1 of at most 4: geometry 3.0.0',
      'Proof 2 of at most 4: every package at its start',
      'Proof 3 of at most 4: geometry 2.0.0',
    ]);
  });

  it('steps over a version whose crate does not fit what the registry says of it', async () =>
  {
    const project = await createSpecBisectProject(proveBroken((versions) => versions['geometry'] === '3.0.0'));
    const versions = [
      ...listServed('1.0.0', '2.0.0', '3.0.0'),
      { version: '2.1.0', unlistedDependencies: { json: '*' } },
    ];

    const result = getSpecValue(await project.run({ ...geometryAlone, packages: { geometry: versions } }));

    expect(getFoundOutcome(result).culprits).toMatchObject([{
      packages: [{ lastGoodVersion: '2.0.0', firstBadVersion: '3.0.0' }],
      leftOut: [{
        version: '2.1.0',
        reason: {
          text:
            'A package below app does not fit what the registry says of it: geometry depends on json, which the registry does not list.',
        },
      }],
    }]);
  });

  it.each([
    {
      title: 'current',
      version: '3.0.0',
      fix: 'Take another version of the package into the project, then run `bell bisect` again.',
    },
    {
      title: 'earlier',
      version: '1.0.0',
      fix: 'Name another commit, or the path of another lockfile, with `--good`.',
    },
  ])('ends with the way on where such a crate is that of the $title end', async (testCase) =>
  {
    const project = await createSpecBisectProject(proveBroken(isGeometryBroken));
    const versions = listServed('1.0.0', '2.0.0', '2.1.0', '3.0.0').map((served): SpecServedVersion =>
    {
      return served.version === testCase.version ? { ...served, unlistedDependencies: { json: '*' } } : served;
    });

    const error = getSpecError(await project.run({ ...geometryAlone, packages: { geometry: versions } }));

    expect(error).toMatchObject({ code: 'manifest-mismatch', fix: testCase.fix });
    await expectNoWorkFolder(project);
  });

  it('ends with the error of a download at an end, before any proof', async () =>
  {
    const project = await createSpecBisectProject(proveBroken(() => true));
    const geometryName = packageNameSchema.parse('geometry');

    const error = getSpecError(
      await project.run(geometryAlone, {
        onEvent: () =>
        {
          fakeRegistry.answerRoute(`GET ${buildTarballPath(geometryName, toSpecVersion('1.0.0'))}`, [
            UNREACHABLE_ANSWER,
          ]);
        },
      }),
    );

    expect(error.code).toBe('registry-unreachable');
    expect(project.proofSystem.proofRuns).toEqual([]);
    expect(listBisectNotices(project.events)).toEqual([]);
  });

  it('goes on after a failed run between the ends, and ends with the error of one at an end', async () =>
  {
    const answerFailing = (failingVersion: string): SpecProofSystem =>
    {
      return createSpecVersionProver({
        answerProject: (versions) =>
        {
          if (versions['geometry'] === failingVersion)
          {
            return machineError;
          }

          return versions['geometry'] === '3.0.0' ? specRefusedAnswer : specAcceptedAnswer;
        },
      });
    };
    const betweenProject = await createSpecBisectProject(answerFailing('2.1.0'));
    const endProject = await createSpecBisectProject(answerFailing('1.0.0'));

    const result = getSpecValue(await betweenProject.run(geometryAlone));

    expect(getFoundOutcome(result).culprits).toMatchObject([{
      leftOut: [{ version: '2.1.0', reason: { text: 'Docker refused.' } }],
    }]);
    expect(getSpecError(await endProject.run(geometryAlone))).toEqual(machineError);
    await expectNoWorkFolder(endProject);
  });

  it('proves a copy of the project and of each path dependency, which no edit during the run reaches', async () =>
  {
    const files = {
      'shapes/src/lib.rt': '// shapes\n',
      'other/shapes/src/lib.rt': '// other shapes\n',
      'app/bins/admin/src/main.rt': '// admin\n',
    };
    const provedTexts: Record<string, string>[] = [];
    const project = await createSpecBisectProject(
      createSpecVersionProver({
        answerProject: async (versions, run) =>
        {
          const ownCrates = run.project.crates.filter((crate) => crate.name !== 'geometry');
          const texts = await Promise.all(ownCrates.map(async (crate) =>
          {
            return [crate.name, await readFile(join(crate.folderPath, crate.rootFilePath), 'utf8')] as const;
          }));

          provedTexts.push(Object.fromEntries(texts));
          expect(run.project.programs.found.map((program) => program.name)).toEqual(['admin']);
          await writeFile(join(project.projectFolderPath, 'src/main.rt'), '// edited\n');
          await writeFile(join(project.projectFolderPath, '../shapes/src/lib.rt'), '// edited\n');

          return isGeometryBroken(versions) ? specRefusedAnswer : specAcceptedAnswer;
        },
      }),
      files,
    );

    const result = getSpecValue(
      await project.run({
        ...geometryAlone,
        dependencies: { forms: { path: '../other/shapes' }, shapes: { path: '../shapes' } },
        locals: {
          forms: { path: '../other/shapes', dependencies: {} },
          shapes: { path: '../shapes', dependencies: { geometry: '*' } },
        },
      }),
    );

    expect(getFoundOutcome(result).culprits).toMatchObject([{ packages: [{ firstBadVersion: '2.1.0' }] }]);
    expect(provedTexts).toHaveLength(4);
    expect(new Set(provedTexts.map((texts) => JSON.stringify(texts))).size).toBe(1);
    expect(provedTexts[0]).toEqual({ app: 'fn main() {}\n', forms: '// other shapes\n', shapes: '// shapes\n' });
  });

  it('hands each proof the faults of the programs of the project, which no copy of its sources shows', async () =>
  {
    const project = await createSpecBisectProject(
      createSpecVersionProver({
        answerProject: (_, run) =>
        {
          return run.project.programs.faults.length === 0 ? specAcceptedAnswer : specRefusedAnswer;
        },
      }),
      { 'app/bins/serve.rt': 'fn main() {}\n' },
    );

    const result = getSpecValue(await project.run(geometryAlone));

    expect(result.outcome).toEqual({ kind: 'project' });
    expect(project.proofSystem.proofRuns.map((run) => run.project.programs.faults)).toEqual([
      [expect.stringContaining('bins/serve.rt')],
      [expect.stringContaining('bins/serve.rt')],
    ]);
  });

  it('answers with the states so far where an interrupt ends a proof between the ends', async () =>
  {
    const interrupts: unknown[] = [];
    const proofSystem = createSpecVersionProver({
      answerProject: (versions, run) =>
      {
        if (proofSystem.proofRuns.length === 3)
        {
          interrupts.push(run.isInterrupted?.());
          interruptProcess();
          interrupts.push(run.isInterrupted?.());

          return machineError;
        }

        return isGeometryBroken(versions) ? specRefusedAnswer : specAcceptedAnswer;
      },
    });
    const project = await createSpecBisectProject(proofSystem);

    const result = getSpecValue(await project.run(geometryAmongThree));

    expect(result.outcome).toEqual({ kind: 'interrupted' });
    expect(result.states).toMatchObject([{ answer: 'refused' }, { answer: 'accepted' }]);
    expect(proofSystem.proofRuns).toHaveLength(3);
    expect(interrupts).toEqual([false, true]);
    await expectNoWorkFolder(project);
  });

  it('answers with no state where an interrupt ends the first proof', async () =>
  {
    const project = await createSpecBisectProject(proveBroken(isGeometryBroken));

    const result = getSpecValue(
      await project.run(geometryAlone, {
        onEvent: (event) =>
        {
          if (event.kind === 'activity' && event.label.startsWith('Proof 1 '))
          {
            interruptProcess();
          }
        },
      }),
    );

    expect(result).toMatchObject({ states: [], outcome: { kind: 'interrupted' } });
    expect(project.proofSystem.proofRuns).toHaveLength(1);
    await expectNoWorkFolder(project);
  });

  it('keeps the finding and the way back where an interrupt ends the comparison', async () =>
  {
    const proofSystem = createSpecVersionProver({
      answerProject: (versions) => isGeometryBroken(versions) ? specRefusedAnswer : specAcceptedAnswer,
      loadContracts: () =>
      {
        interruptProcess();

        return specEmptyContracts;
      },
    });
    const project = await createSpecBisectProject(proofSystem);

    const outcome = getFoundOutcome(getSpecValue(await project.run(geometryAlone)));

    expect(outcome).toMatchObject({
      culprits: [{
        packages: [{
          firstBadVersion: '2.1.0',
          comparison: { kind: 'not-compared', reason: INTERRUPTED_REASON },
        }],
      }],
      restore: { kind: 'command', command: 'bell add geometry@2.0.0' },
    });
    expect(proofSystem.contractsRuns.map((run) => getRootCrate(run.project).version)).toEqual(['2.1.0']);
    await expectNoWorkFolder(project);
  });

  it('starts nothing more where an interrupt comes while it looks for the way back', async () =>
  {
    const project = await createSpecBisectProject(proveBroken(isGeometryBroken));

    const outcome = getFoundOutcome(getSpecValue(
      await project.run(geometryAlone, {
        onEvent: (event) =>
        {
          if (event.kind === 'activity' && event.label === 'Looking for the way back')
          {
            interruptProcess();
          }
        },
      }),
    ));

    expect(outcome).toMatchObject({
      culprits: [{ packages: [{ comparison: { kind: 'not-compared', reason: INTERRUPTED_REASON } }] }],
      restore: { kind: 'unsettled', reason: INTERRUPTED_REASON },
    });
    expect(project.proofSystem.contractsRuns).toEqual([]);
    expect(project.events.at(-1)).toMatchObject({ label: 'Looking for the way back' });
  });

  it('keeps the finding where the way back and the comparison fail', async () =>
  {
    const documentError: BellError = { code: 'registry-unreachable', message: 'No answer.', fix: 'Try again.' };
    const project = await createSpecBisectProject(createSpecVersionProver({
      answerProject: (versions) => isGeometryBroken(versions) ? specRefusedAnswer : specAcceptedAnswer,
      loadContracts: () => ({ success: false, error: machineError }),
    }));
    let isRegistryGone = false;

    const outcome = getFoundOutcome(getSpecValue(
      await project.run(geometryAlone, {
        onEvent: (event) =>
        {
          if (event.kind === 'activity')
          {
            isRegistryGone = event.label === 'Looking for the way back';
          }
        },
        loadDocument: () => isRegistryGone ? { success: false, error: documentError } : null,
      }),
    ));

    expect(outcome).toMatchObject({
      culprits: [{
        packages: [{
          lastGoodVersion: '2.0.0',
          firstBadVersion: '2.1.0',
          comparison: { kind: 'not-compared', reason: 'Docker refused.' },
        }],
      }],
      restore: { kind: 'unsettled', reason: 'No answer.' },
    });
  });
});

describe('bisectProject offline', () =>
{
  it('finds the same with every version in the store, and sends no request', async () =>
  {
    const project = await createSpecBisectProject(proveBroken(isGeometryBroken));
    const onlineResult = getSpecValue(await project.run(geometryAmongThree));
    fakeRegistry.requests.splice(0);

    const result = getSpecValue(await project.run(geometryAmongThree, { isOffline: true }));

    expect(result).toEqual(onlineResult);
    expect(fakeRegistry.requests).toEqual([]);
  });

  it('names every document the store lacks in one error', async () =>
  {
    const project = await createSpecBisectProject(proveBroken(isGeometryBroken));

    const error = getSpecError(await project.run(geometryAmongThree, { isOffline: true }));

    expect(error.code).toBe('not-stored');
    expect(error.message).toContain(
      'does not hold the document of geometry, the document of json, and the document of parser.',
    );
  });

  it('names a version of an end the store lacks, and steps over one between', async () =>
  {
    const answers = { isBroken: false };
    const project = await createSpecBisectProject(
      proveBroken((versions) => answers.isBroken && isGeometryBroken(versions)),
    );
    const laterEarlier: SpecMoves = { ...geometryAlone, earlier: { geometry: '2.0.0' } };

    // The first run stores both of its ends, and no version between them.
    getSpecValue(await project.run(laterEarlier));
    answers.isBroken = true;

    const error = getSpecError(await project.run(geometryAlone, { isOffline: true }));
    const result = getSpecValue(await project.run(laterEarlier, { isOffline: true }));

    expect(error.code).toBe('not-stored');
    expect(error.message).toContain('does not hold the tarball of geometry@1.0.0.');
    expect(getFoundOutcome(result).culprits).toMatchObject([{
      packages: [{ lastGoodVersion: '2.0.0', firstBadVersion: '3.0.0' }],
      leftOut: [{
        version: '2.1.0',
        reason: { text: 'This run is offline, and this machine does not hold the tarball of geometry@2.1.0.' },
      }],
    }]);
  });
});
