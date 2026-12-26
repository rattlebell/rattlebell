import type { Result } from '@rattlebell/contract/errors';

import type { ProjectRunTimedOut, SourceError, SourcesRejected } from '../proof-system.ts';
import type { CheckRun } from './check-report.ts';
import type { ToolSourceError } from './diagnostic-lines.ts';
import type { ToolProject } from './tool-project.ts';

import { readCheckErrors } from './check-report.ts';
import { NO_MORE_TEXT } from './diagnostic-lines.ts';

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

// The rejection by the errors of a command; null where it named none. A limit of the compiler rejects too, since the
// project meets it on each run. Fails with the first bug of the compiler where it named nothing else.
export const readSourcesRejected = (errors: ToolSourceError[]): Result<SourcesRejected | null, string> =>
{
  const rejected = toSourcesRejected(
    errors.filter((sourceError) => sourceError.ground !== 'compiler-bug').map((sourceError) => sourceError.error),
  );
  const [firstError] = errors;

  return rejected === null && firstError !== undefined
    ? { success: false, error: firstError.error.message }
    : { success: true, value: rejected };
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
    error: shownText === '' ? NO_MORE_TEXT : shownText.replace(ERROR_LINE_PREFIX, ''),
  };
};
