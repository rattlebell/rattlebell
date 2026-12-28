import type { Result } from '@rattlebell/contract/errors';

import type { ContractsOutcome, FunctionContract } from '../proof-system.ts';
import type { ToolRunEnd } from './diagnostic-lines.ts';

import { describe, expect, it } from 'vitest';

import { buildContractsReportReader, readContractsOutcome } from './contracts-report.ts';
import {
  buildSpecToolRun,
  compilerBugMessages,
  machineFaultMessages,
  specErrorLine,
  specProgramProject,
  specProject,
} from './spec-project.fixtures.ts';
import { buildToolProject } from './tool-project.ts';

const buildCrateLine = (crate: string, marks: string[] = []): Record<string, unknown> =>
{
  return { reason: 'crate', crate: crate, marks: marks };
};

const buildFunctionLine = (
  path: string,
  fields: Record<string, unknown> & { file?: string; line?: number; } = {},
): Record<string, unknown> =>
{
  const { file, line, ...rest } = fields;

  return {
    reason: 'function',
    path: path,
    at: { file: file ?? 'acme__base/src/lib.rt', line: line ?? 1, column: 1 },
    body: null,
    antt: { name: 'volume' },
    const: false,
    header: 'fn volume()',
    from_macro: false,
    exported: true,
    implementation: 'written',
    marks: [],
    parameters: [],
    result: { written: null, resolved: '()' },
    clauses: [],
    clauses_complete: true,
    ...rest,
  };
};

const buildFinishedLine = (functionCount: number): Record<string, unknown> =>
{
  return { reason: 'contracts-finished', exit_status: 0, functions: functionCount, message: null };
};

const refusedLine = { ...buildFinishedLine(0), exit_status: 101 };

const readSpecOutcome = (
  lines: Record<string, unknown>[],
  end: ToolRunEnd | null = null,
): Result<ContractsOutcome, string> =>
{
  const reader = buildContractsReportReader(buildToolProject(specProject));

  return readContractsOutcome(buildSpecToolRun({ reader: reader, lines: lines, end: end }));
};

const loadSpecFunctions = (lines: Record<string, unknown>[]): FunctionContract[] =>
{
  const functionCount = lines.filter((line) => line['reason'] === 'function').length;
  const outcome = readSpecOutcome([...lines, buildFinishedLine(functionCount)]);

  if (!outcome.success || outcome.value.kind !== 'loaded')
  {
    throw new Error('No contracts were loaded.');
  }

  return outcome.value.functions;
};

describe('readContractsOutcome', () =>
{
  it('orders the functions of a crate as its sources do, whatever the order of the tool', () =>
  {
    const functions = loadSpecFunctions([
      buildCrateLine('acme__base'),
      buildFunctionLine('acme__base::later', { line: 9 }),
      buildFunctionLine('acme__base::shapes::first', { file: 'acme__base/src/shapes.rt', line: 1 }),
      buildFunctionLine('acme__base::earlier', { line: 2 }),
      buildFunctionLine('acme__base::by_macro_b', { line: 5 }),
      buildFunctionLine('acme__base::by_macro_a', { line: 5 }),
    ]);

    expect(functions.map((entry) => entry.path)).toEqual([
      'acme__base::earlier',
      'acme__base::by_macro_a',
      'acme__base::by_macro_b',
      'acme__base::later',
      'acme__base::shapes::first',
    ]);
  });

  it('orders the crates as the project does, whatever the order of the tool', () =>
  {
    const functions = loadSpecFunctions([
      buildCrateLine('acme__top'),
      buildFunctionLine('acme__top::volume', { file: 'acme__top/src/lib.rt' }),
      buildCrateLine('acme__base'),
      buildFunctionLine('acme__base::volume'),
      buildCrateLine('acme__middle'),
      buildFunctionLine('acme__middle::volume', { file: 'acme__middle/src/lib.rt' }),
    ]);

    expect(functions.map((entry) => entry.crateName)).toEqual(['acme__base', 'acme__middle', 'acme__top']);
  });

  it.each([
    { title: 'a program', project: specProgramProject, crateName: 'acme__app', file: 'acme__app/src/main.rt' },
    {
      title: 'a root with a main function',
      project: specProject,
      crateName: 'acme__top',
      file: 'acme__top/src/lib.rt',
    },
    {
      title: 'a library below it with a main function',
      project: specProject,
      crateName: 'acme__base',
      file: 'acme__base/src/lib.rt',
    },
  ])('leaves out the allocator the compiler writes into $title', (testCase) =>
  {
    const outcome = readContractsOutcome(buildSpecToolRun({
      reader: buildContractsReportReader(buildToolProject(testCase.project)),
      lines: [
        buildCrateLine(testCase.crateName),
        buildFunctionLine(`${testCase.crateName}::main`, { file: testCase.file }),
        buildFunctionLine(`${testCase.crateName}::__default_allocator::unnamed-definition-2`, {
          file: testCase.file,
          from_macro: true,
        }),
        buildFinishedLine(2),
      ],
      end: null,
    }));

    expect(outcome).toMatchObject({
      success: true,
      value: { kind: 'loaded', functions: [{ path: `${testCase.crateName}::main` }] },
    });
  });

  it('keeps a module of the sources that has the name of that allocator', () =>
  {
    const functions = loadSpecFunctions([
      buildCrateLine('acme__top'),
      buildFunctionLine('acme__top::__default_allocator::allocate', { file: 'acme__top/src/lib.rt' }),
    ]);

    expect(functions.map((entry) => entry.path)).toEqual(['acme__top::__default_allocator::allocate']);
  });

  it.each([
    { crateMarks: [], marks: [], isTotal: false, isPanicFree: false },
    { crateMarks: [], marks: ['never_panics'], isTotal: false, isPanicFree: true },
    { crateMarks: [], marks: ['total'], isTotal: true, isPanicFree: true },
    { crateMarks: ['total'], marks: [], isTotal: true, isPanicFree: true },
    { crateMarks: ['total'], marks: ['partial'], isTotal: false, isPanicFree: false },
    { crateMarks: ['never_panics'], marks: [], isTotal: false, isPanicFree: true },
  ])('reads the marks $marks below the marks $crateMarks of the crate', (testCase) =>
  {
    const [entry] = loadSpecFunctions([
      buildCrateLine('acme__base', testCase.crateMarks),
      buildFunctionLine('acme__base::volume', { marks: testCase.marks }),
    ]);

    expect(entry).toMatchObject({ isTotal: testCase.isTotal, isPanicFree: testCase.isPanicFree });
  });

  it('names a body in the file of its function alone', () =>
  {
    const functions = loadSpecFunctions([
      buildCrateLine('acme__base'),
      buildFunctionLine('acme__base::written', {
        body: { file: 'acme__base/src/lib.rt', byte_start: 12, byte_end: 20 },
        const: true,
      }),
      buildFunctionLine('acme__base::written_elsewhere', {
        line: 2,
        body: { file: 'acme__base/src/shapes.rt', byte_start: 12, byte_end: 20 },
      }),
    ]);

    expect(functions).toMatchObject([
      { proofName: 'volume', body: { startByte: 12, endByte: 20 }, isConst: true },
      { body: null, isConst: false },
    ]);
  });

  it('fills in what a macro wrote into a clause, and names no place for a clause of another crate', () =>
  {
    const [entry] = loadSpecFunctions([
      buildCrateLine('acme__base'),
      buildFunctionLine('acme__base::volume', {
        clauses: [
          {
            kind: 'requires',
            name: 'bounded',
            text: 'length ≤ $most ∧ $other',
            values: { $most: '10' },
            starred: true,
            at: { file: 'acme__middle/src/lib.rt', line: 3, column: 5 },
          },
        ],
      }),
    ]);

    expect(entry?.clauses).toEqual([{
      keyword: 'requires',
      name: 'bounded',
      text: 'length ≤ 10 ∧ $other',
      isAboutRawMemory: true,
      place: null,
    }]);
  });

  it('rejects the sources for an error of theirs, and leaves out a bug of the compiler beside it', () =>
  {
    const outcome = readSpecOutcome([
      ...compilerBugMessages.map((message) => ({ ...specErrorLine, message: message })),
      specErrorLine,
      refusedLine,
    ]);

    expect(outcome).toEqual({
      success: true,
      value: {
        kind: 'sources-rejected',
        errors: [{
          crateName: 'acme__base',
          message: 'nothing named `missing` is in scope',
          place: { path: 'src/lib.rt', line: 2, column: 1 },
        }],
      },
    });
  });

  it.each([
    ...compilerBugMessages,
    ...machineFaultMessages,
  ])('fails in the words of the compiler where it names nothing but its bug or a fault of the machine: %s', (message) =>
  {
    const outcome = readSpecOutcome([{ ...specErrorLine, message: message }, refusedLine]);

    expect(outcome).toEqual({ success: false, error: message });
  });

  it('counts no error of a run that ends otherwise than its last line says', () =>
  {
    expect(readSpecOutcome([specErrorLine, refusedLine], { kind: 'exited', exitCode: 1 })).toEqual({
      success: false,
      error: 'cargo-rattle exited with the code 1, but its output names the code 101',
    });
  });

  it.each([
    {
      title: 'the list ends after an error without its last line',
      lines: [specErrorLine],
      error: 'the list of contracts was cut off',
    },
    {
      title: 'the list ends without its last line',
      lines: [buildCrateLine('acme__base'), buildFunctionLine('acme__base::volume')],
      error: 'the list of contracts was cut off',
    },
    {
      title: 'the last line counts another number of functions',
      lines: [buildCrateLine('acme__base'), buildFunctionLine('acme__base::volume'), buildFinishedLine(2)],
      error: 'the list of contracts was cut off',
    },
    {
      title: 'a function stands before every crate',
      lines: [buildFunctionLine('acme__base::volume'), buildFinishedLine(1)],
      error: 'the output of cargo-rattle cannot be read: it names the function acme__base::volume before a crate',
    },
    {
      title: 'a function stands outside the sources of its crate',
      lines: [
        buildCrateLine('acme__base'),
        buildFunctionLine('acme__base::volume', { file: '/usr/lib/lib.rt' }),
        buildFinishedLine(1),
      ],
      error: 'the output of cargo-rattle cannot be read: it places the function acme__base::volume at /usr/lib/lib.rt',
    },
    {
      title: 'the tool names a crate the project does not hold',
      lines: [buildCrateLine('std'), buildFunctionLine('std::exit'), buildFinishedLine(1)],
      error: 'the output of cargo-rattle cannot be read: it names the crate std, which is none of the project',
    },
    {
      title: 'the tool failed',
      lines: [{ ...buildFinishedLine(0), exit_status: 1, message: 'the lock is held' }],
      error: 'the lock is held',
    },
  ])('fails where $title', (testCase) =>
  {
    expect(readSpecOutcome(testCase.lines)).toEqual({ success: false, error: testCase.error });
  });
});
