import type { Result } from '@rattlebell/contract/errors';

import type { CrateFunction, FunctionsOutcome, ProofProject, SourceFunction } from '../proof-system.ts';
import type { LineFields } from './contracts-lines.fixtures.ts';

import { computeIntegrity } from '@rattlebell/archive/integrity';
import { describe, expect, it } from 'vitest';

import { buildSpecCrateFunction } from '../crate-function.fixtures.ts';
import {
  buildClause,
  buildCrateLine,
  buildFinishedLine,
  buildFunctionLine,
  buildPlace,
} from './contracts-lines.fixtures.ts';
import { buildFunctionsReportReader, readCrateFunctionsOutcome, readFunctionsOutcome } from './function-report.ts';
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
  const toolProject = buildToolProject(project);
  const reader = buildFunctionsReportReader(toolProject);

  return readFunctionsOutcome(buildSpecToolRun({ reader: reader, lines: lines, end: null }), toolProject);
};

// With a last line that counts the functions of the others.
const endSpecLines = (lines: LineFields[]): LineFields[] =>
{
  return [...lines, buildFinishedLine({ functions: lines.filter((line) => line['reason'] === 'function').length })];
};

const readSpecFunctions = (lines: LineFields[], project: ProofProject = specProject): SourceFunction[] =>
{
  const outcome = readSpecOutcome(endSpecLines(lines), project);

  if (!outcome.success || outcome.value.kind !== 'loaded')
  {
    throw new Error('No functions were loaded.');
  }

  return outcome.value.functions;
};

const readSpecCrateFunctions = (lines: LineFields[], project: ProofProject = specProject): CrateFunction[] =>
{
  const toolProject = buildToolProject(project);
  const reader = buildFunctionsReportReader(toolProject);
  const outcome = readCrateFunctionsOutcome(
    buildSpecToolRun({ reader: reader, lines: endSpecLines(lines), end: null }),
    { toolProject: toolProject, proofInputDigest: computeIntegrity(Buffer.from('the sources of the spec')) },
  );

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

describe('readCrateFunctionsOutcome', () =>
{
  const compilerAllocator = [2, 3, 4, 5].map((position) =>
  {
    return buildFunctionLine(`__default_allocator::unnamed-definition-${position}`, {
      at: buildPlace(7),
      from_macro: true,
    });
  });

  it('lists the functions of every crate, in the order of the project', () =>
  {
    const functions = readSpecCrateFunctions([
      buildCrateLine('acme__top', { unconfined: true }),
      buildFunctionLine('later', { at: buildPlace(9), clauses_complete: false }),
      buildFunctionLine('earlier', { at: buildPlace(2) }),
      buildCrateLine('acme__base'),
      buildFunctionLine('volume', {
        path: 'acme__base::volume',
        at: buildPlace(1, 'acme__base/src/lib.rt'),
        implementation: 'foreign',
      }),
    ]);

    expect(functions).toEqual([
      buildSpecCrateFunction('acme__base::volume', { isForeignCode: true }),
      buildSpecCrateFunction('acme__top::earlier', { place: { path: 'src/lib.rt', line: 2, column: 1 }, io: 'any' }),
      buildSpecCrateFunction('acme__top::later', {
        place: { path: 'src/lib.rt', line: 9, column: 1 },
        io: 'any',
        isComplete: false,
      }),
    ]);
  });

  it('lists a function of an internal crate under its package, with the default of its own crate', () =>
  {
    const functions = readSpecCrateFunctions([
      ...buildCrateLines('acme__base___table'),
      ...buildCrateLines('acme__base'),
      buildCrateLine('acme__top___codec', { unconfined: true }),
      buildFunctionLine('decode', {
        path: 'acme__top___codec::decode',
        at: buildPlace(3, 'acme__top___codec/src/lib.rt'),
      }),
      ...buildCrateLines('acme__top'),
    ], specProjectWithInternalCrates);

    expect(functions.map((entry) => [entry.crateName, entry.path, entry.place.path, entry.io])).toEqual([
      ['acme__base', 'acme__base___table::volume', 'crates/table/src/lib.rt', 'none'],
      ['acme__base', 'acme__base::volume', 'src/lib.rt', 'none'],
      ['acme__top', 'acme__top___codec::decode', 'crates/codec/src/lib.rt', 'any'],
      ['acme__top', 'acme__top::volume', 'src/lib.rt', 'none'],
    ]);
  });

  // A reader that copies its list for each line needs more than three times as long.
  it('reads the functions of a large graph in a few seconds', { timeout: 5_000 }, () =>
  {
    const paths = Array.from({ length: 60_000 }, (_, index) => `acme__base::volume_${index}`);
    const functions = readSpecCrateFunctions([
      buildCrateLine('acme__base'),
      ...paths.map((path, index) =>
      {
        return buildFunctionLine('volume', { path: path, at: buildPlace(index + 1, 'acme__base/src/lib.rt') });
      }),
    ]);

    expect(functions.map((entry) => entry.path)).toEqual(paths);
  });

  it.each([{ unconfined: false }, { unconfined: true }])(
    'leaves out the allocator the compiler writes for a main function, in a crate that is unconfined: $unconfined',
    (crateFields) =>
    {
      const functions = readSpecCrateFunctions([
        buildCrateLine('acme__top', crateFields),
        ...compilerAllocator,
        buildFunctionLine('main', { at: buildPlace(7) }),
      ]);

      expect(functions.map((entry) => entry.path)).toEqual(['acme__top::main']);
    },
  );

  it('names what a macro of a package writes into a module with the name of that allocator', () =>
  {
    const functions = readSpecCrateFunctions([
      buildCrateLine('acme__top'),
      ...[
        { name: 'getpid', implementation: 'foreign' },
        { name: 'linked', implementation: 'linked' },
        { name: 'print', marks: ['unconfined'] },
        { name: 'unnamed-definition-2', implementation: 'foreign' },
        { name: 'unnamed-definition-3', marks: ['unconfined'] },
      ].map(({ name, ...fields }) =>
      {
        return buildFunctionLine(`__default_allocator::${name}`, { from_macro: true, ...fields });
      }),
      buildFunctionLine('main', { from_macro: true }),
    ]);

    expect(functions.map((entry) => [entry.path, entry.io, entry.isForeignCode])).toEqual([
      ['acme__top::__default_allocator::getpid', 'none', true],
      ['acme__top::__default_allocator::linked', 'none', true],
      ['acme__top::__default_allocator::print', 'any', false],
      ['acme__top::__default_allocator::unnamed-definition-2', 'none', true],
      ['acme__top::__default_allocator::unnamed-definition-3', 'any', false],
      ['acme__top::main', 'none', false],
    ]);
  });

  it.each<{ title: string; otherLines: LineFields[]; }>([
    { title: 'a crate without a main function', otherLines: [] },
    {
      title: 'another place than the main function',
      otherLines: [buildFunctionLine('main', { at: buildPlace(9) })],
    },
  ])('names functions in the form of that allocator in $title', (testCase) =>
  {
    const functions = readSpecCrateFunctions([
      buildCrateLine('acme__top', { unconfined: true }),
      ...compilerAllocator,
      ...testCase.otherLines,
    ]);

    expect(functions.filter((entry) => entry.path.includes('__default_allocator')).map((entry) => entry.io)).toEqual([
      'any',
      'any',
      'any',
      'any',
    ]);
  });
});
