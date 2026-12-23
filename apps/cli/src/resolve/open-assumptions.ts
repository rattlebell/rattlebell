import type { PackageName } from '@rattlebell/contract/names';
import type { OpenAssumption } from '@rattlebell/contract/platform-checks';

export const PATH_SEPARATOR = '::';

// Rattle marks an item of an extern "Rattle" block in the last segment of its path, such as hole_lib::extern-claimed_two.
export const EXTERN_ITEM_MARKER = 'extern-';

// The two texts of a verdict that names an open assumption, as Rattle 3237c14 prints them.
const EXTERN_ITEM_LINE_PATTERN =
  /^error: the program uses `([^`]+)`, which is declared in an `extern "Rattle"` block and which no crate defines/;
const UNPROVED_ITEM_LINE_PATTERN =
  /^error: the program needs `([^`]+)`, which is foreign or which its crate's theorem leaves out/;

// The path of an item of an extern "Rattle" block as the source spells it, without the marker.
export const formatExternItemName = (path: string): string =>
{
  const lastSegmentIndex = path.lastIndexOf(PATH_SEPARATOR) + PATH_SEPARATOR.length;

  if (!path.startsWith(EXTERN_ITEM_MARKER, lastSegmentIndex))
  {
    return path;
  }

  return `${path.slice(0, lastSegmentIndex)}${path.slice(lastSegmentIndex + EXTERN_ITEM_MARKER.length)}`;
};

const findLineAssumption = (line: string, crateNames: ReadonlySet<string>): OpenAssumption | null =>
{
  const externItemPath = EXTERN_ITEM_LINE_PATTERN.exec(line)?.[1];

  if (externItemPath !== undefined)
  {
    return { kind: 'extern-item', name: formatExternItemName(externItemPath) };
  }

  const unprovedItemPath = UNPROVED_ITEM_LINE_PATTERN.exec(line)?.[1];

  if (unprovedItemPath === undefined)
  {
    return null;
  }

  // bell marks no module of a crate of the check as unproved, and the library of Rattle declares no foreign function.
  const crateName = unprovedItemPath.split(PATH_SEPARATOR, 1)[0] ?? '';

  return { kind: crateNames.has(crateName) ? 'foreign' : 'unproved-module', name: unprovedItemPath };
};

// What the stderr text of a failed verdict names as open; empty for a text that names nothing. Rattle lists every item of
// one kind, and an item of the second text hides those of the first.
export const findVerdictAssumptions = (params: {
  text: string;
  // Every crate of the check.
  crateNames: PackageName[];
}): OpenAssumption[] =>
{
  const crateNames = new Set<string>(params.crateNames);

  return params.text.split('\n').flatMap((line) => findLineAssumption(line, crateNames) ?? []);
};
