import { describe, expect, it } from 'vitest';

import { readBuildRefusal, readCheckOutcome, readTestRefusal } from './build-answer.ts';
import {
  buildSpecCheck,
  checkRefusedLine,
  compilerBugMessages,
  machineFaultMessages,
  specErrorLine,
  specProject,
  specProjectWithPrograms,
} from './spec-project.fixtures.ts';
import { buildTestToolProject, buildToolProject } from './tool-project.ts';

const toolProject = buildToolProject(specProject);
const passedCheck = buildSpecCheck([{ reason: 'check-finished', verdict: 'checks', exit_status: 0 }]);

// The answer to an error of the root without a place.
const buildRootRejection = (message: string): object =>
{
  return {
    success: true,
    value: {
      kind: 'sources-rejected',
      errors: [{ crateName: 'acme__top', message: message, place: null, unknownInternalCrateName: null }],
    },
  };
};

const missingMainMessages = [
  'no object defines `global::extern-allocate`; the program has no allocator, which it gets by depending on `std` directly or from `#[global_allocator]`',
  "the linked program doesn't start at `fn serve::main() -> u8`",
];

describe('readCheckOutcome', () =>
{
  it.each([
    { title: 'passes the sources', check: passedCheck, kind: 'passed' },
    { title: 'rejects them', check: buildSpecCheck([specErrorLine, checkRefusedLine]), kind: 'sources-rejected' },
    { title: 'refuses them without an error', check: buildSpecCheck([checkRefusedLine]), kind: 'without-verdict' },
    { title: 'ends before its last line', check: buildSpecCheck([specErrorLine]), kind: 'without-verdict' },
    {
      title: 'meets its timeout',
      check: buildSpecCheck([specErrorLine], { kind: 'timed-out', timeoutSeconds: 60 }),
      kind: 'timed-out',
    },
  ])('answers $kind for a check that $title', (testCase) =>
  {
    expect(readCheckOutcome(testCase.check)).toMatchObject({ success: true, value: { kind: testCase.kind } });
  });

  it('fails with an error that is no fault of the sources', () =>
  {
    const [message = ''] = machineFaultMessages;

    expect(readCheckOutcome(buildSpecCheck([{ ...specErrorLine, message: message }, checkRefusedLine]))).toEqual({
      success: false,
      error: message,
    });
  });
});

describe('readBuildRefusal', () =>
{
  it('takes the errors of the sources, each for the crate that holds its file, and no warning', () =>
  {
    const refusal = readBuildRefusal({
      toolProject: toolProject,
      buildErrorLines: ['error: could not compile `acme__top`'],
      check: buildSpecCheck([
        { ...specErrorLine, severity: 'warning', message: 'an unused name' },
        specErrorLine,
        { ...specErrorLine, message: 'the crate is too large', file: null, line: null, column: null },
        checkRefusedLine,
      ]),
    });

    expect(refusal).toEqual({
      success: true,
      value: {
        kind: 'sources-rejected',
        errors: [
          {
            crateName: 'acme__base',
            message: 'nothing named `missing` is in scope',
            place: { path: 'src/lib.rt', line: 2, column: 1 },
            unknownInternalCrateName: null,
          },
          {
            crateName: 'acme__top',
            message: 'the crate is too large',
            place: null,
            unknownInternalCrateName: null,
          },
        ],
      },
    });
  });

  it('names the internal crate an error says is not in scope, beside an error that names none', () =>
  {
    const refusal = readBuildRefusal({
      toolProject: toolProject,
      buildErrorLines: [],
      check: buildSpecCheck([
        { ...specErrorLine, message: 'nothing named `acme__base___codec` is in scope' },
        specErrorLine,
        checkRefusedLine,
      ]),
    });

    expect(refusal).toMatchObject({
      success: true,
      value: { errors: [{ unknownInternalCrateName: 'acme__base___codec' }, { unknownInternalCrateName: null }] },
    });
  });

  it('takes a limit of the compiler for a rejection, and leaves out a bug of it beside one', () =>
  {
    const limitMessage = "this closure's type is too large for `--search-depth`, with those that it captures";
    const refusal = readBuildRefusal({
      toolProject: toolProject,
      buildErrorLines: [],
      check: buildSpecCheck([
        ...compilerBugMessages.map((message) => ({ ...specErrorLine, message: message })),
        { ...specErrorLine, message: limitMessage },
        checkRefusedLine,
      ]),
    });

    expect(refusal).toMatchObject({
      success: true,
      value: { kind: 'sources-rejected', errors: [{ message: limitMessage }] },
    });
  });

  it.each([
    ...compilerBugMessages,
    ...machineFaultMessages,
  ])('fails in the words of the compiler where it names nothing but its bug or a fault of the machine: %s', (message) =>
  {
    const refusal = readBuildRefusal({
      toolProject: toolProject,
      buildErrorLines: ['error: could not compile `acme__top`'],
      check: buildSpecCheck([{ ...specErrorLine, message: message }, checkRefusedLine]),
    });

    expect(refusal).toEqual({ success: false, error: message });
  });

  it.each([
    "`acme__top::main` must be defined in the crate's root, with no parameters and no `async`",
    'two crates set the allocator, as each does that has a `main` or a `#[global_allocator]`',
    'two items have the id 0a7575dce5020cf0',
    '`acme__base::volume` is defined twice',
    'no object defines `acme__base::volume`',
    '`acme__base::a` and `acme__base::b` have the same hash, so rename one',
    'two functions are exported as `volume`',
    'the runtime needs the name `memcpy`, so no function can be exported as that',
    'a value that `acme__base::volume` passes to or from foreign code is too large',
    "the program, its `--table-space` and the padding that aligns its statics don't fit in the 2 GiB of memory that an executable may use",
    "the names of the program's items have to take fewer than 4294967296 bytes",
    '`acme__base::volume` has too much code for a program of 2 GiB or more, so split it up; if it is small, its object is damaged',
    '`acme__base::volume` uses a type that is too large, or nests too deeply',
    "`acme__base::volume` can't be compiled: its stack frame is too large",
  ])('rejects the root for what build alone finds in sources that check passes: %s', (message) =>
  {
    const refusal = readBuildRefusal({
      toolProject: toolProject,
      buildErrorLines: ['   Compiling acme__top', `error: ${message}`, 'error: could not compile `acme__top`'],
      check: passedCheck,
    });

    expect(refusal).toEqual(buildRootRejection(message));
  });

  it.each(missingMainMessages)('words a release build without a main as one for development: %s', (message) =>
  {
    const refusal = readBuildRefusal({
      toolProject: toolProject,
      buildErrorLines: [`error: ${message}`, 'error: could not compile `serve`'],
      check: passedCheck,
    });

    expect(refusal).toEqual(
      buildRootRejection("`serve::main` must be defined in the crate's root, with no parameters and no `async`"),
    );
  });

  it.each(missingMainMessages)('keeps the words of the tool where no crate stops the build: %s', (message) =>
  {
    const refusal = readBuildRefusal({
      toolProject: toolProject,
      buildErrorLines: [`error: ${message}`],
      check: passedCheck,
    });

    expect(refusal).toEqual(buildRootRejection(message));
  });

  it.each([
    "`acme__base::volume` can't be compiled: its MIR is ill typed",
    "`acme__base::volume` can't be compiled: the signature of a generic function that it calls is missing",
    'the program calls foreign code through `getpid`, so linking it needs a C compiler (`cc`, `gcc` or `clang`), and none is in PATH',
    'internal: `acme__base::volume` is defined twice',
    // Of a build for release alone.
    'O3 needs 9 GiB of address space for its tables, of which it touches little; raise the limit on it (ulimit -v), or let the system overcommit memory',
  ])('fails for what build says and the sources have no fault in: %s', (message) =>
  {
    const refusal = readBuildRefusal({
      toolProject: toolProject,
      buildErrorLines: [`error: ${message}`],
      check: passedCheck,
    });

    expect(refusal).toEqual({ success: false, error: message });
  });

  it('counts no error of a check that ends otherwise than its last line says', () =>
  {
    const refusal = readBuildRefusal({
      toolProject: toolProject,
      buildErrorLines: [],
      check: buildSpecCheck([specErrorLine, checkRefusedLine], { kind: 'killed', signal: 'SIGKILL' }),
    });

    expect(refusal).toEqual({
      success: false,
      error: 'cargo-rattle was killed by the signal SIGKILL, but its output names the code 101',
    });
  });

  it('answers the timeout of the check', () =>
  {
    const refusal = readBuildRefusal({
      toolProject: toolProject,
      buildErrorLines: [],
      check: buildSpecCheck([specErrorLine], { kind: 'timed-out', timeoutSeconds: 60 }),
    });

    expect(refusal).toEqual({ success: true, value: { kind: 'timed-out', timeoutSeconds: 60 } });
  });

  it.each([
    {
      title: 'the last line of the build where it names no error',
      buildErrorLines: ['   Compiling acme__top', 'Killed'],
      error: 'Killed',
    },
    {
      title: 'the line of a tool that does not know an option of the build',
      buildErrorLines: [
        'usage: cargo rattle build [-h] [-v]',
        'cargo rattle: error: unrecognized arguments: --release',
      ],
      error: 'cargo rattle: unrecognized arguments: --release',
    },
    { title: 'that the build says no more', buildErrorLines: [], error: 'it says no more' },
  ])('fails with $title', (testCase) =>
  {
    const refusal = readBuildRefusal({
      toolProject: toolProject,
      buildErrorLines: testCase.buildErrorLines,
      check: passedCheck,
    });

    expect(refusal).toEqual({ success: false, error: testCase.error });
  });

  it('fails where the check of the sources cannot be read', () =>
  {
    const refusal = readBuildRefusal({
      toolProject: toolProject,
      buildErrorLines: ['error: could not compile `acme__top`'],
      check: buildSpecCheck(['Traceback (most recent call last):']),
    });

    expect(refusal).toMatchObject({ success: false });
  });
});

describe('readTestRefusal', () =>
{
  const testToolProject = buildTestToolProject(specProjectWithPrograms, { found: [], faults: [] });

  const readSpecRefusal = (errorLines: string[]): ReturnType<typeof readTestRefusal> =>
  {
    return readTestRefusal({
      toolProject: testToolProject,
      projectFolderPath: '/work/project',
      errorLines: errorLines,
    });
  };

  it('takes each error the compiler prints, for the crate that holds its file', () =>
  {
    const refusal = readSpecRefusal([
      '   Compiling acme__top v1.0.0 (/work/project)',
      'warning: unused variable: `volume`',
      ' --> src/lib.rt:1:1',
      'error: nothing named `missing` is in scope',
      '  --> src/lib.rt:84:9',
      '   |',
      '84 |         missing();',
      '   |         ^^^^^^^',
      '',
      'error: expected `u8`, found `&str`',
      ' --> dependencies/acme__base/src/lib.rt:2:11',
      '  |',
      '2 |     error: ',
      '',
      'error: nothing named `gone` is in scope',
      ' --> bins/2048/src/main.rt:2:5',
      '',
      'error: nothing named `quiet` is in scope',
      ' --> tests/volume.rt:3:5',
      '',
      'error: a macro of the compiler went wrong',
      ' --> /toolchain/std/core.rt:3:5',
      '',
      'found 5 errors',
      'error: could not compile `acme__top`',
    ]);

    expect(refusal).toEqual({
      success: true,
      value: {
        kind: 'sources-rejected',
        errors: [
          {
            crateName: 'acme__top',
            message: 'nothing named `missing` is in scope',
            place: { path: 'src/lib.rt', line: 84, column: 9 },
            unknownInternalCrateName: null,
          },
          {
            crateName: 'acme__base',
            message: 'expected `u8`, found `&str`',
            place: { path: 'src/lib.rt', line: 2, column: 11 },
            unknownInternalCrateName: null,
          },
          {
            crateName: 'acme__top',
            message: 'nothing named `gone` is in scope',
            place: { path: 'bins/2048/src/main.rt', line: 2, column: 5 },
            unknownInternalCrateName: null,
          },
          {
            crateName: 'acme__top',
            message: 'nothing named `quiet` is in scope',
            place: { path: 'tests/volume.rt', line: 3, column: 5 },
            unknownInternalCrateName: null,
          },
          {
            crateName: 'acme__top',
            message: 'a macro of the compiler went wrong',
            place: null,
            unknownInternalCrateName: null,
          },
        ],
      },
    });
  });

  const movedValueLines = ['error[moved-value]: this value may have been moved', ' --> src/lib.rt:3:5'];
  const movedValueError = {
    crateName: 'acme__top',
    message: 'this value may have been moved',
    place: { path: 'src/lib.rt', line: 3, column: 5 },
    unknownInternalCrateName: null,
  };

  it.each([
    {
      title: 'an error with a code',
      errorLines: [...movedValueLines, 'found 1 error', 'error: could not compile `acme__top`'],
      errors: [movedValueError],
    },
    {
      title: 'an error with a code beside one without',
      errorLines: [
        ...movedValueLines,
        '',
        'error: nothing named `missing` is in scope',
        ' --> src/lib.rt:4:5',
        '',
        'found 2 errors',
        'error: could not compile `acme__top`',
      ],
      errors: [
        movedValueError,
        {
          crateName: 'acme__top',
          message: 'nothing named `missing` is in scope',
          place: { path: 'src/lib.rt', line: 4, column: 5 },
          unknownInternalCrateName: null,
        },
      ],
    },
  ])('takes $title', ({ errorLines, errors }) =>
  {
    expect(readSpecRefusal(errorLines)).toEqual({
      success: true,
      value: { kind: 'sources-rejected', errors: errors },
    });
  });

  it('fails in the words of the compiler, without the code, for an error with one that names no source', () =>
  {
    expect(readSpecRefusal(['error[lost-value]: the disk is gone'])).toEqual({
      success: false,
      error: 'the disk is gone',
    });
  });

  it.each([
    { filePath: 'tests/common.rt', crateName: 'acme__top' },
    { filePath: 'dependencies/acme__base/src/gone.rt', crateName: 'acme__base' },
  ])('rejects $crateName for its missing module $filePath', ({ filePath, crateName }) =>
  {
    const message = `can't read ${filePath}: No such file or directory (os error 2)`;

    expect(readSpecRefusal([`error: ${message}`, 'error: could not compile `volume`'])).toEqual({
      success: true,
      value: {
        kind: 'sources-rejected',
        errors: [{ crateName: crateName, message: message, place: null, unknownInternalCrateName: null }],
      },
    });
  });

  it('rejects the root for an error without a place that build knows too', () =>
  {
    const message = '`acme__top::volume` is defined twice';

    expect(readSpecRefusal([`error: ${message}`, 'error: could not compile `volume`']))
      .toEqual(buildRootRejection(message));
  });

  const harnessMessage =
    "tests/own.rt has a `fn main` and no `#[test]`: a test program with a harness of its own (Cargo's `harness = false`) is not supported. Put the checks in a `#[test]` function";

  it.each([
    { line: `cargo-rattle: ${harnessMessage}`, message: harnessMessage },
    { line: `cargo rattle: ${harnessMessage}`, message: harnessMessage },
    {
      line:
        'cargo-rattle: two test programs are named `volume`: /work/project/tests/volume.rt and /work/project/tests/Volume.rt',
      message: 'two test programs are named `volume`: tests/volume.rt and tests/Volume.rt',
    },
    {
      line:
        'cargo-rattle: /work/project/tests/a_b.rt: a test program is a crate, named with lowercase letters, digits and `_`: rename it',
      message: 'tests/a_b.rt: a test program is a crate, named with lowercase letters, digits and `_`: rename it',
    },
  ])('rejects the root for what the tool itself refuses: $line', ({ line, message }) =>
  {
    expect(readSpecRefusal(['   Compiling acme__top v1.0.0 (/work/project)', line])).toEqual(
      buildRootRejection(message),
    );
  });

  it.each(compilerBugMessages)('fails for a bug the compiler names as its own: %s', (message) =>
  {
    expect(readSpecRefusal([`error: ${message}`, ' --> src/lib.rt:2:1'])).toEqual({ success: false, error: message });
  });

  it.each(machineFaultMessages)('fails for a fault of the machine: %s', (message) =>
  {
    expect(readSpecRefusal([`error: ${message}`])).toEqual({ success: false, error: message });
  });

  it.each([
    {
      title: 'a file outside the project that is missing',
      errorLines: ["error: can't read /toolchain/std/core.rt: No such file or directory (os error 2)"],
      error: "can't read /toolchain/std/core.rt: No such file or directory (os error 2)",
    },
    {
      title: 'another refusal of the tool',
      errorLines: ['cargo-rattle: the folder of the compiler holds no std'],
      error: 'cargo-rattle: the folder of the compiler holds no std',
    },
    { title: 'a tool that says nothing', errorLines: [], error: 'it says no more' },
  ])('fails in the words of the tool for $title', ({ errorLines, error }) =>
  {
    expect(readSpecRefusal(errorLines)).toEqual({ success: false, error: error });
  });
});
