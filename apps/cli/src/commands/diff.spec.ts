import { readFile, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';

import { beforeEach, describe, expect, it } from 'vitest';

import type { OfferedFunction } from '@rattlebell/contract/contracts-document';
import type { ProjectManifest } from '@rattlebell/contract/manifest';
import type { VersionRaise } from '@rattlebell/contracts-comparison/version-raise';

import type { CommandContext } from '../command.ts';
import type { SpecBellRun } from '../testing/bell-run.ts';
import type { SpecProofSystem } from '../testing/proof-system.ts';
import type { SpecRelease } from '../testing/tarballs.ts';
import type { DiffResult } from './diff.ts';

import { buildJsonAnswer, fakeRegistry } from '@rattlebell/contract/client.fixtures';
import { SPEC_PIN } from '@rattlebell/contract/compilers.fixtures';
import {
  buildSpecClause,
  buildSpecContracts,
  buildSpecFunction,
} from '@rattlebell/contract/contracts-document.fixtures';
import { parseJsonText } from '@rattlebell/contract/json-text';
import { specCompiler } from '@rattlebell/contract/package-document.fixtures';
import { versionSchema } from '@rattlebell/contract/versions';
import { escapeWorkflowProperty } from '@rattlebell/contract/workflow-annotation';
import { buildSpecSourcesRejected } from '@rattlebell/proof-system/rejected-sources.fixtures';

import { getSpecValue } from '../testing/bell-result.ts';
import { getSpecRunError, getSpecRunResult, runSpecBell } from '../testing/bell-run.ts';
import { runSpecBellInContext } from '../testing/command-run.ts';
import { specListedRelease } from '../testing/compiler-release.ts';
import { serveSpecContracts } from '../testing/contracts.ts';
import { toSpecName } from '../testing/dependency-commands.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import { createSpecMachine, createSpecProjectFolder } from '../testing/locked-project.ts';
import { buildSpecCrateManifest } from '../testing/project-crates.ts';
import { createSpecProofSystem } from '../testing/proof-system.ts';
import { SPEC_YANK } from '../testing/published-programs.ts';
import {
  buildSpecDocumentRoute,
  serveSpecArchives,
  serveSpecReleases,
  serveSpecToolchainList,
} from '../testing/served-answers.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { diffCommand } from './diff.ts';
import { commands } from './index.ts';
import { installCommand } from './install.ts';

const SHAPES_ROUTE = buildSpecDocumentRoute('acme__shapes');

const scale = buildSpecFunction('acme__shapes::scale');
const guardedScale = buildSpecFunction('acme__shapes::scale', { clauses: [buildSpecClause('requires', 'n > 0')] });
const looseScale = buildSpecFunction('acme__shapes::scale', { clauses: [buildSpecClause('ensures', 'result ≡ 1')] });
const otherScale = buildSpecFunction('acme__shapes::scale', { clauses: [buildSpecClause('ensures', 'result ≡ 2')] });
const area = buildSpecFunction('acme__shapes::area');

// What the compiler of the spec reads in each version of acme__shapes.
type SpecContracts = Record<string, OfferedFunction[] | 'rejected'>;

const buildSpecShapesManifest = (version: string): ProjectManifest =>
{
  return buildSpecCrateManifest({ name: 'acme__shapes', version: version, root: 'src/lib.rt', rattle: SPEC_PIN });
};

const serveSpecShapes = (versions: Record<string, Pick<SpecRelease, 'platform' | 'yank'>>): void =>
{
  serveSpecReleases(
    'acme__shapes',
    Object.entries(versions).map(([version, fields]) => ({ version: version, ...fields })),
  );
};

type SpecDiffMachine = {
  context: CommandContext;
  proofSystem: SpecProofSystem;
  runDiff: (argv: string[]) => Promise<SpecBellRun>;
};

const createSpecDiffMachine = async (contracts: SpecContracts, cwd: string): Promise<SpecDiffMachine> =>
{
  const proofSystem = createSpecProofSystem({
    loadContracts: (run) =>
    {
      const functions = contracts[run.project.crates.at(-1)?.version ?? ''];

      if (functions === undefined)
      {
        return Promise.reject(new Error('The spec states no contracts for this version.'));
      }

      return Promise.resolve(
        functions === 'rejected'
          ? buildSpecSourcesRejected({ crateName: 'acme__shapes', message: 'expected `;`' })
          : { success: true, value: { kind: 'loaded', functions: functions, types: [] } },
      );
    },
  });
  const machine = await createSpecMachine({ cwd: cwd, proofSystem: proofSystem });
  const context = machine.buildContext({ isOffline: false });

  return {
    context: context,
    proofSystem: proofSystem,
    runDiff: (argv) => runSpecBellInContext(context, ['diff', ...argv]),
  };
};

beforeEach(() =>
{
  fakeRegistry.reset();
  serveSpecToolchainList([specListedRelease]);
  serveSpecArchives(specListedRelease);
});

const annotationFile = (folder: string): string =>
{
  return escapeWorkflowProperty(join(folder, 'src/lib.rt'));
};

const runDiffOnActions = (context: CommandContext, args: string[]): Promise<SpecBellRun> =>
{
  return runSpecBell({
    argv: ['diff', ...args],
    env: { GITHUB_ACTIONS: 'true' },
    commandEntries: commands,
    buildContext: ({ report }) => Promise.resolve({ success: true, value: { ...context, report: report } }),
  });
};

describe('bell diff of two published versions', () =>
{
  it('saves an unknown change between releases without attributing it to a local file', async () =>
  {
    serveSpecShapes({ '1.0.0': {}, '1.1.0': {} });
    const folder = await createTemporaryFolder();
    const machine = await createSpecDiffMachine({ '1.0.0': [looseScale], '1.1.0': [otherScale] }, folder);
    const run = await machine.runDiff([
      '@acme/shapes@1.0.0',
      '@acme/shapes@1.1.0',
      '--fail-on-weaker',
      '--sarif',
      'release.sarif',
    ]);

    expect(run.exitStatus).toBe(3);
    expect(run.stdout).toContain('Wrote the SARIF report');
    expect(parseJsonText(await readFile(join(folder, 'release.sarif'), 'utf8'))).toMatchObject({
      runs: [{
        properties: { compared: true, changes: 1, exitStatus: 3 },
        results: [{ ruleId: 'unknown-contract-change', level: 'error', locations: [] }],
      }],
    });
  });

  it.each([['--overwrite'], ['--sarif=']])('rejects invalid report options %s before lookup', async (arg) =>
  {
    const machine = await createSpecDiffMachine({}, '/nowhere');
    const run = await machine.runDiff(['@acme/shapes@1.0.0', '--json', arg]);

    expect(getSpecRunError(run).code).toBe('invalid-request');
    expect(fakeRegistry.requests).toEqual([]);
    expect(machine.proofSystem.starts).toEqual([]);
  });

  it('keeps an unknown change between two published versions off the files of the workspace', async () =>
  {
    serveSpecShapes({ '1.0.0': {}, '1.1.0': {} });
    const machine = await createSpecDiffMachine({ '1.0.0': [looseScale], '1.1.0': [otherScale] }, '/nowhere');
    const run = await runDiffOnActions(machine.context, [
      '@acme/shapes@1.0.0',
      '@acme/shapes@1.1.0',
      '--fail-on-weaker',
      '--plain',
    ]);

    expect(run.exitStatus).toBe(3);
    expect(run.stderr).toContain('::error title=Unknown');
    expect(run.stderr).toContain('acme__shapes::scale');
    expect(run.stderr).not.toContain('::error file=');
  });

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
    expect(getSpecRunResult<DiffResult>(run)).toMatchObject({
      kind: 'compared',
      name: 'acme__shapes',
      before: { version: '1.0.0', compiler: specCompiler, origin: 'version-build' },
      after: { version: '1.1.0', compiler: specCompiler, origin: 'version-build' },
      changes: testCase.tiers.map((tier) => expect.objectContaining({ tier: tier }) as unknown),
      versionRaise: null,
      failsOnWeaker: false,
    });
    expect(failingRun.exitStatus).toBe(testCase.exitStatus);
    expect(getSpecRunResult<DiffResult>(failingRun)).toMatchObject({ failsOnWeaker: true });
  });

  it('compares a document of the registry with one built on this machine', async () =>
  {
    serveSpecShapes({ '1.0.0': {}, '1.1.0': {} });
    serveSpecContracts({ name: 'acme__shapes', version: '1.0.0' }, buildSpecContracts({ functions: [looseScale] }));
    const machine = await createSpecDiffMachine({ '1.1.0': [looseScale, area] }, '/nowhere');

    const run = await machine.runDiff(['@acme/shapes@1.0.0', '@acme/shapes@1.1.0', '--json']);

    expect(getSpecRunResult<DiffResult>(run)).toMatchObject({
      before: { version: '1.0.0', origin: 'registry' },
      after: { version: '1.1.0', origin: 'version-build' },
      changes: [{ tier: 'added', path: 'acme__shapes::area' }],
    });
  });

  it('takes the newest version that is not yanked for the later one', async () =>
  {
    serveSpecShapes({ '1.0.0': {}, '1.1.0': {}, '1.2.0': { yank: SPEC_YANK } });
    const machine = await createSpecDiffMachine({ '1.0.0': [scale], '1.1.0': [scale] }, '/nowhere');

    const run = await machine.runDiff(['@acme/shapes@1.0.0', '--json']);

    expect(getSpecRunResult<DiffResult>(run)).toMatchObject({
      before: { version: '1.0.0' },
      after: { version: '1.1.0' },
    });
  });

  it('asks for the later version where none counts as the newest, and still compares a yanked one', async () =>
  {
    serveSpecShapes({ '1.0.0': { yank: SPEC_YANK }, '1.1.0': { yank: SPEC_YANK } });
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

  it.each<{ title: string; pending: string; fix: string; }>([
    {
      title: 'the version the person named',
      pending: '1.0.0',
      fix:
        'Name another version of @acme/shapes, one the platform proved; `bell info @acme/shapes` shows the check of each.',
    },
    {
      title: 'the newest one, which the person did not name',
      pending: '1.1.0',
      fix:
        'Name the later version too, one the platform proved, as `bell diff @acme/shapes@1.0.0 @acme/shapes@<version>` does; `bell info @acme/shapes` shows the check of each.',
    },
  ])('says how to go on where the platform did not accept $title', async (testCase) =>
  {
    serveSpecShapes({ '1.0.0': {}, '1.1.0': {}, [testCase.pending]: { platform: 'pending' } });
    const machine = await createSpecDiffMachine({ '1.0.0': [scale], '1.1.0': [scale] }, '/nowhere');

    expect(getSpecRunError(await machine.runDiff(['@acme/shapes@1.0.0', '--json'])))
      .toMatchObject({ code: 'version-not-accepted', fix: testCase.fix });
  });

  it.each([
    {
      title: 'the version the person named',
      rejected: '1.0.0',
      way: 'Run `bell diff` with another version of @acme/shapes',
    },
    {
      title: 'the newest one',
      rejected: '1.1.0',
      way: 'Name another later version, as `bell diff @acme/shapes@1.0.0 @acme/shapes@<version>` does',
    },
  ])('says how to go on where the compiler rejects the source of $title', async (testCase) =>
  {
    serveSpecShapes({ '1.0.0': {}, '1.1.0': {} });
    const contracts: SpecContracts = { '1.0.0': [scale], '1.1.0': [scale], [testCase.rejected]: 'rejected' };
    const machine = await createSpecDiffMachine(contracts, '/nowhere');

    const error = getSpecRunError(await machine.runDiff(['@acme/shapes@1.0.0', '--json']));

    expect(error.code).toBe('build-failed');
    expect(error.fix).toContain(`${testCase.way}, or read the contracts in the source of this one`);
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
  const runInstalledDiff = async (params: {
    projectVersion: string;
    contracts: SpecContracts;
    args?: string[];
  }): Promise<SpecBellRun> =>
  {
    const folderPath = await createSpecProjectFolder(buildSpecShapesManifest(params.projectVersion));
    const machine = await createSpecDiffMachine(params.contracts, folderPath);

    getSpecValue(await installCommand.run({ options: { 'frozen-lockfile': null }, positionals: [] }, machine.context));

    return machine.runDiff([...(params.args ?? []), '--json']);
  };

  it('compares it with its newest published version, and names the raise its changes ask for', async () =>
  {
    serveSpecShapes({ '1.0.0': {}, '1.1.0': {} });

    const run = await runInstalledDiff({ projectVersion: '1.1.1', contracts: { '1.1.0': [scale], '1.1.1': [] } });

    expect(run.exitStatus).toBe(0);
    expect(getSpecRunResult<DiffResult>(run)).toMatchObject({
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

  it('compares the project with a chosen release even when a newer one is waiting for its check', async () =>
  {
    serveSpecShapes({ '1.0.0': {}, '1.1.0': { platform: 'pending' } });
    const folder = await createSpecProjectFolder(buildSpecShapesManifest('1.2.0'));
    const machine = await createSpecDiffMachine({ '1.0.0': [scale], '1.2.0': [guardedScale] }, join(folder, 'src'));

    getSpecValue(await installCommand.run({ options: { 'frozen-lockfile': null }, positionals: [] }, machine.context));

    const args = ['--against-version', '1.0.0', '--fail-on-weaker'];
    const run = await machine.runDiff([...args, '--json']);

    expect(run.exitStatus).toBe(2);
    expect(getSpecRunResult<DiffResult>(run)).toMatchObject({
      kind: 'compared',
      before: { origin: 'version-build', version: '1.0.0' },
      after: { origin: 'project-build', version: '1.2.0' },
      changes: [{ tier: 'weaker', path: 'acme__shapes::scale' }],
      projectFolders: { before: null, after: folder },
      versionRaise: null,
    });

    const text = await runDiffOnActions(machine.context, [...args, '--plain']);

    expect(text.exitStatus).toBe(2);
    expect(text.stdout).toContain('The project promises less than @acme/shapes 1.0.0');
    expect(text.stdout).not.toContain('raise');
    expect(text.stderr).toContain(`::error file=${annotationFile(folder)},line=1,col=1,title=`);
  });

  it('compares a registry document with edits on disk before the project version changes', async () =>
  {
    serveSpecContracts({ name: 'acme__shapes', version: '1.0.0' }, buildSpecContracts({ functions: [looseScale] }));
    const run = await runInstalledDiff({
      projectVersion: '1.0.0',
      contracts: { '1.0.0': [looseScale, area] },
      args: ['--against-version', '1.0.0'],
    });

    expect(getSpecRunResult<DiffResult>(run)).toMatchObject({
      kind: 'compared',
      before: { origin: 'registry', version: '1.0.0' },
      after: { origin: 'project-build', version: '1.0.0' },
      changes: [{ tier: 'added', path: 'acme__shapes::area' }],
      versionRaise: null,
    });
    expect(fakeRegistry.requests.map((request) => request.path)).not.toContain(
      '/api/v1/packages/acme__shapes/document',
    );
  });

  it('takes an explicitly named yanked release even when the project version is lower', async () =>
  {
    serveSpecShapes({ '1.0.0': {}, '1.3.0': { yank: SPEC_YANK } });
    const run = await runInstalledDiff({
      projectVersion: '1.2.0',
      contracts: { '1.3.0': [looseScale], '1.2.0': [otherScale] },
      args: ['--against-version=1.3.0', '--fail-on-weaker'],
    });

    expect(run.exitStatus).toBe(3);
    expect(getSpecRunResult<DiffResult>(run)).toMatchObject({
      before: { version: '1.3.0' },
      after: { version: '1.2.0' },
      versionRaise: null,
    });
  });

  it('never substitutes the newest release for a named version still under review', async () =>
  {
    serveSpecShapes({ '1.0.0': { platform: 'pending' }, '1.1.0': {} });

    const run = await runInstalledDiff({
      projectVersion: '1.2.0',
      contracts: { '1.2.0': [scale] },
      args: ['--against-version', '1.0.0'],
    });

    expect(getSpecRunError(run).code).toBe('version-not-accepted');
  });

  it('keeps the name of a private project off the registry with an explicit release too', async () =>
  {
    const folder = await createSpecProjectFolder({ ...buildSpecShapesManifest('1.0.0'), private: true });
    const machine = await createSpecDiffMachine({}, folder);
    const run = await machine.runDiff(['--json', '--against-version', '1.1.0']);

    expect(getSpecRunError(run).message).toContain('private');
    expect(fakeRegistry.requests).toEqual([]);
    expect(machine.proofSystem.starts).toEqual([]);
  });

  it.each([
    { args: ['--against-version', '^1.0.0'] },
    { args: ['--against-version', 'acme__shapes@1.2.3'] },
    { args: ['--against-version', '1.2.3', '--against', '../base'] },
    { args: ['--against-version', '1.2.3', '@acme/shapes@1.0.0'] },
    { args: ['--against-version', ''] },
  ])('refuses $args before loading a package', async ({ args }) =>
  {
    const machine = await createSpecDiffMachine({}, '/nowhere');
    const run = await machine.runDiff([...args, '--json']);

    expect(getSpecRunError(run).code).toBe('invalid-request');
    expect(fakeRegistry.requests).toEqual([]);
    expect(machine.proofSystem.starts).toEqual([]);
  });

  it('offers another comparison while the newest version waits for its check', async () =>
  {
    serveSpecShapes({ '1.0.0': {}, '1.1.0': { platform: 'pending' } });

    const error = getSpecRunError(await runInstalledDiff({ projectVersion: '1.1.1', contracts: { '1.1.1': [scale] } }));

    expect(error.code).toBe('version-not-accepted');
    expect(error.fix).not.toContain('Name another version');
    expect(error.fix).toBe(
      'Wait for @acme/shapes 1.1.0 to pass or choose an accepted version with `bell diff --against-version <version>`. `bell info @acme/shapes` shows the check of each.',
    );
  });

  it('names what helps where the compiler rejects the source of the newest version', async () =>
  {
    serveSpecShapes({ '1.1.0': {} });

    const error = getSpecRunError(
      await runInstalledDiff({ projectVersion: '1.1.1', contracts: { '1.1.0': 'rejected', '1.1.1': [scale] } }),
    );

    expect(error.code).toBe('build-failed');
    expect(error.fix).toMatch(
      /^Compare the project with another release using `bell diff --against-version <version>`, or read the contracts in the source of this one, which is unpacked at \S+\.$/u,
    );
  });

  it('links changes from the latest published version to the current project root', async () =>
  {
    serveSpecShapes({ '1.0.0': {} });
    const folder = await createSpecProjectFolder(buildSpecShapesManifest('1.1.0'));
    const machine = await createSpecDiffMachine({ '1.0.0': [scale], '1.1.0': [guardedScale] }, join(folder, 'src'));

    getSpecValue(await installCommand.run({ options: { 'frozen-lockfile': null }, positionals: [] }, machine.context));

    const run = await runDiffOnActions(machine.context, ['--plain']);
    const file = annotationFile(folder);

    expect(run.exitStatus).toBe(0);
    expect(run.stderr).toContain(`::warning file=${file},line=1,col=1,title=`);
    expect(getSpecRunResult<DiffResult>(await machine.runDiff(['--json']))).toMatchObject({
      projectFolders: { before: null, after: folder },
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
      serveSpecShapes({ '1.0.0': { yank: SPEC_YANK } });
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
    expect(getSpecRunResult<DiffResult>(run)).toEqual({
      kind: 'no-published-version',
      name: 'acme__shapes',
      version: '1.0.0',
    });
    expect(fakeRegistry.requests).toHaveLength(testCase.requestCount);
    expect(machine.proofSystem.starts).toEqual([]);
  });
});

describe('bell diff of two projects', () =>
{
  const setUpPair = async (contracts: SpecContracts) =>
  {
    const before = await createSpecProjectFolder({ ...buildSpecShapesManifest('1.1.0'), private: true });
    const after = await createSpecProjectFolder({ ...buildSpecShapesManifest('1.0.0'), private: true });
    const machine = await createSpecDiffMachine(contracts, join(after, 'src'));

    for (const folder of [after, before])
    {
      getSpecValue(
        await installCommand.run(
          { options: { 'frozen-lockfile': null }, positionals: [] },
          { ...machine.context, cwd: folder },
        ),
      );
    }

    return { before: before, after: after, machine: machine };
  };

  it.each([
    { before: [scale], after: [], tiers: ['breaking'], status: 2 },
    { before: [scale], after: [guardedScale], tiers: ['weaker'], status: 2 },
    { before: [looseScale], after: [otherScale], tiers: ['unknown'], status: 3 },
    { before: [scale], after: [scale], tiers: [], status: 0 },
  ])('compares in the requested direction and exits with $status for $tiers', async (testCase) =>
  {
    const { before, after, machine } = await setUpPair({ '1.1.0': testCase.before, '1.0.0': testCase.after });
    const args = ['--against', relative(machine.context.cwd, before), '--json'];
    const normal = await machine.runDiff(args);
    const strict = await machine.runDiff([...args, '--fail-on-weaker']);

    expect(normal.exitStatus).toBe(0);
    expect(strict.exitStatus).toBe(testCase.status);
    expect(getSpecRunResult<DiffResult>(strict)).toMatchObject({
      kind: 'compared',
      name: 'acme__shapes',
      projectFolders: { before: before, after: after },
      before: { origin: 'project-build', version: '1.1.0' },
      after: { origin: 'project-build', version: '1.0.0' },
      changes: testCase.tiers.map((tier) => ({ tier: tier })),
      versionRaise: null,
      failsOnWeaker: true,
    });
    expect(fakeRegistry.requests.some((request) => request.path.includes('acme__shapes'))).toBe(false);
  });

  it.each([
    { options: [], level: 'warning', status: 0 },
    { options: ['--fail-on-weaker'], level: 'error', status: 2 },
  ])('reports only changes that need review, at level $level', async ({ options, level, status }) =>
  {
    const { before, after, machine } = await setUpPair({ '1.1.0': [scale], '1.0.0': [guardedScale, area] });
    const report = join(after, 'src', 'reports', 'contract changes.sarif');
    const args = ['--against', before, '--json', ...options];
    const direct = await machine.runDiff(args);
    const run = await runDiffOnActions(machine.context, [...args, '--sarif', 'reports/contract changes.sarif']);

    expect(run.exitStatus).toBe(status);
    expect(run.stderr).not.toContain('::' + level);
    expect(getSpecRunResult<DiffResult>(run)).toEqual({ ...getSpecRunResult<DiffResult>(direct), sarifFile: report });

    const text = await readFile(report, 'utf8');

    expect(text).not.toContain(before);
    expect(text).not.toContain(after);
    expect(parseJsonText(text)).toMatchObject({
      version: '2.1.0',
      runs: [{
        tool: {
          driver: {
            name: 'bell diff',
            informationUri: 'https://rattlebell.com/docs/comparing-contracts',
            rules: [{ id: 'weaker-contract-change' }],
          },
        },
        properties: { compared: true, changes: 2, exitStatus: status },
        results: [{
          ruleId: 'weaker-contract-change',
          level: level,
          message: { text: 'acme__shapes::scale: new clause requires\nnow: n > 0' },
          locations: [{
            physicalLocation: {
              artifactLocation: { uri: 'src/lib.rt', uriBaseId: 'SRCROOT' },
              region: { startLine: 1, startColumn: 1 },
            },
          }],
        }],
      }],
    });
  });

  it('preserves a previous report and leaves a removal without a location on replacement', async () =>
  {
    const { before, after, machine } = await setUpPair({ '1.1.0': [scale], '1.0.0': [] });
    const report = join(after, 'changes.sarif');
    const args = ['--against', before, '--json', '--sarif', report];

    await writeFile(report, 'previous');
    expect(getSpecRunError(await machine.runDiff(args)).code).toBe('diff-report-exists');
    expect(await readFile(report, 'utf8')).toBe('previous');
    expect((await machine.runDiff([...args, '--overwrite'])).exitStatus).toBe(0);
    expect(parseJsonText(await readFile(report, 'utf8'))).toMatchObject({
      runs: [{ results: [{ ruleId: 'breaking-contract-change', locations: [] }] }],
    });
  });

  it('records the absence of a baseline separately from an unchanged comparison', async () =>
  {
    const { before, after, machine } = await setUpPair({ '1.1.0': [scale], '1.0.0': [scale] });
    const report = join(after, 'changes.sarif');
    const args = ['--json', '--sarif', report];

    expect(getSpecRunResult<DiffResult>(await machine.runDiff(args))).toMatchObject({
      kind: 'no-published-version',
      sarifFile: report,
    });
    expect(parseJsonText(await readFile(report, 'utf8'))).toMatchObject({
      runs: [{ properties: { compared: false, changes: 0, exitStatus: 0 }, results: [] }],
    });
    expect((await machine.runDiff([...args, '--against', before, '--overwrite'])).exitStatus).toBe(0);
    expect(parseJsonText(await readFile(report, 'utf8'))).toMatchObject({
      runs: [{ properties: { compared: true, changes: 0, exitStatus: 0 }, results: [] }],
    });
  });

  it.each([
    { options: [], level: 'warning', status: 0 },
    { options: ['--fail-on-weaker'], level: 'error', status: 2 },
  ])('links a new requirement to the later checkout at level $level', async ({ options, level, status }) =>
  {
    const { before, after, machine } = await setUpPair({ '1.1.0': [scale], '1.0.0': [guardedScale, area] });
    const args = ['--against', before, ...options];
    const local = await machine.runDiff([...args, '--plain']);
    const run = await runDiffOnActions(machine.context, [...args, '--plain']);
    const json = await runDiffOnActions(machine.context, [...args, '--json']);
    const file = annotationFile(after);

    expect(run.exitStatus).toBe(status);
    expect(run.stdout).toBe(local.stdout);
    expect(run.stderr).toContain(`::${level} file=${file},line=1,col=1,title=`);
    expect(run.stderr).toContain('acme__shapes::scale: new clause requires%0Anow: n > 0');
    expect(run.stderr).not.toContain('acme__shapes::area');
    expect(local.stderr).not.toContain(`::${level}`);
    expect(json.exitStatus).toBe(status);
    expect(getSpecRunResult<DiffResult>(json)).toMatchObject({ projectFolders: { after: after } });
    expect(json.stderr).not.toContain(`::${level}`);
  });

  it('annotates the step for a removed declaration and stays silent for a gain', async () =>
  {
    const { before, machine } = await setUpPair({ '1.1.0': [scale], '1.0.0': [area] });
    const run = await runDiffOnActions(machine.context, ['--against', before, '--plain']);

    expect(run.exitStatus).toBe(0);
    expect(run.stderr).toContain('::warning title=Breaks callers');
    expect(run.stderr).toContain('acme__shapes::scale');
    expect(run.stderr).not.toContain('::warning file=');
    expect(run.stderr).not.toContain('acme__shapes::area');
  });

  it('names the other folder and makes no release suggestion', async () =>
  {
    const { before, machine } = await setUpPair({ '1.1.0': [scale], '1.0.0': [guardedScale] });
    const run = await machine.runDiff(['--against', before]);

    expect(run.exitStatus).toBe(0);
    expect(run.stdout).toContain('src/lib.rt:1:1 acme__shapes::scale');
    expect(run.stdout).toContain('The project promises less');
    expect(run.stdout).toContain(before);
    expect(run.stdout).not.toContain('bell version');
  });

  it('keeps the previous place of a removal out of links to the current project', async () =>
  {
    const { before, machine } = await setUpPair({ '1.1.0': [scale], '1.0.0': [] });
    const text = await machine.runDiff(['--against', before]);
    const json = await machine.runDiff(['--against', before, '--json']);

    expect(text.stdout).toContain('acme__shapes::scale');
    expect(text.stdout).not.toContain('src/lib.rt:1:1');
    expect(getSpecRunResult<DiffResult>(json)).toMatchObject({
      changes: [{ beforePlace: scale.place, afterPlace: null }],
    });
  });

  it('identifies the other project when its sources do not compile', async () =>
  {
    const { before, machine } = await setUpPair({ '1.1.0': 'rejected', '1.0.0': [scale] });
    const run = await machine.runDiff(['--against', before, '--json']);

    expect(run.exitStatus).toBe(1);
    expect(getSpecRunError(run).message).toContain(before);
    expect(getSpecRunError(run).message).toContain('expected');
  });

  it('requires the named folder itself to hold the manifest of the same package', async () =>
  {
    const after = await createSpecProjectFolder(buildSpecShapesManifest('1.0.0'));
    const other = await createSpecProjectFolder(buildSpecCrateManifest({ name: 'geometry' }));
    const machine = await createSpecDiffMachine({}, after);

    expect(getSpecRunError(await machine.runDiff(['--json', '--against', 'src'])).code).toBe('manifest-not-found');
    const wrong = getSpecRunError(await machine.runDiff(['--json', '--against', other]));

    expect(wrong.code).toBe('invalid-request');
    expect(wrong.message).toContain('geometry');
    expect(wrong.message).toContain('@acme/shapes');
    expect(machine.proofSystem.starts).toEqual([]);
    expect(fakeRegistry.requests).toEqual([]);
  });

  it.each([['--against', ''], ['--against', '.', '@acme/shapes@1.0.0']])(
    'refuses a missing path or a published version with --against',
    async (...args) =>
    {
      const machine = await createSpecDiffMachine({}, '/nowhere');
      const run = await machine.runDiff(['--json', ...args]);

      expect(getSpecRunError(run).code).toBe('invalid-request');
      expect(machine.proofSystem.starts).toEqual([]);
      expect(fakeRegistry.requests).toEqual([]);
    },
  );
});

describe('the output of diffCommand', () =>
{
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
      ...(versionRaise === null ? {} : { projectFolders: { before: null, after: '/project' } }),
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
      title: 'two raises of one level where a change is unknown',
      raise: {
        least: { ...patch, version: versionSchema.parse('0.0.3') },
        most: { ...patch, version: versionSchema.parse('0.0.4') },
      },
      text:
        'The next version takes a patch raise, to 0.0.3, but where an unknown change breaks callers, a patch raise, to 0.0.4\n',
      commands: ['b version 0.0.3', 'b version 0.0.4'],
    },
    {
      title: 'the raise of the same level an unknown change can still ask for',
      raise: {
        least: { ...patch, isReached: true },
        most: { ...patch, version: versionSchema.parse('1.0.2') },
      },
      text:
        'Version 1.0.0 is raised far enough, but where an unknown change breaks callers, it takes a patch raise, to 1.0.2\n',
      commands: ['b version 1.0.2'],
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
