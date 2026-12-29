import type { Result } from '@rattlebell/contract/errors';

import type { ContractsOutcomeLoaded, ProofProject } from '../proof-system.ts';
import type { ContractsOutcomeListed } from './contracts-report.ts';
import type { ToolRunEnd } from './diagnostic-lines.ts';

import { describe, expect, it } from 'vitest';

import {
  addDocComments,
  buildContractsReportReader,
  listSourceFilePaths,
  readContractsOutcome,
} from './contracts-report.ts';
import {
  buildSpecToolRun,
  compilerBugMessages,
  machineFaultMessages,
  specErrorLine,
  specProgramProject,
  specProject,
  specProjectWithInternalCrates,
} from './spec-project.fixtures.ts';
import { buildToolProject } from './tool-project.ts';

type LineFields = Record<string, unknown>;

const buildCrateLine = (crate: string, fields: LineFields = {}): LineFields =>
{
  return { reason: 'crate', crate: crate, marks: [], unconfined: false, ...fields };
};

const rootCrateLine = buildCrateLine('acme__top');

const buildPlace = (line: number, file = 'acme__top/src/lib.rt'): LineFields =>
{
  return { file: file, line: line, column: 1 };
};

const buildFunctionLine = (name: string, fields: LineFields = {}): LineFields =>
{
  return {
    reason: 'function',
    name: name,
    path: `acme__top::${name}`,
    at: buildPlace(1),
    header: 'fn volume()',
    from_macro: false,
    owner: null,
    exported: true,
    implementation: 'written',
    marks: [],
    generics: [],
    bounds: [],
    parameters: [],
    result: { written: null, resolved: '()' },
    clauses: [],
    clauses_complete: true,
    ...fields,
  };
};

const buildClause = (fields: LineFields): LineFields =>
{
  return { kind: 'ensures', name: null, text: '⊤', values: {}, starred: false, at: null, ...fields };
};

const buildTypeLine = (name: string, fields: LineFields = {}): LineFields =>
{
  return {
    reason: 'type',
    path: `acme__top::${name}`,
    kind: 'struct',
    at: buildPlace(1),
    exported: true,
    generics: [],
    fields: [],
    ghost_fields: [],
    model: null,
    ...fields,
  };
};

const buildFinishedLine = (counts: { functions?: number; types?: number; } = {}): LineFields =>
{
  return { reason: 'contracts-finished', exit_status: 0, functions: 0, types: 0, message: null, ...counts };
};

const refusedLine = { ...buildFinishedLine(), exit_status: 101 };

type SpecOutcome = ReturnType<typeof readContractsOutcome>;

const readSpecOutcome = (params: {
  lines: LineFields[];
  end?: ToolRunEnd;
  project?: ProofProject;
}): SpecOutcome =>
{
  const reader = buildContractsReportReader(buildToolProject(params.project ?? specProject));

  return readContractsOutcome(buildSpecToolRun({ reader: reader, lines: params.lines, end: params.end ?? null }));
};

// The listing of the lines and of a last line that counts them.
const readListing = (lines: LineFields[], project: ProofProject = specProject): ContractsOutcomeListed =>
{
  const countLines = (reason: string): number =>
  {
    return lines.filter((line) => line['reason'] === reason).length;
  };
  const lastLine = buildFinishedLine({ functions: countLines('function'), types: countLines('type') });
  const outcome = readSpecOutcome({ lines: [...lines, lastLine], project: project });

  if (!outcome.success || outcome.value.kind !== 'listed')
  {
    throw new Error(`No contracts were listed: ${JSON.stringify(outcome)}`);
  }

  return outcome.value;
};

const buildSpecContracts = (lines: LineFields[], sourceText = ''): ContractsOutcomeLoaded =>
{
  const listing = readListing(lines);

  return addDocComments(listing, new Map(listSourceFilePaths(listing).map((filePath) => [filePath, sourceText])));
};

const buildFailure = (cause: string): Result<never, string> =>
{
  return { success: false, error: `the output of cargo-rattle cannot be read: ${cause}` };
};

describe('readContractsOutcome', () =>
{
  it('orders the declarations as the sources do, whatever the order of the tool', () =>
  {
    const { functions, types } = buildSpecContracts([
      rootCrateLine,
      buildTypeLine('Later', { at: buildPlace(7) }),
      buildTypeLine('Earlier', { at: buildPlace(3) }),
      buildFunctionLine('later', { at: buildPlace(9) }),
      buildFunctionLine('first', { at: buildPlace(1, 'acme__top/src/shapes.rt') }),
      buildFunctionLine('earlier', { at: buildPlace(2) }),
      buildFunctionLine('by_macro_b', { at: buildPlace(5) }),
      buildFunctionLine('by_macro_a', { at: buildPlace(5) }),
    ]);

    expect(functions.map((entry) => entry.name)).toEqual(['earlier', 'by_macro_a', 'by_macro_b', 'later', 'first']);
    expect(types.map((entry) => entry.path)).toEqual(['acme__top::Earlier', 'acme__top::Later']);
  });

  it('leaves out what the root does not offer, and reads no more of such a line', () =>
  {
    const listing = readListing([
      buildCrateLine('acme__base'),
      { reason: 'function', exported: true },
      { reason: 'type', exported: true },
      rootCrateLine,
      { reason: 'function', exported: false },
      { reason: 'type', exported: null },
      buildFunctionLine('volume'),
    ]);

    expect(listing.functions.map((listed) => listed.declaration.name)).toEqual(['volume']);
    expect(listing.types).toEqual([]);
  });

  it('lists nothing for a program, whatever its lines say', () =>
  {
    const listing = readListing([
      buildCrateLine('acme__top'),
      buildFunctionLine('volume'),
      buildCrateLine('acme__app'),
      buildFunctionLine('main'),
      buildTypeLine('Volume'),
    ], specProgramProject);

    expect(listing).toEqual({ kind: 'listed', functions: [], types: [] });
  });

  it.each([
    { implementation: 'written', crateMarks: [], marks: [], isTotal: false, isPanicFree: false },
    { implementation: 'written', crateMarks: [], marks: ['never_panics'], isTotal: false, isPanicFree: true },
    { implementation: 'written', crateMarks: [], marks: ['total'], isTotal: true, isPanicFree: true },
    { implementation: 'written', crateMarks: ['total'], marks: [], isTotal: true, isPanicFree: true },
    { implementation: 'written', crateMarks: ['total'], marks: ['partial'], isTotal: false, isPanicFree: false },
    { implementation: 'written', crateMarks: ['never_panics'], marks: [], isTotal: false, isPanicFree: true },
    { implementation: 'foreign', crateMarks: ['total'], marks: [], isTotal: false, isPanicFree: false },
    { implementation: 'foreign', crateMarks: ['never_panics'], marks: [], isTotal: false, isPanicFree: false },
    {
      implementation: 'foreign',
      crateMarks: ['total', 'never_panics'],
      marks: ['total'],
      isTotal: true,
      isPanicFree: true,
    },
  ])('reads the marks $marks of a $implementation function below the marks $crateMarks of the crate', (testCase) =>
  {
    const { functions } = buildSpecContracts([
      buildCrateLine('acme__top', { marks: testCase.crateMarks }),
      buildFunctionLine('volume', { implementation: testCase.implementation, marks: testCase.marks }),
    ]);

    expect(functions).toMatchObject([{ isTotal: testCase.isTotal, isPanicFree: testCase.isPanicFree }]);
  });

  it.each([
    { isCrateUnconfined: false, marks: [], clauseName: null, isUnconfined: false },
    { isCrateUnconfined: false, marks: ['unconfined'], clauseName: null, isUnconfined: true },
    { isCrateUnconfined: true, marks: [], clauseName: null, isUnconfined: true },
    { isCrateUnconfined: true, marks: [], clauseName: 'io', isUnconfined: false },
    { isCrateUnconfined: true, marks: ['unconfined'], clauseName: 'io', isUnconfined: true },
  ])(
    'reads the marks $marks and a clause $clauseName in a crate that is unconfined: $isCrateUnconfined',
    (testCase) =>
    {
      const { functions } = buildSpecContracts([
        buildCrateLine('acme__top', { unconfined: testCase.isCrateUnconfined }),
        buildFunctionLine('volume', { marks: testCase.marks, clauses: [buildClause({ name: testCase.clauseName })] }),
      ]);

      expect(functions).toMatchObject([{ isUnconfined: testCase.isUnconfined }]);
    },
  );

  it('fills in what a macro wrote, and names no place for a clause of another crate', () =>
  {
    const { functions, types } = buildSpecContracts([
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
      buildTypeLine('Volume', {
        ghost_fields: [{ name: 'bounded', text: 'size ≤ $most', values: { $most: '1\u001B0' } }],
      }),
    ]);

    expect(functions[0]?.clauses).toEqual([{
      keyword: 'requires',
      name: 'bounded',
      text: 'length ≤ 10 ∧ $other',
      isAboutRawMemory: true,
      place: null,
    }]);
    expect(types[0]?.ghostFields).toEqual([{ name: 'bounded', text: 'size ≤ 1\uFFFD0' }]);
  });

  it('leaves out what an internal crate exports, and places a clause inherited from one within the package', () =>
  {
    const listing = readListing([
      buildCrateLine('acme__top___codec'),
      buildFunctionLine('encode', { at: buildPlace(1, 'acme__top___codec/src/lib.rt') }),
      rootCrateLine,
      buildFunctionLine('volume', {
        clauses: [buildClause({ at: buildPlace(3, 'acme__top___codec/src/lib.rt') })],
      }),
    ], specProjectWithInternalCrates);

    expect(listing.functions.map((listed) => listed.declaration)).toMatchObject([
      { name: 'volume', clauses: [{ place: { path: 'crates/codec/src/lib.rt', line: 3, column: 1 } }] },
    ]);
  });

  it('lists a variadic parameter without a type', () =>
  {
    const { functions } = buildSpecContracts([
      rootCrateLine,
      buildFunctionLine('printf', {
        implementation: 'foreign',
        parameters: [{ name: null, mode: 'variadic', type: { written: null, resolved: null } }],
      }),
    ]);

    expect(functions[0]?.parameters).toEqual([{ name: null, passing: 'variadic', type: null }]);
  });

  it('skips a type of a kind it does not know, and counts its line', () =>
  {
    const listing = readListing([
      rootCrateLine,
      { reason: 'type', exported: true, kind: 'union' },
      buildTypeLine('Volume'),
    ]);

    expect(listing.types.map((listed) => listed.declaration.path)).toEqual(['acme__top::Volume']);
  });

  it('cleans what a stranger wrote into a name or a path', () =>
  {
    const { functions } = buildSpecContracts([
      rootCrateLine,
      buildFunctionLine('volume\nof', {
        owner: { kind: 'impl', type: 'acme__top::\u202ESquare', trait: null },
        at: buildPlace(1, 'acme__top/src/a\nb.rt'),
      }),
    ]);

    expect(functions).toMatchObject([{
      path: 'acme__top::\uFFFDSquare::volume of',
      compilerPath: 'acme__top::volume of',
      name: 'volume of',
      place: { path: 'src/a b.rt' },
    }]);
  });

  it('rejects the sources for an error of theirs, and leaves out a bug of the compiler beside it', () =>
  {
    const outcome = readSpecOutcome({
      lines: [
        ...compilerBugMessages.map((message) => ({ ...specErrorLine, message: message })),
        specErrorLine,
        refusedLine,
      ],
    });

    expect(outcome).toEqual({
      success: true,
      value: {
        kind: 'sources-rejected',
        errors: [{
          crateName: 'acme__base',
          message: 'nothing named `missing` is in scope',
          place: { path: 'src/lib.rt', line: 2, column: 1 },
          unknownInternalCrateName: null,
        }],
      },
    });
  });

  it.each([
    ...compilerBugMessages,
    ...machineFaultMessages,
  ])('fails in the words of the compiler where it names nothing but its bug or a fault of the machine: %s', (message) =>
  {
    const outcome = readSpecOutcome({ lines: [{ ...specErrorLine, message: message }, refusedLine] });

    expect(outcome).toEqual({ success: false, error: message });
  });

  it('counts no error of a run that ends otherwise than its last line says', () =>
  {
    const outcome = readSpecOutcome({ lines: [specErrorLine, refusedLine], end: { kind: 'exited', exitCode: 1 } });

    expect(outcome).toEqual({
      success: false,
      error: 'cargo-rattle exited with the code 1, but its output names the code 101',
    });
  });

  it.each([
    { title: 'the list ends after an error without its last line', lines: [specErrorLine] },
    { title: 'the list ends without its last line', lines: [rootCrateLine, buildFunctionLine('volume')] },
    {
      title: 'the last line counts another number of functions',
      lines: [rootCrateLine, buildFunctionLine('volume'), buildFinishedLine({ functions: 2 })],
    },
    {
      title: 'the last line counts another number of types',
      lines: [rootCrateLine, buildTypeLine('Volume'), buildFinishedLine({ types: 2 })],
    },
  ])('says that the list was cut off where $title', (testCase) =>
  {
    expect(readSpecOutcome({ lines: testCase.lines })).toEqual({
      success: false,
      error: 'the list of contracts was cut off',
    });
  });

  it('fails in the words of the tool where it failed', () =>
  {
    const lastLine = { ...buildFinishedLine(), exit_status: 1, message: 'the lock is held' };

    expect(readSpecOutcome({ lines: [lastLine] })).toEqual({ success: false, error: 'the lock is held' });
  });

  it.each([
    {
      title: 'a function stands before every crate',
      lines: [buildFunctionLine('volume')],
      cause: 'it names a function before a crate',
    },
    {
      title: 'a type stands before every crate',
      lines: [buildTypeLine('Volume')],
      cause: 'it names a type before a crate',
    },
    {
      title: 'an offered function stands outside the sources of the root',
      lines: [rootCrateLine, buildFunctionLine('volume', { at: buildPlace(1, '/usr/lib/lib.rt') })],
      cause: 'it places the function acme__top::volume at /usr/lib/lib.rt',
    },
    {
      title: 'the place of an offered function climbs out of the root',
      lines: [rootCrateLine, buildFunctionLine('volume', { at: buildPlace(1, 'acme__top/../../lib.rt') })],
      cause: 'it places the function acme__top::volume at acme__top/../../lib.rt',
    },
    {
      title: 'an offered function has a parameter whose written type is not resolved',
      lines: [
        rootCrateLine,
        buildFunctionLine('volume', {
          parameters: [{ name: 'a', mode: 'value', type: { written: 'u8', resolved: null } }],
        }),
      ],
      cause: 'a line "function" of it has a form that is not known',
    },
    {
      title: 'an offered type stands outside the sources of the root',
      lines: [rootCrateLine, buildTypeLine('Volume', { at: buildPlace(1, 'acme__base/src/lib.rt') })],
      cause: 'it places the type acme__top::Volume at acme__base/src/lib.rt',
    },
    {
      title: 'an offered function passes a parameter in a way it does not know',
      lines: [
        rootCrateLine,
        buildFunctionLine('volume', {
          parameters: [{ name: 'a', mode: 'borrowed', type: { written: null, resolved: 'u8' } }],
        }),
      ],
      cause: 'a line "function" of it has a form that is not known',
    },
    {
      title: 'an offered function has an owner of a kind it does not know',
      lines: [rootCrateLine, buildFunctionLine('volume', { owner: { kind: 'module' } })],
      cause: 'a line "function" of it has a form that is not known',
    },
    {
      title: 'an offered struct has no place',
      lines: [rootCrateLine, buildTypeLine('Volume', { at: null })],
      cause: 'a line "type" of it has a form that is not known',
    },
    {
      title: 'an offered enum has no variants',
      lines: [rootCrateLine, buildTypeLine('Volume', { kind: 'enum' })],
      cause: 'a line "type" of it has a form that is not known',
    },
    {
      title: 'a crate does not say whether it is unconfined',
      lines: [{ reason: 'crate', crate: 'acme__top', marks: [] }],
      cause: 'a line "crate" of it has a form that is not known',
    },
  ])('fails where $title', (testCase) =>
  {
    expect(readSpecOutcome({ lines: testCase.lines })).toEqual(buildFailure(testCase.cause));
  });
});

describe('listSourceFilePaths', () =>
{
  it('names each file once, as the tool names it, and none for what a macro wrote', () =>
  {
    const listing = readListing([
      rootCrateLine,
      buildFunctionLine('volume', { at: buildPlace(1, 'acme__top/src/a\nb.rt') }),
      buildFunctionLine('made', { from_macro: true, at: buildPlace(1, 'acme__top/src/made.rt') }),
      buildTypeLine('Volume', { at: buildPlace(4, 'acme__top/src/a\nb.rt') }),
    ]);

    expect(listSourceFilePaths(listing)).toEqual(['acme__top/src/a\nb.rt']);
  });
});

describe('addDocComments', () =>
{
  it('cleans a doc comment, and keeps its lines', () =>
  {
    const { functions } = buildSpecContracts(
      [rootCrateLine, buildFunctionLine('volume', { at: buildPlace(3) })],
      '/// Red: \u001B[31m.\n/// More.\nfn volume() {}\n',
    );

    expect(functions[0]?.docComment).toBe('Red: \uFFFD[31m.\nMore.');
  });
});
