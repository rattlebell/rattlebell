import type { CheckReport } from './check-report.ts';

import { describe, expect, it } from 'vitest';

import { readBuildRefusal } from './build-answer.ts';
import { buildCheckReportReader } from './check-report.ts';
import { readSpecLines, specProject } from './spec-project.fixtures.ts';
import { buildToolProject } from './tool-project.ts';

const toolProject = buildToolProject(specProject);

const errorLine = {
  reason: 'error',
  severity: 'error',
  crate: null,
  message: 'nothing named `missing` is in scope',
  file: 'acme__base/src/lib.rt',
  line: 2,
  column: 1,
  rendered: '',
};

const readSpecReport = (lines: (string | Record<string, unknown>)[]): CheckReport =>
{
  return readSpecLines(buildCheckReportReader(toolProject), lines);
};

describe('readBuildRefusal', () =>
{
  it('takes the errors of the sources, each for the crate that holds its file, and no warning', () =>
  {
    const refusal = readBuildRefusal({
      toolProject: toolProject,
      buildErrorLines: ['error: could not compile `acme__top`'],
      checkReport: readSpecReport([
        { ...errorLine, severity: 'warning', message: 'an unused name' },
        errorLine,
        { ...errorLine, message: 'the crate is too large', file: null, line: null, column: null },
        { reason: 'check-finished', verdict: 'refused', exit_status: 101 },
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
      checkReport: readSpecReport([{ reason: 'check-finished', verdict: 'checks', exit_status: 0 }]),
    });

    expect(refusal).toEqual({ success: false, error: testCase.error });
  });

  it('fails where the check of the sources cannot be read', () =>
  {
    const refusal = readBuildRefusal({
      toolProject: toolProject,
      buildErrorLines: ['error: could not compile `acme__top`'],
      checkReport: readSpecReport(['Traceback (most recent call last):']),
    });

    expect(refusal).toMatchObject({ success: false });
  });
});
