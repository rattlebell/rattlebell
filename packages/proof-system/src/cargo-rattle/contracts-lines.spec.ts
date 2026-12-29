import type { Result } from '@rattlebell/contract/errors';

import type { LineFields } from './contracts-lines.fixtures.ts';
import type { ToolRunEnd } from './diagnostic-lines.ts';

import { describe, expect, it } from 'vitest';

import { buildFinishedLine, buildFunctionLine, refusedLine, rootCrateLine } from './contracts-lines.fixtures.ts';
import { buildContractsReportReader, readContractsOutcome } from './contracts-report.ts';
import { buildFunctionsReportReader, readFunctionsOutcome } from './function-report.ts';
import {
  buildSpecToolRun,
  compilerBugMessages,
  machineFaultMessages,
  specErrorLine,
  specProject,
} from './spec-project.fixtures.ts';
import { buildToolProject } from './tool-project.ts';

type OutcomeReader = {
  name: string;
  // An end of null is an exit with the code the last line names.
  readOutcome: (lines: LineFields[], end: ToolRunEnd | null) => Result<unknown, string>;
};

const toolProject = buildToolProject(specProject);

const outcomeReaders: OutcomeReader[] = [
  {
    name: 'readContractsOutcome',
    readOutcome: (lines, end) =>
    {
      const reader = buildContractsReportReader(toolProject);

      return readContractsOutcome(buildSpecToolRun({ reader: reader, lines: lines, end: end }));
    },
  },
  {
    name: 'readFunctionsOutcome',
    readOutcome: (lines, end) =>
    {
      const reader = buildFunctionsReportReader(toolProject);

      return readFunctionsOutcome(buildSpecToolRun({ reader: reader, lines: lines, end: end }));
    },
  },
];

describe.each(outcomeReaders)('$name', ({ readOutcome }) =>
{
  it('rejects the sources for an error of theirs, and leaves out a bug of the compiler beside it', () =>
  {
    const bugLines = compilerBugMessages.map((message) => ({ ...specErrorLine, message: message }));

    expect(readOutcome([...bugLines, specErrorLine, refusedLine], null)).toEqual({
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
    const outcome = readOutcome([{ ...specErrorLine, message: message }, refusedLine], null);

    expect(outcome).toEqual({ success: false, error: message });
  });

  it('counts no error of a run that ends otherwise than its last line says', () =>
  {
    expect(readOutcome([specErrorLine, refusedLine], { kind: 'exited', exitCode: 1 })).toEqual({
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
  ])('says that the list was cut off where $title', (testCase) =>
  {
    expect(readOutcome(testCase.lines, null)).toEqual({
      success: false,
      error: 'the list of contracts was cut off',
    });
  });

  it('fails in the words of the tool where it failed', () =>
  {
    const lastLine = { ...buildFinishedLine(), exit_status: 1, message: 'the lock is held' };

    expect(readOutcome([lastLine], null)).toEqual({ success: false, error: 'the lock is held' });
  });
});
