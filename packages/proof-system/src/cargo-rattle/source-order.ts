import type { SourcePlace } from '@rattlebell/contract/checks';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';

// What stands at a place of the sources, such as a function.
type PlacedDeclaration = {
  // As the compiler or a person names it.
  path: string;
  place: SourcePlace;
};

// The tool lists the declarations of a file in an order of its own. The files keep the order in which it names them.
export const sortBySource = <TEntry>(
  entries: TEntry[],
  getDeclaration: (entry: TEntry) => PlacedDeclaration,
): TEntry[] =>
{
  const filePaths = [...new Set(entries.map((entry) => getDeclaration(entry).place.path))];
  const filePositions = new Map(filePaths.map((filePath, position) => [filePath, position]));
  const getFilePosition = (declaration: PlacedDeclaration): number =>
  {
    return filePositions.get(declaration.place.path) ?? 0;
  };

  return entries.toSorted((leftEntry, rightEntry) =>
  {
    const left = getDeclaration(leftEntry);
    const right = getDeclaration(rightEntry);

    return getFilePosition(left) - getFilePosition(right)
      || left.place.line - right.place.line
      || left.place.column - right.place.column
      // Those one macro wrote share its place.
      || compareCodeUnits(left.path, right.path);
  });
};
