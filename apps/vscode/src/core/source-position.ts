import type { SourcePlace } from '@rattlebell/contract/checks';

import { getOrBuildValue } from '@rattlebell/resolver/get-or-build-value';

// Rattle counts Unicode code points from one. VS Code counts UTF-16 code units from zero.
const toCharacter = (text: string, column: number): number =>
{
  let character = 0;
  let index = 1;

  for (const point of text)
  {
    if (index === column)
    {
      break;
    }

    character += point.length;
    index++;
  }

  return character;
};

// Share one read for all findings of a file in one answer. A later run sees the saved sources anew.
export const createCharacterReader = (
  readSource: (path: string) => Promise<string>,
): (place: SourcePlace) => Promise<number> =>
{
  const files = new Map<string, Promise<string[] | null>>();
  const readLines = async (path: string): Promise<string[] | null> =>
  {
    try
    {
      return (await readSource(path)).split(/\r\n?|\n/u);
    }
    catch
    {
      // The file may be gone. A missing line must not hide the rest of the report.
      return null;
    }
  };

  return async ({ path, line, column }) =>
  {
    if (column === 1)
    {
      return 0;
    }

    const lines = await getOrBuildValue(files, path, () => readLines(path));
    const text = lines?.[line - 1];

    return text === undefined ? column - 1 : toCharacter(text, column);
  };
};
