import type { PackageName } from '@rattlebell/contract/names';

import { formatPackageDisplayName } from '@rattlebell/contract/names';

// How a person goes on without the contracts of a version. The command alone knows who chose the version, and which
// calls take another one.
export type VersionFixes = {
  // A sentence, for a version bell cannot take.
  notTaken: string;
  // A sentence without its full stop, for a source at fault; the way to that source is joined to it.
  sourceAtFault: string;
};

export const formatCheckHint = (name: PackageName): string =>
{
  return `\`bell info ${formatPackageDisplayName(name)}\` shows the check of each`;
};

// For a version the person can name in the call.
export const buildNamedVersionFixes = (commandText: string, name: PackageName): VersionFixes =>
{
  const nameText = formatPackageDisplayName(name);

  return {
    notTaken: `Name another version of ${nameText}, one the platform proved; ${formatCheckHint(name)}.`,
    sourceAtFault: `Run \`${commandText}\` with another version of ${nameText}`,
  };
};
