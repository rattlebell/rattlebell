import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';

import { formatPackageArgument } from '../../lib/package-arguments.ts';
import { listOptionWords } from '../../lib/shell-arguments.ts';

export const DIFF_COMMAND_TEXT = 'bell diff';

export const formatDiffCommand = (params: {
  name: PackageName;
  before: Version;
  after: Version;
  // The value of --registry the call needs, null for none.
  registry: string | null;
}): string =>
{
  return [
    DIFF_COMMAND_TEXT,
    ...listOptionWords({ registry: params.registry }),
    formatPackageArgument(params.name, params.before),
    formatPackageArgument(params.name, params.after),
  ].join(' ');
};
