import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import type { MutantOutcome, MutateResult, ReportedMutant } from '@rattlebell/contract/mutate-command';

import { parseJsonText } from '@rattlebell/contract/json-text';
import { packageNameSchema } from '@rattlebell/contract/names';
import { versionSchema } from '@rattlebell/contract/versions';
import { escapeWorkflowProperty } from '@rattlebell/contract/workflow-annotation';
import { buildSpecSourcesRejected } from '@rattlebell/proof-system/rejected-sources.fixtures';

import { getSpecValue } from '../testing/bell-result.ts';
import { getSpecRunResult, runSpecBell } from '../testing/bell-run.ts';
import { runSpecBellInContext } from '../testing/command-run.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import {
  createSpecMutationProver,
  loadSpecMutatedText,
  setUpSpecMutatedProject,
  SPEC_MUTATED_PATH,
  SPEC_MUTATED_SOURCE,
  specLibraryBuilt,
} from '../testing/mutated-project.ts';
import { buildStoreWorkFolderPattern } from '../testing/proof-system.ts';
import { commands } from './index.ts';
import { mutateCommand } from './mutate.ts';

vi.mock('../lib/project.ts', { spy: true });
vi.mock('../lib/project-files.ts', { spy: true });

const MUTATE = {
  options: {
    'sarif': null,
    'overwrite': false,
    'list': false,
    'kind': null,
    'shard': null,
    'max-mutants': null,
    'timeout': null,
    'fail-on-survivors': false,
  },
  positionals: [],
};

describe('mutateCommand', () =>
{
  it('works in the folder the store keeps for the project, for half an hour by default', async () =>
  {
    const prover = createSpecMutationProver();
    const project = await setUpSpecMutatedProject(prover);

    getSpecValue(await mutateCommand.run(MUTATE, project.context));

    expect(prover.proofRuns[0]).toMatchObject({
      workFolderPath: expect.stringMatching(buildStoreWorkFolderPattern('mutate/prove')) as unknown,
      timeoutSeconds: 1800,
    });
    expect((await readdir(project.projectFolderPath)).toSorted()).toEqual(['.rattlebell', 'src']);
  });

  it('refuses a second run of the project while the first one works', async () =>
  {
    const outcomesMeanwhile: unknown[] = [];
    const prover = createSpecMutationProver({
      loadFunctions: async () =>
      {
        outcomesMeanwhile.push(await mutateCommand.run(MUTATE, project.context));

        return { success: true, value: { kind: 'loaded', functions: [] } };
      },
    });
    const project = await setUpSpecMutatedProject(prover);

    getSpecValue(await mutateCommand.run(MUTATE, project.context));

    expect(outcomesMeanwhile).toMatchObject([{ success: false, error: { code: 'project-busy' } }]);
  });

  it.each([
    { argv: [], status: 0, level: 'warning' },
    { argv: ['--fail-on-survivors'], status: 2, level: 'error' },
  ])('links a survivor to the original project at level $level and keeps the JSON clean', async (testCase) =>
  {
    const project = await setUpSpecMutatedProject(createSpecMutationProver());
    const run = (format: string, actions: string) =>
      runSpecBell({
        argv: ['mutate', ...testCase.argv, format],
        env: { GITHUB_ACTIONS: actions },
        commandEntries: commands,
        buildContext: ({ report }) => Promise.resolve({ success: true, value: { ...project.context, report: report } }),
      });
    const text = await run('--plain', 'true');
    const local = await run('--plain', 'false');
    const file = escapeWorkflowProperty(join(project.projectFolderPath, SPEC_MUTATED_PATH));

    expect(text.exitStatus).toBe(testCase.status);
    expect(text.stdout).toBe(local.stdout);
    expect(text.stderr).toContain(
      `::${testCase.level} file=${file},line=2,col=37,title=Change survived in app%3A%3Ascale::`,
    );
    expect(text.stderr).not.toContain('app%3A%3Aadd');
    expect(local.stderr).not.toContain(`::${testCase.level}`);

    const json = await run('--json', 'true');

    expect(json.exitStatus).toBe(testCase.status);
    expect(json.stderr).not.toContain(`::${testCase.level}`);
    expect(JSON.parse(json.stdout)).toMatchObject({ ok: true, result: { projectFolder: project.projectFolderPath } });
  });

  it('lists the chosen changes without building a mutant, proving the project or fetching a proof kit', async () =>
  {
    const prover = createSpecMutationProver();
    const project = await setUpSpecMutatedProject(prover);

    const run = await runSpecBellInContext(project.context, ['mutate', '--list', '--json', '--max-mutants', '1']);

    expect(run.exitStatus).toBe(0);
    expect(JSON.parse(run.stdout)).toEqual({
      ok: true,
      result: {
        listed: true,
        projectFolder: project.projectFolderPath,
        name: 'app',
        version: '1.0.0',
        availableCount: 2,
        mutants: [{
          functionPath: 'app::add',
          kind: 'arithmetic',
          place: { path: SPEC_MUTATED_PATH, line: 1, column: 35 },
          original: '+',
          replacement: '-',
        }],
        unmutatedFunctions: [{
          path: 'app::bare',
          place: { path: SPEC_MUTATED_PATH, line: 3, column: 1 },
          reason: 'no-contract',
        }],
      },
    });
    expect(prover.functionsRuns).toMatchObject([{ toolchain: { integrities: { proofKitIntegrity: null } } }]);
    expect(prover.proofRuns).toEqual([]);
    expect(prover.buildRuns).toEqual([]);
  });

  it('chooses kinds before assigning shards and taking one change per function', async () =>
  {
    const project = await setUpSpecMutatedProject(createSpecMutationProver(), {
      [SPEC_MUTATED_PATH]: SPEC_MUTATED_SOURCE.replace('x + y', '1 + 1').replace('x * y', 'x * 2'),
    });
    const args = ['mutate', '--kind', 'constant', '--shard', '1/2', '--max-mutants', '1', '--json'];
    const list = await runSpecBellInContext(project.context, [...args, '--list']);
    const run = await runSpecBellInContext(project.context, args);
    const selection = { kinds: ['constant'], shard: { index: 1, count: 2, totalCount: 3 } };
    const first = { functionPath: 'app::add', kind: 'constant', original: '1' };

    expect(list.exitStatus).toBe(0);
    expect(JSON.parse(list.stdout)).toMatchObject({
      result: { ...selection, listed: true, availableCount: 2, mutants: [first] },
    });
    expect(run.exitStatus).toBe(0);
    expect(JSON.parse(run.stdout)).toMatchObject({
      result: {
        ...selection,
        stoppedBy: 'max-mutants',
        mutants: [first, { functionPath: 'app::scale', kind: 'constant', original: '2', outcome: null }],
      },
    });
  });

  it('keeps the original order when several kinds match and ignores repeated kinds', async () =>
  {
    const project = await setUpSpecMutatedProject(createSpecMutationProver(), {
      [SPEC_MUTATED_PATH]: SPEC_MUTATED_SOURCE.replace('x * y', 'x * 2'),
    });
    const args = ['mutate', 'scale', '--list', '--kind', 'constant', '--kind=arithmetic', '--kind', 'constant'];
    const list = await runSpecBellInContext(project.context, [...args, '--json']);
    const text = await runSpecBellInContext(project.context, args);

    expect(JSON.parse(list.stdout)).toMatchObject({
      result: {
        kinds: ['constant', 'arithmetic'],
        availableCount: 2,
        mutants: [{ kind: 'arithmetic', original: '*' }, { kind: 'constant', original: '2' }],
      },
    });
    expect(text.stdout).toContain('constant, arithmetic');
  });

  it.each([['--list'], ['--fail-on-survivors']])(
    'reports an empty kind selection without a proof with %s',
    async (option) =>
    {
      const prover = createSpecMutationProver();
      const project = await setUpSpecMutatedProject(prover);
      const args = ['mutate', option, '--kind', 'comparison', '--kind', 'result'];
      const text = await runSpecBellInContext(project.context, args);
      const json = await runSpecBellInContext(project.context, [...args, '--json']);

      expect(text.exitStatus).toBe(0);
      expect(text.stdout).toContain('No changes of the selected kinds');
      expect(text.stdout).not.toContain('No function');
      expect(JSON.parse(json.stdout)).toMatchObject({
        result: {
          kinds: ['comparison', 'result'],
          mutants: [],
          unmutatedFunctions: [{ path: 'app::bare', reason: 'no-contract' }],
        },
      });
      expect(prover.buildRuns).toEqual([]);
      expect(prover.proofRuns).toEqual([]);
    },
  );

  it.each([
    { index: 1, name: 'app::add', state: 'caught', status: 0 },
    { index: 2, name: 'app::scale', state: 'survived', status: 2 },
  ])('lists and judges only the changes of shard $index of 2', async ({ index, name, state, status }) =>
  {
    const project = await setUpSpecMutatedProject(createSpecMutationProver());
    const args = ['mutate', '--shard', `${index}/2`];
    const shard = { index: index, count: 2, totalCount: 2 };
    const listed = await runSpecBellInContext(project.context, [...args, '--list', '--json']);
    const run = await runSpecBellInContext(project.context, [...args, '--fail-on-survivors', '--json']);
    const text = await runSpecBellInContext(project.context, args);

    expect(listed.exitStatus).toBe(0);
    expect(JSON.parse(listed.stdout)).toMatchObject({
      result: { shard: shard, availableCount: 1, mutants: [{ functionPath: name }] },
    });
    expect(run.exitStatus).toBe(status);
    expect(JSON.parse(run.stdout)).toMatchObject({
      result: {
        shard: shard,
        mutants: [{ functionPath: name, outcome: { state: state } }],
        stoppedBy: null,
        unmutatedFunctions: [{ path: 'app::bare', reason: 'no-contract' }],
      },
    });
    expect(text.stdout).toContain(`Shard ${index} of 2`);
    expect(text.stdout).not.toContain('untried');
  });

  it.each([['--list'], ['--fail-on-survivors']])(
    'can leave an empty shard after selecting one function with %s',
    async (option) =>
    {
      const prover = createSpecMutationProver();
      const project = await setUpSpecMutatedProject(prover);
      const args = ['mutate', 'scale', option, '--shard', '2/2'];
      const run = await runSpecBellInContext(project.context, args);
      const json = await runSpecBellInContext(project.context, [...args, '--json']);

      expect(run.exitStatus).toBe(0);
      expect(run.stdout).toContain('Shard 2 of 2');
      expect(run.stdout).toContain('No changes in this shard');
      expect(run.stdout).not.toContain('No function');
      expect(JSON.parse(json.stdout)).toMatchObject({
        result: { shard: { index: 2, count: 2, totalCount: 1 }, mutants: [], unmutatedFunctions: [] },
      });
      expect(prover.buildRuns).toEqual([]);
      expect(prover.proofRuns).toEqual([]);
    },
  );

  it('splits changes in source order before taking one per function up to the limit', async () =>
  {
    // The edits in source order are 1, +, 1 in add and *, 2 in scale. Keep the byte ranges of the bodies.
    const project = await setUpSpecMutatedProject(createSpecMutationProver(), {
      [SPEC_MUTATED_PATH]: SPEC_MUTATED_SOURCE.replace('x + y', '1 + 1').replace('x * y', 'x * 2'),
    });
    const args = ['mutate', '--list', '--json', '--max-mutants', '2', '--shard'];
    const first = await runSpecBellInContext(project.context, [...args, '1/2']);
    const second = await runSpecBellInContext(project.context, [...args, '2/2']);

    expect(JSON.parse(first.stdout)).toMatchObject({
      result: { shard: { totalCount: 5 }, availableCount: 3, mutants: [{ original: '1' }, { original: '2' }] },
    });
    expect(JSON.parse(second.stdout)).toMatchObject({
      result: { shard: { totalCount: 5 }, availableCount: 2, mutants: [{ original: '+' }, { original: '*' }] },
    });
  });

  it('applies the count to the shard and keeps its remaining changes in a run', async () =>
  {
    const project = await setUpSpecMutatedProject(createSpecMutationProver());
    const args = ['mutate', '--shard', '1/1', '--max-mutants', '1', '--json'];
    const listed = await runSpecBellInContext(project.context, [...args, '--list']);
    const run = await runSpecBellInContext(project.context, args);

    expect(JSON.parse(listed.stdout)).toMatchObject({
      result: {
        availableCount: 2,
        shard: { index: 1, count: 1, totalCount: 2 },
        mutants: [{ functionPath: 'app::add' }],
      },
    });
    expect(JSON.parse(run.stdout)).toMatchObject({
      result: {
        stoppedBy: 'max-mutants',
        mutants: [{ functionPath: 'app::add', outcome: { state: 'caught' } }, {
          functionPath: 'app::scale',
          outcome: null,
        }],
      },
    });
  });

  it('shows the location, kind and proposed change for the function named', async () =>
  {
    const project = await setUpSpecMutatedProject(createSpecMutationProver());

    const run = await runSpecBellInContext(project.context, ['mutate', 'scale', '--list']);

    expect(run.exitStatus).toBe(0);
    expect(run.stdout).toContain('1 change to try');
    expect(run.stdout).toContain('src/main.rt:2:');
    expect(run.stdout).toContain('app::scale');
    expect(run.stdout).toContain('arithmetic');
    expect(run.stdout).toContain('`*` to `/`');
    expect(run.stdout).toContain('No proof ran');
    expect(run.stdout).not.toContain('app::add');
    expect(run.stdout).not.toContain('survived');
  });

  it('tells how many changes the limit left out', async () =>
  {
    const project = await setUpSpecMutatedProject(createSpecMutationProver());

    const run = await runSpecBellInContext(project.context, ['mutate', '--list', '--max-mutants', '1']);

    expect(run.exitStatus).toBe(0);
    expect(run.stdout).toContain('1 of 2 changes');
    expect(run.stdout).toContain('app::add');
    expect(run.stdout).not.toContain('app::scale');
    expect(run.stdout).toContain('app::bare');
  });

  it('explains why a selection has no changes and makes no claim about the proof', async () =>
  {
    const project = await setUpSpecMutatedProject(createSpecMutationProver());

    const run = await runSpecBellInContext(project.context, ['mutate', 'bare', '--list']);

    expect(run.exitStatus).toBe(0);
    expect(run.stdout).toContain('Nothing to change');
    expect(run.stdout).toContain('for want of a contract');
    expect(run.stdout).toContain('app::bare');
    expect(run.stdout).toContain('No proof ran');
  });

  it('keeps an unknown selector an error in the list', async () =>
  {
    const prover = createSpecMutationProver();
    const project = await setUpSpecMutatedProject(prover);

    const run = await runSpecBellInContext(project.context, ['mutate', 'scal', '--list', '--json']);

    expect(run.exitStatus).toBe(1);
    expect(JSON.parse(run.stdout)).toMatchObject({ error: { code: 'function-not-found' } });
    expect(run.stdout).toContain('bell mutate --list');
    expect(prover.proofRuns).toEqual([]);
  });

  it('keeps --list in the suggested retry when the compiler rejects a source', async () =>
  {
    const prover = createSpecMutationProver({
      loadFunctions: () =>
        Promise.resolve(buildSpecSourcesRejected({ crateName: 'app', message: 'expected a pattern' })),
    });
    const project = await setUpSpecMutatedProject(prover);

    const run = await runSpecBellInContext(project.context, ['mutate', '--list', '--json']);

    expect(run.exitStatus).toBe(1);
    expect(JSON.parse(run.stdout)).toMatchObject({
      ok: false,
      error: {
        code: 'build-failed',
        rejectedSources: {
          projectName: 'app',
          projectFolder: project.projectFolderPath,
          errors: [
            { crateName: 'app', message: 'expected a pattern', place: null },
          ],
        },
      },
    });
    expect(run.stdout).toContain('expected a pattern');
    expect(run.stdout).toContain('bell mutate --list');
    expect(prover.proofRuns).toEqual([]);
  });

  it('bounds reading the contracts and asks for more time without suggesting a proof', async () =>
  {
    const prover = createSpecMutationProver({
      loadFunctions: () => Promise.resolve({ success: true, value: { kind: 'timed-out', timeoutSeconds: 7 } }),
    });
    const project = await setUpSpecMutatedProject(prover);

    const run = await runSpecBellInContext(project.context, ['mutate', '--list', '--timeout', '7', '--json']);

    expect(run.exitStatus).toBe(1);
    expect(JSON.parse(run.stdout)).toMatchObject({ error: { code: 'build-failed' } });
    expect(run.stdout).toContain('bell mutate --list');
    expect(run.stdout).toContain('above 7');
    expect(prover.functionsRuns).toMatchObject([{ timeoutSeconds: 7 }]);
    expect(prover.proofRuns).toEqual([]);
  });

  it.each([
    { argv: ['--overwrite'], text: '--overwrite needs --sarif' },
    { argv: ['--sarif='], text: '--sarif needs the path of a file' },
    { argv: ['--list', '--sarif', 'changes.sarif'], text: 'bell mutate --list takes no --sarif' },
    { argv: ['--kind', 'math'], text: '--kind takes' },
    { argv: ['--list', '--kind=constant', '--kind='], text: '--kind takes' },
    { argv: ['--list', '--kind=constant,result'], text: '--kind takes' },
    { argv: ['--list', '--fail-on-survivors'], text: 'bell mutate --list takes no --fail-on-survivors' },
    ...['1', '1/', '0/1', '1/0', '3/2', '1/2/3', '01/2', '1/2.5', '1/1000001'].map((value) =>
    {
      return { argv: ['--shard', value], text: '--shard takes' };
    }),
    { argv: ['--max-mutants', '0'], text: '--max-mutants takes a whole number of count from 1' },
    { argv: ['--timeout', '1.5'], text: '--timeout takes a whole number of seconds from 1' },
  ])('refuses $argv before it runs the compiler', async (testCase) =>
  {
    const prover = createSpecMutationProver();
    const project = await setUpSpecMutatedProject(prover);

    const run = await runSpecBellInContext(project.context, ['mutate', '--json', ...testCase.argv]);

    expect(run.exitStatus).toBe(1);
    expect(JSON.parse(run.stdout)).toMatchObject({
      error: { code: 'invalid-request', message: expect.stringContaining(testCase.text) as unknown },
    });
    expect(prover.starts).toEqual([]);
  });

  it('saves the survivor at the place of the change, with the original verdicts and strict status', async () =>
  {
    const project = await setUpSpecMutatedProject(createSpecMutationProver());
    const context = { ...project.context, cwd: join(project.projectFolderPath, 'src') };
    const relative = 'reports/proof changes.sarif';
    const path = join(context.cwd, relative);
    const args = ['mutate', '--fail-on-survivors', '--json'];
    const direct = await runSpecBellInContext(context, args);
    const run = await runSpecBellInContext(context, [...args, '--sarif', relative]);

    expect(run.exitStatus).toBe(2);
    expect(getSpecRunResult<MutateResult>(run)).toEqual({ ...getSpecRunResult<MutateResult>(direct), sarifFile: path });
    const report = await readFile(path, 'utf8');

    expect(report).not.toContain(project.projectFolderPath);
    expect(parseJsonText(report)).toMatchObject({
      version: '2.1.0',
      runs: [{
        tool: { driver: { name: 'bell mutate', rules: [{ id: 'survived-mutation' }] } },
        properties: { changes: 2, untried: 0, exitStatus: 2 },
        results: [{
          ruleId: 'survived-mutation',
          level: 'error',
          message: {
            text:
              'Change survived in app::scale\n`*` became `/`.\nThe proof accepted this change. Check whether it alters the behavior you want.',
          },
          properties: { kind: 'arithmetic' },
          locations: [{
            physicalLocation: {
              artifactLocation: { uri: SPEC_MUTATED_PATH, uriBaseId: 'SRCROOT' },
              region: { startLine: 2, startColumn: 37 },
            },
          }],
        }],
      }],
    });
  });

  it('reports an undecided change even when no change survived', async () =>
  {
    const project = await setUpSpecMutatedProject(createSpecMutationProver({
      buildProject: async (run) =>
      {
        if ((await loadSpecMutatedText(run)).includes('x / y'))
        {
          return { success: false, error: { code: 'build-failed', message: 'no layout for {0}', fix: 'Report it.' } };
        }

        return specLibraryBuilt;
      },
    }));
    const path = join(project.projectFolderPath, 'mutations.sarif');
    const run = await runSpecBellInContext(project.context, ['mutate', '--fail-on-survivors', '--sarif', path]);

    expect(run.exitStatus).toBe(3);
    expect(parseJsonText(await readFile(path, 'utf8'))).toMatchObject({
      runs: [{
        properties: { changes: 2, untried: 0, exitStatus: 3 },
        results: [{
          ruleId: 'undecided-mutation',
          level: 'error',
          message: { text: 'Undecided change in app::scale\n`*` became `/`.\nno layout for {{0}}' },
        }],
      }],
    });
  });

  it.each([
    { stop: 'timeout', status: 3, results: [{ ruleId: 'mutation-timeout', level: 'error', locations: [] }] },
    { stop: 'interrupt', status: 130, results: [] },
  ])('reports $stop once for the whole run, with no invented source location', async ({ stop, status, results }) =>
  {
    let nowMs = 0;
    const project = await setUpSpecMutatedProject(createSpecMutationProver({
      buildProject: (run) =>
      {
        if (stop === 'interrupt')
        {
          process.emit('SIGINT', 'SIGINT');
        }

        const timeout = run.timeoutSeconds ?? 30;

        nowMs += timeout * 1000;

        return Promise.resolve({ success: true, value: { kind: 'timed-out', timeoutSeconds: timeout } });
      },
    }));
    const path = join(project.projectFolderPath, 'mutations.sarif');
    const context = { ...project.context, now: () => new Date(nowMs) };
    const run = await runSpecBellInContext(context, [
      'mutate',
      '--fail-on-survivors',
      '--timeout',
      '30',
      '--sarif',
      path,
    ]);

    expect(run.exitStatus).toBe(status);
    expect(parseJsonText(await readFile(path, 'utf8'))).toMatchObject({
      runs: [{ properties: { changes: 2, untried: 2, stoppedBy: stop, exitStatus: status }, results: results }],
    });
  });

  it('distinguishes a chosen limit from a timeout and replaces the report only on request', async () =>
  {
    const project = await setUpSpecMutatedProject(createSpecMutationProver());
    const path = join(project.projectFolderPath, 'mutations.sarif');
    const args = ['mutate', '--sarif', path];
    const limited = await runSpecBellInContext(project.context, [...args, '--plain', '--max-mutants', '1']);

    expect(limited.exitStatus).toBe(0);
    expect(limited.stdout).toContain(`Wrote the SARIF report to ${path}`);
    const first = await readFile(path, 'utf8');

    expect(parseJsonText(first)).toMatchObject({
      runs: [{ properties: { changes: 2, untried: 1, stoppedBy: 'max-mutants', exitStatus: 0 }, results: [] }],
    });

    const refused = await runSpecBellInContext(project.context, [...args, '--json']);

    expect(refused.exitStatus).toBe(1);
    expect(parseJsonText(refused.stdout)).toMatchObject({ ok: false, error: { code: 'mutate-report-exists' } });
    expect(await readFile(path, 'utf8')).toBe(first);

    const replaced = await runSpecBellInContext(project.context, [...args, '--overwrite', '--shard', '2/2']);

    expect(replaced.exitStatus).toBe(0);
    expect(parseJsonText(await readFile(path, 'utf8'))).toMatchObject({
      runs: [{
        properties: { changes: 1, untried: 0, exitStatus: 0 },
        results: [{ ruleId: 'survived-mutation', level: 'warning' }],
      }],
    });
  });

  it.each([
    { argv: [], exitStatus: 0 },
    { argv: ['--fail-on-survivors'], exitStatus: 2 },
    { argv: ['--fail-on-survivors', 'add'], exitStatus: 0 },
    { argv: ['--fail-on-survivors', '--max-mutants', '1'], exitStatus: 0 },
  ])('exits with $exitStatus for $argv, and gives the result whole with --json', async (testCase) =>
  {
    const project = await setUpSpecMutatedProject(createSpecMutationProver());

    const run = await runSpecBellInContext(project.context, ['mutate', '--json', ...testCase.argv]);

    expect(run.exitStatus).toBe(testCase.exitStatus);
    expect(JSON.parse(run.stdout)).toMatchObject({
      ok: true,
      result: {
        name: 'app',
        version: '1.0.0',
        mutants: expect.arrayContaining([
          expect.objectContaining({
            functionPath: 'app::add',
            kind: 'arithmetic',
            place: { path: SPEC_MUTATED_PATH, line: 1, column: 35 },
            original: '+',
            replacement: '-',
            outcome: expect.objectContaining({ state: 'caught' }) as unknown,
          }),
        ]) as unknown,
        failsOnSurvivors: testCase.argv.length > 0,
      },
    });
  });
});

const buildMutant = (line: number, outcome: MutantOutcome | null): ReportedMutant =>
{
  return {
    functionPath: 'codec::encode',
    kind: 'arithmetic',
    place: { path: 'src/codec.rt', line: line, column: 4 },
    original: '*',
    replacement: '/',
    outcome: outcome,
  };
};

const survived: MutantOutcome = { state: 'survived' };
const caught: MutantOutcome = {
  state: 'caught',
  message: 'returns : ⟦0 ≤ result⟧\nwhere a = args.a',
  place: { path: 'src/codec.rt', line: 9, column: 2 },
};

const buildResult = (changes: Partial<MutateResult>): MutateResult =>
{
  return {
    projectFolder: '/work/codec',
    name: packageNameSchema.parse('codec'),
    version: versionSchema.parse('1.0.0'),
    mutants: [],
    unmutatedFunctions: [],
    stoppedBy: null,
    failsOnSurvivors: false,
    ...changes,
  };
};

describe('the output of mutateCommand', () =>
{
  const mixed = buildResult({
    mutants: [
      buildMutant(1, survived),
      buildMutant(2, caught),
      buildMutant(3, { state: 'undecided', message: 'the prover ran out of time' }),
      buildMutant(4, { state: 'not-compiled', message: 'no `/` for Point' }),
      buildMutant(5, null),
    ],
    unmutatedFunctions: [
      { path: 'codec::first', place: { path: 'src/codec.rt', line: 7, column: 1 }, reason: 'no-contract' },
      { path: 'codec::second', place: { path: 'src/codec.rt', line: 8, column: 1 }, reason: 'no-contract' },
      { path: 'codec::third', place: { path: 'src/codec.rt', line: 9, column: 1 }, reason: 'unreadable-body' },
    ],
    stoppedBy: 'timeout',
  });

  it('marks each survivor and undecided change, and the time limit only once for the step', () =>
  {
    const file = join(mixed.projectFolder, 'src/codec.rt');

    expect(mutateCommand.annotations?.(mixed)).toEqual([
      {
        level: 'warning',
        title: 'Change survived in codec::encode',
        message: '`*` became `/`.\nThe proof accepted this change. Check whether it alters the behavior you want.',
        place: { filePath: file, line: 1, column: 4 },
      },
      {
        level: 'warning',
        title: 'Undecided change in codec::encode',
        message: '`*` became `/`.\nthe prover ran out of time',
        place: { filePath: file, line: 3, column: 4 },
      },
      {
        level: 'warning',
        title: 'Mutation run timed out',
        message: 'Time ran out before all chosen changes were tried. Increase --timeout or select fewer functions.',
      },
    ]);
  });

  it('reports why a run failed with 3 even when no change survived', () =>
  {
    const message = 'out of time\n' + 'x'.repeat(5000) + 'beyond the limit';
    const result = buildResult({
      mutants: [buildMutant(1, { state: 'undecided', message: message }), buildMutant(2, null)],
      stoppedBy: 'timeout',
      failsOnSurvivors: true,
    });

    expect(mutateCommand.exitStatus?.(result)).toBe(3);
    const annotations = mutateCommand.annotations?.(result);

    expect(annotations).toMatchObject([
      { level: 'error', title: 'Undecided change in codec::encode' },
      { level: 'error', title: 'Mutation run timed out' },
    ]);
    expect(annotations?.[0]?.message).toContain('out of time');
    expect(annotations?.[0]?.message).not.toContain('beyond the limit');
  });

  it('leaves a list, a deliberate limit and an interrupt without a finding alone', () =>
  {
    const result = buildResult({ mutants: [buildMutant(1, caught), buildMutant(2, null)], stoppedBy: 'max-mutants' });

    expect(mutateCommand.annotations?.(result)).toEqual([]);
    expect(mutateCommand.annotations?.({ ...result, stoppedBy: 'interrupt' })).toEqual([]);
    expect(
      mutateCommand.annotations?.({
        listed: true,
        name: result.name,
        version: result.version,
        projectFolder: result.projectFolder,
        availableCount: 0,
        mutants: [],
        unmutatedFunctions: [],
      }),
    ).toEqual([]);
  });

  it('shows the survivors with what they mean, the undecided changes, and what was left out', () =>
  {
    expect(drawSpecResult(mutateCommand, mixed).plain).toBe(`warning  1 change survived
  caught        1  20 %
  survived      1  20 %
  undecided     1  20 %
  not compiled  1  20 %
  untried       1  20 %

Survived:
  src/codec.rt:1:4 in codec::encode: \`*\` became \`/\`

A survivor shows a behavior the contract does not pin down, or a change that alters no behavior. It is no proof of a bug.

Undecided:
  src/codec.rt:3:4 in codec::encode: \`*\` became \`/\`
    the prover ran out of time

Not changed, for want of a contract:
  codec::first, codec::second

Not changed, since bell cannot read the body:
  codec::third

1 change was not tried, since the time of the run ended. A higher \`--timeout\` tries more, and so does a run on fewer functions
`);
    expect(drawSpecResult(mutateCommand, mixed).person).toBe(`
  ▲ 1 change survived

    ━━━━━━━━╱╱╱╱╱╱╱╱■■■■■■■■════════╳╳╳╳╳╳╳╳

    ━ caught          1    20 %
    ╱ survived        1    20 %
    ■ undecided       1    20 %
    ═ not compiled    1    20 %
    ╳ untried         1    20 %

  Survived
    src/codec.rt:1:4 in codec::encode: \`*\` became \`/\`

  A survivor shows a behavior the contract does not pin down, or a change that alters no behavior.
  It is no proof of a bug.

  Undecided
    src/codec.rt:3:4 in codec::encode: \`*\` became \`/\`
      the prover ran out of time

  Not changed, for want of a contract
    codec::first, codec::second

  Not changed, since bell cannot read the body
    codec::third

  1 change was not tried, since the time of the run ended. A higher --timeout tries more, and so
  does a run on fewer functions
`);
  });

  it('names a caught and a not compiled change with --verbose alone', () =>
  {
    const caughtText = `src/codec.rt:2:4 in codec::encode: \`*\` became \`/\`
    src/codec.rt:9:2: returns : ⟦0 ≤ result⟧
      where a = args.a`;
    const drawn = drawSpecResult(mutateCommand, mixed, { isVerbose: true });

    expect(drawn.plain).toContain(caughtText);
    expect(drawn.plain).toContain('no `/` for Point');
    expect(drawSpecResult(mutateCommand, mixed).plain).not.toContain('codec.rt:2:4');
  });

  it.each([
    { title: 'every change is caught', changes: { mutants: [buildMutant(1, caught)] }, start: '✓ No change survived' },
    {
      title: 'a survivor fails the run',
      changes: { mutants: [buildMutant(1, survived)], failsOnSurvivors: true },
      start: '✗ 1 change survived',
    },
    {
      title: 'a change is untried',
      changes: { mutants: [buildMutant(1, caught), buildMutant(2, null)], stoppedBy: 'max-mutants' as const },
      start: '▲ No change survived',
    },
    {
      title: 'the run ended before the first try',
      changes: { mutants: [buildMutant(1, null)], stoppedBy: 'interrupt' as const },
      start: '▲ No change was tried',
    },
    { title: 'nothing can be changed', changes: {}, start: '▲ Nothing to change' },
  ])('says where $title', (testCase) =>
  {
    expect(drawSpecResult(mutateCommand, buildResult(testCase.changes)).person).toContain(`\n  ${testCase.start}\n`);
  });

  it('names the option that lets in more, and none after an interrupt', () =>
  {
    const drawStop = (stoppedBy: MutateResult['stoppedBy']): string =>
    {
      const result = buildResult({ mutants: [buildMutant(1, null)], stoppedBy: stoppedBy });

      return drawSpecResult(mutateCommand, result).plain;
    };

    expect(drawStop('max-mutants')).toContain('1 change was not tried, since `--max-mutants` let in no more.');
    expect(drawStop('timeout')).toContain('A higher `--timeout` tries more');
    expect(drawStop('interrupt')).toContain('1 change was not tried, since the run was interrupted\n');
  });

  it('says that a statement was left out, and shortens a long body', () =>
  {
    const result = buildResult({
      mutants: [
        { ...buildMutant(1, survived), original: 'push(x);', replacement: ' \n ' },
        { ...buildMutant(2, survived), original: `{ ${'x + '.repeat(40)}1 }`, replacement: '{ 0 }' },
      ],
    });
    const { plain } = drawSpecResult(mutateCommand, result);

    expect(plain).toContain('`push(x);` was left out\n');
    expect(plain).toMatch(/: `\{ [x+ ]{57}…` became `\{ 0 \}`\n/u);
  });

  it('lets no source and no message steer the terminal or forge a line', () =>
  {
    const result = buildResult({
      mutants: [
        { ...buildMutant(1, survived), functionPath: 'a\u202eb', original: 'x\n\x1b[2Jy' },
        buildMutant(2, { state: 'undecided', message: 'bad\u202e\rEvery change' }),
      ],
    });
    const { plain } = drawSpecResult(mutateCommand, result);

    expect(plain).toContain('src/codec.rt:1:4 in ab: `x [2Jy` became `/`\n');
    expect(plain).not.toMatch(/\u202e|\r|^Every/mu);
  });
});
