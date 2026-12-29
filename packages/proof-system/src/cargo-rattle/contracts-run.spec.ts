import type { ToolRunEnd, ToolSourceError } from './diagnostic-lines.ts';

import { describe, expect, it } from 'vitest';

import { readContractsRun, sortBySource } from './contracts-run.ts';
import { locateSourceError } from './diagnostic-lines.ts';
import { compilerBugMessages, machineFaultMessages, specErrorLine, specProject } from './spec-project.fixtures.ts';
import { buildToolProject } from './tool-project.ts';

type SpecFindings = {
  errors: ToolSourceError[];
  names: string[];
};

type SpecLastLine = {
  exit_status: number;
  message: string | null;
  nameCount: number;
};

const toolProject = buildToolProject(specProject);

const buildSpecError = (message: string): ToolSourceError =>
{
  return locateSourceError(toolProject, { ...specErrorLine, message: message });
};

const sourceError = buildSpecError(specErrorLine.message);

const wholeLastLine: SpecLastLine = { exit_status: 0, message: null, nameCount: 1 };
// It counts another number of names than the list holds, and yet the errors come first.
const refusedLastLine: SpecLastLine = { exit_status: 101, message: null, nameCount: 0 };

const readSpecRun = (params: {
  errors?: ToolSourceError[];
  // null for a list that ends without it.
  lastLine: SpecLastLine | null;
  // Left out for an exit with the code the last line names.
  end?: ToolRunEnd;
}): ReturnType<typeof readContractsRun<SpecFindings, SpecLastLine>> =>
{
  return readContractsRun({
    end: params.end ?? { kind: 'exited', exitCode: params.lastLine?.exit_status ?? 0 },
    report: {
      findings: { errors: params.errors ?? [], names: ['volume'] },
      end: params.lastLine,
      unreadableCause: null,
      strayLine: null,
    },
  }, (findings, lastLine) => findings.names.length === lastLine.nameCount);
};

describe('readContractsRun', () =>
{
  it('answers what a whole list found', () =>
  {
    expect(readSpecRun({ lastLine: wholeLastLine })).toEqual({
      success: true,
      value: { kind: 'whole', findings: { errors: [], names: ['volume'] } },
    });
  });

  it('answers the timeout, whatever the list said until then', () =>
  {
    const end: ToolRunEnd = { kind: 'timed-out', timeoutSeconds: 5 };

    expect(readSpecRun({ errors: [sourceError], lastLine: null, end: end })).toEqual({ success: true, value: end });
  });

  it('rejects the sources for an error of theirs, and leaves out a bug of the compiler beside it', () =>
  {
    const errors = [...compilerBugMessages.map(buildSpecError), sourceError];

    expect(readSpecRun({ errors: errors, lastLine: refusedLastLine })).toEqual({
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
    expect(readSpecRun({ errors: [buildSpecError(message)], lastLine: refusedLastLine })).toEqual({
      success: false,
      error: message,
    });
  });

  it.each([
    {
      title: 'the run ends otherwise than its last line says, whatever errors it names',
      run: { errors: [sourceError], lastLine: refusedLastLine, end: { kind: 'exited' as const, exitCode: 1 } },
      error: 'cargo-rattle exited with the code 1, but its output names the code 101',
    },
    {
      title: 'the list ends after an error without its last line',
      run: { errors: [sourceError], lastLine: null },
      error: 'the list of contracts was cut off',
    },
    {
      title: 'the list ends without its last line',
      run: { lastLine: null },
      error: 'the list of contracts was cut off',
    },
    {
      title: 'the list is not whole',
      run: { lastLine: { ...wholeLastLine, nameCount: 2 } },
      error: 'the list of contracts was cut off',
    },
    {
      title: 'the tool failed and says why',
      run: { lastLine: { ...wholeLastLine, exit_status: 1, message: 'the lock is held' } },
      error: 'the lock is held',
    },
    {
      title: 'the tool failed and does not say why',
      run: { lastLine: { ...wholeLastLine, exit_status: 1 } },
      error: 'cargo-rattle exited with the code 1',
    },
  ])('fails where $title', (testCase) =>
  {
    expect(readSpecRun(testCase.run)).toEqual({ success: false, error: testCase.error });
  });
});

describe('sortBySource', () =>
{
  it('keeps the order of the files, and sorts within one by the place, then by the path', () =>
  {
    const later = { path: 'later', place: { path: 'src/lib.rt', line: 9, column: 1 } };
    const first = { path: 'first', place: { path: 'src/a.rt', line: 1, column: 1 } };
    const earlier = { path: 'earlier', place: { path: 'src/lib.rt', line: 2, column: 1 } };
    const behind = { path: 'behind', place: { path: 'src/lib.rt', line: 5, column: 7 } };
    const byMacroB = { path: 'by_macro_b', place: { path: 'src/lib.rt', line: 5, column: 1 } };
    const byMacroA = { path: 'by_macro_a', place: { path: 'src/lib.rt', line: 5, column: 1 } };
    const entries = [later, first, earlier, behind, byMacroB, byMacroA];

    expect(sortBySource(entries, (entry) => entry)).toEqual([earlier, byMacroA, byMacroB, behind, later, first]);
  });
});
