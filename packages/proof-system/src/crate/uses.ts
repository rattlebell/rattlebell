import type { InternalCrateName, PackageName } from '@rattlebell/contract/names';
import type { SourceLanguage } from '@rattlebell/contract/source-language';

import { listInternalCrateNames, splitInternalCrateName } from '@rattlebell/contract/names';

import { blankCommentsAndTexts } from '../source-text.ts';

export type CrateUse = {
  name: InternalCrateName;
  // Of its first place in the text.
  line: number;
};

// The internal crates of the package that the code of a source names, each once. The internal crate of another package
// is no use, since the compiler refuses it.
export const readCrateUses = (params: {
  text: string;
  language: SourceLanguage;
  packageName: PackageName;
}): CrateUse[] =>
{
  const linesByName = new Map<InternalCrateName, number>();
  const code = blankCommentsAndTexts(params.text, params.language);
  let line = 1;
  let countedLength = 0;

  for (const { name, index } of listInternalCrateNames(code))
  {
    line += code.slice(countedLength, index).split('\n').length - 1;
    countedLength = index;

    if (!linesByName.has(name) && splitInternalCrateName(name).packageName === params.packageName)
    {
      linesByName.set(name, line);
    }
  }

  return [...linesByName].map(([name, firstLine]) => ({ name: name, line: firstLine }));
};
