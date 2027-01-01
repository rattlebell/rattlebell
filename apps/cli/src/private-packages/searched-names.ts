import type { PackageName } from '@rattlebell/contract/names';

import { getPackageScope, packageNameSchema } from '@rattlebell/contract/names';
import { toPackageSearchWords } from '@rattlebell/contract/package-search';

const displayScopeExpression = /@([a-z0-9_]+)\//gu;
// Words joined by at most two underscores, so a run ends at every character no package name holds, at three underscores,
// which stand before the folder of an internal crate, and at an underscore no word follows.
const nameRunExpression = /[a-z0-9]+(?:__?[a-z0-9]+)*/gu;
// The start of a version behind a hyphen, which is an underscore in a word of a search.
const versionStartExpression = /_v?[0-9]+\.[0-9]/gu;

// Every scoped name the text of a search spells in full, also inside a word: acme__http for @acme/http@1.0.0, for
// "@acme/http", for &acme__http, and for the crate acme__http___codec. The file acme__http-1.0.0.tgz spells two, since
// acme__http_1 is a name too.
export const listSearchedNames = (text: string): PackageName[] =>
{
  const runs = toPackageSearchWords(text)
    // Only a scope at the start of its word has the form of a crate name yet.
    .map((word) => word.replaceAll(displayScopeExpression, '$1__'))
    // The shorter name first, so the longer one is asked for only where that one is not private.
    .flatMap((word) => [word.replaceAll(versionStartExpression, ' '), word])
    .flatMap((word) => word.match(nameRunExpression) ?? []);
  const names = runs.flatMap((run) =>
  {
    const name = packageNameSchema.safeParse(run);

    return name.success && getPackageScope(name.data) !== null ? [name.data] : [];
  });

  return [...new Set(names)];
};
