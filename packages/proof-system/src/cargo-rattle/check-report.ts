import type { Result } from '@rattlebell/contract/errors';

import type { SourceError } from '../proof-system.ts';
import type { ToolReport, ToolReportReader } from './diagnostic-lines.ts';
import type { ToolProject } from './tool-project.ts';

import { z } from 'zod';

import { buildReportReader, takeSourceError, toolErrorLineSchema } from './diagnostic-lines.ts';

const checkFinishedLineSchema = z.object({
  reason: z.literal('check-finished'),
  verdict: z.string(),
  exit_status: z.number().int(),
});

const checkLineSchema = z.discriminatedUnion('reason', [toolErrorLineSchema, checkFinishedLineSchema]);

type CheckFindings = {
  errors: SourceError[];
};

type CheckEnd = {
  verdict: string;
};

export type CheckReport = ToolReport<CheckFindings, CheckEnd>;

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
          return { kind: 'ended', end: { verdict: line.verdict } };
      }
    },
  });
};

// The errors of the sources: none where check passes them, null where it ended without either. Fails with the cause for
// which its output cannot be read.
export const readCheckErrors = (report: CheckReport): Result<SourceError[] | null, string> =>
{
  if (report.unreadableCause !== null)
  {
    return { success: false, error: `the output of cargo-rattle cannot be read: ${report.unreadableCause}` };
  }

  const errors = report.findings.errors;

  switch (report.end?.verdict)
  {
    case 'checks':
      return { success: true, value: [] };
    case 'refused':
      return { success: true, value: errors.length === 0 ? null : errors };
    default:
      return { success: true, value: null };
  }
};
