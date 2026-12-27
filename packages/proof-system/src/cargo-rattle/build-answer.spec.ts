import { describe, expect, it } from 'vitest';

import { findRefusedForeignFunction, readBuildRefusal } from './build-answer.ts';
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

describe('findRefusedForeignFunction', () =>
{
  it.each([
    {
      title: 'the tool names for a program',
      line:
        'error: the program calls foreign code through `getpid`, so it needs an image, and `cargo rattle` makes none for macOS yet',
    },
    {
      title: 'the compiler names for a library',
      line: 'error: the program calls foreign code through `getpid`, so it needs an `--image`',
    },
  ])('finds the C function $title', (testCase) =>
  {
    expect(findRefusedForeignFunction(['   Compiling acme__top', testCase.line])).toBe('getpid');
  });

  it.each([
    'error: expected `bool`, found `u32`',
    'error: the program calls foreign code through `getpid`, so linking it needs a C compiler (`cc`, `gcc` or `clang`), and none is in PATH',
    'warning: the program calls foreign code through `getpid`, so it needs an `--image`',
  ])('finds none in another line: %s', (line) =>
  {
    expect(findRefusedForeignFunction([line])).toBeNull();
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
    "can't read acme__base/src/shapes.rt: No such file or directory (os error 2)",
    "can't read acme__base/src/shapes.rt: Is a directory (os error 21)",
    "nothing named `can't write x: No space left on device (os error 28)` is in scope",
  ])('takes a module without its file, and a text that quotes a fault of the machine, for a rejection: %s', (message) =>
  {
    const refusal = readBuildRefusal({
      toolProject: toolProject,
      buildErrorLines: [],
      check: buildSpecCheck([{ ...specErrorLine, message: message }, checkRefusedLine]),
    });

    expect(refusal).toMatchObject({
      success: true,
      value: { kind: 'sources-rejected', errors: [{ message: message }] },
    });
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

  it.each([
    "`acme__base::volume` can't be compiled: its MIR is ill typed",
    "`acme__base::volume` can't be compiled: the signature of a generic function that it calls is missing",
    'the program calls foreign code through `getpid`, so linking it needs a C compiler (`cc`, `gcc` or `clang`), and none is in PATH',
    'internal: `acme__base::volume` is defined twice',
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
