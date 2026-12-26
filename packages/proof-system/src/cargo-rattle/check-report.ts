import type { Result } from '@rattlebell/contract/errors';

import type {
  ToolReport,
  ToolReportReader,
  ToolReportRun,
  ToolRunEndFinished,
  ToolSourceError,
} from './diagnostic-lines.ts';
import type { ToolProject } from './tool-project.ts';

import { z } from 'zod';

import { buildReportReader, readReportEnd, takeSourceError, toolErrorLineSchema } from './diagnostic-lines.ts';

const checkFinishedLineSchema = z.object({
  reason: z.literal('check-finished'),
  verdict: z.string(),
  exit_status: z.number().int(),
});

const checkLineSchema = z.discriminatedUnion('reason', [toolErrorLineSchema, checkFinishedLineSchema]);

type CheckFindings = {
  errors: ToolSourceError[];
};

type CheckEnd = z.output<typeof checkFinishedLineSchema>;

export type CheckRun = ToolReportRun<CheckFindings, CheckEnd>;

export const buildCheckReportReader = (toolProject: ToolProject): ToolReportReader<CheckFindings, CheckEnd> =>
{
  return buildReportReader({
    schema: checkLineSchema,
    noFindings: { errors: [] },
    readLine: (findings: CheckFindings, line) =>
    {
      switch (line.reason)
      {
        case 'error':
          return takeSourceError({ toolProject: toolProject, findings: findings, line: line });
        case 'check-finished':
          return { kind: 'ended', end: line };
      }
    },
  });
};

// The errors of a check that ended by itself: none where it passes the sources, null where it ended without a verdict.
// Fails with the cause for which its output does not count.
export const readCheckErrors = (
  end: ToolRunEndFinished,
  report: ToolReport<CheckFindings, CheckEnd>,
): Result<ToolSourceError[] | null, string> =>
{
  const endLine = readReportEnd(end, report);

  if (!endLine.success)
  {
    return endLine;
  }

  const errors = report.findings.errors;

  switch (endLine.value?.verdict)
  {
    case 'checks':
      return { success: true, value: [] };
    case 'refused':
      return { success: true, value: errors.length === 0 ? null : errors };
    default:
      return { success: true, value: null };
  }
};
