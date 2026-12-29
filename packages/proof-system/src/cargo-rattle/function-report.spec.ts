import type { FunctionContract, ProofProject } from '../proof-system.ts';
import type { LineFields } from './contracts-lines.fixtures.ts';

import { describe, expect, it } from 'vitest';

import {
  addFinishedLine,
  buildClause,
  buildCrateLine,
  buildFunctionLine,
  buildPlace,
  rootCrateLine,
} from './contracts-lines.fixtures.ts';
import { buildFunctionsReportReader, readFunctionsOutcome } from './function-report.ts';
import { buildSpecToolRun, specProgramProject, specProject } from './spec-project.fixtures.ts';
import { buildToolProject } from './tool-project.ts';

type SpecOutcome = ReturnType<typeof readFunctionsOutcome>;

// The outcome of the lines and of a last line that counts them.
const readSpecOutcome = (lines: LineFields[], project: ProofProject = specProject): SpecOutcome =>
{
  const reader = buildFunctionsReportReader(buildToolProject(project));

  return readFunctionsOutcome(buildSpecToolRun({ reader: reader, lines: addFinishedLine(lines), end: null }));
};

const readSpecFunctions = (lines: LineFields[], project: ProofProject = specProject): FunctionContract[] =>
{
  const outcome = readSpecOutcome(lines, project);

  if (!outcome.success || outcome.value.kind !== 'loaded')
  {
    throw new Error(`No functions were loaded: ${JSON.stringify(outcome)}`);
  }

  return outcome.value.functions;
};

describe('readFunctionsOutcome', () =>
{
  it('orders the functions of a crate as its sources do, whatever the order of the tool', () =>
  {
    const functions = readSpecFunctions([
      rootCrateLine,
      buildFunctionLine('later', { at: buildPlace(9) }),
      buildFunctionLine('first', { at: buildPlace(1, 'acme__top/src/shapes.rt') }),
      buildFunctionLine('earlier', { at: buildPlace(2) }),
      buildFunctionLine('by_macro_b', { at: buildPlace(5) }),
      buildFunctionLine('by_macro_a', { at: buildPlace(5) }),
    ]);

    expect(functions.map((entry) => entry.path)).toEqual([
      'acme__top::earlier',
      'acme__top::by_macro_a',
      'acme__top::by_macro_b',
      'acme__top::later',
      'acme__top::first',
    ]);
  });

  it('orders the crates as the project does, whatever the order of the tool', () =>
  {
    const functions = readSpecFunctions(['acme__top', 'acme__base', 'acme__middle'].flatMap((crateName) =>
    {
      return [
        buildCrateLine(crateName),
        buildFunctionLine('volume', {
          path: `${crateName}::volume`,
          at: buildPlace(1, `${crateName}/src/lib.rt`),
        }),
      ];
    }));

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
    const functions = readSpecFunctions([
      buildCrateLine(testCase.crateName),
      buildFunctionLine('main', { path: `${testCase.crateName}::main`, at: buildPlace(1, testCase.file) }),
      buildFunctionLine('allocate', {
        path: `${testCase.crateName}::__default_allocator::unnamed-definition-2`,
        at: buildPlace(1, testCase.file),
        from_macro: true,
      }),
    ], testCase.project);

    expect(functions.map((entry) => entry.path)).toEqual([`${testCase.crateName}::main`]);
  });

  it('keeps a module of the sources that has the name of that allocator', () =>
  {
    const path = 'acme__top::__default_allocator::allocate';
    const functions = readSpecFunctions([rootCrateLine, buildFunctionLine('allocate', { path: path })]);

    expect(functions.map((entry) => entry.path)).toEqual([path]);
  });

  it('names a body in the file of its function alone', () =>
  {
    const functions = readSpecFunctions([
      rootCrateLine,
      buildFunctionLine('written', {
        antt: { name: 'Square-written' },
        body: { file: 'acme__top/src/lib.rt', byte_start: 12, byte_end: 20 },
        const: true,
      }),
      buildFunctionLine('written_elsewhere', {
        at: buildPlace(2),
        body: { file: 'acme__top/src/shapes.rt', byte_start: 12, byte_end: 20 },
      }),
    ]);

    expect(functions).toMatchObject([
      { proofName: 'Square-written', body: { startByte: 12, endByte: 20 }, isConst: true },
      { proofName: 'written_elsewhere', body: null, isConst: false },
    ]);
  });

  it('fills in what a macro wrote into a clause, and names no place for a clause of another crate', () =>
  {
    const [entry] = readSpecFunctions([
      rootCrateLine,
      buildFunctionLine('volume', {
        clauses: [buildClause({
          kind: 'requires',
          name: 'bounded',
          text: 'length ≤ $most ∧ $other',
          values: { $most: '10' },
          starred: true,
          at: buildPlace(3, 'acme__middle/src/lib.rt'),
        })],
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

  it.each([
    {
      title: 'a function stands before every crate',
      lines: [buildFunctionLine('volume')],
      cause: 'it names the function acme__top::volume before a crate',
    },
    {
      title: 'a function stands outside the sources of its crate',
      lines: [rootCrateLine, buildFunctionLine('volume', { at: buildPlace(1, '/usr/lib/lib.rt') })],
      cause: 'it places the function acme__top::volume at /usr/lib/lib.rt',
    },
    {
      title: 'the tool names a crate the project does not hold',
      lines: [buildCrateLine('std'), buildFunctionLine('exit', { path: 'std::exit' })],
      cause: 'it names the crate std, which is none of the project',
    },
    {
      title: 'the written type of a result is not resolved',
      lines: [rootCrateLine, buildFunctionLine('volume', { result: { written: 'u8', resolved: null } })],
      cause: 'a line "function" of it has a form that is not known',
    },
  ])('fails where $title', (testCase) =>
  {
    expect(readSpecOutcome(testCase.lines)).toEqual({
      success: false,
      error: `the output of cargo-rattle cannot be read: ${testCase.cause}`,
    });
  });
});
