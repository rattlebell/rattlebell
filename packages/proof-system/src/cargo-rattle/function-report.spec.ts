import type { Result } from '@rattlebell/contract/errors';

import type { FunctionsOutcome, ProofProject, SourceFunction } from '../proof-system.ts';
import type { LineFields } from './contracts-lines.fixtures.ts';

import { describe, expect, it } from 'vitest';

import {
  buildClause,
  buildCrateLine,
  buildFinishedLine,
  buildFunctionLine,
  buildPlace,
} from './contracts-lines.fixtures.ts';
import { buildFunctionsReportReader, readFunctionsOutcome } from './function-report.ts';
import {
  buildSpecToolRun,
  specProgramProject,
  specProject,
  specProjectWithInternalCrates,
} from './spec-project.fixtures.ts';
import { buildToolProject } from './tool-project.ts';

const readSpecOutcome = (
  lines: LineFields[],
  project: ProofProject = specProject,
): Result<FunctionsOutcome, string> =>
{
  const reader = buildFunctionsReportReader(buildToolProject(project));

  return readFunctionsOutcome(buildSpecToolRun({ reader: reader, lines: lines, end: null }));
};

// The functions of the lines and of a last line that counts them.
const readSpecFunctions = (lines: LineFields[], project: ProofProject = specProject): SourceFunction[] =>
{
  const functionCount = lines.filter((line) => line['reason'] === 'function').length;
  const outcome = readSpecOutcome([...lines, buildFinishedLine({ functions: functionCount })], project);

  if (!outcome.success || outcome.value.kind !== 'loaded')
  {
    throw new Error('No functions were loaded.');
  }

  return outcome.value.functions;
};

// A crate and its function volume.
const buildCrateLines = (crateName: string): LineFields[] =>
{
  return [
    buildCrateLine(crateName),
    buildFunctionLine('volume', { path: `${crateName}::volume`, at: buildPlace(1, `${crateName}/src/lib.rt`) }),
  ];
};

describe('readFunctionsOutcome', () =>
{
  it('lists the functions in the order of the source', () =>
  {
    const functions = readSpecFunctions([
      buildCrateLine('acme__top'),
      buildFunctionLine('later', { at: buildPlace(9) }),
      buildFunctionLine('earlier', { at: buildPlace(2) }),
    ]);

    expect(functions.map((entry) => entry.path)).toEqual(['acme__top::earlier', 'acme__top::later']);
  });

  it('leaves out a function of another package, and counts its line', () =>
  {
    const functions = readSpecFunctions([...buildCrateLines('acme__base'), ...buildCrateLines('acme__top')]);

    expect(functions.map((entry) => entry.path)).toEqual(['acme__top::volume']);
  });

  it('lists a function of an internal crate of the root at its place in the package, and none of a dependency', () =>
  {
    const functions = readSpecFunctions([
      ...buildCrateLines('acme__base___table'),
      ...buildCrateLines('acme__top___codec'),
      ...buildCrateLines('acme__top'),
    ], specProjectWithInternalCrates);

    expect(functions).toMatchObject([
      { path: 'acme__top___codec::volume', place: { path: 'crates/codec/src/lib.rt' } },
      { path: 'acme__top::volume', place: { path: 'src/lib.rt' } },
    ]);
  });

  it.each([
    { title: 'a program', project: specProgramProject, crateName: 'acme__app', file: 'acme__app/src/main.rt' },
    {
      title: 'a root with a main function',
      project: specProject,
      crateName: 'acme__top',
      file: 'acme__top/src/lib.rt',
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
    const functions = readSpecFunctions([
      buildCrateLine('acme__top'),
      buildFunctionLine('__default_allocator::allocate'),
    ]);

    expect(functions.map((entry) => entry.path)).toEqual(['acme__top::__default_allocator::allocate']);
  });

  it('names a body in the file of its function alone', () =>
  {
    const functions = readSpecFunctions([
      buildCrateLine('acme__top'),
      buildFunctionLine('written', {
        body: { file: 'acme__top/src/lib.rt', byte_start: 12, byte_end: 20 },
        const: true,
      }),
      buildFunctionLine('written_elsewhere', {
        at: buildPlace(2),
        body: { file: 'acme__top/src/shapes.rt', byte_start: 12, byte_end: 20 },
      }),
    ]);

    expect(functions).toMatchObject([
      { proofName: 'written', body: { startByte: 12, endByte: 20 }, isConst: true },
      { proofName: 'written_elsewhere', body: null, isConst: false },
    ]);
  });

  it.each([
    { title: 'a clause', fields: { clauses: [buildClause()] }, hasContract: true },
    { title: 'no clause', fields: { clauses: [] }, hasContract: false },
    { title: 'a clause that could not be read', fields: { clauses: [], clauses_complete: false }, hasContract: true },
  ])('says of a function with $title whether it has a contract', ({ fields, hasContract }) =>
  {
    const functions = readSpecFunctions([buildCrateLine('acme__top'), buildFunctionLine('volume', fields)]);

    expect(functions).toMatchObject([{ hasContract: hasContract }]);
  });

  it.each([
    {
      title: 'the last line counts another number of functions',
      lines: [...buildCrateLines('acme__top'), buildFinishedLine({ functions: 2 })],
      error: 'the list of contracts was cut off',
    },
    {
      title: 'a function stands before every crate',
      lines: [buildFunctionLine('volume'), buildFinishedLine({ functions: 1 })],
      error: 'the output of cargo-rattle cannot be read: it names the function acme__top::volume before a crate',
    },
    {
      title: 'a function of another crate stands outside the sources of that crate',
      lines: [
        buildCrateLine('acme__base'),
        buildFunctionLine('volume', { path: 'acme__base::volume', at: buildPlace(1, '/usr/lib/lib.rt') }),
        buildFinishedLine({ functions: 1 }),
      ],
      error: 'the output of cargo-rattle cannot be read: it places the function acme__base::volume at /usr/lib/lib.rt',
    },
    {
      title: 'the tool names a crate the project does not hold',
      lines: [
        buildCrateLine('std'),
        buildFunctionLine('exit', { path: 'std::exit' }),
        buildFinishedLine({ functions: 1 }),
      ],
      error: 'the output of cargo-rattle cannot be read: it names the crate std, which is none of the project',
    },
  ])('fails where $title', (testCase) =>
  {
    expect(readSpecOutcome(testCase.lines)).toEqual({ success: false, error: testCase.error });
  });
});
