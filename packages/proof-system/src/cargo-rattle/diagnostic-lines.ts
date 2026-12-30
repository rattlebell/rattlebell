import type { ChildProcessEnd } from '@rattlebell/child-process/child-process';
import type { Result } from '@rattlebell/contract/errors';
import type { InternalCrateName, PackageName } from '@rattlebell/contract/names';

import type { ProjectRunTimedOut, SourceError } from '../proof-system.ts';
import type { ToolPath } from './tool-places.ts';
import type { ToolPlace, ToolProject } from './tool-project.ts';

import { formatChildProcessOutcome } from '@rattlebell/child-process/child-process';
import { parseJsonText } from '@rattlebell/contract/json-text';
import { internalCrateNameSchema } from '@rattlebell/contract/names';
import { z } from 'zod';

import { findAnsweringPackageName, findAnsweringPackageNameOfFile, findSourcePlace } from './tool-project.ts';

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

export type ToolErrorLine = z.output<typeof toolErrorLineSchema>;

// Stands where the tool wrote nothing that says why it ended.
export const NO_MORE_TEXT = 'it says no more';

// The sentence for an output that has no form this adapter knows; the cause continues it.
export const buildUnreadableCause = (cause: string): string =>
{
  return `the output of cargo-rattle cannot be read: ${cause}`;
};

// Starts an error that the tool or the compiler prints for a person.
export const ERROR_LINE_PREFIX = 'error: ';

// The compiler names the code of an error that has one, such as `error[moved-value]: `.
export const errorPrefixPattern = /error(?:\[[^\]]+\])?: /u;
export const errorLineExpression = new RegExp(`^${errorPrefixPattern.source}(.*)$`, 'su');

// What the lines of one command said so far.
export type ToolReport<TFindings, TEnd> = {
  findings: TFindings;
  // null until the last line came.
  end: TEnd | null;
  // The sentence that says why the output cannot be read; null while it can. No later line counts after that.
  unreadableCause: string | null;
  // The last line, where it has no form the command is known to write, such as one of the program that starts it; null
  // after any other line.
  strayLine: string | null;
};

export type ToolReportReader<TFindings, TEnd> = {
  // Before the first line.
  emptyReport: ToolReport<TFindings, TEnd>;
  takeLine: (report: ToolReport<TFindings, TEnd>, text: string) => ToolReport<TFindings, TEnd>;
};

type ToolLineEffectFound<TFindings> = {
  kind: 'found';
  findings: TFindings;
};

type ToolLineEffectEnded<TEnd> = {
  kind: 'ended';
  end: TEnd;
};

type ToolLineEffectUnreadable = {
  kind: 'unreadable';
  // Continues a sentence about the output.
  cause: string;
};

// The line is none of the command, and changes nothing of what it said.
type ToolLineEffectStray = {
  kind: 'stray';
};

export type ToolLineEffect<TFindings, TEnd> =
  | ToolLineEffectFound<TFindings>
  | ToolLineEffectEnded<TEnd>
  | ToolLineEffectUnreadable
  | ToolLineEffectStray;

// Folds the lines a command writes into its report, whatever their form.
export const buildLineReader = <TFindings, TEnd>(params: {
  // The command that writes them, as a sentence names it.
  commandText: string;
  noFindings: TFindings;
  readLine: (report: ToolReport<TFindings, TEnd>, text: string) => ToolLineEffect<TFindings, TEnd>;
}): ToolReportReader<TFindings, TEnd> =>
{
  const takeLine = (report: ToolReport<TFindings, TEnd>, text: string): ToolReport<TFindings, TEnd> =>
  {
    if (report.unreadableCause !== null)
    {
      return report;
    }

    const effect = params.readLine(report, text);

    switch (effect.kind)
    {
      case 'found':
        return { ...report, findings: effect.findings, strayLine: null };
      case 'ended':
        return { ...report, end: effect.end, strayLine: null };
      case 'unreadable':
        return {
          ...report,
          unreadableCause: `the output of ${params.commandText} cannot be read: ${effect.cause}`,
          strayLine: null,
        };
      case 'stray':
        return { ...report, strayLine: text };
    }
  };

  return {
    emptyReport: { findings: params.noFindings, end: null, unreadableCause: null, strayLine: null },
    takeLine: takeLine,
  };
};

type ToolLineOption = z.ZodObject<{ reason: z.ZodLiteral<string>; }>;

export const buildUnknownFormCause = (reason: string): string =>
{
  return `a line "${reason}" of it has a form that is not known`;
};

// Reads the lines whose reason an option of the schema names, and skips every other reason, as the form of the tool asks
// of a reader. A line of a version it does not know, or of another form, makes the whole output unreadable.
export const buildReportReader = <TOptions extends [ToolLineOption, ...ToolLineOption[]], TFindings, TEnd>(params: {
  schema: z.ZodDiscriminatedUnion<TOptions, 'reason'>;
  noFindings: TFindings;
  readLine: (findings: TFindings, line: z.output<TOptions[number]>) => ToolLineEffect<TFindings, TEnd>;
}): ToolReportReader<TFindings, TEnd> =>
{
  const knownReasons = params.schema.options.map((option) => option.shape.reason.value);

  return buildLineReader({
    commandText: 'cargo-rattle',
    noFindings: params.noFindings,
    readLine: (report, text) =>
    {
      const json = parseJsonText(text);
      const envelope = toolLineEnvelopeSchema.safeParse(json);

      if (!envelope.success)
      {
        return { kind: 'unreadable', cause: 'a line of it is no JSON object with a reason and a version' };
      }

      if (envelope.data.version !== TOOL_LINE_VERSION)
      {
        return { kind: 'unreadable', cause: `a line of it has the version ${envelope.data.version}` };
      }

      if (report.end !== null)
      {
        return { kind: 'unreadable', cause: 'a line of it follows the one that ends it' };
      }

      if (!knownReasons.includes(envelope.data.reason))
      {
        return { kind: 'found', findings: report.findings };
      }

      const line = params.schema.safeParse(json);

      return line.success
        ? params.readLine(report.findings, line.data)
        : { kind: 'unreadable', cause: buildUnknownFormCause(envelope.data.reason) };
    },
  });
};

export type ToolRunEndFinished = Exclude<ChildProcessEnd, { kind: 'timed-out'; }>;

// How a command of the tool ended; at a timeout, with the seconds of the whole run it belongs to.
export type ToolRunEnd = ToolRunEndFinished | ProjectRunTimedOut;

// A command that ended, with what its output said.
export type ToolReportRun<TFindings, TEnd> = {
  end: ToolRunEnd;
  report: ToolReport<TFindings, TEnd>;
};

// The last line of a command that ended by itself; null where none came. Fails with the cause for which nothing the
// output says counts.
export const readReportEnd = <TFindings, TEnd extends { exit_status: number; }>(
  end: ToolRunEndFinished,
  report: ToolReport<TFindings, TEnd>,
): Result<TEnd | null, string> =>
{
  if (report.unreadableCause !== null)
  {
    return { success: false, error: report.unreadableCause };
  }

  if (report.end !== null && (end.kind === 'killed' || end.exitCode !== report.end.exit_status))
  {
    return {
      success: false,
      error: `cargo-rattle ${formatChildProcessOutcome(end)}, but its output names the code ${report.end.exit_status}`,
    };
  }

  return { success: true, value: report.end };
};

// What an error of the compiler rests on: the sources, a bug it calls its own, a limit it was started with, or a call of
// the operating system that failed.
type ToolErrorGround = 'sources' | 'compiler-bug' | 'compiler-limit' | 'machine';

export type ToolSourceError = {
  ground: ToolErrorGround;
  error: SourceError;
};

// Whether the error rejects the sources for a command that compiles or reads them. A limit of the compiler does too,
// since the project meets it on each run.
export const isCompileRejection = (sourceError: ToolSourceError): boolean =>
{
  switch (sourceError.ground)
  {
    case 'sources':
    case 'compiler-limit':
      return true;
    case 'compiler-bug':
    case 'machine':
      return false;
  }
};

// Whether the error rejects the sources for a proof, which a limit of the compiler leaves undecided.
export const isProofRejection = (sourceError: ToolSourceError): boolean =>
{
  return sourceError.ground !== 'compiler-limit' && isCompileRejection(sourceError);
};

// The compiler quotes in backticks what it takes from the sources, so a text of a package never reads as its own words.
export const removeQuotedText = (message: string): string =>
{
  return message.replaceAll(/`[^`]*`/gu, '``');
};

// The tool names some files of the project by their absolute path, whose folder says nothing to a person.
export const removeProjectFolderPath = (text: string, projectFolderPath: ToolPath): string =>
{
  return text.replaceAll(`${projectFolderPath}/`, '');
};

const compilerBugPattern = /^internal: |compiler bug|bug in the compiler|internal error: /u;

// The compiler says on a later line that this is a bug of its own, unless a larger depth helps.
const mirRefusedPattern = /^the MIR of `[^`]*` fails its type check with `--max-type-depth \d+`/u;

// The words by which the compiler itself tells a limit from a refusal, in `is_limit`.
const compilerLimitPattern = /`--max-[^`]*` allows|for `--search-depth`/u;

// How the compiler words a call of the operating system that failed. The message on the term arena goes on with advice, so
// its pattern does not end at the error.
const machineFaultPatterns = [
  /^can't start a thread$/u,
  /^can't [a-z]+ .*: .* \(os error \d+\)$/u,
  /^cannot open a session's term arena \([^)]*\): cannot (?:reserve|commit) [^:]+: [^:]+ \(os error \d+\)/u,
];

// The path of a module leads to no file, by the codes of Linux ENOENT, ENOTDIR, EISDIR, ENAMETOOLONG, and ELOOP.
const missingFilePattern = /^can't read (.*): .* \(os error (?:2|20|21|36|40)\)$/u;

// The path that leads to no file; null for any other message.
export const findMissingFilePath = (message: string): string | null =>
{
  return missingFilePattern.exec(message)?.[1] ?? null;
};

const unknownNamePattern = /^nothing named `([^`]+)` is in scope/u;

// The internal crate an error says is not in reach; null for every other error, also for one that only quotes such a
// name.
export const findUnknownInternalCrateName = (message: string): InternalCrateName | null =>
{
  const crateName = internalCrateNameSchema.safeParse(unknownNamePattern.exec(message)?.[1]);

  return crateName.success ? crateName.data : null;
};

// How the proof checker of the compiler words such a call on its own cache, a folder whose name ends in `.cache`. It gives
// other reasons in the same sentences, so each pattern asks for the error of the system.
const cacheFaultPatterns = [
  /^(?:no parts were written: |no part of module \S+ can be written: )?(?:no checked file could be written for module \S+: )?\/.*\.cache.*: [^:]+ \(os error \d+\)$/u,
  /^module \S+ has no checked file in this check's own directory: [^:]+ \(os error \d+\)$/u,
  /^(?:no parts were written: )?(?:a part of module \S+|\/.*) \([^:]+ \(os error \d+\)\) could not be read$/u,
  /\. The parts that this check wrote cannot be moved away either \([^:]+ \(os error \d+\)\), and a check above would read them: remove \/.*$/u,
  /^cannot move away the parts that an earlier check left in \/.*: [^:]+ \(os error \d+\)\. A check above would read them /u,
  /^the check has to start over, but can't remove \/.*, which it has just written \([^:]+ \(os error \d+\)\)\. Remove it, /u,
];

const isMachineFault = (message: string): boolean =>
{
  if (findMissingFilePath(message) !== null)
  {
    return false;
  }

  if (machineFaultPatterns.some((pattern) => pattern.test(message)))
  {
    return true;
  }

  // None of the sentences on the cache quotes the sources, so one with a backtick is another message.
  return !message.includes('`') && cacheFaultPatterns.some((pattern) => pattern.test(message));
};

const readErrorGround = (message: string): ToolErrorGround =>
{
  if (isMachineFault(message))
  {
    return 'machine';
  }

  if (compilerBugPattern.test(removeQuotedText(message)) || mirRefusedPattern.test(message))
  {
    return 'compiler-bug';
  }

  return compilerLimitPattern.test(message) ? 'compiler-limit' : 'sources';
};

// The package of the project that answers for a crate the tool names; else the cause for which the output cannot be read.
export const readPackageName = (toolProject: ToolProject, toolCrateName: string): Result<PackageName, string> =>
{
  const packageName = findAnsweringPackageName(toolProject, toolCrateName);

  if (packageName === null)
  {
    return { success: false, error: `it names the crate ${toolCrateName}, which is none of the project` };
  }

  return { success: true, value: packageName };
};

const placeLinePattern = /^ +--> (.+):(\d+):(\d+)$/u;

// The place of an error or a lint, which the compiler prints for a person on a line of its own.
export const readPlaceLine = (line: string): ToolPlace | null =>
{
  const [, file, lineText, columnText] = placeLinePattern.exec(line) ?? [];

  return file === undefined ? null : { file: file, line: Number(lineText), column: Number(columnText) };
};

type PlacedMessage = ToolPlace & { message: string; };

const buildSourceError = (
  toolProject: ToolProject,
  packageName: PackageName,
  placedMessage: PlacedMessage,
): ToolSourceError =>
{
  const place = findSourcePlace({ toolProject: toolProject, packageName: packageName, toolPlace: placedMessage });

  return {
    ground: readErrorGround(placedMessage.message),
    error: { crateName: packageName, message: placedMessage.message, place: place },
  };
};

// An error for which the tool names no crate: of the package that holds its file, else of the root.
export const locateSourceError = (toolProject: ToolProject, placedMessage: PlacedMessage): ToolSourceError =>
{
  const { file } = placedMessage;
  const packageNameOfFile = file === null ? null : findAnsweringPackageNameOfFile(toolProject, file);

  return buildSourceError(toolProject, packageNameOfFile ?? toolProject.rootPackage.name, placedMessage);
};

export const readSourceError = (
  toolProject: ToolProject,
  line: PlacedMessage & Pick<ToolErrorLine, 'crate'>,
): Result<ToolSourceError, string> =>
{
  if (line.crate === null)
  {
    return { success: true, value: locateSourceError(toolProject, line) };
  }

  const packageName = readPackageName(toolProject, line.crate);

  return packageName.success
    ? { success: true, value: buildSourceError(toolProject, packageName.value, line) }
    : packageName;
};

// The errors of a command that only collects them; a warning decides nothing.
export const takeSourceError = <TFindings extends { errors: ToolSourceError[]; }, TEnd>(params: {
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
