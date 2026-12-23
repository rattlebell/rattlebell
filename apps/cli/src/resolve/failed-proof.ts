import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { IndexDocument } from '@rattlebell/contract/index-document';
import type { IndexPlatformCheck, PlatformCheck, PlatformCheckRefusal } from '@rattlebell/contract/platform-checks';
import type { ToolchainIdentity } from '@rattlebell/contract/toolchains';

import { findCountingPlatformCheck } from '@rattlebell/contract/index-document';
import { formatPackageDisplayName, formatPackageVersionDisplayName } from '@rattlebell/contract/names';

import type { PackageVersionArgument } from '../lib/package-arguments.ts';
import type { VersionRefusalNotAccepted } from './version-refusals.ts';

import { quoteShellArgument } from '../lib/shell-arguments.ts';
import { formatPlatformCheckRefusal } from './refusal-text.ts';
import {
  findPlatformRefusal,
  findUnavailableVersionRefusal,
  formatRattle,
  formatVersionRefusal,
} from './version-refusals.ts';

const formatAddCommand = (argument: PackageVersionArgument): string =>
{
  return `bell add ${quoteShellArgument(`${formatPackageDisplayName(argument.name)}@${argument.version}`)}`;
};

export const formatFailedProofAddCommand = (argument: PackageVersionArgument): string =>
{
  return `${formatAddCommand(argument)} --allow-failed-proof`;
};

// null stands for a version the platform accepted.
const buildNotRefusedError = (
  argument: PackageVersionArgument,
  platformRefusal: VersionRefusalNotAccepted | null,
): BellError =>
{
  const versionText = formatPackageVersionDisplayName(argument.name, argument.version);

  if (platformRefusal === null)
  {
    return {
      code: 'invalid-request',
      message: `The platform accepted ${versionText} for this project, so there is no failed proof to allow.`,
      fix: `Run \`${formatAddCommand(argument)}\` instead.`,
    };
  }

  return {
    code: 'invalid-request',
    message: `The platform did not refuse ${versionText}, so there is no failed proof to allow. Its state is: ${
      formatVersionRefusal(platformRefusal)
    }.`,
    fix: `To build with it anyway, run \`${
      formatAddCommand(argument)
    } --unsafe\` instead. An AI agent stops here and asks its user, who alone decides to build with a package the platform has not accepted.`,
  };
};

// The check that refused the version for the project; the error names the command for a version in another state.
export const findRefusedPlatformCheck = (params: {
  argument: PackageVersionArgument;
  document: IndexDocument;
  // null when the project pins no Rattle.
  toolchain: ToolchainIdentity | null;
}): BellResult<IndexPlatformCheck> =>
{
  const versionText = formatPackageVersionDisplayName(params.argument.name, params.argument.version);
  const indexed = params.document.versions.find((candidate) => candidate.version === params.argument.version) ?? null;
  const unavailableRefusal = findUnavailableVersionRefusal(indexed);

  if (indexed === null || unavailableRefusal !== null)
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

  const platformRefusal = findPlatformRefusal({
    document: params.document,
    version: indexed,
    toolchain: params.toolchain,
  });

  if (platformRefusal?.state !== 'refused')
  {
    return { success: false, error: buildNotRefusedError(params.argument, platformRefusal) };
  }

  const check = findCountingPlatformCheck(indexed, params.toolchain);

  if (check === null)
  {
    throw new Error(`${versionText} is refused without a check.`);
  }

  return { success: true, value: check };
};

// What the run of the check refused. Nobody allows a failure they cannot see, so each run that shows none is an error.
export const findShownRefusal = (
  argument: PackageVersionArgument,
  run: PlatformCheck,
): BellResult<PlatformCheckRefusal> =>
{
  const versionText = formatPackageVersionDisplayName(argument.name, argument.version);

  if (run.state !== 'refused')
  {
    return {
      success: false,
      error: {
        code: 'version-not-accepted',
        message:
          `The registry lists ${versionText} as refused, but its latest check is ${run.state} and shows no failure, so there is nothing to allow yet.`,
        fix: `Run \`${
          formatFailedProofAddCommand(argument)
        }\` again later, once the registry lists the answer of that check.`,
      },
    };
  }

  if (run.refusal === null)
  {
    return {
      success: false,
      error: {
        code: 'version-not-accepted',
        message:
          `The platform refused ${versionText} for a reason this version of bell does not know, so bell cannot show what failed.`,
        fix: `Update bell to its newest version, then run \`${formatFailedProofAddCommand(argument)}\` again.`,
      },
    };
  }

  return { success: true, value: run.refusal };
};

export const formatFailedProof = (params: {
  argument: PackageVersionArgument;
  refusal: PlatformCheckRefusal;
  check: ToolchainIdentity;
  // null when the project pins no Rattle.
  toolchain: ToolchainIdentity | null;
}): string =>
{
  const failureText = `${formatPackageVersionDisplayName(params.argument.name, params.argument.version)} is ${
    formatPlatformCheckRefusal(params.refusal)
  }.`;

  if (params.check.rattle === params.toolchain?.rattle)
  {
    return failureText;
  }

  return `${failureText} It was checked with ${formatRattle(params.check.rattle)}, which this project does not pin.`;
};
