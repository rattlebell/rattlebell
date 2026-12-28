import type { PackageName } from '@rattlebell/contract/names';

import type { EntryMark } from './entry-judgment.ts';

// One line of plain text, which holds words of strangers: a place that reads Markdown escapes it.
export const formatEntryMark = (name: PackageName, mark: EntryMark): string =>
{
  throw new Error(`Not built yet: ${name} ${mark.kind}`);
};
