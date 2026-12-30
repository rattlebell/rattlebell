import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';

import { formatPackageArgument } from '../../lib/package-arguments.ts';
import { listOptionWords } from '../../lib/shell-arguments.ts';

export const DIFF_COMMAND_TEXT = 'bell diff';

const formatVersionArgument = (name: PackageName | null, version: Version | null): string =>
{
  const nameText = name === null ? '<name>' : formatPackageArgument(name, null);

  return `${nameText}@${version ?? '<version>'}`;
};

// null stands for a part the person fills in, as in a text that speaks of several packages.
export const formatDiffCommand = (params: {
  name: PackageName | null;
  before: Version | null;
  after: Version | null;
  // The value of --registry the call needs, null for none.
  registry: string | null;
}): string =>
{
  return [
    DIFF_COMMAND_TEXT,
    ...listOptionWords({ registry: params.registry }),
    formatVersionArgument(params.name, params.before),
    formatVersionArgument(params.name, params.after),
  ].join(' ');
};
