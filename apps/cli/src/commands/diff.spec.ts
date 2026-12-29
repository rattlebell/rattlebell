import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { beforeEach, describe, expect, it } from 'vitest';

import type { OfferedFunction } from '@rattlebell/contract/contracts-document';
import type { ProjectManifest } from '@rattlebell/contract/manifest';
import type { SpecPackageVersionParams } from '@rattlebell/contract/package-document.fixtures';

import type { CommandContext } from '../command.ts';
import type { SpecBellRun } from '../testing/bell-run.ts';
import type { SpecProofSystem } from '../testing/proof-system.ts';
import type { DiffResult } from './diff.ts';

import { buildJsonAnswer, fakeRegistry } from '@rattlebell/contract/client.fixtures';
import { SPEC_PIN } from '@rattlebell/contract/compilers.fixtures';
import {
  buildSpecPackageDocumentFromVersions,
  buildSpecPackageVersion,
  specCompiler,
} from '@rattlebell/contract/package-document.fixtures';
import { versionSchema } from '@rattlebell/contract/versions';

import { saveManifest } from '../lib/project.ts';
import { buildSpecClause, buildSpecFunction } from '../resolve/contracts/contracts.fixtures.ts';
import { getSpecValue } from '../testing/bell-result.ts';
import { runSpecBellInContext } from '../testing/command-run.ts';
import { specListedRelease } from '../testing/compiler-release.ts';
import { toSpecName } from '../testing/dependency-commands.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import { createSpecMachine } from '../testing/locked-project.ts';
import { buildSpecCrateManifest } from '../testing/project-crates.ts';
import { createSpecProofSystem } from '../testing/proof-system.ts';
import { buildSpecDocumentRoute, serveSpecArchives, serveSpecToolchainList } from '../testing/served-answers.ts';
import { serveSpecTarball } from '../testing/tarballs.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { diffCommand } from './diff.ts';
import { installCommand } from './install.ts';

const SHAPES_ROUTE = buildSpecDocumentRoute('acme__shapes');

const YANKED_FIELDS = { yank: { yankedAt: '2025-12-31T00:00:00.000Z', message: 'It leaks.' } };

const scale = buildSpecFunction('acme__shapes::scale');
const guardedScale = buildSpecFunction('acme__shapes::scale', { clauses: [buildSpecClause('requires', 'n > 0')] });
const looseScale = buildSpecFunction('acme__shapes::scale', { clauses: [buildSpecClause('ensures', 'result ≡ 1')] });
const otherScale = buildSpecFunction('acme__shapes::scale', { clauses: [buildSpecClause('ensures', 'result ≡ 2')] });
const area = buildSpecFunction('acme__shapes::area');

// What the compiler of the spec reads in each version of acme__shapes.
type SpecContracts = Record<string, OfferedFunction[]>;

const buildSpecShapesManifest = (version: string): ProjectManifest =>
{
  return buildSpecCrateManifest({ name: 'acme__shapes', version: version, root: 'src/lib.rt', rattle: SPEC_PIN });
};

const serveSpecShapes = (versions: Record<string, Pick<SpecPackageVersionParams, 'yank'>>): void =>
{
  const document = buildSpecPackageDocumentFromVersions({
    name: 'acme__shapes',
    versions: Object.entries(versions).map(([version, fields]) =>
    {
      const served = serveSpecTarball({
        manifest: buildSpecShapesManifest(version),
        files: { 'src/lib.rt': `// ${version}\n` },
      });

      return buildSpecPackageVersion({ publishedAt: '2025-01-01T00:00:00.000Z', ...fields, ...served });
    }),
  });

  fakeRegistry.answerRoute(SHAPES_ROUTE, [buildJsonAnswer(200, document)]);
};

type SpecDiffMachine = {
  context: CommandContext;
  proofSystem: SpecProofSystem;
  runDiff: (argv: string[]) => Promise<SpecBellRun>;
};

const createSpecDiffMachine = async (contracts: SpecContracts, cwd: string): Promise<SpecDiffMachine> =>
{
  const machine = await createSpecMachine({ cwd: cwd });
  const proofSystem = createSpecProofSystem({
    loadContracts: (run) =>
    {
      const functions = contracts[run.project.crates.at(-1)?.version ?? ''];

      return functions === undefined
        ? Promise.reject(new Error('The spec states no contracts for this version.'))
        : Promise.resolve({ success: true, value: { kind: 'loaded', functions: functions, types: [] } });
    },
  });
  const context = {
    ...machine.buildContext({ isOffline: false }),
    buildProofSystem: proofSystem.buildProofSystem,
  };

  return {
    context: context,
    proofSystem: proofSystem,
    runDiff: (argv) => runSpecBellInContext(context, ['diff', ...argv]),
  };
};

const createSpecProjectFolder = async (manifest: ProjectManifest): Promise<string> =>
{
  const folderPath = await createTemporaryFolder();

  await mkdir(join(folderPath, 'src'));
  await writeFile(join(folderPath, 'src', 'lib.rt'), 'pub fn scale() {}\n');
  getSpecValue(await saveManifest({ folderPath: folderPath, manifest: manifest }));

  return folderPath;
};

const parseResult = (run: SpecBellRun): unknown =>
{
  return (JSON.parse(run.stdout) as { result: unknown; }).result;
};

beforeEach(() =>
{
  fakeRegistry.reset();
  serveSpecToolchainList([specListedRelease]);
  serveSpecArchives(specListedRelease);
});

describe('bell diff of two published versions', () =>
{
  it.each([
    { title: 'a function is gone', after: [], tiers: ['breaking'], exitStatus: 2 },
    { title: 'a function asks for more', after: [guardedScale], tiers: ['weaker'], exitStatus: 2 },
    { title: 'the texts do not tell', after: [otherScale], tiers: ['unknown'], exitStatus: 3 },
    { title: 'a function came', after: [looseScale, area], tiers: ['added'], exitStatus: 0 },
    { title: 'nothing changed', after: [looseScale], tiers: [], exitStatus: 0 },
  ])('exits with $exitStatus for --fail-on-weaker alone where $title', async (testCase) =>
  {
    serveSpecShapes({ '1.0.0': {}, '1.1.0': {} });
    const before = testCase.tiers[0] === 'weaker' ? [scale] : [looseScale];
    const machine = await createSpecDiffMachine({ '1.0.0': before, '1.1.0': testCase.after }, '/nowhere');
    const argv = ['@acme/shapes@1.0.0', '@acme/shapes@1.1.0', '--json'];

    const run = await machine.runDiff(argv);
    const failingRun = await machine.runDiff([...argv, '--fail-on-weaker']);

    expect(run.exitStatus).toBe(0);
    expect(parseResult(run)).toMatchObject({
      kind: 'compared',
      name: 'acme__shapes',
      before: { version: '1.0.0', compiler: specCompiler, origin: 'version-build' },
      after: { version: '1.1.0', compiler: specCompiler, origin: 'version-build' },
      changes: testCase.tiers.map((tier) => expect.objectContaining({ tier: tier }) as unknown),
      versionRaise: null,
      failsOnWeaker: false,
    });
    expect(failingRun.exitStatus).toBe(testCase.exitStatus);
    expect(parseResult(failingRun)).toMatchObject({ failsOnWeaker: true });
  });

  it('takes the newest version that is not yanked for the later one', async () =>
  {
    serveSpecShapes({ '1.0.0': {}, '1.1.0': {}, '1.2.0': YANKED_FIELDS });
    const machine = await createSpecDiffMachine({ '1.0.0': [scale], '1.1.0': [scale] }, '/nowhere');

    const run = await machine.runDiff(['@acme/shapes@1.0.0', '--json']);

    expect(parseResult(run)).toMatchObject({ before: { version: '1.0.0' }, after: { version: '1.1.0' } });
  });

  it('asks for the later version where none counts as the newest, and still compares a yanked one', async () =>
  {
    serveSpecShapes({ '1.0.0': YANKED_FIELDS, '1.1.0': YANKED_FIELDS });
    const machine = await createSpecDiffMachine({ '1.0.0': [scale], '1.1.0': [scale] }, '/nowhere');

    const refusedRun = await machine.runDiff(['@acme/shapes@1.0.0', '--json']);
    const run = await machine.runDiff(['@acme/shapes@1.0.0', '@acme/shapes@1.1.0', '--json']);

    expect(refusedRun.exitStatus).toBe(1);
    expect(JSON.parse(refusedRun.stdout)).toMatchObject({
      error: {
        code: 'version-unsatisfied',
        fix: expect.stringContaining('`bell diff @acme/shapes@1.0.0 @acme/shapes@<version>`') as unknown,
      },
    });
    expect(run.exitStatus).toBe(0);
  });

  it('refuses a version without its package, and downloads nothing for it', async () =>
  {
    const machine = await createSpecDiffMachine({}, '/nowhere');

    const run = await machine.runDiff(['@acme/shapes', '--json']);

    expect(run.exitStatus).toBe(1);
    expect(fakeRegistry.requests).toEqual([]);
  });
});

describe('bell diff of a project', () =>
{
  const runInstalledDiff = async (params: { projectVersion: string; contracts: SpecContracts; }): Promise<unknown> =>
  {
    const folderPath = await createSpecProjectFolder(buildSpecShapesManifest(params.projectVersion));
    const machine = await createSpecDiffMachine(params.contracts, folderPath);

    getSpecValue(await installCommand.run({ options: { 'frozen-lockfile': null }, positionals: [] }, machine.context));

    const run = await machine.runDiff(['--json']);

    expect(run.exitStatus).toBe(0);

    return parseResult(run);
  };

  it('compares it with its newest published version, and names the raise its changes ask for', async () =>
  {
    serveSpecShapes({ '1.0.0': {}, '1.1.0': {} });

    expect(await runInstalledDiff({ projectVersion: '1.1.1', contracts: { '1.1.0': [scale], '1.1.1': [] } }))
      .toMatchObject({
        kind: 'compared',
        before: { version: '1.1.0', origin: 'version-build' },
        after: { version: '1.1.1', origin: 'project-build' },
        changes: [{ tier: 'breaking', path: 'acme__shapes::scale' }],
        versionRaise: {
          least: { level: 'major', version: '2.0.0', isReached: false },
          most: { level: 'major', version: '2.0.0', isReached: false },
        },
      });
  });

  it('answers the fault of the project before it downloads the published version', async () =>
  {
    serveSpecShapes({ '1.0.0': {} });
    const folderPath = await createSpecProjectFolder(buildSpecShapesManifest('1.1.0'));
    const machine = await createSpecDiffMachine({}, folderPath);

    const run = await machine.runDiff(['--json']);

    expect(run.exitStatus).toBe(1);
    expect(fakeRegistry.requests.map((request) => request.path)).toEqual(['/api/v1/packages/acme__shapes/document']);
  });

  const notFoundError = { code: 'not-found', message: 'No package acme__shapes.', fix: 'Check the name.' };

  it.each([
    { title: 'was never published', isPublished: false, isPrivate: false, requestCount: 1 },
    { title: 'has yanked versions alone', isPublished: true, isPrivate: false, requestCount: 1 },
    { title: 'is private', isPublished: true, isPrivate: true, requestCount: 0 },
  ])('has nothing to compare where the package $title, also with --fail-on-weaker', async (testCase) =>
  {
    if (testCase.isPublished)
    {
      serveSpecShapes({ '1.0.0': YANKED_FIELDS });
    }
    else
    {
      fakeRegistry.answerRoute(SHAPES_ROUTE, [buildJsonAnswer(404, notFoundError)]);
    }

    const folderPath = await createSpecProjectFolder({
      ...buildSpecShapesManifest('1.0.0'),
      private: testCase.isPrivate,
    });
    const machine = await createSpecDiffMachine({}, folderPath);

    const run = await machine.runDiff(['--json', '--fail-on-weaker']);

    expect(run.exitStatus).toBe(0);
    expect(parseResult(run)).toEqual({ kind: 'no-published-version', name: 'acme__shapes', version: '1.0.0' });
    expect(fakeRegistry.requests).toHaveLength(testCase.requestCount);
    expect(machine.proofSystem.starts).toEqual([]);
  });
});

describe('the output of diffCommand', () =>
{
  type VersionRaise = NonNullable<Extract<DiffResult, { kind: 'compared'; }>['versionRaise']>;

  const patch = { level: 'patch', version: versionSchema.parse('1.0.1'), isReached: false } as const;
  const major = { level: 'major', version: versionSchema.parse('2.0.0'), isReached: false } as const;

  const buildResult = (versionRaise: VersionRaise | null): DiffResult =>
  {
    return {
      kind: 'compared',
      name: toSpecName('acme__shapes'),
      before: { version: versionSchema.parse('1.0.0'), compiler: specCompiler, origin: 'version-build' },
      after: { version: versionSchema.parse('1.0.0'), compiler: specCompiler, origin: 'project-build' },
      changes: [],
      unchangedFunctionCount: 2,
      unchangedTypeCount: 1,
      versionRaise: versionRaise,
      failsOnWeaker: false,
    };
  };

  it('names both versions', () =>
  {
    const drawn = drawSpecResult(diffCommand, buildResult(null)).plain;

    expect(drawn).toContain('@acme/shapes 1.0.0 changes no contract of 1.0.0\n');
    expect(drawn).not.toContain('raise');
  });

  it.each([
    {
      title: 'one raise',
      raise: { least: major, most: major },
      text: 'The next version takes a major raise, to 2.0.0\n',
      commands: ['b version 2.0.0'],
    },
    {
      title: 'two raises where a change is unknown',
      raise: { least: patch, most: major },
      text:
        'The next version takes a patch raise, to 1.0.1, but where an unknown change breaks callers, a major raise, to 2.0.0\n',
      commands: ['b version 1.0.1', 'b version 2.0.0'],
    },
    {
      title: 'the raise an unknown change can still ask for',
      raise: { least: { ...patch, isReached: true }, most: major },
      text:
        'Version 1.0.0 is raised far enough, but where an unknown change breaks callers, it takes a major raise, to 2.0.0\n',
      commands: ['b version 2.0.0'],
    },
    {
      title: 'that the version is raised already',
      raise: { least: { ...patch, isReached: true }, most: { ...major, isReached: true } },
      text: 'Version 1.0.0 is raised far enough for these changes\n',
      commands: [],
    },
    {
      title: 'a raise no version is left for',
      raise: { least: { ...major, version: null }, most: { ...major, version: null } },
      text: 'The next version takes a major raise, past the largest number a version holds\n',
      commands: [],
    },
  ])('says of a project $title', (testCase) =>
  {
    const { plain, person } = drawSpecResult(diffCommand, buildResult(testCase.raise));

    expect(plain).toContain('The project changes no contract of @acme/shapes 1.0.0\n');
    expect(plain).toContain(testCase.text);
    expect([...person.matchAll(/b version \S+/gu)].map(([command]) => command)).toEqual(testCase.commands);
  });

  it('says of a project without a published version that nothing stands against it', () =>
  {
    const result: DiffResult = {
      kind: 'no-published-version',
      name: toSpecName('acme__shapes'),
      version: versionSchema.parse('1.0.0'),
    };

    expect(drawSpecResult(diffCommand, result).plain)
      .toBe('@acme/shapes has no published version, so there is nothing to compare the project with\n');
  });
});
