import { mkdir, readdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import type { CheckAnswer } from '@rattlebell/contract/checks';
import type { BellResult } from '@rattlebell/contract/errors';
import type { TestCommandJsonDocument, TestListing, TestResult } from '@rattlebell/contract/test-command';
import type { ListedTest, TestAnswer, TestOutcome } from '@rattlebell/proof-system/proof-system';

import type { SpecBellRun } from '../testing/bell-run.ts';
import type { SpecCompilerProject, SpecProofSystem } from '../testing/proof-system.ts';

import { fakeRegistry } from '@rattlebell/contract/client.fixtures';
import { parseJsonText } from '@rattlebell/contract/json-text';
import { buildSpecIntegrity } from '@rattlebell/contract/listed-toolchains.fixtures';
import {
  internalCrateFolderNameSchema,
  packageNameSchema,
  programNameSchema,
  testFileNameSchema,
} from '@rattlebell/contract/names';
import { testCommandJsonDocumentSchema } from '@rattlebell/contract/test-command';
import { buildSpecSourcesRejected } from '@rattlebell/proof-system/rejected-sources.fixtures';

import { buildErrorBlocks } from '../output/error-view.ts';
import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { runSpecBell } from '../testing/bell-run.ts';
import { runSpecBellInContext } from '../testing/command-run.ts';
import { drawSpecPerson, drawSpecPlain, drawSpecResult } from '../testing/drawn-output.ts';
import { specInternalCratesProject, writeSpecInternalCrates } from '../testing/internal-crates.ts';
import { buildSpecCrateManifest, specTestingAppLockfile, specTestingPin } from '../testing/project-crates.ts';
import {
  buildSpecCrateAnswer,
  buildStoreWorkFolderPattern,
  createSpecProofSystem,
  setUpSpecCompilerProject,
  specAcceptedAnswer,
  specDependencyRefusedAnswer,
  specTrustingAnswer,
} from '../testing/proof-system.ts';
import { checkCommand } from './check.ts';
import { commands } from './index.ts';
import { testCommand } from './test.ts';

vi.mock('../lib/project.ts', { spy: true });
vi.mock('../lib/project-files.ts', { spy: true });

type TestInput = Parameters<typeof testCommand.run>[0];

const buildInput = (options: Partial<TestInput['options']> = {}, positionals: string[] = []): TestInput =>
{
  return {
    options: {
      'release': false,
      'jobs': null,
      'shard': null,
      'lib': false,
      'doc': null,
      'bin': null,
      'test': null,
      'include-ignored': false,
      'ignored': false,
      'exact': false,
      'skip': null,
      'list': false,
      'fail-on-empty': false,
      'fail-fast': false,
      'junit': null,
      'overwrite': false,
      ...options,
    },
    positionals: positionals,
  };
};

const CHECK_INPUT = { options: { timeout: null }, positionals: [] };

const APP = packageNameSchema.parse('app');
const GEOMETRY = packageNameSchema.parse('geometry');

const sourcesDigest = buildSpecIntegrity('s');
const otherSourcesDigest = buildSpecIntegrity('o');

const libraryManifest = buildSpecCrateManifest({
  name: 'app',
  root: 'src/lib.rt',
  dependencies: { geometry: '^1.0.0' },
  rattle: specTestingPin,
});

const programManifest = buildSpecCrateManifest({
  name: 'app',
  root: 'src/main.rt',
  dependencies: { geometry: '^1.0.0' },
  rattle: specTestingPin,
});

const passedTests: TestAnswer[] = [
  { target: { kind: 'library' }, name: 'tests::halves', outcome: 'passed' },
  { target: { kind: 'documentation' }, name: 'src/lib.rt - volume (line 10)', outcome: 'passed' },
];

const leftOutTest: TestAnswer = {
  target: { kind: 'test-file', name: testFileNameSchema.parse('volume') },
  name: 'takes_an_hour',
  outcome: 'left-out',
  reason: null,
};

// None that a source leaves out.
const uncompiledExamples = ['src/lib.rt - halve (line 1)', 'src/lib.rt - halve (line 4)'].map((name): TestAnswer =>
{
  return {
    target: { kind: 'documentation' },
    name: name,
    outcome: 'left-out',
    reason:
      'the compiler builds each example in the docs as a crate named `app`, and the project or a package it depends on has that name',
  };
});

const failedTest: Extract<TestAnswer, { outcome: 'failed'; }> = {
  target: { kind: 'library' },
  name: 'tests::rounds',
  outcome: 'failed',
  failure: {
    crateName: APP,
    message: 'assertion `left == right` failed\n  left: 101\n right: 100',
    place: { path: 'src/lib.rt', line: 22, column: 9 },
    printedText: 'before the panic',
  },
};

const buildTestedOutcome = (tests: TestAnswer[]): BellResult<TestOutcome> =>
{
  return { success: true, value: { kind: 'tested', tests: tests, proofInputDigest: sourcesDigest } };
};

const setUp = async (
  outcome: BellResult<TestOutcome>,
  params: Omit<Parameters<typeof setUpSpecCompilerProject>[0], 'proofSystem'> = {},
): Promise<SpecCompilerProject & { proofSystem: SpecProofSystem; }> =>
{
  const proofSystem = createSpecProofSystem({ testProject: () => Promise.resolve(outcome) });
  const project = await setUpSpecCompilerProject({
    projectManifest: libraryManifest,
    lockfile: specTestingAppLockfile,
    ...params,
    proofSystem: proofSystem,
  });

  return { ...project, proofSystem: proofSystem };
};

const writeProjectFile = async (project: SpecCompilerProject, path: string): Promise<void> =>
{
  const filePath = join(project.projectFolderPath, path);

  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, 'fn main() {}\n');
};

const buildResult = (tests: TestAnswer[], overrides: Partial<TestResult> = {}): TestResult =>
{
  const count = (outcome: TestAnswer['outcome']): number => tests.filter((test) => test.outcome === outcome).length;

  return {
    name: APP,
    target: null,
    nameFilter: null,
    durationMs: 2100,
    counts: { passed: count('passed'), failed: count('failed'), leftOut: count('left-out') },
    tests: tests,
    proof: null,
    ...overrides,
  };
};

const buildProof = (geometryAnswer: CheckAnswer, appAnswer: CheckAnswer): TestResult['proof'] =>
{
  return {
    provedBy: 'bell check',
    packages: [buildSpecCrateAnswer('geometry', geometryAnswer), buildSpecCrateAnswer('app', appAnswer)],
  };
};

const readTestDocument = (run: SpecBellRun): TestCommandJsonDocument =>
{
  const json = parseJsonText(run.stdout);
  const document = testCommandJsonDocumentSchema.parse(json);

  expect(document).toEqual(json);

  return document;
};

describe('testCommand', () =>
{
  it('runs every test in the kept folder of its own, with the build of the toolchain alone', async () =>
  {
    const project = await setUp(buildTestedOutcome([...passedTests, leftOutTest]));
    const times = [new Date(1000), new Date(3100)];

    await writeProjectFile(project, 'tests/volume.rt');

    const result = getSpecValue(
      await testCommand.run(buildInput(), { ...project.context, now: () => times.shift() ?? new Date(0) }),
    );

    expect(result).toEqual(buildResult([...passedTests, leftOutTest], { projectFolder: project.projectFolderPath }));
    expect(result).toHaveProperty('counts', { passed: 2, failed: 0, leftOut: 1 });
    expect(testCommand.exitStatus?.(result)).toBe(0);
    expect(project.proofSystem.starts).toMatchObject([{ commandText: 'bell test' }]);
    expect(project.proofSystem.testRuns).toMatchObject([{
      workFolderPath: expect.stringMatching(buildStoreWorkFolderPattern('test')) as unknown,
      testFiles: { found: ['volume'], faults: [] },
      target: null,
      nameFilter: null,
      ignored: 'exclude',
      exact: false,
      project: { crates: [{ name: 'geometry' }, { name: 'app' }] },
      toolchain: { compiler: { version: '0.1.0-preview.4' }, integrities: { proofKitIntegrity: null } },
    }]);
    expect(project.reportedEvents).toEqual([{ kind: 'activity', label: 'Testing app', progress: null }]);
  });

  it('selects only the documentation examples and keeps their name filter in the result', async () =>
  {
    const examples = passedTests.filter((test) => test.target.kind === 'documentation');
    const project = await setUp(buildTestedOutcome(examples));
    const run = await runSpecBellInContext(project.context, ['test', '--doc', 'volume', '--json']);
    const selection = { target: { kind: 'documentation' }, nameFilter: 'volume' };

    expect(project.proofSystem.testRuns).toMatchObject([selection]);
    expect(run.exitStatus).toBe(0);
    expect(readTestDocument(run)).toMatchObject({
      ok: true,
      result: { ...selection, counts: { passed: 1, failed: 0, leftOut: 0 }, tests: examples },
    });
  });

  it('hands the chosen target, the name, and the wish for the ignored ones to the proof system', async () =>
  {
    const project = await setUp(buildTestedOutcome([]));
    const target = { kind: 'program', name: 'serve' };

    await writeProjectFile(project, 'bins/serve/src/main.rt');

    const result = getSpecValue(
      await testCommand.run(buildInput({ 'bin': 'serve', 'include-ignored': true }, ['rounds']), project.context),
    );

    expect(project.proofSystem.testRuns).toMatchObject([
      { target: target, nameFilter: 'rounds', ignored: 'include', exact: false },
    ]);
    expect(result).toMatchObject({ target: target, nameFilter: 'rounds', tests: [] });
  });

  it('runs optimized tests and records the mode in JSON and progress', async () =>
  {
    const project = await setUp(buildTestedOutcome(passedTests));
    const run = await runSpecBellInContext(project.context, ['test', '--release', '--json']);

    expect(run.exitStatus).toBe(0);
    expect(project.proofSystem.starts).toMatchObject([{ commandText: 'bell test --release' }]);
    expect(project.proofSystem.testRuns).toMatchObject([{ release: true, target: null, list: false }]);
    expect(readTestDocument(run)).toMatchObject({ ok: true, result: { release: true, tests: passedTests } });
    expect(parseJsonText(run.stderr)).toEqual({
      kind: 'activity',
      label: 'Testing app in release mode',
      progress: null,
    });
  });

  it('keeps the release mode when listing examples with a filter', async () =>
  {
    const project = await setUp({ success: true, value: { kind: 'listed', tests: [] } });
    const run = await runSpecBellInContext(project.context, [
      'test',
      '--list',
      '--release',
      '--doc',
      'volume',
      '--json',
    ]);
    const selection = { release: true, target: { kind: 'documentation' }, nameFilter: 'volume' };

    expect(run.exitStatus).toBe(0);
    expect(project.proofSystem.testRuns).toMatchObject([{ ...selection, list: true }]);
    expect(readTestDocument(run)).toMatchObject({ ok: true, result: { ...selection, listed: true, tests: [] } });
  });

  it('sets the job count for the whole run and records it in JSON', async () =>
  {
    const project = await setUp(buildTestedOutcome(passedTests));
    const run = await runSpecBellInContext(project.context, ['test', '--jobs', '1', '--release', '--json']);

    expect(run.exitStatus).toBe(0);
    expect(project.proofSystem.starts).toMatchObject([{ commandText: 'bell test --release --jobs 1' }]);
    expect(project.proofSystem.testRuns).toMatchObject([{ release: true, jobs: 1, target: null, list: false }]);
    expect(readTestDocument(run)).toMatchObject({ ok: true, result: { jobs: 1, tests: passedTests } });
  });

  it.each(['', '1', '0/1', '1/0', '2/1', '1/02', '1/2/3', '1.0/2', '1/257'])(
    'refuses --shard=%s before any compiler starts',
    async (value) =>
    {
      const project = await setUp(buildTestedOutcome([]));
      const error = getSpecError(await testCommand.run(buildInput({ shard: value }), project.context));

      expect(error.code).toBe('invalid-request');
      expect(error.message).toContain('--shard takes an index and a count');
      expect(project.proofSystem.starts).toEqual([]);
    },
  );

  it('lists the assigned targets even when no name in this shard matches', async () =>
  {
    const shard = { index: 2, count: 2, totalCount: 2, targets: [{ kind: 'documentation' as const }] };
    const project = await setUp({ success: true, value: { kind: 'listed', tests: [], shard: shard } });
    const run = await runSpecBellInContext(project.context, ['test', '--list', '--shard', '2/2', 'absent', '--json']);

    expect(run.exitStatus, run.stdout).toBe(0);
    expect(readTestDocument(run)).toMatchObject({
      ok: true,
      result: { listed: true, shard: shard, tests: [], nameFilter: 'absent' },
    });
    expect(project.proofSystem.testRuns).toMatchObject([{ list: true, shard: { index: 2, count: 2 } }]);
    const answer = getSpecValue(
      await testCommand.run(buildInput({ list: true, shard: '2/2' }, ['absent']), project.context),
    );
    const shown = drawSpecResult(testCommand, answer);

    expect(shown.person).toContain('Shard 2 of 2');
    expect(shown.plain).toContain('Shard 2 of 2');
    expect(shown.plain).not.toContain('project has no test');
  });

  it('applies --fail-on-empty to a shard without a target and writes an empty report', async () =>
  {
    const shard = { index: 4, count: 4, totalCount: 2, targets: [] };
    const project = await setUp({
      success: true,
      value: { kind: 'tested', tests: [], shard: shard, proofInputDigest: sourcesDigest },
    });
    const report = join(project.context.cwd, 'reports', 'four.xml');
    const run = await runSpecBellInContext(project.context, [
      'test',
      '--shard=4/4',
      '--fail-on-empty',
      '--json',
      '--junit',
      report,
      '--jobs',
      '1',
    ]);

    expect(run.exitStatus, run.stdout).toBe(2);
    expect(readTestDocument(run)).toMatchObject({
      ok: true,
      result: { shard: shard, target: null, emptyRunFailed: true, tests: [], junitFile: report, jobs: 1 },
    });
    expect(await readFile(report, 'utf8')).toContain('<testsuites tests="0" failures="0"');
    const result = getSpecValue(await testCommand.run(buildInput({ shard: '4/4' }), project.context));
    const { plain } = drawSpecResult(testCommand, result);

    expect(plain).toContain('Shard 4 of 4');
    expect(plain).toContain('No targets in this shard');
    expect(plain).not.toContain('project has no test');
  });

  it('keeps the shard with filters, release mode and job limit in a retry', async () =>
  {
    const project = await setUp(buildSpecSourcesRejected({ crateName: 'app', message: 'expected a name' }));
    const input = buildInput({ release: true, jobs: '2', shard: '1/3', doc: false, skip: ['slow'], list: true });
    const error = getSpecError(await testCommand.run(input, project.context));

    expect(error.fix).toContain('bell test --release --jobs 2 --shard 1/3 --no-doc --list --skip slow');
    expect(project.proofSystem.testRuns).toMatchObject([{
      release: true,
      jobs: 2,
      shard: { index: 1, count: 3 },
      skipExamples: true,
      skipFilters: ['slow'],
      list: true,
    }]);
  });

  it('records the job count for a listing but leaves it out by default', async () =>
  {
    const project = await setUp({ success: true, value: { kind: 'listed', tests: [] } });
    const bounded = await runSpecBellInContext(project.context, ['test', '--jobs=2', '--doc', '--list', '--json']);
    const usual = await runSpecBellInContext(project.context, ['test', '--list', '--json']);

    expect(readTestDocument(bounded)).toMatchObject({ ok: true, result: { jobs: 2, listed: true } });
    expect(project.proofSystem.testRuns[0]).toMatchObject({ jobs: 2, target: { kind: 'documentation' } });
    expect(project.proofSystem.testRuns[1]).not.toHaveProperty('jobs');
    expect(readTestDocument(usual)).not.toHaveProperty('result.jobs');
  });

  it.each(['', '0', '-1', '1.5', '01', '1e2', '257'])('refuses --jobs=%s before starting a compiler', async (value) =>
  {
    const project = await setUp(buildTestedOutcome([]));
    const error = getSpecError(await testCommand.run(buildInput({ jobs: value }), project.context));

    expect(error.code).toBe('invalid-request');
    expect(error.message).toContain('--jobs takes a whole number of workers from 1 to 256');
    expect(project.proofSystem.starts).toEqual([]);
  });

  it('keeps a filtered listing a listing when a newer compiler is required', async () =>
  {
    const project = await setUpSpecCompilerProject({ proofSystem: createSpecProofSystem({}) });
    const input = buildInput({ list: true, doc: true, jobs: '2', release: true }, ['src/lib.rt - volume']);
    const error = getSpecError(await testCommand.run(input, project.context));

    expect(error.fix).toContain("bell test --release --jobs 2 --doc --list 'src/lib.rt - volume'");
  });

  it('suggests the right spelling of a program without running the tests it should list', async () =>
  {
    const project = await setUp(buildTestedOutcome([]));
    await writeProjectFile(project, 'bins/serve/src/main.rt');
    const input = buildInput({ bin: 'serv', list: true, ignored: true, exact: true }, ['tests::rounds']);
    const error = getSpecError(await testCommand.run(input, project.context));

    expect(error.fix).toBe('Run `bell test --bin serve --ignored --list --exact tests::rounds`, the closest name.');
    expect(project.proofSystem.testRuns).toEqual([]);
  });

  it('offers to list the tests of a program with no library', async () =>
  {
    const project = await setUp(buildTestedOutcome([]), { projectManifest: programManifest });
    const error = getSpecError(await testCommand.run(buildInput({ doc: true, list: true }), project.context));

    expect(error.fix).toContain('`bell test --bin app --list`');
    expect(error.fix).toContain('list every test');
  });

  it.each([
    { target: { bin: 'serve' }, suggestion: '--lib' },
    { target: { test: 'length' }, suggestion: '--test volume' },
  ])('keeps a filter when suggesting $suggestion for a missing target', async ({ target, suggestion }) =>
  {
    const project = await setUp(buildTestedOutcome([]));
    const input = buildInput({ ...target, list: true, ignored: true }, ['rounds']);
    const error = getSpecError(await testCommand.run(input, project.context));

    expect(error.fix).toContain(`bell test ${suggestion} --ignored --list rounds`);
    expect(error.fix).toContain('list matching tests across all targets');
    expect(project.proofSystem.testRuns).toEqual([]);
  });

  it('keeps the file, the filter and the listing on a retry after a compiler error', async () =>
  {
    const project = await setUp(buildSpecSourcesRejected({ crateName: 'app', message: 'expected a name' }));
    await writeProjectFile(project, 'tests/volume.rt');
    const input = buildInput({ test: 'volume', list: true, doc: false, release: true }, ['width or height']);
    const error = getSpecError(await testCommand.run(input, project.context));
    const retry = "bell test --release --test volume --no-doc --list 'width or height'";

    expect(error.fix).toContain(`run \`${retry}\` again`);
    expect(project.proofSystem.starts).toMatchObject([{ commandText: retry }]);
    expect(project.proofSystem.testRuns).toMatchObject([{ list: true, skipExamples: true }]);
  });

  it('keeps run filters and the exit policy without suggesting that a retry overwrite a report', async () =>
  {
    const project = await setUp(buildSpecSourcesRejected({ crateName: 'app', message: 'expected a name' }));
    const input = buildInput({
      'lib': true,
      'include-ignored': true,
      'fail-on-empty': true,
      'junit': 'out.xml',
      'overwrite': true,
    }, ['tests::halves']);
    const error = getSpecError(await testCommand.run(input, project.context));

    expect(error.fix).toContain('run `bell test --lib --include-ignored --fail-on-empty tests::halves` again');
  });

  it('stops after the first failing target on request and shows the scope of the summary', async () =>
  {
    const project = await setUp(buildTestedOutcome([failedTest]));
    const run = await runSpecBellInContext(project.context, ['test', '--fail-fast', '--jobs', '1', '--json']);

    expect(run.exitStatus).toBe(2);
    expect(readTestDocument(run)).toMatchObject({
      ok: true,
      result: { failFast: true, jobs: 1, tests: [failedTest], counts: { passed: 0, failed: 1, leftOut: 0 } },
    });
    expect(project.proofSystem.testRuns).toMatchObject([{ failFast: true, jobs: 1 }]);

    const result = getSpecValue(await testCommand.run(buildInput({ 'fail-fast': true }), project.context));
    const { person, plain } = drawSpecResult(testCommand, result);

    expect(person).toContain('--fail-fast');
    expect(plain).toContain('--fail-fast');
    expect(plain).toContain('target');
  });

  it('does not claim the run stopped early when only an example failed', async () =>
  {
    const project = await setUp(buildTestedOutcome([
      { ...failedTest, target: { kind: 'documentation' }, name: 'src/lib.rt - halve (line 4)' },
    ]));
    const result = getSpecValue(await testCommand.run(buildInput({ 'fail-fast': true }), project.context));
    const { person, plain } = drawSpecResult(testCommand, result);

    expect(person).not.toContain('--fail-fast');
    expect(plain).not.toContain('--fail-fast');
    expect(plain).toContain('the docs');
  });

  it('omits failFast on a usual run and reports it even when the selected tests passed', async () =>
  {
    const project = await setUp(buildTestedOutcome(passedTests));
    const usual = await runSpecBellInContext(project.context, ['test', '--json']);
    const fast = await runSpecBellInContext(project.context, ['test', '--release', '--fail-fast', '--json']);

    expect(readTestDocument(usual)).not.toHaveProperty('result.failFast');
    expect(project.proofSystem.testRuns[0]).not.toHaveProperty('failFast');
    expect(fast.exitStatus).toBe(0);
    expect(readTestDocument(fast)).toMatchObject({ ok: true, result: { release: true, failFast: true } });
  });

  it('preserves --fail-fast in a retry and omits the report path', async () =>
  {
    const project = await setUp(buildSpecSourcesRejected({ crateName: 'app', message: 'expected a name' }));
    const input = buildInput({ 'fail-fast': true, 'junit': 'out.xml', 'overwrite': true });
    const error = getSpecError(await testCommand.run(input, project.context));

    expect(error.fix).toContain('run `bell test --fail-fast` again');
  });

  it('keeps the worker limit in a retry with a newer compiler', async () =>
  {
    const project = await setUpSpecCompilerProject({ proofSystem: createSpecProofSystem({}) });
    const error = getSpecError(await testCommand.run(buildInput({ jobs: '256' }), project.context));

    expect(error.fix).toContain('bell test --jobs 256');
  });

  it('keeps the release flag in the instructions for a newer compiler', async () =>
  {
    const project = await setUpSpecCompilerProject({ proofSystem: createSpecProofSystem({}) });
    const error = getSpecError(await testCommand.run(buildInput({ release: true }), project.context));

    expect(error.fix).toContain('bell test --release');
  });

  it('passes all exclusions to a run and reports the selection in JSON even when no test remains', async () =>
  {
    const project = await setUp(buildTestedOutcome([]));
    const run = await runSpecBellInContext(project.context, [
      'test',
      '--skip',
      'slow',
      '--skip=network',
      '--fail-on-empty',
      'round',
      '--json',
    ]);

    expect(run.exitStatus).toBe(2);
    expect(project.proofSystem.testRuns).toMatchObject([{ nameFilter: 'round', skipFilters: ['slow', 'network'] }]);
    expect(readTestDocument(run)).toMatchObject({
      ok: true,
      result: { tests: [], nameFilter: 'round', skipFilters: ['slow', 'network'], emptyRunFailed: true },
    });
  });

  it('keeps the exclusions when listing ignored functions', async () =>
  {
    const project = await setUp({ success: true, value: { kind: 'listed', tests: [] } });
    const run = await runSpecBellInContext(project.context, [
      'test',
      '--list',
      '--ignored',
      '--skip',
      'slow',
      '--skip',
      'network',
      '--json',
    ]);

    expect(run.exitStatus).toBe(0);
    expect(project.proofSystem.testRuns).toMatchObject([
      { list: true, ignored: 'only', skipFilters: ['slow', 'network'] },
    ]);
    expect(readTestDocument(run)).toMatchObject({
      ok: true,
      result: { listed: true, ignoredOnly: true, skipFilters: ['slow', 'network'] },
    });
  });

  it('keeps each exclusion as one argument in the suggested retry', async () =>
  {
    const project = await setUp(buildSpecSourcesRejected({ crateName: 'app', message: 'expected a name' }));
    const input = buildInput({ skip: ['one or two', '-x'], list: true }, ['rounds']);
    const error = getSpecError(await testCommand.run(input, project.context));

    expect(error.fix).toContain("bell test --list --skip 'one or two' --skip=-x rounds");
  });

  it('passes --no-doc on a test run and reports it in JSON', async () =>
  {
    const project = await setUp(buildTestedOutcome(passedTests));
    const run = await runSpecBellInContext(project.context, ['test', '--no-doc', '--include-ignored', '--json']);

    expect(run.exitStatus).toBe(0);
    expect(project.proofSystem.testRuns).toMatchObject([{ target: null, skipExamples: true, ignored: 'include' }]);
    expect(readTestDocument(run)).toMatchObject({
      ok: true,
      result: { target: null, skipExamples: true, tests: passedTests },
    });
  });

  it('can list test functions alone and keep a name filter', async () =>
  {
    const project = await setUp({ success: true, value: { kind: 'listed', tests: [] } });
    const run = await runSpecBellInContext(project.context, ['test', '--list', '--no-doc', 'volume', '--json']);

    expect(run.exitStatus).toBe(0);
    expect(project.proofSystem.testRuns).toMatchObject([{ list: true, target: null, skipExamples: true }]);
    expect(readTestDocument(run)).toMatchObject({
      ok: true,
      result: { listed: true, target: null, skipExamples: true, nameFilter: 'volume', tests: [] },
    });
  });

  it('lists names and targets without reporting a proof or a test outcome', async () =>
  {
    const tests = [{ target: { kind: 'library' }, name: 'tests::rounds' }] satisfies ListedTest[];
    const project = await setUp({ success: true, value: { kind: 'listed', tests: tests } });
    const run = await runSpecBellInContext(project.context, [
      'test',
      '--list',
      '--lib',
      '--ignored',
      '--exact',
      'tests::rounds',
      '--json',
    ]);

    expect(project.proofSystem.testRuns).toMatchObject([
      { list: true, target: { kind: 'library' }, nameFilter: 'tests::rounds', ignored: 'only', exact: true },
    ]);
    expect(run.exitStatus).toBe(0);
    expect(readTestDocument(run)).toMatchObject({
      ok: true,
      result: {
        listed: true,
        projectFolder: project.projectFolderPath,
        exact: true,
        ignoredOnly: true,
        nameFilter: 'tests::rounds',
        tests: tests,
      },
    });
    expect(run.stdout).not.toContain('"proof"');
    expect(run.stdout).not.toContain('"counts"');
    expect(run.stdout).not.toContain('"outcome"');
    expect(JSON.parse(run.stderr)).toEqual({ kind: 'activity', label: 'Listing tests of app', progress: null });
  });

  it('names each target in a listing and makes an empty list explicit', async () =>
  {
    const tests = passedTests.map(({ name, target }) => ({ name: name, target: target }));
    const project = await setUp({ success: true, value: { kind: 'listed', tests: tests } });
    const run = await runSpecBellInContext(project.context, ['test', '--list', '--plain']);
    expect(run.exitStatus).toBe(0);
    for (const test of tests)
    {
      expect(run.stdout).toContain(test.name);
    }
    expect(run.stdout).toContain('library');
    expect(run.stdout).toContain('docs');
    expect(run.stdout).not.toContain('passed');

    const empty = await setUp({ success: true, value: { kind: 'listed', tests: [] } });
    const none = await runSpecBellInContext(empty.context, ['test', '--list', 'unknown', '--plain']);
    expect(none.exitStatus).toBe(0);
    expect(none.stdout).toContain('No test has "unknown" in its name');
  });

  it('reports the exact ignored selection, even when it runs nothing', async () =>
  {
    const project = await setUp(buildTestedOutcome([]));
    const run = await runSpecBellInContext(project.context, [
      'test',
      '--lib',
      '--ignored',
      '--exact',
      'tests::rounds',
      '--fail-on-empty',
      '--json',
    ]);

    expect(project.proofSystem.testRuns).toMatchObject([
      { target: { kind: 'library' }, nameFilter: 'tests::rounds', ignored: 'only', exact: true },
    ]);
    expect(run.exitStatus).toBe(2);
    expect(readTestDocument(run)).toMatchObject({
      ok: true,
      result: { exact: true, ignoredOnly: true, nameFilter: 'tests::rounds', tests: [], emptyRunFailed: true },
    });
  });

  it('runs the tests of the internal crates of a program with --lib', async () =>
  {
    const project = await setUp(buildTestedOutcome([]), { projectManifest: programManifest });
    await writeSpecInternalCrates(project.projectFolderPath);

    const result = getSpecValue(await testCommand.run(buildInput({ lib: true }), project.context));

    expect(project.proofSystem.testRuns).toMatchObject([
      { target: { kind: 'library' }, project: specInternalCratesProject },
    ]);
    expect(result.target).toEqual({ kind: 'library' });
  });

  it('writes JUnit beside JSON from the working folder, even when a test failed', async () =>
  {
    const project = await setUp(buildTestedOutcome([...passedTests, failedTest, leftOutTest]));
    const cwd = join(project.projectFolderPath, 'work');
    const file = join('test output', 'nested', 'report.xml');
    await mkdir(cwd);

    const run = await runSpecBellInContext({ ...project.context, cwd: cwd }, ['test', '--junit', file, '--json']);
    const path = join(cwd, file);

    expect(run.exitStatus).toBe(2);
    expect(readTestDocument(run)).toMatchObject({
      ok: true,
      result: { junitFile: path, counts: { passed: 2, failed: 1, leftOut: 1 } },
    });
    const xml = await readFile(path, 'utf8');
    expect(xml).toContain('tests="4" failures="1" errors="0" skipped="1"');
    expect(xml).toContain('src/lib.rt:22:9: assertion');
    expect(xml).toContain('<system-out>before the panic</system-out>');
    expect(run.stdout).not.toContain('<testsuite');
  });

  it('replaces only the named report, on request, and says where the file stands', async () =>
  {
    const project = await setUp(buildTestedOutcome(passedTests));
    const file = join(project.projectFolderPath, 'report.xml');
    const args = ['test', '--junit', file];
    await writeFile(file, 'previous');

    const refused = await runSpecBellInContext(project.context, [...args, '--json']);

    expect(refused.exitStatus).toBe(1);
    expect(readTestDocument(refused)).toMatchObject({ ok: false, error: { code: 'test-report-exists' } });
    expect(await readFile(file, 'utf8')).toBe('previous');

    const written = await runSpecBellInContext(project.context, [...args, '--plain', '--overwrite']);

    expect(written.exitStatus).toBe(0);
    expect(written.stdout).toContain('2 tests passed');
    expect(written.stdout).toContain(file);
    expect(await readFile(file, 'utf8')).toContain('tests="2" failures="0"');
  });

  it('saves an empty report when --fail-on-empty gives the run its status', async () =>
  {
    const project = await setUp(buildTestedOutcome([]));
    const file = join(project.projectFolderPath, 'empty.xml');
    const run = await runSpecBellInContext(project.context, ['test', '--fail-on-empty', '--junit', file, '--json']);

    expect(run.exitStatus).toBe(2);
    expect(readTestDocument(run)).toMatchObject({ ok: true, result: { junitFile: file, emptyRunFailed: true } });
    expect(await readFile(file, 'utf8')).toContain('--fail-on-empty');
  });

  it('leaves the report folder alone when the compiler could not run the tests', async () =>
  {
    const failure = { code: 'build-failed', message: 'No space.', fix: 'Free some space.' } as const;
    const project = await setUp({ success: false, error: failure });
    const args = ['test', '--junit', 'reports/tests.xml', '--overwrite', '--json'];
    const run = await runSpecBellInContext(project.context, args);

    expect(run.exitStatus).toBe(1);
    expect(readTestDocument(run)).toMatchObject({ ok: false, error: { code: 'build-failed' } });
    expect(await readdir(project.projectFolderPath)).not.toContain('reports');
  });

  it('annotates just the failed tests at the sources of this package, once per failure', async () =>
  {
    const target = { kind: 'internal-crate', name: internalCrateFolderNameSchema.parse('codec') } as const;
    const place = { path: 'crates/codec/src/lib.rt', line: 12, column: 3 };
    const project = await setUp(buildTestedOutcome([
      ...passedTests,
      leftOutTest,
      failedTest,
      { ...failedTest, target: target, failure: { ...failedTest.failure, place: place } },
    ]));
    const result = getSpecValue(await testCommand.run(buildInput(), project.context));

    expect(testCommand.annotations?.(result)).toEqual([
      {
        level: 'error',
        title: 'tests::rounds in the library failed',
        message: failedTest.failure.message,
        place: { filePath: join(project.projectFolderPath, 'src/lib.rt'), line: 22, column: 9 },
      },
      {
        level: 'error',
        title: 'tests::rounds in the internal crate codec failed',
        message: failedTest.failure.message,
        place: { filePath: join(project.projectFolderPath, place.path), line: 12, column: 3 },
      },
    ]);
  });

  it('keeps failures without a local place on the step, naming the package of a dependency', () =>
  {
    const result = buildResult([
      { ...failedTest, failure: { ...failedTest.failure, crateName: GEOMETRY } },
      { ...failedTest, failure: { ...failedTest.failure, place: null, message: 'expected a panic' } },
    ], { projectFolder: '/project' });

    expect(testCommand.annotations?.(result)).toEqual([
      {
        level: 'error',
        title: 'tests::rounds in the library failed',
        message: `geometry src/lib.rt:22:9: ${failedTest.failure.message}`,
      },
      { level: 'error', title: 'tests::rounds in the library failed', message: 'expected a panic' },
    ]);
  });

  it('annotates a requirement to run a test only when the run missed it', () =>
  {
    const listing: TestListing = {
      name: APP,
      target: null,
      nameFilter: null,
      durationMs: 20,
      listed: true,
      tests: [],
    };
    expect(testCommand.annotations?.(listing)).toEqual([]);
    expect(testCommand.annotations?.(buildResult([]))).toEqual([]);
    expect(testCommand.annotations?.(buildResult([...passedTests, leftOutTest]))).toEqual([]);
    expect(testCommand.annotations?.(buildResult([leftOutTest], { emptyRunFailed: true }))).toEqual([
      { level: 'error', title: 'No test ran', message: '--fail-on-empty requires at least one test to run' },
    ]);
  });

  it('sends bounded test annotations to an Actions log, leaving JSON alone', async () =>
  {
    const message = 'left: 100%\nright: 99%\n' + 'x'.repeat(5000) + 'beyond the limit';
    const project = await setUp(
      buildTestedOutcome([{ ...failedTest, failure: { ...failedTest.failure, message: message } }]),
    );
    const run = (format: string) =>
      runSpecBell({
        argv: ['test', format],
        env: { GITHUB_ACTIONS: 'true' },
        commandEntries: commands,
        buildContext: ({ report }) => Promise.resolve({ success: true, value: { ...project.context, report: report } }),
      });
    const text = await run('--plain');

    expect(text.exitStatus).toBe(2);
    expect(text.stderr).toContain('title=tests%3A%3Arounds in the library failed::left: 100%25%0Aright: 99%25%0A');
    expect(text.stderr).not.toContain('beyond the limit');
    expect(text.stderr).not.toContain('before the panic');
    expect(text.stdout).not.toContain('::error');

    const json = await run('--json');
    expect(json.exitStatus).toBe(2);
    expect(json.stderr).not.toContain('::error');
    expect(readTestDocument(json)).toMatchObject({ ok: true, result: { tests: [{ failure: { message: message } }] } });
  });

  it('answers a failed test with the exit status 2, and all it printed under --json', async () =>
  {
    const longFailedTest: TestAnswer = {
      ...failedTest,
      failure: { ...failedTest.failure, message: 'm'.repeat(5000), printedText: 'p\n'.repeat(5000) },
    };
    const project = await setUp(buildTestedOutcome([longFailedTest]));

    const run = await runSpecBellInContext(project.context, ['test', '--json']);

    expect(run.exitStatus).toBe(2);
    expect(readTestDocument(run)).toEqual({
      ok: true,
      result: buildResult([longFailedTest], { projectFolder: project.projectFolderPath, durationMs: 0 }),
    });
  });

  it('answers tests nobody could run with the exit status 0, and the reason under --json', async () =>
  {
    const project = await setUp(buildTestedOutcome([...uncompiledExamples, leftOutTest]));

    const run = await runSpecBellInContext(project.context, ['test', '--json']);

    expect(run.exitStatus).toBe(0);
    expect(readTestDocument(run)).toEqual({
      ok: true,
      result: buildResult([...uncompiledExamples, leftOutTest], {
        projectFolder: project.projectFolderPath,
        durationMs: 0,
      }),
    });
  });

  it.each([
    { title: 'no tests', tests: [], args: [] },
    { title: 'no match for a filter', tests: [], args: ['--lib', 'missing'] },
    { title: 'only tests left out', tests: [leftOutTest, ...uncompiledExamples], args: [] },
  ])('ends with 2 for $title under --fail-on-empty without counting a failed test', async ({ tests, args }) =>
  {
    const project = await setUp(buildTestedOutcome(tests));
    const run = await runSpecBellInContext(project.context, ['test', '--fail-on-empty', '--json', ...args]);

    expect(run.exitStatus).toBe(2);
    expect(readTestDocument(run)).toMatchObject({
      ok: true,
      result: { emptyRunFailed: true, counts: { passed: 0, failed: 0, leftOut: tests.length }, tests: tests },
    });
    const shown = drawSpecResult(testCommand, buildResult(tests, { emptyRunFailed: true }));

    expect(shown.person).toContain('✗');
    expect(shown.plain).toContain('--fail-on-empty');
  });

  it.each([
    { title: 'a pass', tests: [...passedTests, leftOutTest], status: 0 },
    { title: 'a failure', tests: [failedTest], status: 2 },
  ])('keeps the result of $title under --fail-on-empty', async ({ tests, status }) =>
  {
    const project = await setUp(buildTestedOutcome(tests));
    const run = await runSpecBellInContext(project.context, ['test', '--fail-on-empty', '--json']);

    expect(run.exitStatus).toBe(status);
    expect(readTestDocument(run)).toEqual({
      ok: true,
      result: buildResult(tests, { projectFolder: project.projectFolderPath, durationMs: 0 }),
    });
  });

  it('answers with the proof bell check made of the same sources', async () =>
  {
    const packages = [
      buildSpecCrateAnswer('geometry', specAcceptedAnswer),
      buildSpecCrateAnswer('app', specAcceptedAnswer),
    ];
    const proofSystem = createSpecProofSystem({
      proveProject: () =>
      {
        return Promise.resolve({ success: true, value: { crates: packages, proofInputDigest: sourcesDigest } });
      },
      testProject: () => Promise.resolve(buildTestedOutcome(passedTests)),
    });
    const project = await setUpSpecCompilerProject({
      proofSystem: proofSystem,
      projectManifest: libraryManifest,
      lockfile: specTestingAppLockfile,
    });

    getSpecValue(await checkCommand.run(CHECK_INPUT, project.context));

    const result = getSpecValue(await testCommand.run(buildInput(), project.context));

    expect(result).toHaveProperty('proof', { provedBy: 'bell check', packages: packages });
  });

  it('answers with no proof where the one it knows is of other sources', async () =>
  {
    const project = await setUp(buildTestedOutcome(passedTests));
    getSpecValue(
      await project.context.store.saveKnownProof(project.projectFolderPath, {
        proofInputDigest: otherSourcesDigest,
        provedBy: 'bell check',
        packages: [buildSpecCrateAnswer('app', specAcceptedAnswer)],
      }),
    );

    expect(getSpecValue(await testCommand.run(buildInput(), project.context))).toHaveProperty('proof', null);
  });
});

describe('testCommand where it ends with an error', () =>
{
  it('ends at a compiler that runs no tests before any request, any look at the machine, and any start', async () =>
  {
    fakeRegistry.reset();
    const proofSystem = createSpecProofSystem({});
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem, fetch: fakeRegistry.fetch });
    const loadCpuInfoText = vi.fn(project.context.host.loadCpuInfoText);
    const loadPythonProbe = vi.fn(project.context.host.loadPythonProbe);
    const context = {
      ...project.context,
      host: { ...project.context.host, loadCpuInfoText: loadCpuInfoText, loadPythonProbe: loadPythonProbe },
    };

    const run = await runSpecBellInContext(context, ['test']);

    expect(run).toEqual<SpecBellRun>({
      exitStatus: 1,
      stdout: '',
      stderr: `error  toolchain-too-old
cause  rattlebell.json pins rattle-foundation@0.1.0-preview.3, and bell test needs the version 0.1.0-preview.4 or a newer one.
fix    Run \`bell toolchain install rattle-foundation@0.1.0-preview.4\` in ${project.projectFolderPath}, then run \`bell test\` again.
`,
    });
    expect(fakeRegistry.requests).toEqual([]);
    expect(loadCpuInfoText).not.toHaveBeenCalled();
    expect(loadPythonProbe).not.toHaveBeenCalled();
    expect(proofSystem.starts).toEqual([]);
  });

  it('tells a person how to get a compiler that runs tests', async () =>
  {
    const project = await setUpSpecCompilerProject({ proofSystem: createSpecProofSystem({}) });
    const error = getSpecError(await testCommand.run(buildInput(), project.context));
    const shownError = { ...error, fix: error.fix.replace(project.projectFolderPath, '/app') };

    expect(drawSpecPerson((reader) =>
    {
      return buildErrorBlocks({ error: shownError, view: null, command: 'test', reader: reader });
    })).toBe(`
  ✗ rattlebell.json pins rattle-foundation@0.1.0-preview.3, and bell test needs the version
    0.1.0-preview.4 or a newer one

  Run b toolchain install rattle-foundation@0.1.0-preview.4 in /app, then run b test again.
`);
  });

  it('refuses arguments for the test program before it opens anything', async () =>
  {
    const project = await setUp(buildTestedOutcome([]));

    const run = await runSpecBellInContext(project.context, ['test', '--json', '--', '--nocapture']);

    expect(run.exitStatus).toBe(1);
    expect(readTestDocument(run)).toMatchObject({
      ok: false,
      error: {
        code: 'invalid-request',
        message: expect.stringContaining('bell passes nothing on to the test program') as unknown,
      },
    });
    expect(project.proofSystem.starts).toEqual([]);
  });

  it('refuses a target the project does not have, and runs nothing', async () =>
  {
    const project = await setUp(buildTestedOutcome([]), { projectManifest: programManifest });

    expect(getSpecError(await testCommand.run(buildInput({ lib: true }), project.context)).code)
      .toBe('invalid-request');
    expect(getSpecError(await testCommand.run(buildInput({ doc: true }), project.context)).code)
      .toBe('invalid-request');
    expect(getSpecError(await testCommand.run(buildInput({ test: 'volume' }), project.context)).code)
      .toBe('invalid-request');
    expect(project.proofSystem.testRuns).toEqual([]);
  });

  it('names the fault of tests/ where it can be why the test file is missing', async () =>
  {
    const project = await setUp(buildTestedOutcome([]));
    await mkdir(join(project.projectFolderPath, 'tests'));
    await symlink('/nowhere', join(project.projectFolderPath, 'tests/volume.rt'));

    const error = getSpecError(await testCommand.run(buildInput({ test: 'volume' }), project.context));

    expect(error.code).toBe('build-failed');
    expect(error.message).toContain('is a link');
    expect(project.proofSystem.testRuns).toEqual([]);
  });

  it('names the fault of crates/ where it can be why a program has no library', async () =>
  {
    const project = await setUp(buildTestedOutcome([]), { projectManifest: programManifest });
    await writeProjectFile(project, 'crates/codec/lib.rt');

    const error = getSpecError(await testCommand.run(buildInput({ lib: true }), project.context));

    expect(error.code).toBe('build-failed');
    expect(error.message).toContain('the folder "crates/codec" holds no regular file at src/lib.rt');
    expect(project.proofSystem.testRuns).toEqual([]);
  });

  it('names the folder of an internal crate the sources miss', async () =>
  {
    const project = await setUp(buildSpecSourcesRejected({
      crateName: 'app',
      message: 'nothing named `app___wire` is in scope',
      unknownInternalCrateName: 'app___wire',
    }));
    await writeSpecInternalCrates(project.projectFolderPath);

    expect(getSpecError(await testCommand.run(buildInput(), project.context)).fix)
      .toMatch(/^app has no internal crate app___wire: .* the folder crates\/wire .* run `bell test` again\.$/u);
  });

  it('leaves the faults of tests/ to the proof system in a run of everything', async () =>
  {
    const project = await setUp(buildTestedOutcome([]));
    await mkdir(join(project.projectFolderPath, 'tests'));
    await symlink('/nowhere', join(project.projectFolderPath, 'tests/volume.rt'));

    getSpecValue(await testCommand.run(buildInput(), project.context));

    expect(project.proofSystem.testRuns).toMatchObject([
      { testFiles: { found: [], faults: [expect.stringContaining('is a link') as unknown] } },
    ]);
  });

  it('lists every error of the compiler with its crate and its place', async () =>
  {
    const project = await setUp(buildSpecSourcesRejected(
      { crateName: 'app', message: 'expected `;`', place: { path: 'tests/volume.rt', line: 3, column: 7 } },
      { crateName: 'geometry', message: 'no such crate' },
    ));

    expect(getSpecError(await testCommand.run(buildInput(), project.context))).toEqual({
      code: 'build-failed',
      rejectedSources: {
        projectName: 'app',
        projectFolder: project.projectFolderPath,
        errors: [
          { crateName: 'app', message: 'expected `;`', place: { path: 'tests/volume.rt', line: 3, column: 7 } },
          { crateName: 'geometry', message: 'no such crate', place: null },
        ],
      },
      message: `The compiler rejects the sources of the project:
  app tests/volume.rt:3:7: expected \`;\`
  geometry: no such crate`,
      fix:
        'Fix each error at the place it names, or, in an installed package, install another version of it, then run `bell test` again.',
    });
  });

  it('passes on an error of the proof system', async () =>
  {
    const failure = { code: 'build-failed', message: 'The disk is full.', fix: 'Free some space.' } as const;
    const project = await setUp({ success: false, error: failure });

    expect(await testCommand.run(buildInput(), project.context)).toEqual({ success: false, error: failure });
  });

  it('refuses a second run meanwhile', async () =>
  {
    const outcomesMeanwhile: BellResult<TestResult | TestListing>[] = [];
    const proofSystem = createSpecProofSystem({
      testProject: async () =>
      {
        outcomesMeanwhile.push(await testCommand.run(buildInput({ list: true, lib: true }), project.context));

        return buildTestedOutcome([]);
      },
    });
    const project = await setUpSpecCompilerProject({
      proofSystem: proofSystem,
      projectManifest: libraryManifest,
      lockfile: specTestingAppLockfile,
    });

    getSpecValue(await testCommand.run(buildInput(), project.context));

    expect(outcomesMeanwhile).toHaveLength(1);

    for (const outcome of outcomesMeanwhile)
    {
      const error = getSpecError(outcome);

      expect(error.code).toBe('project-busy');
      expect(error.message).toContain('Another `bell test` works');
      expect(error.fix).toContain('`bell test --lib --list`');
    }

    expect(proofSystem.testRuns).toHaveLength(1);
  });
});

describe('the output of testCommand', () =>
{
  it('says what passed tests show, and right below it what is proved', () =>
  {
    const result = buildResult(passedTests, { proof: buildProof(specAcceptedAnswer, specAcceptedAnswer) });

    expect(drawSpecResult(testCommand, result)).toEqual({
      person: `
  ✓ 2 tests passed, on the inputs they try   2.1 s
    Proved for all inputs: 2 of 2 packages, by a b check of these sources

    ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

    ━ passed      2    100 %
    ╱ failed      0      0 %
    ■ left out    0      0 %
`,
      plain: `2 tests passed, on the inputs they try  2.1 s
  Proved for all inputs: 2 of 2 packages, by a \`bell check\` of these sources
  passed    2  100 %
  failed    0    0 %
  left out  0    0 %
`,
    });
  });

  it('shows a failed test first, with its place, its message, and what it printed', () =>
  {
    expect(drawSpecResult(testCommand, buildResult([...passedTests, failedTest]))).toEqual({
      person: `
  ✗ tests::rounds in the library failed
    src/lib.rt:22:9: assertion \`left == right\` failed
          left: 101
         right: 100
    It printed:
      before the panic

  ✗ 1 of 3 tests failed   2.1 s
    Nothing here is proved, as far as bell knows: b prove tries it

    ━━━━━━━━━━━━━━━━━━━━━━━━━━━╱╱╱╱╱╱╱╱╱╱╱╱╱

    ━ passed      2    67 %
    ╱ failed      1    33 %
    ■ left out    0     0 %
`,
      plain: `tests::rounds in the library failed
  src/lib.rt:22:9: assertion \`left == right\` failed
        left: 101
       right: 100
  It printed:
    before the panic
1 of 3 tests failed  2.1 s
  Nothing here is proved, as far as bell knows: \`bell prove\` tries it
  passed    2  67 %
  failed    1  33 %
  left out  0   0 %
`,
    });
  });

  it('names the internal crate a test stands in by its folder', () =>
  {
    const target = { kind: 'internal-crate', name: internalCrateFolderNameSchema.parse('codec') } as const;
    const place = { path: 'crates/codec/src/lib.rt', line: 22, column: 9 };
    const result = buildResult([
      { ...failedTest, target: target, failure: { ...failedTest.failure, place: place } },
      { ...leftOutTest, target: target },
    ]);
    const { plain } = drawSpecResult(testCommand, result, { isVerbose: true });

    expect(plain).toContain(`tests::rounds in the internal crate codec failed
  crates/codec/src/lib.rt:22:9: assertion`);
    expect(plain).toContain('takes_an_hour  in the internal crate codec\n');
  });

  it('says calmly that a project has no test yet', () =>
  {
    expect(drawSpecResult(testCommand, buildResult([]))).toEqual({
      person: `
  The project has no test yet
  Nothing here is proved, as far as bell knows: b prove tries it
`,
      plain: `The project has no test yet
Nothing here is proved, as far as bell knows: \`bell prove\` tries it
`,
    });
    expect(testCommand.exitStatus?.(buildResult([]))).toBe(0);
  });

  it('describes an empty selection of test functions without claiming the project has no tests', () =>
  {
    const ignored = buildResult([], { ignoredOnly: true });
    const exact = buildResult([], { target: { kind: 'library' }, nameFilter: 'x', exact: true });
    const both = buildResult([], { ignoredOnly: true, nameFilter: 'tests::x', exact: true });

    expect(drawSpecResult(testCommand, ignored).plain).toContain('The project has no ignored test');
    expect(drawSpecResult(testCommand, exact).plain).toContain('No test of the library is named "x"');
    expect(drawSpecResult(testCommand, both).plain).toContain('No ignored test is named "tests::x"');
  });

  it('reports an empty selection after exclusions without claiming there are no tests', () =>
  {
    const skipped = buildResult([], { skipFilters: ['rounds'] });
    const filtered = buildResult([], { nameFilter: 'tests::rounds', skipFilters: ['rounds'] });

    for (const result of [skipped, filtered])
    {
      expect(drawSpecResult(testCommand, result).plain).toContain('No test matches the selection after --skip');
    }
  });

  it('warns where no test has the name, which is most likely mistyped', () =>
  {
    expect(drawSpecResult(testCommand, buildResult([], { nameFilter: 'x' }))).toEqual({
      person: `
  ▲ No test has "x" in its name
    Nothing here is proved, as far as bell knows: b prove tries it
`,
      plain: `warning  No test has "x" in its name
  Nothing here is proved, as far as bell knows: \`bell prove\` tries it
`,
    });
  });

  it.each<{ target: TestResult['target']; nameFilter: string | null; line: string; }>([
    { target: { kind: 'library' }, nameFilter: null, line: 'The library has no test yet' },
    { target: { kind: 'documentation' }, nameFilter: null, line: 'The docs have no example yet' },
    {
      target: { kind: 'program', name: programNameSchema.parse('serve') },
      nameFilter: null,
      line: 'The program serve has no test yet',
    },
    {
      target: { kind: 'test-file', name: testFileNameSchema.parse('volume') },
      nameFilter: null,
      line: 'tests/volume has no test yet',
    },
    {
      target: { kind: 'library' },
      nameFilter: 'x"\ny',
      line: `warning  No test of the library has "x' y" in its name`,
    },
  ])('says "$line" where the chosen target ran no test', ({ target, nameFilter, line }) =>
  {
    const result = buildResult([], { target: target, nameFilter: nameFilter });

    expect(drawSpecResult(testCommand, result).plain.split('\n')[0]).toBe(line);
  });

  it.each<{ title: string; proof: TestResult['proof']; line: string; }>([
    {
      title: 'some of the proof is on trust',
      proof: buildProof(specTrustingAnswer, specAcceptedAnswer),
      line: 'Proved for all inputs: 2 of 2 packages, by a `bell check` of these sources, some of it on trust',
    },
    {
      title: 'the project itself is not proved',
      proof: buildProof(specAcceptedAnswer, specDependencyRefusedAnswer),
      line: 'app itself is not proved: only 1 package it depends on is, by a `bell check` of these sources',
    },
  ])('says where $title', ({ proof, line }) =>
  {
    expect(drawSpecResult(testCommand, buildResult(passedTests, { proof: proof })).plain).toContain(`  ${line}\n`);
  });

  it('counts the tests left out, and names them with --verbose', () =>
  {
    const buildBlocks = testCommand.blocks.bind(null, buildResult([leftOutTest]));

    expect(drawSpecPlain(buildBlocks)).toBe(`warning  No test ran, 1 test is left out  2.1 s
  Nothing here is proved, as far as bell knows: \`bell prove\` tries it
  passed    0    0 %
  failed    0    0 %
  left out  1  100 %
1 test is left out, \`--verbose\` names it
`);
    expect(drawSpecPlain(buildBlocks, { isVerbose: true })).toContain(`
Left out:
  takes_an_hour  in tests/volume
`);
  });

  it('says why tests nobody left out did not run, and names them with --verbose', () =>
  {
    const result = buildResult([...uncompiledExamples, leftOutTest]);

    expect(drawSpecResult(testCommand, result)).toEqual({
      person: `
  ▲ No test ran, 3 tests are left out   2.1 s
    Nothing here is proved, as far as bell knows: b prove tries it

    ■■■■■■■■■■■■■■■■■■■■■■■■■■■■■■■■■■■■■■■■

    ━ passed      0      0 %
    ╱ failed      0      0 %
    ■ left out    3    100 %

  2 tests are left out: the compiler builds each example in the docs as a crate named app, and the
  project or a package it depends on has that name
  --verbose names them

  1 test is left out, --verbose names it
`,
      plain: `warning  No test ran, 3 tests are left out  2.1 s
  Nothing here is proved, as far as bell knows: \`bell prove\` tries it
  passed    0    0 %
  failed    0    0 %
  left out  3  100 %
2 tests are left out: the compiler builds each example in the docs as a crate named \`app\`, and the project or a package it depends on has that name
\`--verbose\` names them
1 test is left out, \`--verbose\` names it
`,
    });
    expect(drawSpecResult(testCommand, result, { isVerbose: true })).toEqual({
      person: `
  ▲ No test ran, 3 tests are left out   2.1 s
    Nothing here is proved, as far as bell knows: b prove tries it

    ■■■■■■■■■■■■■■■■■■■■■■■■■■■■■■■■■■■■■■■■

    ━ passed      0      0 %
    ╱ failed      0      0 %
    ■ left out    3    100 %

  Left out
    the compiler builds each example in the docs as a crate named app, and the project or a package
    it depends on has that name

    src/lib.rt - halve (line 1)   in the docs
    src/lib.rt - halve (line 4)   in the docs

  Left out
    takes_an_hour   in tests/volume
`,
      plain: `warning  No test ran, 3 tests are left out  2.1 s
  Nothing here is proved, as far as bell knows: \`bell prove\` tries it
  passed    0    0 %
  failed    0    0 %
  left out  3  100 %

Left out:
  the compiler builds each example in the docs as a crate named \`app\`, and the project or a package it depends on has that name
  src/lib.rt - halve (line 1)  in the docs
  src/lib.rt - halve (line 4)  in the docs

Left out:
  takes_an_hour  in tests/volume
`,
    });
  });

  const longText = Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\n');

  it('shows the last lines of a long printed text, and all of it with --verbose', () =>
  {
    const result = buildResult([
      { ...failedTest, failure: { ...failedTest.failure, printedText: `${longText}\n` } },
    ]);
    const shown = drawSpecResult(testCommand, result);
    const verbose = drawSpecResult(testCommand, result, { isVerbose: true });

    expect(shown.person).toContain(
      '    It printed:\n    10 lines left out, --verbose shows all\n      line 10\n',
    );
    expect(shown.person).toContain('      line 29\n\n');
    expect(shown.plain).toContain('  It printed:\n  10 lines left out, `--verbose` shows all\n    line 10\n');
    expect(verbose.person).toContain('    It printed:\n      line 0\n');
    expect(verbose.plain).toContain('  It printed:\n    line 0\n');
  });

  it('shows the first lines of a long message, and all of it with --verbose', () =>
  {
    const result = buildResult([
      { ...failedTest, failure: { ...failedTest.failure, message: longText } },
    ]);
    const shown = drawSpecResult(testCommand, result);
    const verbose = drawSpecResult(testCommand, result, { isVerbose: true });

    expect(shown.person).toContain(
      '        line 19\n    10 lines left out, --verbose shows all\n    It printed:\n',
    );
    expect(shown.plain).toContain('      line 19\n  10 lines left out, `--verbose` shows all\n  It printed:\n');
    expect(verbose.person).toContain('        line 29\n    It printed:\n');
    expect(verbose.plain).toContain('      line 29\n  It printed:\n');
  });

  it('says how much of one long line is left out, whose end it shows of a printed text', () =>
  {
    const longLine = `start${'x'.repeat(4990)}end`;
    const result = buildResult([
      { ...failedTest, failure: { ...failedTest.failure, message: longLine, printedText: longLine } },
    ]);
    const { plain } = drawSpecResult(testCommand, result);

    expect(plain).toContain('xxx\n  902 characters left out, `--verbose` shows all\n  It printed:\n');
    expect(plain).toContain('  It printed:\n  902 characters left out, `--verbose` shows all\n    xxx');
    expect(plain).toContain('xxxend\n');
  });

  it('keeps what a test wrote from posing as bell, and names the package of a place outside the project', () =>
  {
    const result = buildResult([{
      target: { kind: 'library' },
      name: 'tests::forges\n✓ 12 tests passed',
      outcome: 'failed',
      failure: {
        crateName: GEOMETRY,
        message: 'overflow\r✓ 12 tests passed',
        place: { path: 'src/lib.rt', line: 2, column: 5 },
        printedText: '\u202Eabc\r✓ 12 tests passed',
      },
    }]);

    expect(drawSpecResult(testCommand, result).plain).toContain(
      `tests::forges ✓ 12 tests passed in the library failed
  geometry src/lib.rt:2:5: overflow
      ✓ 12 tests passed
  It printed:
    abc
    ✓ 12 tests passed
`,
    );
  });

  it('shows a failure without a place and without output by its message alone', () =>
  {
    const result = buildResult([{
      target: { kind: 'documentation' },
      name: 'src/lib.rt - (line 1)',
      outcome: 'failed',
      failure: { crateName: APP, message: 'test did not panic as expected', place: null, printedText: '' },
    }]);

    expect(drawSpecResult(testCommand, result).plain).toContain(
      `src/lib.rt - (line 1) in the docs failed
  test did not panic as expected
1 of 1 test failed`,
    );
  });
});
