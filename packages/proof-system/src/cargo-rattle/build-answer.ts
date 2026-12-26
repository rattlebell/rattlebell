import type { Result } from '@rattlebell/contract/errors';

import type { SourceError, SourcesRejected } from '../proof-system.ts';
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

// build prints its errors for a person alone, and check names the same ones as data.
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

const ERROR_LINE_PREFIX = 'error: ';
const HELP_LINE_PREFIX = 'help: ';

// The one error of the sources that build finds and check does not, since only a program that is linked needs its main.
// The conformance spec holds the text against a real release.
const MAIN_REFUSED_TEXT = "::main` must be defined in the crate's root";

export const toSourcesRejected = (errors: SourceError[]): SourcesRejected | null =>
{
  const [firstError, ...otherErrors] = errors;

  return firstError === undefined ? null : { kind: 'sources-rejected', errors: [firstError, ...otherErrors] };
};

// Why build refused the project; fails with the fault of the machine, in the words of the tool.
export const readBuildRefusal = (params: {
  toolProject: ToolProject;
  // What build wrote to stderr.
  buildErrorLines: string[];
  // Of the check that ran after it.
  checkReport: CheckReport;
}): Result<SourcesRejected, string> =>
{
  const checkReport = params.checkReport;

  if (checkReport.unreadableCause !== null)
  {
    return { success: false, error: `the output of cargo-rattle cannot be read: ${checkReport.unreadableCause}` };
  }

  const rejected = checkReport.end?.verdict === 'refused' ? toSourcesRejected(checkReport.findings.errors) : null;

  if (rejected !== null)
  {
    return { success: true, value: rejected };
  }

  const mainErrorLine = params.buildErrorLines.find((line) => line.includes(MAIN_REFUSED_TEXT));

  if (mainErrorLine !== undefined)
  {
    return {
      success: true,
      value: {
        kind: 'sources-rejected',
        errors: [{
          crateName: params.toolProject.rootCrate.name,
          message: mainErrorLine.slice(ERROR_LINE_PREFIX.length),
          place: null,
        }],
      },
    };
  }

  const toolLines = params.buildErrorLines.filter((line) =>
  {
    return line.startsWith(ERROR_LINE_PREFIX) || line.startsWith(HELP_LINE_PREFIX);
  });
  const shownLines = toolLines.length === 0 ? params.buildErrorLines.slice(-1) : toolLines;
  const shownText = shownLines.join('\n');

  return {
    success: false,
    error: shownText === '' ? 'it says no more' : shownText.replace(ERROR_LINE_PREFIX, ''),
  };
};
