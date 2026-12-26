import type { Result } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';

import type { SourceError } from '../proof-system.ts';
import type { ToolProject } from './tool-project.ts';

import { parseJsonText } from '@rattlebell/contract/json-text';
import { z } from 'zod';

import { findAnsweringCrateName, findAnsweringCrateNameOfFile, findSourcePlace } from './tool-project.ts';

// What the output of prove, of check, and of contracts share: one JSON object per line, each with its reason and the
// version of the form, and a last line that says how the command ended.

const TOOL_LINE_VERSION = 1;

const toolLineEnvelopeSchema = z.object({ reason: z.string(), version: z.number() });

const lineNumberSchema = z.number().int().positive().nullable();

export const toolPlaceShape = { line: lineNumberSchema, column: lineNumberSchema };

export const toolErrorLineSchema = z.object({
  reason: z.literal('error'),
  severity: z.enum(['error', 'warning']),
  // null where the command does not say it, as check never does.
  crate: z.string().nullable(),
  message: z.string().min(1),
  file: z.string().nullable(),
  ...toolPlaceShape,
  // The whole text of the compiler for it.
  rendered: z.string(),
});

export type ToolErrorLine = z.infer<typeof toolErrorLineSchema>;

// What the lines of one command said so far.
export type ToolReport<TFindings, TEnd> = {
  findings: TFindings;
  // null until the last line came.
  end: TEnd | null;
  // Why the output cannot be read; null while it can. No later line counts after that.
  unreadableCause: string | null;
};

export type ToolReportReader<TFindings, TEnd> = {
  // Before the first line.
  emptyReport: ToolReport<TFindings, TEnd>;
  takeLine: (report: ToolReport<TFindings, TEnd>, text: string) => ToolReport<TFindings, TEnd>;
};

export type ToolLineEffect<TFindings, TEnd> =
  | { kind: 'found'; findings: TFindings; }
  | { kind: 'ended'; end: TEnd; }
  | { kind: 'unreadable'; cause: string; };

type ToolLineOption = z.ZodObject<{ reason: z.ZodLiteral<string>; }>;

// Reads the lines whose reason an option of the schema names, and skips every other reason, as the form of the tool asks
// of a reader. A line of a version it does not know, or of another form, makes the whole output unreadable.
export const buildReportReader = <TOptions extends [ToolLineOption, ...ToolLineOption[]], TFindings, TEnd>(params: {
  schema: z.ZodDiscriminatedUnion<TOptions, 'reason'>;
  noFindings: TFindings;
  readLine: (findings: TFindings, line: z.output<TOptions[number]>) => ToolLineEffect<TFindings, TEnd>;
}): ToolReportReader<TFindings, TEnd> =>
{
  const knownReasons = params.schema.options.map((option) => option.shape.reason.value);

  const takeLine = (report: ToolReport<TFindings, TEnd>, text: string): ToolReport<TFindings, TEnd> =>
  {
    if (report.unreadableCause !== null)
    {
      return report;
    }

    const json = parseJsonText(text);
    const envelope = toolLineEnvelopeSchema.safeParse(json);

    if (!envelope.success)
    {
      return { ...report, unreadableCause: 'a line of it is no JSON object with a reason and a version' };
    }

    if (envelope.data.version !== TOOL_LINE_VERSION)
    {
      return { ...report, unreadableCause: `a line of it has the version ${envelope.data.version}` };
    }

    if (report.end !== null)
    {
      return { ...report, unreadableCause: 'a line of it follows the one that ends it' };
    }

    if (!knownReasons.includes(envelope.data.reason))
    {
      return report;
    }

    const line = params.schema.safeParse(json);

    if (!line.success)
    {
      return { ...report, unreadableCause: `a line "${envelope.data.reason}" of it has a form that is not known` };
    }

    const effect = params.readLine(report.findings, line.data);

    switch (effect.kind)
    {
      case 'found':
        return { ...report, findings: effect.findings };
      case 'ended':
        return { ...report, end: effect.end };
      case 'unreadable':
        return { ...report, unreadableCause: effect.cause };
    }
  };

  return { emptyReport: { findings: params.noFindings, end: null, unreadableCause: null }, takeLine: takeLine };
};

// The crate of the project that answers for a crate the tool names; else the cause for which the output cannot be read.
export const readCrateName = (toolProject: ToolProject, toolCrateName: string): Result<PackageName, string> =>
{
  const crateName = findAnsweringCrateName(toolProject, toolCrateName);

  if (crateName === null)
  {
    return { success: false, error: `it names the crate ${toolCrateName}, which is none of the project` };
  }

  return { success: true, value: crateName };
};

// By what the tool says of the error, else by its file, else the root.
const readErrorCrateName = (toolProject: ToolProject, line: ToolErrorLine): Result<PackageName, string> =>
{
  if (line.crate !== null)
  {
    return readCrateName(toolProject, line.crate);
  }

  const crateNameOfFile = line.file === null ? null : findAnsweringCrateNameOfFile(toolProject, line.file);

  return { success: true, value: crateNameOfFile ?? toolProject.rootCrate.name };
};

export const readSourceError = (toolProject: ToolProject, line: ToolErrorLine): Result<SourceError, string> =>
{
  const crateName = readErrorCrateName(toolProject, line);

  if (!crateName.success)
  {
    return crateName;
  }

  return {
    success: true,
    value: { crateName: crateName.value, message: line.message, place: findSourcePlace(crateName.value, line) },
  };
};

// The errors of a command that only collects them; a warning decides nothing.
export const takeSourceError = <TFindings extends { errors: SourceError[]; }, TEnd>(params: {
  toolProject: ToolProject;
  findings: TFindings;
  line: ToolErrorLine;
}): ToolLineEffect<TFindings, TEnd> =>
{
  if (params.line.severity === 'warning')
  {
    return { kind: 'found', findings: params.findings };
  }

  const error = readSourceError(params.toolProject, params.line);

  if (!error.success)
  {
    return { kind: 'unreadable', cause: error.error };
  }

  return { kind: 'found', findings: { ...params.findings, errors: [...params.findings.errors, error.value] } };
};
