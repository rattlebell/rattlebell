import type { Version } from '@rattlebell/contract/versions';

import type { TestFunctionTarget } from '../proof-system.ts';
import type { ToolRunEndFinished } from './diagnostic-lines.ts';
import type { ToolProject } from './tool-project.ts';

import { programNameSchema, testFileNameSchema } from '@rattlebell/contract/names';
import { versionSchema } from '@rattlebell/contract/versions';
import { describe, expect, it } from 'vitest';

import { noPackagePrograms } from '../package-programs.ts';
import { buildSpecCrate } from '../proof-crate.fixtures.ts';
import { specProgramProject, specProjectWithPrograms } from './spec-project.fixtures.ts';
import {
  EXAMPLE_CRATE_NAME_TAKEN_REASON,
  listToolTestTargets,
  readDocTestReport,
  readTestReport,
} from './test-report.ts';
import { toolPathSchema } from './tool-places.ts';
import { buildTestToolProject } from './tool-project.ts';

const libraryToolProject = buildTestToolProject(specProjectWithPrograms, {
  found: [testFileNameSchema.parse('Upper-Case')],
  faults: [],
});

const passedEnd: ToolRunEndFinished = { kind: 'exited', exitCode: 0 };
const failedEnd: ToolRunEndFinished = { kind: 'exited', exitCode: 101 };

const specTest = { target: 'acme__top', kind: 'lib', name: 'tests::spec', outcome: 'ok', output: '', note: '' };

const readLine = (params: {
  lastOutputLine: string | null;
  end: ToolRunEndFinished;
  target?: TestFunctionTarget;
}): ReturnType<typeof readTestReport> =>
{
  return readTestReport({
    toolProject: libraryToolProject,
    targets: listToolTestTargets(libraryToolProject, params.target ?? null),
    end: params.end,
    lastOutputLine: params.lastOutputLine,
  });
};

const buildReportLine = (tests: object[], success: boolean): string =>
{
  return JSON.stringify({ format: 1, proved: false, success: success, tests: tests });
};

describe('listToolTestTargets', () =>
{
  it('names every target of a library, a program by its crate and a test file as it is written', () =>
  {
    expect(listToolTestTargets(libraryToolProject, null)).toEqual([
      { kind: 'lib', name: 'acme__top', target: { kind: 'library' } },
      { kind: 'bin', name: 'serve', target: { kind: 'program', name: 'serve' } },
      { kind: 'bin', name: 'program', target: { kind: 'program', name: '2048' } },
      { kind: 'test', name: 'Upper-Case', target: { kind: 'test-file', name: 'Upper-Case' } },
    ]);
  });

  it('names no library for a package that is a program', () =>
  {
    const toolProject = buildTestToolProject(specProgramProject, { found: [], faults: [] });

    expect(listToolTestTargets(toolProject, null)).toEqual([
      { kind: 'bin', name: 'acme__app', target: { kind: 'program', name: 'app' } },
    ]);
  });

  it('names the one target asked for, and throws for one the project lacks', () =>
  {
    const program: TestFunctionTarget = { kind: 'program', name: programNameSchema.parse('2048') };
    const missingProgram: TestFunctionTarget = { kind: 'program', name: programNameSchema.parse('gone') };

    expect(listToolTestTargets(libraryToolProject, program)).toEqual([
      { kind: 'bin', name: 'program', target: program },
    ]);
    expect(() => listToolTestTargets(libraryToolProject, missingProgram)).toThrow('no target program gone');
  });
});

describe('readTestReport', () =>
{
  it('answers each test for its target, in the order of the tool', () =>
  {
    const line = buildReportLine([
      specTest,
      { ...specTest, name: 'tests::slow', outcome: 'ignored' },
      { ...specTest, target: 'program', kind: 'bin', name: 'plays' },
      { ...specTest, target: 'Upper-Case', kind: 'test', name: 'is_loud' },
    ], true);

    expect(readLine({ lastOutputLine: line, end: passedEnd })).toEqual({
      success: true,
      value: [
        { target: { kind: 'library' }, name: 'tests::spec', outcome: 'passed' },
        { target: { kind: 'library' }, name: 'tests::slow', outcome: 'left-out', reason: null },
        { target: { kind: 'program', name: '2048' }, name: 'plays', outcome: 'passed' },
        { target: { kind: 'test-file', name: 'Upper-Case' }, name: 'is_loud', outcome: 'passed' },
      ],
    });
  });

  it('answers no test for a run that found none', () =>
  {
    const report = readLine({ lastOutputLine: buildReportLine([], true), end: passedEnd });

    expect(report).toEqual({ success: true, value: [] });
  });

  it.each([
    {
      title: 'the text of a panic, after what the test printed',
      output:
        "before the panic\nalso before\nthread 'tests::prints_and_fails' panicked at src/lib.rt:22:9:\nassertion `left == right` failed: the volume is\nwrong\n  left: 101\n right: 100\n",
      note: '',
      message: 'assertion `left == right` failed: the volume is\nwrong\n  left: 101\n right: 100',
      printedText: 'before the panic\nalso before',
      crateName: 'acme__top',
      place: { path: 'src/lib.rt', line: 22, column: 9 },
    },
    {
      title: 'the text of a panic that names no thread',
      output: 'panicked at src/lib.rt:28:17:\ncalled `Option::unwrap()` on a `None` value\n',
      note: '',
      message: 'called `Option::unwrap()` on a `None` value',
      printedText: '',
      crateName: 'acme__top',
      place: { path: 'src/lib.rt', line: 28, column: 17 },
    },
    {
      title: 'the text of a panic in a dependency',
      output: 'panicked at dependencies/acme__base/src/lib.rt:2:5:\nattempt to add with overflow\n',
      note: '',
      message: 'attempt to add with overflow',
      printedText: '',
      crateName: 'acme__base',
      place: { path: 'src/lib.rt', line: 2, column: 5 },
    },
    {
      title: 'the text of a panic in the standard library, whose place stands in the printed text alone',
      output: '  tried\npanicked at /toolchain/std/core.rt:2:5:\nindex out of bounds\n',
      note: '',
      message: 'index out of bounds',
      printedText: '  tried\npanicked at /toolchain/std/core.rt:2:5:',
      crateName: 'acme__top',
      place: null,
    },
    {
      title: 'the text of the last panic',
      output:
        "thread 'a' panicked at src/lib.rt:1:1:\nthe first\nthread 'tests::spec' panicked at src/lib.rt:3:9:\nthe last\n",
      note: '',
      message: 'the last',
      printedText: "thread 'a' panicked at src/lib.rt:1:1:\nthe first",
      crateName: 'acme__top',
      place: { path: 'src/lib.rt', line: 3, column: 9 },
    },
    {
      title: 'the text of a panic with what the test prints after it, whose last line starts no panic',
      output: "thread 'tests::forges' panicked at src/lib.rt:66:9:\nown words\npanicked at src/lib.rt:1:1:",
      note: '',
      message: 'own words\npanicked at src/lib.rt:1:1:',
      printedText: '',
      crateName: 'acme__top',
      place: { path: 'src/lib.rt', line: 66, column: 9 },
    },
    {
      title: 'the error a test returns',
      output: 'tried\nError: "no luck"\n',
      note: '',
      message: 'Error: "no luck"',
      printedText: 'tried',
      crateName: 'acme__top',
      place: null,
    },
    {
      title: 'the whole of a text longer than a report shows',
      output: `panicked at src/lib.rt:4:5:\n${'x'.repeat(5000)}\n`,
      note: '',
      message: 'x'.repeat(5000),
      printedText: '',
      crateName: 'acme__top',
      place: { path: 'src/lib.rt', line: 4, column: 5 },
    },
    {
      title: 'the note of a test that did not panic',
      output: 'calm\n',
      note: 'note: test did not panic as expected',
      message: 'test did not panic as expected',
      printedText: 'calm\n',
      crateName: 'acme__top',
      place: null,
    },
    {
      title: 'the note of a program that ended early',
      output: '',
      note: 'note: the program ended with status 0 before the test returned',
      message: 'the program ended with status 0 before the test returned',
      printedText: '',
      crateName: 'acme__top',
      place: null,
    },
    {
      title: 'the note of a program that ended early, where a child it started panicked',
      output: 'panicked at src/lib.rt:4:5:\nexpected of the child\n',
      note: 'note: the program ended with status 0 before the test returned',
      message: 'the program ended with status 0 before the test returned',
      printedText: 'panicked at src/lib.rt:4:5:\nexpected of the child\n',
      crateName: 'acme__top',
      place: null,
    },
    {
      title: 'the text of a panic that names no place',
      output: 'panicked: attempt to add with overflow\n',
      note: '',
      message: 'attempt to add with overflow',
      printedText: '',
      crateName: 'acme__top',
      place: null,
    },
    {
      title: 'the text of the last panic, which names no place, below one that does',
      output:
        "panicked at src/lib.rt:1:1:\nthe first\nthread 'tests::spec' panicked: attempt to add with overflow\nin 128 bits\n",
      note: '',
      message: 'attempt to add with overflow\nin 128 bits',
      printedText: 'panicked at src/lib.rt:1:1:\nthe first',
      crateName: 'acme__top',
      place: null,
    },
    {
      title: 'the note of a crash',
      output: 'Error: not the reason\n',
      note:
        'note: the test crashed (exit status: 3): a stack overflow, too little memory or a bad pointer ends a program so',
      message:
        'the test crashed (exit status: 3): a stack overflow, too little memory or a bad pointer ends a program so',
      printedText: 'Error: not the reason\n',
      crateName: 'acme__top',
      place: null,
    },
    {
      title: 'the note of a test that panics with another text than expected, at the place of the panic',
      output: "thread 'tests::panics_otherwise' panicked at src/lib.rt:45:9:\nanother cause\n",
      note:
        'note: panic did not contain expected string\n      panic message: "another cause"\n expected substring: "overflow"',
      message:
        'panic did not contain expected string\n      panic message: "another cause"\n expected substring: "overflow"',
      printedText: "thread 'tests::panics_otherwise' panicked at src/lib.rt:45:9:\nanother cause\n",
      crateName: 'acme__top',
      place: { path: 'src/lib.rt', line: 45, column: 9 },
    },
    {
      title: 'that it says no more for a panic without a text',
      output: 'panicked at src/lib.rt:4:5:\n\n',
      note: '',
      message: 'it says no more',
      printedText: 'panicked at src/lib.rt:4:5:\n\n',
      crateName: 'acme__top',
      place: { path: 'src/lib.rt', line: 4, column: 5 },
    },
  ])('gives as the reason $title', ({ output, note, message, printedText, crateName, place }) =>
  {
    const line = buildReportLine([{ ...specTest, outcome: 'failed', output: output, note: note }], false);

    expect(readLine({ lastOutputLine: line, end: failedEnd })).toEqual({
      success: true,
      value: [{
        target: { kind: 'library' },
        name: 'tests::spec',
        outcome: 'failed',
        failure: { crateName: crateName, message: message, place: place, printedText: printedText },
      }],
    });
  });

  it.each([
    { title: 'without a line', line: null, end: failedEnd },
    { title: 'with a last line that is no JSON', line: 'test tests::spec ... ok', end: failedEnd },
    { title: 'at a refusal of the tool', line: null, end: { kind: 'exited' as const, exitCode: 1 } },
  ])('answers nothing for a run that failed $title', ({ line, end }) =>
  {
    expect(readLine({ lastOutputLine: line, end: end })).toEqual({ success: true, value: null });
  });

  const failedTest = { ...specTest, outcome: 'failed' };

  it.each([
    {
      title: 'a run that passed without its last line',
      line: null,
      end: passedEnd,
      error: 'does not end with the line',
    },
    {
      title: 'another format',
      line: '{"format":2,"success":true,"tests":[]}',
      end: passedEnd,
      error: 'form that is not known',
    },
    {
      title: 'an outcome that is not known',
      line: buildReportLine([{ ...specTest, outcome: 'flaky' }], true),
      end: passedEnd,
      error: 'form that is not known',
    },
    {
      title: 'a success with a failed test',
      line: buildReportLine([failedTest], true),
      end: passedEnd,
      error: 'contradicts itself',
    },
    {
      title: 'a failure without a failed test',
      line: buildReportLine([specTest], false),
      end: failedEnd,
      error: 'contradicts itself',
    },
    {
      title: 'a success that ends as a failure',
      line: buildReportLine([specTest], true),
      end: failedEnd,
      error: 'its output says that no test failed',
    },
    {
      title: 'a failure that ends as a success',
      line: buildReportLine([failedTest], false),
      end: passedEnd,
      error: 'its output says that a test failed',
    },
    {
      title: 'a success a signal ended',
      line: buildReportLine([specTest], true),
      end: { kind: 'killed' as const, signal: 'SIGKILL' as const },
      error: 'killed by the signal SIGKILL',
    },
    {
      title: 'a target the project lacks',
      line: buildReportLine([{ ...specTest, target: 'acme__base' }], true),
      end: passedEnd,
      error: 'it names the target lib acme__base',
    },
  ])('fails for $title', ({ line, end, error }) =>
  {
    const report = readLine({ lastOutputLine: line, end: end });

    expect(report).toMatchObject({ success: false });
    expect(report.success ? null : report.error).toContain(error);
  });

  it('fails for a target the run did not ask for', () =>
  {
    const program: TestFunctionTarget = { kind: 'program', name: programNameSchema.parse('serve') };

    const report = readLine({
      lastOutputLine: buildReportLine([specTest], true),
      end: passedEnd,
      target: program,
    });

    expect(report).toMatchObject({ success: false });
  });
});

describe('readDocTestReport', () =>
{
  const laterVersion = versionSchema.parse('0.1.0-preview.5');

  // Of a compiler of which nothing is known, unless the case names one.
  const readLines = (params: {
    outputLines: string[];
    end: ToolRunEndFinished;
    toolProject?: ToolProject;
    compilerVersion?: Version;
  }): ReturnType<typeof readDocTestReport> =>
  {
    return readDocTestReport({
      toolProject: params.toolProject ?? libraryToolProject,
      projectFolderPath: toolPathSchema.parse('/work/project'),
      compilerVersion: params.compilerVersion ?? laterVersion,
      end: params.end,
      outputLines: params.outputLines,
    });
  };

  // The output of one failed example, with what the tool says of it.
  const listFailedLines = (sectionLines: string[]): string[] =>
  {
    return [
      '',
      '   Doc-tests acme__top',
      '',
      'running 1 doc test',
      'test src/lib.rt - volume (line 10) ... FAILED',
      '',
      'failures:',
      '',
      '---- src/lib.rt - volume (line 10) stdout ----',
      ...sectionLines,
      '',
      'failures:',
      '    src/lib.rt - volume (line 10)',
      '',
      'test result: FAILED. 0 passed; 1 failed; 0 ignored; 0 filtered out',
    ];
  };

  it('answers the examples that passed and those left out', () =>
  {
    expect(readLines({
      outputLines: [
        'running 2 doc tests',
        'test src/lib.rt - (line 1) ... ok',
        'test src/lib.rt - volume (line 10) ... ignored',
        '',
        'test result: ok. 1 passed; 0 failed; 1 ignored; 0 filtered out',
      ],
      end: passedEnd,
    })).toEqual({
      success: true,
      value: [
        { target: { kind: 'documentation' }, name: 'src/lib.rt - (line 1)', outcome: 'passed' },
        { target: { kind: 'documentation' }, name: 'src/lib.rt - volume (line 10)', outcome: 'left-out', reason: null },
      ],
    });
  });

  it('leaves out each example of a run the compiler refused for its crate name, whatever the tool says of it', () =>
  {
    const documentation = { kind: 'documentation' };

    expect(readLines({
      outputLines: [
        'running 3 doc tests',
        'test src/lib.rt - (line 1) ... FAILED',
        'test src/lib.rt - volume (line 10) ... ok',
        'test src/lib.rt - volume (line 14) ... ignored',
        '',
        'failures:',
        '',
        '---- src/lib.rt - (line 1) stdout ----',
        'the example did not compile:',
        'error: two crates are named `app`',
        '',
        'failures:',
        '    src/lib.rt - (line 1)',
        '',
        'test result: FAILED. 1 passed; 1 failed; 1 ignored; 0 filtered out',
      ],
      end: failedEnd,
    })).toEqual({
      success: true,
      value: [
        {
          target: documentation,
          name: 'src/lib.rt - (line 1)',
          outcome: 'left-out',
          reason: EXAMPLE_CRATE_NAME_TAKEN_REASON,
        },
        {
          target: documentation,
          name: 'src/lib.rt - volume (line 10)',
          outcome: 'left-out',
          reason: EXAMPLE_CRATE_NAME_TAKEN_REASON,
        },
        { target: documentation, name: 'src/lib.rt - volume (line 14)', outcome: 'left-out', reason: null },
      ],
    });
  });

  const appToolProject = buildTestToolProject(
    { crates: [buildSpecCrate('app')], programs: noPackagePrograms },
    { found: [], faults: [] },
  );
  const refusingVersion = versionSchema.parse('0.1.0-preview.4');
  const leftOut = { outcome: 'left-out', reason: EXAMPLE_CRATE_NAME_TAKEN_REASON };

  it.each([
    {
      title: 'leaves out an example that passed beside a crate named app, of a compiler that refuses the name',
      toolProject: appToolProject,
      version: refusingVersion,
      answer: leftOut,
    },
    {
      title: 'takes an example that passed beside a crate named app for passed, of a later compiler',
      toolProject: appToolProject,
      version: laterVersion,
      answer: { outcome: 'passed' },
    },
    {
      title: 'takes an example that passed beside no crate named app for passed, of a compiler that refuses the name',
      toolProject: libraryToolProject,
      version: refusingVersion,
      answer: { outcome: 'passed' },
    },
  ])('$title', ({ toolProject, version, answer }) =>
  {
    expect(readLines({
      outputLines: ['running 1 doc test', 'test src/lib.rt - halve (line 4) ... ok'],
      end: passedEnd,
      toolProject: toolProject,
      compilerVersion: version,
    })).toEqual({
      success: true,
      value: [{ target: { kind: 'documentation' }, name: 'src/lib.rt - halve (line 4)', ...answer }],
    });
  });

  it('takes the refusal for a failure where an example that compiled prints it', () =>
  {
    expect(readLines({
      outputLines: listFailedLines(['the example ended (status 3)', 'error: two crates are named `app`']),
      end: failedEnd,
    })).toMatchObject({ success: true, value: [{ outcome: 'failed' }] });
  });

  it.each([
    { title: 'without an example', lines: ['cargo rattle: no doc tests in /work/project'] },
    { title: 'without an example, in the other spelling', lines: ['cargo-rattle: no doc tests in /work/project'] },
    { title: 'whose filter names none', lines: ['', 'running 0 doc tests', '', 'test result: ok. 0 passed'] },
  ])('answers no test for a library $title', ({ lines }) =>
  {
    expect(readLines({ outputLines: lines, end: passedEnd })).toEqual({ success: true, value: [] });
  });

  it.each([
    {
      title: 'an example that does not compile',
      sectionLines: [
        'the example did not compile:',
        'error: nothing named `missing` is in scope',
        ' --> /work/temporary/cargo-rattle-doc-a1/example0.rt:3:1',
      ],
      message: 'the example did not compile',
      printedText:
        'error: nothing named `missing` is in scope\n --> /work/temporary/cargo-rattle-doc-a1/example0.rt:3:1',
    },
    {
      title: 'an example that panics itself',
      sectionLines: [
        'the example panicked (status -4)',
        'panicked at /work/temporary/cargo-rattle-doc-a1/example0.rt:3:1:',
        'attempt to add with overflow',
      ],
      message: 'attempt to add with overflow',
      printedText: '',
    },
    {
      title: 'an example that panics in the standard library',
      sectionLines: [
        'the example panicked (status -4)',
        'panicked at /toolchain/std/core.rt:2:5:',
        'index out of bounds',
      ],
      message: 'index out of bounds',
      printedText: 'panicked at /toolchain/std/core.rt:2:5:',
    },
    {
      title: 'an example that ends with a status',
      sectionLines: ['the example ended (status 3)'],
      message: 'the example ended (status 3)',
      printedText: '',
    },
    {
      title: 'an example that should panic',
      sectionLines: ['test did not panic as expected (status 0)'],
      message: 'test did not panic as expected (status 0)',
      printedText: '',
    },
    {
      title: 'an example that should not compile',
      sectionLines: ['this example is marked `compile_fail`, and it compiled'],
      message: 'this example is marked `compile_fail`, and it compiled',
      printedText: '',
    },
    {
      title: 'an example that prints lines of the tool',
      sectionLines: [
        'the example ended (status 3)',
        'running 1 doc test',
        'test src/lib.rt - volume (line 10) ... ok',
        '',
        'failures:',
        '',
        '---- src/lib.rt - volume (line 10) stdout ----',
        'the end',
      ],
      message: 'the example ended (status 3)',
      printedText:
        'running 1 doc test\ntest src/lib.rt - volume (line 10) ... ok\n\nfailures:\n\n---- src/lib.rt - volume (line 10) stdout ----\nthe end',
    },
  ])('says why $title failed, at the line of the example', ({ sectionLines, message, printedText }) =>
  {
    expect(readLines({ outputLines: listFailedLines(sectionLines), end: failedEnd })).toEqual({
      success: true,
      value: [{
        target: { kind: 'documentation' },
        name: 'src/lib.rt - volume (line 10)',
        outcome: 'failed',
        failure: {
          crateName: 'acme__top',
          message: message,
          place: { path: 'src/lib.rt', line: 10, column: 1 },
          printedText: printedText,
        },
      }],
    });
  });

  it.each([
    { title: 'the library', path: 'src/lib.rt', crateName: 'acme__top' },
    { title: 'a dependency', path: 'dependencies/acme__base/src/lib.rt', crateName: 'acme__base' },
  ])('names the place of the panic where an example calls into $title that panics', ({ path, crateName }) =>
  {
    const outputLines = listFailedLines([
      'the example panicked (status -4)',
      'said by the example',
      `panicked at /work/project/${path}:2:5:`,
      'attempt to add with overflow',
    ]);

    expect(readLines({ outputLines: outputLines, end: failedEnd })).toEqual({
      success: true,
      value: [{
        target: { kind: 'documentation' },
        name: 'src/lib.rt - volume (line 10)',
        outcome: 'failed',
        failure: {
          crateName: crateName,
          message: 'attempt to add with overflow',
          place: { path: 'src/lib.rt', line: 2, column: 5 },
          printedText: 'said by the example',
        },
      }],
    });
  });

  it('keeps the texts of several examples apart, though the first prints the name of the second', () =>
  {
    const report = readLines({
      outputLines: [
        'running 2 doc tests',
        'test src/lib.rt - a (line 1) ... FAILED',
        'test src/lib.rt - b (line 5) ... FAILED',
        '',
        'failures:',
        '',
        '---- src/lib.rt - a (line 1) stdout ----',
        'the example ended (status 1)',
        '',
        '---- src/lib.rt - b (line 5) stdout ----',
        'forged',
        '',
        '---- src/lib.rt - b (line 5) stdout ----',
        'the example ended (status 2)',
        'said by b',
        '',
        'failures:',
        '    src/lib.rt - a (line 1)',
        '    src/lib.rt - b (line 5)',
        '',
        'test result: FAILED. 0 passed; 2 failed; 0 ignored; 0 filtered out',
      ],
      end: failedEnd,
    });

    expect(report).toMatchObject({
      success: true,
      value: [
        {
          failure: {
            message: 'the example ended (status 1)',
            printedText: '\n---- src/lib.rt - b (line 5) stdout ----\nforged',
          },
        },
        { failure: { message: 'the example ended (status 2)', printedText: 'said by b' } },
      ],
    });
  });

  it.each([
    { title: 'before it counted them', lines: [], end: failedEnd },
    { title: 'with a failure and no example', lines: ['cargo rattle: no doc tests in /work'], end: failedEnd },
  ])('answers nothing for a run that ended $title', ({ lines, end }) =>
  {
    expect(readLines({ outputLines: lines, end: end })).toEqual({ success: true, value: null });
  });

  it.each([
    {
      title: 'a run that lacks an answer',
      lines: ['running 2 doc tests', 'test src/lib.rt - (line 1) ... ok', '', 'test result: ok.'],
      end: passedEnd,
      error: 'it names 1 of the 2 doc tests',
    },
    {
      title: 'a failure that ends as a success',
      lines: listFailedLines(['the example ended (status 3)']),
      end: passedEnd,
      error: 'its output says that a test failed',
    },
    {
      title: 'a success that ends as a failure',
      lines: ['running 1 doc test', 'test src/lib.rt - (line 1) ... ok'],
      end: failedEnd,
      error: 'its output says that no test failed',
    },
    {
      title: 'a failed example without its reason',
      lines: ['running 1 doc test', 'test src/lib.rt - (line 1) ... FAILED', '', 'failures:'],
      end: failedEnd,
      error: 'does not say why',
    },
  ])('fails for $title', ({ lines, end, error }) =>
  {
    const report = readLines({ outputLines: lines, end: end });

    expect(report).toMatchObject({ success: false });
    expect(report.success ? null : report.error).toContain(error);
  });
});
