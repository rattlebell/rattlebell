import type { PackageName } from '@rattlebell/contract/names';

import type { EntryJudgment } from './entry-judgment.ts';

// Markdown in which no text of the registry forms a link, an image, or any other markup.
export const formatEntryHover = (params: {
  name: PackageName;
  judgment: EntryJudgment;
  // null where the setting names no registry, so the name has no link.
  registryOrigin: string | null;
}): string =>
{
  throw new Error(`Not built yet: ${params.name}`);
};
