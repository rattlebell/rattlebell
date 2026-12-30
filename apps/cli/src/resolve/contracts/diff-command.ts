import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';

import { formatPackageArgument } from '../../lib/package-arguments.ts';
import { listOptionWords } from '../../lib/shell-arguments.ts';

export const DIFF_COMMAND_TEXT = 'bell diff';

const formatDiffCall = (registry: string | null, versionArguments: string[]): string =>
{
  return [DIFF_COMMAND_TEXT, ...listOptionWords({ registry: registry }), ...versionArguments].join(' ');
};

export const formatDiffCommand = (params: {
  name: PackageName;
  before: Version;
  after: Version;
  // The value of --registry the call needs, null for none.
  registry: string | null;
}): string =>
{
  return formatDiffCall(params.registry, [
    formatPackageArgument(params.name, params.before),
    formatPackageArgument(params.name, params.after),
  ]);
};

// The call for any package, for a text that stands for several.
export const formatDiffCommandForm = (registry: string | null): string =>
{
  return formatDiffCall(registry, ['<name>@<version>', '<name>@<version>']);
};
