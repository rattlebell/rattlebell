import type { Result } from '@rattlebell/contract/errors';

import type { CrateFunction, FunctionsOutcome, ProofProject, SourceFunction } from '../proof-system.ts';

import { computeIntegrity } from '@rattlebell/archive/integrity';
import { describe, expect, it } from 'vitest';

import { buildSpecCrateFunction } from '../crate-function.fixtures.ts';
import { buildFunctionsReportReader, readCrateFunctionsOutcome, readFunctionsOutcome } from './function-report.ts';
import { buildSpecToolRun, specProgramProject, specProject } from './spec-project.fixtures.ts';
import { buildToolProject } from './tool-project.ts';

const buildCrateLine = (crate: string, fields: { unconfined?: boolean; } = {}): Record<string, unknown> =>
{
  return { reason: 'crate', crate: crate, marks: [], unconfined: false, ...fields };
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
    at: { file: file ?? 'acme__top/src/lib.rt', line: line ?? 1, column: 1 },
    body: null,
    antt: { name: 'volume' },
    const: false,
    from_macro: false,
    implementation: 'written',
    marks: [],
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

const readSpecOutcome = (
  lines: Record<string, unknown>[],
  project: ProofProject = specProject,
): Result<FunctionsOutcome, string> =>
{
  const toolProject = buildToolProject(project);
  const reader = buildFunctionsReportReader(toolProject);

  return readFunctionsOutcome(buildSpecToolRun({ reader: reader, lines: lines, end: null }), toolProject);
};

const endSpecLines = (lines: Record<string, unknown>[]): Record<string, unknown>[] =>
{
  return [...lines, buildFinishedLine(lines.filter((line) => line['reason'] === 'function').length)];
};

// The functions of the lines and of a last line that counts them.
const readSpecFunctions = (lines: Record<string, unknown>[]): SourceFunction[] =>
{
  const outcome = readSpecOutcome(endSpecLines(lines));

  if (!outcome.success || outcome.value.kind !== 'loaded')
  {
    throw new Error('No functions were loaded.');
  }

  return outcome.value.functions;
};

const readSpecCrateFunctions = (lines: Record<string, unknown>[]): CrateFunction[] =>
{
  const toolProject = buildToolProject(specProject);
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

describe('readFunctionsOutcome', () =>
{
  it('lists the functions in the order of the source', () =>
  {
    const functions = readSpecFunctions([
      buildCrateLine('acme__top'),
      buildFunctionLine('acme__top::later', { line: 9 }),
      buildFunctionLine('acme__top::earlier', { line: 2 }),
    ]);

    expect(functions.map((entry) => entry.path)).toEqual(['acme__top::earlier', 'acme__top::later']);
  });

  it('leaves out a function of another crate, and counts its line', () =>
  {
    const functions = readSpecFunctions([
      buildCrateLine('acme__base'),
      buildFunctionLine('acme__base::volume', { file: 'acme__base/src/lib.rt' }),
      buildCrateLine('acme__top'),
      buildFunctionLine('acme__top::volume'),
    ]);

    expect(functions.map((entry) => entry.path)).toEqual(['acme__top::volume']);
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
    const outcome = readSpecOutcome([
      buildCrateLine(testCase.crateName),
      buildFunctionLine(`${testCase.crateName}::main`, { file: testCase.file }),
      buildFunctionLine(`${testCase.crateName}::__default_allocator::unnamed-definition-2`, {
        file: testCase.file,
        from_macro: true,
      }),
      buildFinishedLine(2),
    ], testCase.project);

    expect(outcome).toMatchObject({
      success: true,
      value: { kind: 'loaded', functions: [{ path: `${testCase.crateName}::main` }] },
    });
  });

  it('keeps a module of the sources that has the name of that allocator', () =>
  {
    const functions = readSpecFunctions([
      buildCrateLine('acme__top'),
      buildFunctionLine('acme__top::__default_allocator::allocate'),
    ]);

    expect(functions.map((entry) => entry.path)).toEqual(['acme__top::__default_allocator::allocate']);
  });

  it('names a body in the file of its function alone', () =>
  {
    const functions = readSpecFunctions([
      buildCrateLine('acme__top'),
      buildFunctionLine('acme__top::written', {
        body: { file: 'acme__top/src/lib.rt', byte_start: 12, byte_end: 20 },
        const: true,
      }),
      buildFunctionLine('acme__top::written_elsewhere', {
        line: 2,
        body: { file: 'acme__top/src/shapes.rt', byte_start: 12, byte_end: 20 },
      }),
    ]);

    expect(functions).toMatchObject([
      { proofName: 'volume', body: { startByte: 12, endByte: 20 }, isConst: true },
      { body: null, isConst: false },
    ]);
  });

  it.each([
    { title: 'a clause', fields: { clauses: [{ kind: 'ensures', name: null }] }, hasContract: true },
    { title: 'no clause', fields: { clauses: [] }, hasContract: false },
    { title: 'a clause that could not be read', fields: { clauses: [], clauses_complete: false }, hasContract: true },
  ])('says of a function with $title whether it has a contract', ({ fields, hasContract }) =>
  {
    const functions = readSpecFunctions([
      buildCrateLine('acme__top'),
      buildFunctionLine('acme__top::volume', fields),
    ]);

    expect(functions).toMatchObject([{ hasContract: hasContract }]);
  });

  it.each([
    {
      title: 'the last line counts another number of functions',
      lines: [buildCrateLine('acme__top'), buildFunctionLine('acme__top::volume'), buildFinishedLine(2)],
      error: 'the list of contracts was cut off',
    },
    {
      title: 'a function stands before every crate',
      lines: [buildFunctionLine('acme__top::volume'), buildFinishedLine(1)],
      error: 'the output of cargo-rattle cannot be read: it names the function acme__top::volume before a crate',
    },
    {
      title: 'a function of another crate stands outside the sources of that crate',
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
  ])('fails where $title', (testCase) =>
  {
    expect(readSpecOutcome(testCase.lines)).toEqual({ success: false, error: testCase.error });
  });
});

describe('readCrateFunctionsOutcome', () =>
{
  const compilerAllocator = [2, 3, 4, 5].map((position) =>
  {
    return buildFunctionLine(`acme__top::__default_allocator::unnamed-definition-${position}`, {
      line: 7,
      from_macro: true,
    });
  });

  it('lists the functions of every crate, in the order of the project', () =>
  {
    const functions = readSpecCrateFunctions([
      buildCrateLine('acme__top', { unconfined: true }),
      buildFunctionLine('acme__top::later', { line: 9, clauses_complete: false }),
      buildFunctionLine('acme__top::earlier', { line: 2 }),
      buildCrateLine('acme__base'),
      buildFunctionLine('acme__base::volume', { file: 'acme__base/src/lib.rt', implementation: 'foreign' }),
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

  // A reader that copies its list for each line needs more than three times as long.
  it('reads the functions of a large graph in a few seconds', { timeout: 5_000 }, () =>
  {
    const paths = Array.from({ length: 60_000 }, (_, index) => `acme__base::volume_${index}`);
    const functions = readSpecCrateFunctions([
      buildCrateLine('acme__base'),
      ...paths.map((path, index) => buildFunctionLine(path, { file: 'acme__base/src/lib.rt', line: index + 1 })),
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
        buildFunctionLine('acme__top::main', { line: 7 }),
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
        return buildFunctionLine(`acme__top::__default_allocator::${name}`, { from_macro: true, ...fields });
      }),
      buildFunctionLine('acme__top::main', { from_macro: true }),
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

  it.each<{ title: string; otherLines: Record<string, unknown>[]; }>([
    { title: 'a crate without a main function', otherLines: [] },
    { title: 'another place than the main function', otherLines: [buildFunctionLine('acme__top::main', { line: 9 })] },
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
