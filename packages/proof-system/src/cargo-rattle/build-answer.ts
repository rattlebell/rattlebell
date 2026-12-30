import type { Result } from '@rattlebell/contract/errors';

import type { ProjectRunUnanswered, RejectedSourceError, SourceError, SourcesRejected } from '../proof-system.ts';
import type { CheckRun } from './check-report.ts';
import type { ToolSourceError } from './diagnostic-lines.ts';
import type { ToolPath } from './tool-places.ts';
import type { ToolPlace, ToolProject } from './tool-project.ts';

import { readCheckErrors } from './check-report.ts';
import {
  errorLineExpression,
  errorPrefixPattern,
  findMissingFilePath,
  findUnknownInternalCrateName,
  isCompileRejection,
  locateSourceError,
  NO_MORE_TEXT,
  readPlaceLine,
  removeProjectFolderPath,
  removeQuotedText,
} from './diagnostic-lines.ts';
import { findAnsweringPackageNameOfFile } from './tool-project.ts';

const HELP_LINE_PREFIX = 'help: ';

// The errors of the sources that build finds and check does not, since check makes no code and links nothing, without
// what the compiler quotes. Of what it cannot compile, code that is ill typed or lacks a signature is no fault of theirs.
const buildRejectionPatterns = [
  /^`` must be defined in the crate's root, /u,
  /^two crates set the allocator, /u,
  // How a build words a program above a library with an allocator of its own, since each program sets one too.
  /^two items have the id /u,
  /^`` is defined twice/u,
  /^no object defines ``/u,
  /^`` and `` have the same hash, so rename one/u,
  /^two functions are exported as ``/u,
  /^the runtime needs the name ``, so /u,
  /^a value that `` passes to or from foreign code is too large/u,
  /^the program, its `` and the padding /u,
  /^the names of the program's items have to take fewer than /u,
  /^`` has too much code for a program of /u,
  /^`` uses a type that is too large, or nests too deeply/u,
  /^`` can't be compiled: (?!its MIR is ill typed|the signature of a generic function that it calls is missing)/u,
];

export const toSourcesRejected = (errors: SourceError[]): SourcesRejected | null =>
{
  const [firstError, ...otherErrors] = errors.map((error): RejectedSourceError =>
  {
    return { ...error, unknownInternalCrateName: findUnknownInternalCrateName(error.message) };
  });

  return firstError === undefined ? null : { kind: 'sources-rejected', errors: [firstError, ...otherErrors] };
};

// How a release build words a program without a main it can start at, where a build for development names the main. The
// allocator comes with the main, since every crate of a tool project depends on std.
const mainMissingPatterns = [
  /^no object defines ``; the program has no allocator, /u,
  /^the linked program doesn't start at ``/u,
];

const couldNotCompilePattern = /^error: could not compile `([^`]+)`/u;

const findStoppedCrateName = (followingLines: string[]): string | null =>
{
  for (const line of followingLines)
  {
    const crateName = couldNotCompilePattern.exec(line)?.[1];

    if (crateName !== undefined)
    {
      return crateName;
    }
  }

  return null;
};

// The sentence of a build for development.
const buildMainMissingMessage = (crateName: string): string =>
{
  return `\`${crateName}::main\` must be defined in the crate's root, with no parameters and no \`async\``;
};

// An error as the tool prints it for a person.
type PrintedError = {
  message: string;
  // null where the line below the message names none.
  place: ToolPlace | null;
  followingLines: string[];
};

const listPrintedErrors = (errorLines: string[]): PrintedError[] =>
{
  return errorLines.flatMap((line, lineIndex) =>
  {
    const message = errorLineExpression.exec(line)?.[1];

    if (message === undefined)
    {
      return [];
    }

    const followingLines = errorLines.slice(lineIndex + 1);

    return [{
      message: message,
      place: readPlaceLine(followingLines[0] ?? ''),
      followingLines: followingLines,
    }];
  });
};

// The message with which an error that names no place rejects the sources; null for one that rejects none.
const readRejectionMessage = (printedError: PrintedError): string | null =>
{
  const { message, followingLines } = printedError;
  const unquotedText = removeQuotedText(message);

  if (mainMissingPatterns.some((pattern) => pattern.test(unquotedText)))
  {
    const stoppedCrateName = findStoppedCrateName(followingLines);

    return stoppedCrateName === null ? message : buildMainMissingMessage(stoppedCrateName);
  }

  return buildRejectionPatterns.some((pattern) => pattern.test(unquotedText)) ? message : null;
};

const buildPlacelessError = (toolProject: ToolProject, message: string): SourceError =>
{
  return { crateName: toolProject.rootPackage.name, message: message, place: null };
};

// The errors of the root that build names on stderr alone.
const listBuildRejections = (toolProject: ToolProject, buildErrorLines: string[]): SourceError[] =>
{
  return listPrintedErrors(buildErrorLines)
    .map(readRejectionMessage)
    .filter((message) => message !== null)
    .map((message) => buildPlacelessError(toolProject, message));
};

// The rejection by the errors of a command; null where it named none. Where none of them rejects the sources, fails with
// the first one.
export const readSourcesRejected = (errors: ToolSourceError[]): Result<SourcesRejected | null, string> =>
{
  const rejected = toSourcesRejected(errors.filter(isCompileRejection).map((sourceError) => sourceError.error));
  const [firstError] = errors;

  return rejected === null && firstError !== undefined
    ? { success: false, error: firstError.error.message }
    : { success: true, value: rejected };
};

// What a command that failed says of it: its errors with the help below them, else its last line.
const formatToolRefusal = (errorLines: string[]): string =>
{
  const toolLines = errorLines.filter((line) =>
  {
    return errorLineExpression.test(line) || line.startsWith(HELP_LINE_PREFIX);
  });
  const shownLines = toolLines.length === 0 ? errorLines.slice(-1) : toolLines;
  const shownText = shownLines.join('\n');

  return shownText === '' ? NO_MORE_TEXT : shownText.replace(errorPrefixPattern, '');
};

// The compiler takes the sources.
type CheckOutcomePassed = {
  kind: 'passed';
};

// The check ended, and did not say whether the compiler takes them.
type CheckOutcomeWithoutVerdict = {
  kind: 'without-verdict';
};

export type CheckOutcome = CheckOutcomePassed | CheckOutcomeWithoutVerdict | ProjectRunUnanswered;

// Fails with the cause for which the output of the check does not count, or with an error that is no fault of the
// sources.
export const readCheckOutcome = (check: CheckRun): Result<CheckOutcome, string> =>
{
  if (check.end.kind === 'timed-out')
  {
    return { success: true, value: check.end };
  }

  const checkErrors = readCheckErrors(check.end, check.report);

  if (!checkErrors.success)
  {
    return checkErrors;
  }

  if (checkErrors.value === null)
  {
    return { success: true, value: { kind: 'without-verdict' } };
  }

  const rejected = readSourcesRejected(checkErrors.value);

  return rejected.success
    ? { success: true, value: rejected.value ?? { kind: 'passed' } }
    : rejected;
};

// Why build refused the project, or the timeout that ended the check for it; fails with the fault of the machine or of
// the toolchain, in the words of the tool.
export const readBuildRefusal = (params: {
  toolProject: ToolProject;
  // What build wrote to stderr.
  buildErrorLines: string[];
  // The check that ran after it, since build prints its errors for a person alone and check names them as data.
  check: CheckRun;
}): Result<ProjectRunUnanswered, string> =>
{
  const checkOutcome = readCheckOutcome(params.check);

  if (!checkOutcome.success)
  {
    return checkOutcome;
  }

  if (checkOutcome.value.kind === 'timed-out' || checkOutcome.value.kind === 'sources-rejected')
  {
    return { success: true, value: checkOutcome.value };
  }

  const buildRejected = toSourcesRejected(listBuildRejections(params.toolProject, params.buildErrorLines));

  if (buildRejected !== null)
  {
    return { success: true, value: buildRejected };
  }

  return { success: false, error: formatToolRefusal(params.buildErrorLines) };
};

// The errors of the compiler among the lines of a command that prints them for a person alone. One without a place
// counts only where it is known to reject the sources, or names a file of the project that is missing.
const listPrintedSourceErrors = (toolProject: ToolProject, errorLines: string[]): ToolSourceError[] =>
{
  return listPrintedErrors(errorLines).flatMap((printedError): ToolSourceError[] =>
  {
    const { message, place } = printedError;

    if (place !== null)
    {
      return [locateSourceError(toolProject, { message: message, ...place })];
    }

    const missingFilePath = findMissingFilePath(message);

    if (missingFilePath !== null && findAnsweringPackageNameOfFile(toolProject, missingFilePath) !== null)
    {
      return [locateSourceError(toolProject, { message: message, file: missingFilePath, line: null, column: null })];
    }

    const rejectionMessage = readRejectionMessage(printedError);

    return rejectionMessage === null
      ? []
      : [{ ground: 'sources', error: buildPlacelessError(toolProject, rejectionMessage) }];
  });
};

// The strength command also checks the logic of contracts, which a plain check can accept without reading it.
// Its diagnostics name files in the prepared project by their absolute paths.
export const readStrengthRejection = (params: {
  toolProject: ToolProject;
  projectFolderPath: ToolPath;
  errorLines: string[];
}): SourcesRejected | null =>
{
  const lines = params.errorLines.map((line) => removeProjectFolderPath(line, params.projectFolderPath));
  const located = listPrintedSourceErrors(params.toolProject, lines).filter((entry) =>
  {
    return entry.error.place !== null && isCompileRejection(entry);
  });

  return toSourcesRejected(located.map((entry) => entry.error));
};

// How the tool starts each line of its own that ends a command.
const toolRefusalPrefixPattern = /^cargo[ -]rattle: /u;

// The faults of the sources for which the tool itself starts no test, without what it quotes.
const testRefusalPatterns = [
  /^two test programs are named ``: /u,
  / has a `` and no ``: a test program with a harness of its own /u,
  /: a test program is a crate, named with lowercase letters, digits and ``: rename it$/u,
];

const listToolRejections = (params: {
  toolProject: ToolProject;
  projectFolderPath: ToolPath;
  errorLines: string[];
}): SourceError[] =>
{
  return params.errorLines
    .filter((line) => toolRefusalPrefixPattern.test(line))
    .map((line) => line.replace(toolRefusalPrefixPattern, ''))
    .filter((message) => testRefusalPatterns.some((pattern) => pattern.test(removeQuotedText(message))))
    .map((message) =>
    {
      return buildPlacelessError(params.toolProject, removeProjectFolderPath(message, params.projectFolderPath));
    });
};

// Why a run of tests ended before the first test: the errors of the sources; fails with the fault of the machine or of
// the toolchain, in the words of the tool.
export const readTestRefusal = (params: {
  toolProject: ToolProject;
  projectFolderPath: ToolPath;
  // What test wrote to stderr.
  errorLines: string[];
}): Result<SourcesRejected, string> =>
{
  const rejected = readSourcesRejected(listPrintedSourceErrors(params.toolProject, params.errorLines));

  if (!rejected.success)
  {
    return rejected;
  }

  const refusal = rejected.value ?? toSourcesRejected(listToolRejections(params));

  return refusal === null
    ? { success: false, error: formatToolRefusal(params.errorLines) }
    : { success: true, value: refusal };
};
