import type { RunReport } from './run-report.ts';

import { describe, expect, it } from 'vitest';

import { formatRunReport } from './run-report.ts';

describe('formatRunReport', () =>
{
  it.each<{ report: RunReport; line: string; }>([
    { report: { level: 'info', message: 'Published\nit.' }, line: 'Published%0Ait.' },
    { report: { level: 'warning', message: 'It is\nclosed.' }, line: '::warning::It is%0Aclosed.' },
    { report: { level: 'error', message: 'It\nfailed.' }, line: '::error::It%0Afailed.' },
  ])('formats a report of the level $report.level as "$line"', (testCase) =>
  {
    expect(formatRunReport(testCase.report)).toBe(testCase.line);
  });
});
