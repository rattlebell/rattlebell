import type { PackageName } from '@rattlebell/contract/names';

import { formatPackageDisplayName, formatPackageVersionDisplayName } from '@rattlebell/contract/names';
import { formatDeprecationLine } from '@rattlebell/contract/version-notice-text';
import { formatHeldBackVersions } from '@rattlebell/resolver/range-judgment';

import type { EntryMark } from './entry-judgment.ts';

// One line of plain text, which holds words of strangers: a place that reads Markdown escapes it.
export const formatEntryMark = (name: PackageName, mark: EntryMark): string =>
{
  switch (mark.kind)
  {
    case 'takes-nothing':
    {
      if (mark.heldBack === null)
      {
        return `No published version of ${formatPackageDisplayName(name)} satisfies the range.`;
      }

      const stateText = mark.heldBack.kind === 'yanked' ? 'yanked' : 'held back';

      return `Every published version of ${formatPackageDisplayName(name)} in the range is ${stateText}: ${
        formatHeldBackVersions(mark.heldBack)
      }.`;
    }
    case 'deprecated':
      return `Deprecated: ${
        formatDeprecationLine(formatPackageVersionDisplayName(name, mark.version), mark.deprecation)
      }`;
    case 'newer':
      return `${formatPackageVersionDisplayName(name, mark.version)} is newer than what the range takes.`;
  }
};
