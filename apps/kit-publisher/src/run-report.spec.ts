import type { RunReport } from './run-report.ts';

import { describe, expect, it } from 'vitest';

import { formatRunReport } from './run-report.ts';

describe('formatRunReport', () =>
{
  it.each<{ report: RunReport; line: string; }>([
    { report: { level: 'info', message: 'Published it.' }, line: 'Published it.' },
    { report: { level: 'warning', message: 'It is closed.' }, line: '::warning::It is closed.' },
    { report: { level: 'error', message: 'It failed.' }, line: '::error::It failed.' },
  ])('formats a report of the level $report.level as "$line"', (testCase) =>
  {
    expect(formatRunReport(testCase.report)).toBe(testCase.line);
  });

  it.each<RunReport['level']>(['info', 'warning', 'error'])(
    'keeps a message of the level %s on one line, so it starts no workflow command of its own',
    (level) =>
    {
      const line = formatRunReport({ level: level, message: '100%0A\r\n::add-mask::text' });

      expect(line.endsWith('100%250A%0D%0A::add-mask::text')).toBe(true);
      expect(line).not.toMatch(/[\r\n]/u);
    },
  );
});
