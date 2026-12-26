import { describe, expect, it } from 'vitest';

import { readBuildRefusal } from './build-answer.ts';
import {
  buildSpecCheck,
  checkRefusedLine,
  compilerBugMessages,
  specErrorLine,
  specProject,
} from './spec-project.fixtures.ts';
import { buildToolProject } from './tool-project.ts';

const toolProject = buildToolProject(specProject);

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

  it.each(compilerBugMessages)('fails in the words of the compiler where it names nothing but its bug: %s', (message) =>
  {
    const refusal = readBuildRefusal({
      toolProject: toolProject,
      buildErrorLines: ['error: could not compile `acme__top`'],
      check: buildSpecCheck([{ ...specErrorLine, message: message }, checkRefusedLine]),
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
      check: buildSpecCheck([{ reason: 'check-finished', verdict: 'checks', exit_status: 0 }]),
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
