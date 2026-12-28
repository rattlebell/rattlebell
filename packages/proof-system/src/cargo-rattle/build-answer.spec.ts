import { describe, expect, it } from 'vitest';

import { readBuildRefusal, readCheckOutcome } from './build-answer.ts';
import {
  buildSpecCheck,
  checkRefusedLine,
  compilerBugMessages,
  machineFaultMessages,
  specErrorLine,
  specProject,
} from './spec-project.fixtures.ts';
import { buildToolProject } from './tool-project.ts';

const toolProject = buildToolProject(specProject);
const passedCheck = buildSpecCheck([{ reason: 'check-finished', verdict: 'checks', exit_status: 0 }]);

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
          },
          { crateName: 'acme__top', message: 'the crate is too large', place: null },
        ],
      },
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

    expect(refusal).toEqual({
      success: true,
      value: { kind: 'sources-rejected', errors: [{ crateName: 'acme__top', message: message, place: null }] },
    });
  });

  it.each(missingMainMessages)('words a release build without a main as one for development: %s', (message) =>
  {
    const refusal = readBuildRefusal({
      toolProject: toolProject,
      buildErrorLines: [`error: ${message}`, 'error: could not compile `serve`'],
      check: passedCheck,
    });

    expect(refusal).toEqual({
      success: true,
      value: {
        kind: 'sources-rejected',
        errors: [
          {
            crateName: 'acme__top',
            message: "`serve::main` must be defined in the crate's root, with no parameters and no `async`",
            place: null,
          },
        ],
      },
    });
  });

  it.each(missingMainMessages)('keeps the words of the tool where no crate stops the build: %s', (message) =>
  {
    const refusal = readBuildRefusal({
      toolProject: toolProject,
      buildErrorLines: [`error: ${message}`],
      check: passedCheck,
    });

    expect(refusal).toEqual({
      success: true,
      value: { kind: 'sources-rejected', errors: [{ crateName: 'acme__top', message: message, place: null }] },
    });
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
