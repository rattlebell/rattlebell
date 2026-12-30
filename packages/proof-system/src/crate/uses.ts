import type { InternalCrateName } from '@rattlebell/contract/names';
import type { SourceExtension } from '@rattlebell/contract/source-language';

import { blankCommentsAndTexts, listCodeWords } from '@rattlebell/contract/source-text';

export type CrateUse = {
  name: InternalCrateName;
  // Of its first place in the text.
  line: number;
};

// Which of the names the code of a source holds, each once.
export const readCrateUses = (params: {
  text: string;
  extension: SourceExtension;
  names: InternalCrateName[];
}): CrateUse[] =>
{
  const namesByText = new Map<string, InternalCrateName>(params.names.map((name) => [name, name]));
  const linesByName = new Map<InternalCrateName, number>();
  const codeLines = blankCommentsAndTexts(params.text, params.extension).split('\n');

  for (const [i, codeLine] of codeLines.entries())
  {
    for (const word of listCodeWords(codeLine, params.extension))
    {
      const name = namesByText.get(word);

      if (name !== undefined && !linesByName.has(name))
      {
        linesByName.set(name, i + 1);
      }
    }
  }

  return [...linesByName].map(([name, line]) => ({ name: name, line: line }));
};
