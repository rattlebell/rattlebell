import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';
import type { LintResult } from '@rattlebell/contract/lint-command';
import type { LintOutcome, SourceLint } from '@rattlebell/proof-system/proof-system';

import type { SpecProofSystem } from '../testing/proof-system.ts';

import { parseJsonText } from '@rattlebell/contract/json-text';
import { lintCommandJsonDocumentSchema } from '@rattlebell/contract/lint-command';
import { packageNameSchema } from '@rattlebell/contract/names';
import { buildSpecSourcesRejected } from '@rattlebell/proof-system/rejected-sources.fixtures';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { runSpecBellInContext } from '../testing/command-run.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import {
  buildStoreWorkFolderPattern,
  createSpecProofSystem,
  setUpSpecCompilerProject,
} from '../testing/proof-system.ts';
import { lintCommand } from './lint.ts';

vi.mock('../lib/project.ts', { spy: true });
vi.mock('../lib/project-files.ts', { spy: true });

const INPUT = { options: { 'allow-code-warnings': false, 'sarif': null, 'overwrite': false }, positionals: [] };

const contractLint: SourceLint = {
  name: 'always_true',
  subject: 'contract',
  level: 'warning',
  message: 'this `ensures` clause of `scale` promises nothing: it is just `⊤`',
  suggestion: 'say what `scale` gives a caller,\nor remove the clause',
  place: { path: 'src/lib.rt', line: 3, column: 7 },
};
const deniedLint: SourceLint = {
  name: 'unused_variables',
  subject: 'code',
  level: 'error',
  message: 'unused variable: `factor`',
  suggestion: null,
  place: { path: 'src/lib.rt', line: 2, column: 14 },
};
const codeLint: SourceLint = {
  name: 'dead_code',
  subject: 'code',
  level: 'warning',
  message: 'function `helper` is never used',
  suggestion: null,
  place: { path: 'bins/serve/src/main.rt', line: 9, column: 4 },
};
const placelessLint: SourceLint = { ...codeLint, name: 'unused_imports', message: 'unused import', place: null };

const buildLintResult = (lints: SourceLint[]): LintResult =>
{
  return { projectName: packageNameSchema.parse('app'), projectFolder: '/work/app', lints: lints };
};

const createAnsweringProofSystem = (outcome: LintOutcome): SpecProofSystem =>
{
  return createSpecProofSystem({ lintProject: () => Promise.resolve({ success: true, value: outcome }) });
};

describe('lintCommand', () =>
{
  it('lints in a folder of its own the store keeps for the project, without a bound', async () =>
  {
    const lints = [contractLint, codeLint];
    const proofSystem = createAnsweringProofSystem({ kind: 'linted', lints: lints });
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });

    expect(await lintCommand.run(INPUT, project.context)).toEqual({
      success: true,
      value: { projectName: 'app', projectFolder: project.projectFolderPath, lints: lints },
    });
    expect(proofSystem.lintRuns).toMatchObject([{
      workFolderPath: expect.stringMatching(buildStoreWorkFolderPattern('lint')) as unknown,
      timeoutSeconds: null,
    }]);
    expect(proofSystem.starts).toMatchObject([{ commandText: 'bell lint' }]);
    expect(project.reportedEvents).toEqual([
      { kind: 'activity', label: 'Reading the lints of the project', progress: null },
    ]);
  });

  it('refuses a second run of the project while the first one lints', async () =>
  {
    const outcomesMeanwhile: BellResult<LintResult>[] = [];
    const proofSystem: SpecProofSystem = createSpecProofSystem({
      lintProject: async () =>
      {
        outcomesMeanwhile.push(await lintCommand.run(INPUT, project.context));

        return { success: true, value: { kind: 'linted', lints: [] } };
      },
    });
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });

    getSpecValue(await lintCommand.run(INPUT, project.context));

    expect(outcomesMeanwhile).toMatchObject([{
      success: false,
      error: {
        code: 'project-busy',
        message: `Another \`bell lint\` works on this project, the process ${process.pid}.`,
        fix: expect.stringContaining('then run `bell lint` again') as unknown,
      },
    }]);
  });

  it('ends with the errors of the compiler where it rejects the sources, since it lints none of them then', async () =>
  {
    const rejected = buildSpecSourcesRejected({
      crateName: 'geometry',
      message: 'expected `;`',
      place: { path: 'src/lib.rt', line: 3, column: 7 },
      unknownInternalCrateName: 'units___codec',
    });
    const project = await setUpSpecCompilerProject({ proofSystem: createAnsweringProofSystem(rejected.value) });

    expect(getSpecError(await lintCommand.run(INPUT, project.context))).toEqual({
      code: 'build-failed',
      rejectedSources: {
        projectName: 'app',
        projectFolder: project.projectFolderPath,
        errors: [
          { crateName: 'geometry', message: 'expected `;`', place: { path: 'src/lib.rt', line: 3, column: 7 } },
        ],
      },
      message: `The compiler rejects the sources of the project:
  geometry src/lib.rt:3:7: expected \`;\``,
      fix:
        'The crate units___codec is internal to units: only that package can use it, and any other one uses what the main crate units offers. Fix each error at the place it names, or, in an installed package, install another version of it, then run `bell lint` again.',
    });
  });

  it('shows the contracts first, then what the project denies, then the other code', () =>
  {
    const result = buildLintResult([contractLint, codeLint, deniedLint, placelessLint]);

    expect(drawSpecResult(lintCommand, result)).toEqual({
      person: `
  ✗ Contracts that say less than they seem to: 1 lint
    src/lib.rt:3:7 always_true: this \`ensures\` clause of \`scale\` promises nothing: it is just \`⊤\`
    Suggestion: say what \`scale\` gives a caller,
        or remove the clause
    Where one is meant so, #[allow(NAME, reason = "WHY")] on its function silences the lint, but
    not without a reason

  ✗ Denied by the project: 1 lint
    src/lib.rt:2:14 unused_variables: unused variable: \`factor\`

  ▲ Code: 2 lints
    bins/serve/src/main.rt:9:4 dead_code: function \`helper\` is never used
    unused_imports: unused import
`,
      plain: `Contracts that say less than they seem to: 1 lint
  src/lib.rt:3:7 always_true: this \`ensures\` clause of \`scale\` promises nothing: it is just \`⊤\`
  Suggestion: say what \`scale\` gives a caller,
      or remove the clause
  Where one is meant so, \`#[allow(NAME, reason = "WHY")]\` on its function silences the lint, but not without a reason
Denied by the project: 1 lint
  src/lib.rt:2:14 unused_variables: unused variable: \`factor\`
warning  Code: 2 lints
  bins/serve/src/main.rt:9:4 dead_code: function \`helper\` is never used
  unused_imports: unused import
`,
    });
  });

  it('says in one line that there is no lint', () =>
  {
    expect(drawSpecResult(lintCommand, buildLintResult([]))).toEqual({
      person: `
  ✓ No lint in app
`,
      plain: `No lint in app
`,
    });
  });

  it.each([
    { title: 'there is no lint', lints: [], status: 0 },
    { title: 'a contract has a lint', lints: [contractLint, codeLint], status: 2 },
    { title: 'the project denies a lint', lints: [codeLint, deniedLint], status: 2 },
    { title: 'only the code has warnings', lints: [codeLint], status: 3 },
  ])('exits with $status when $title', (testCase) =>
  {
    expect(lintCommand.exitStatus?.(buildLintResult(testCase.lints))).toBe(testCase.status);
  });

  it.each([
    { title: 'no lints', lints: [], status: 0 },
    { title: 'only code warnings', lints: [codeLint, placelessLint], status: 0 },
    { title: 'a warning on a contract', lints: [contractLint], status: 2 },
    { title: 'a denied code lint', lints: [codeLint, deniedLint], status: 2 },
    { title: 'a mix of both kinds of warnings', lints: [contractLint, codeLint], status: 2 },
  ])('keeps every finding for $title with --allow-code-warnings', async ({ lints, status }) =>
  {
    const proofSystem = createAnsweringProofSystem({ kind: 'linted', lints: lints });
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });
    const run = await runSpecBellInContext(project.context, ['lint', '--allow-code-warnings', '--json']);

    expect(run.exitStatus).toBe(status);
    const json = parseJsonText(run.stdout);
    const document = lintCommandJsonDocumentSchema.parse(json);
    expect(document).toEqual(json);
    if (!document.ok)
    {
      throw new Error(document.error.message);
    }

    const { result } = document;
    expect(result).toEqual({
      projectName: 'app',
      projectFolder: project.projectFolderPath,
      lints: lints,
      allowCodeWarnings: true,
    });
    const ordinary = { ...buildLintResult(lints), projectFolder: project.projectFolderPath };

    expect(drawSpecResult(lintCommand, result)).toEqual(drawSpecResult(lintCommand, ordinary));
    expect(lintCommand.annotations?.(result)).toEqual(lintCommand.annotations?.(ordinary));
  });

  it('keeps a compiler error with --allow-code-warnings', async () =>
  {
    const rejected = buildSpecSourcesRejected({
      crateName: 'app',
      message: 'expected an expression',
      place: { path: 'src/lib.rt', line: 2, column: 7 },
    });
    const project = await setUpSpecCompilerProject({ proofSystem: createAnsweringProofSystem(rejected.value) });
    const run = await runSpecBellInContext(project.context, ['lint', '--allow-code-warnings', '--json']);

    expect(run.exitStatus).toBe(1);
    expect(lintCommandJsonDocumentSchema.parse(parseJsonText(run.stdout))).toMatchObject({
      ok: false,
      error: { code: 'build-failed' },
    });
  });

  it.each([
    { title: 'a clean run', lints: [], status: 0 },
    { title: 'a contract', lints: [contractLint], status: 2 },
    { title: 'a denied lint', lints: [deniedLint], status: 2 },
    { title: 'a warning', lints: [codeLint], status: 3 },
  ])('writes a complete SARIF report for $title and keeps the lint status', async ({ lints, status }) =>
  {
    const proofSystem = createAnsweringProofSystem({ kind: 'linted', lints: lints });
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });
    const context = { ...project.context, cwd: join(project.projectFolderPath, 'src') };
    const relative = 'reports/command line.sarif';
    const filePath = join(context.cwd, relative);
    const run = await runSpecBellInContext(context, ['lint', '--json', '--sarif', relative]);

    expect(run.exitStatus).toBe(status);
    const json = parseJsonText(run.stdout);
    expect(lintCommandJsonDocumentSchema.parse(json)).toEqual(json);
    expect(json).toMatchObject({ ok: true, result: { sarifFile: filePath, lints: lints } });
    expect(parseJsonText(await readFile(filePath, 'utf8'))).toMatchObject({
      version: '2.1.0',
      runs: [{ results: lints.map((lint) => ({ ruleId: lint.name })) }],
    });
  });

  it('only replaces a report on request and still writes warnings that can pass', async () =>
  {
    const proofSystem = createAnsweringProofSystem({ kind: 'linted', lints: [codeLint] });
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });
    const filePath = join(project.projectFolderPath, 'lints.sarif');
    const args = ['lint', '--allow-code-warnings', '--sarif', 'lints.sarif'];

    await writeFile(filePath, 'old');
    const existing = await runSpecBellInContext(project.context, [...args, '--json']);

    expect(existing.exitStatus).toBe(1);
    expect(parseJsonText(existing.stdout)).toMatchObject({ ok: false, error: { code: 'lint-report-exists' } });
    expect(await readFile(filePath, 'utf8')).toBe('old');

    const replaced = await runSpecBellInContext(project.context, [...args, '--plain', '--overwrite']);

    expect(replaced.exitStatus).toBe(0);
    expect(replaced.stdout).toContain(`Wrote the SARIF report to ${filePath}`);
    expect(parseJsonText(await readFile(filePath, 'utf8'))).toMatchObject({
      runs: [{ results: [{ level: 'warning', ruleId: 'dead_code' }] }],
    });
  });

  it('leaves the old report alone when the compiler rejects the sources', async () =>
  {
    const rejected = buildSpecSourcesRejected({ crateName: 'app', message: 'expected an expression' });
    const project = await setUpSpecCompilerProject({ proofSystem: createAnsweringProofSystem(rejected.value) });
    const filePath = join(project.projectFolderPath, 'lints.sarif');

    await writeFile(filePath, 'old');
    const run = await runSpecBellInContext(project.context, ['lint', '--json', '--sarif', filePath, '--overwrite']);

    expect(run.exitStatus).toBe(1);
    expect(parseJsonText(run.stdout)).toMatchObject({ ok: false, error: { code: 'build-failed' } });
    expect(await readFile(filePath, 'utf8')).toBe('old');
  });

  it.each([['--overwrite'], ['--sarif', '']])(
    'refuses %s without a path before starting the compiler',
    async (...args) =>
    {
      const proofSystem = createAnsweringProofSystem({ kind: 'linted', lints: [] });
      const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });
      const run = await runSpecBellInContext(project.context, ['lint', '--json', ...args]);

      expect(run.exitStatus).toBe(1);
      expect(parseJsonText(run.stdout)).toMatchObject({ ok: false, error: { code: 'invalid-request' } });
      expect(proofSystem.lintRuns).toEqual([]);
    },
  );

  it('annotates the lines in the order it shows them, with an error for each lint that ends it with 2', () =>
  {
    const result = buildLintResult([contractLint, codeLint, deniedLint, placelessLint]);

    expect(lintCommand.annotations?.(result)).toEqual([
      {
        level: 'error',
        title: 'always_true',
        message:
          'this `ensures` clause of `scale` promises nothing: it is just `⊤`\nsay what `scale` gives a caller,\nor remove the clause',
        place: { filePath: join('/work/app/src/lib.rt'), line: 3, column: 7 },
      },
      {
        level: 'error',
        title: 'unused_variables',
        message: 'unused variable: `factor`',
        place: { filePath: join('/work/app/src/lib.rt'), line: 2, column: 14 },
      },
      {
        level: 'warning',
        title: 'dead_code',
        message: 'function `helper` is never used',
        place: { filePath: join('/work/app/bins/serve/src/main.rt'), line: 9, column: 4 },
      },
      { level: 'warning', title: 'unused_imports', message: 'unused import' },
    ]);
  });
});
