import type { CheckRun, ListedCheckAnswer, PackageCheck } from '@rattlebell/contract/checks';
import type { CompilerIdentity } from '@rattlebell/contract/compilers';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PackageDocument } from '@rattlebell/contract/package-document';

import { formatCompilerText, isSameCompiler } from '@rattlebell/contract/compilers';
import { formatPackageDisplayName, formatPackageVersionDisplayName } from '@rattlebell/contract/names';
import { getVersionCheckJudgment } from '@rattlebell/contract/package-document';

import type { AddedPackage } from '../lib/dependency-lists.ts';
import type { PackageVersionArgument } from '../lib/package-arguments.ts';
import type { VersionRefusalNotAccepted } from './version-refusals.ts';

import { formatAddCommand } from '../lib/dependency-lists.ts';
import { formatCheckAnswer } from './answer-text.ts';
import {
  findListedVersion,
  findPlatformRefusal,
  findUnavailableVersionRefusal,
  formatVersionRefusal,
} from './version-refusals.ts';

type RefusedAnswer = Extract<ListedCheckAnswer, { state: 'refused'; }>;

export const formatAllowFailedProofCommand = (argument: PackageVersionArgument): string =>
{
  return formatAddCommand({
    options: {},
    packages: [{ name: argument.name, range: argument.version }],
    list: 'failedProofDependencies',
  });
};

// null stands for a version the platform accepted.
const buildNotRefusedError = (
  argument: PackageVersionArgument,
  platformRefusal: VersionRefusalNotAccepted | null,
): BellError =>
{
  const versionText = formatPackageVersionDisplayName(argument.name, argument.version);
  const packages: [AddedPackage] = [{ name: argument.name, range: argument.version }];

  if (platformRefusal === null)
  {
    const command = formatAddCommand({ options: {}, packages: packages, list: 'dependencies' });

    return {
      code: 'invalid-request',
      message: `The platform accepted ${versionText} for this project, so there is no failed proof to allow.`,
      fix: `Run \`${command}\` instead.`,
    };
  }

  const unsafeCommand = formatAddCommand({ options: {}, packages: packages, list: 'unsafeDependencies' });

  return {
    code: 'invalid-request',
    message: `The platform did not refuse ${versionText}, so there is no failed proof to allow: ${
      formatVersionRefusal(platformRefusal)
    }.`,
    fix:
      `To build with it anyway, run \`${unsafeCommand}\` instead. An AI agent stops here and asks its user, who alone decides to build with a package the platform has not accepted.`,
  };
};

// The check that refused the version for the project; the error names the command for a version in another state.
export const findRefusedCheck = (params: {
  argument: PackageVersionArgument;
  document: PackageDocument;
  // null when the project pins no compiler.
  compiler: CompilerIdentity | null;
}): BellResult<PackageCheck> =>
{
  const versionText = formatPackageVersionDisplayName(params.argument.name, params.argument.version);
  const listed = findListedVersion(params.document, params.argument.version);
  const unavailableRefusal = findUnavailableVersionRefusal(listed);

  if (listed === null || unavailableRefusal !== null)
  {
    const reasonText = formatVersionRefusal(unavailableRefusal ?? { kind: 'not-listed' });

    return {
      success: false,
      error: {
        code: 'version-unsatisfied',
        message: `${versionText} is ${reasonText}.`,
        fix: `Name a published version; \`bell info ${formatPackageDisplayName(params.argument.name)}\` lists them.`,
      },
    };
  }

  const judgment = getVersionCheckJudgment(listed, params.compiler);

  if (judgment.state !== 'refused')
  {
    return {
      success: false,
      error: buildNotRefusedError(params.argument, findPlatformRefusal(listed, params.compiler)),
    };
  }

  return { success: true, value: judgment.check };
};

// What the run of the check refused. Nobody allows a failure they cannot see, so each run that shows none is an error.
export const findShownRefusal = (argument: PackageVersionArgument, run: CheckRun): BellResult<RefusedAnswer> =>
{
  const versionText = formatPackageVersionDisplayName(argument.name, argument.version);
  const command = formatAllowFailedProofCommand(argument);

  if (run.progress !== 'finished' || run.answer.state !== 'refused')
  {
    const stateText = run.progress === 'finished' ? run.answer.state : run.progress;

    return {
      success: false,
      error: {
        code: 'version-not-accepted',
        message:
          `The registry lists ${versionText} as refused, but its latest check is ${stateText} and shows no failure, so there is nothing to allow yet.`,
        fix: `Run \`${command}\` again later, once the registry lists the answer of that check.`,
      },
    };
  }

  if (run.answer.cause === null)
  {
    return {
      success: false,
      error: {
        code: 'version-not-accepted',
        message:
          `The platform refused ${versionText} for a reason this version of bell does not know, so bell cannot show what failed.`,
        fix: `Update bell to its newest version, then run \`${command}\` again.`,
      },
    };
  }

  return { success: true, value: run.answer };
};

// The compiler stands before the answer, which can end in a list of goals.
export const formatFailedProof = (params: {
  argument: PackageVersionArgument;
  answer: RefusedAnswer;
  checkedCompiler: CompilerIdentity;
  // null when the project pins no compiler.
  compiler: CompilerIdentity | null;
}): string =>
{
  const versionText = formatPackageVersionDisplayName(params.argument.name, params.argument.version);
  const answerText = formatCheckAnswer(params.answer);

  if (params.compiler !== null && isSameCompiler(params.checkedCompiler, params.compiler))
  {
    return `${versionText} is ${answerText}`;
  }

  return `${versionText}, checked with ${
    formatCompilerText(params.checkedCompiler)
  }, which this project does not pin, is ${answerText}`;
};
