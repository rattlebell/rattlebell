import type { Result } from '@rattlebell/contract/errors';

import type { SourceError, SourcesRejected } from '../proof-system.ts';
import type { CheckReport } from './check-report.ts';
import type { ToolProject } from './tool-project.ts';

import { readCheckErrors } from './check-report.ts';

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
  // Of the check that ran after it, since build prints its errors for a person alone and check names them as data.
  checkReport: CheckReport;
}): Result<SourcesRejected, string> =>
{
  const checkErrors = readCheckErrors(params.checkReport);

  if (!checkErrors.success)
  {
    return checkErrors;
  }

  const rejected = toSourcesRejected(checkErrors.value ?? []);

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
