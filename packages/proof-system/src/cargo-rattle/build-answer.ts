import type { Result } from '@rattlebell/contract/errors';

import type { ProjectRunTimedOut, SourceError, SourcesRejected } from '../proof-system.ts';
import type { CheckRun } from './check-report.ts';
import type { ToolSourceError } from './diagnostic-lines.ts';
import type { ToolProject } from './tool-project.ts';

import { readCheckErrors } from './check-report.ts';
import { isCompileRejection, NO_MORE_TEXT, removeQuotedText } from './diagnostic-lines.ts';

const ERROR_LINE_PREFIX = 'error: ';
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
  const [firstError, ...otherErrors] = errors;

  return firstError === undefined ? null : { kind: 'sources-rejected', errors: [firstError, ...otherErrors] };
};

// The errors of the root crate that build names on stderr alone.
const listBuildRejections = (toolProject: ToolProject, buildErrorLines: string[]): SourceError[] =>
{
  return buildErrorLines
    .filter((line) => line.startsWith(ERROR_LINE_PREFIX))
    .map((line) => line.slice(ERROR_LINE_PREFIX.length))
    .filter((message) =>
    {
      const unquotedText = removeQuotedText(message);

      return buildRejectionPatterns.some((pattern) => pattern.test(unquotedText));
    })
    .map((message) => ({ crateName: toolProject.rootCrate.name, message: message, place: null }));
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

// How the tool refuses C code in a build for a Mac, where it links none, and the compiler in a library it checks there.
const foreignCodeRefusalPattern = /^error: the program calls foreign code through `([^`]*)`, so it needs an /u;

// The C function for which a build for a Mac was refused, although its sources have no fault; null where it was not.
export const findRefusedForeignFunction = (buildErrorLines: string[]): string | null =>
{
  for (const line of buildErrorLines)
  {
    const functionName = foreignCodeRefusalPattern.exec(line)?.[1];

    if (functionName !== undefined)
    {
      return functionName;
    }
  }

  return null;
};

// Why build refused the project, or the timeout that ended the check for it; fails with the fault of the machine or of
// the toolchain, in the words of the tool.
export const readBuildRefusal = (params: {
  toolProject: ToolProject;
  // What build wrote to stderr.
  buildErrorLines: string[];
  // The check that ran after it, since build prints its errors for a person alone and check names them as data.
  check: CheckRun;
}): Result<SourcesRejected | ProjectRunTimedOut, string> =>
{
  if (params.check.end.kind === 'timed-out')
  {
    return { success: true, value: params.check.end };
  }

  const checkErrors = readCheckErrors(params.check.end, params.check.report);

  if (!checkErrors.success)
  {
    return checkErrors;
  }

  const rejected = readSourcesRejected(checkErrors.value ?? []);

  if (!rejected.success)
  {
    return rejected;
  }

  if (rejected.value !== null)
  {
    return { success: true, value: rejected.value };
  }

  const buildRejected = toSourcesRejected(listBuildRejections(params.toolProject, params.buildErrorLines));

  if (buildRejected !== null)
  {
    return { success: true, value: buildRejected };
  }

  const toolLines = params.buildErrorLines.filter((line) =>
  {
    return line.startsWith(ERROR_LINE_PREFIX) || line.startsWith(HELP_LINE_PREFIX);
  });
  const shownLines = toolLines.length === 0 ? params.buildErrorLines.slice(-1) : toolLines;
  const shownText = shownLines.join('\n');

  return {
    success: false,
    error: shownText === '' ? NO_MORE_TEXT : shownText.replace(ERROR_LINE_PREFIX, ''),
  };
};
