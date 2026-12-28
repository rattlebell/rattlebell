import type { Result } from '@rattlebell/contract/errors';

import type { ProjectRunUnanswered, SourceError, SourcesRejected } from '../proof-system.ts';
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

// The message with which build rejects the sources for a line of its errors; null for a line that rejects none.
const readBuildRejectionMessage = (line: string, followingLines: string[]): string | null =>
{
  if (!line.startsWith(ERROR_LINE_PREFIX))
  {
    return null;
  }

  const message = line.slice(ERROR_LINE_PREFIX.length);
  const unquotedText = removeQuotedText(message);

  if (mainMissingPatterns.some((pattern) => pattern.test(unquotedText)))
  {
    const stoppedCrateName = findStoppedCrateName(followingLines);

    return stoppedCrateName === null ? message : buildMainMissingMessage(stoppedCrateName);
  }

  return buildRejectionPatterns.some((pattern) => pattern.test(unquotedText)) ? message : null;
};

// The errors of the root crate that build names on stderr alone.
const listBuildRejections = (toolProject: ToolProject, buildErrorLines: string[]): SourceError[] =>
{
  return buildErrorLines.flatMap((line, lineIndex) =>
  {
    const message = readBuildRejectionMessage(line, buildErrorLines.slice(lineIndex + 1));

    return message === null ? [] : [{ crateName: toolProject.rootCrate.name, message: message, place: null }];
  });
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
