import type { PackageName } from '@rattlebell/contract/names';
import type { OpenAssumption } from '@rattlebell/contract/platform-checks';
import type { RattleError } from './rattle-errors.ts';

export const PATH_SEPARATOR = '::';

// Rattle marks an item of an extern "Rattle" block in the last segment of its path, such as hole_lib::extern-claimed_two.
export const EXTERN_ITEM_MARKER = 'extern-';

// The two messages of a verdict that names an open assumption, as Rattle 3237c14 prints them.
const externItemMessagePattern =
  /^the program uses `([^`]+)`, which is declared in an `extern "Rattle"` block and which no crate defines/;
const unprovedItemMessagePattern =
  /^the program needs `([^`]+)`, which is foreign or which its crate's theorem leaves out/;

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

const findMessageAssumption = (message: string, crateNames: ReadonlySet<string>): OpenAssumption | null =>
{
  const externItemPath = externItemMessagePattern.exec(message)?.[1];

  if (externItemPath !== undefined)
  {
    return { kind: 'extern-item', name: formatExternItemName(externItemPath) };
  }

  const unprovedItemPath = unprovedItemMessagePattern.exec(message)?.[1];

  if (unprovedItemPath === undefined)
  {
    return null;
  }

  // bell marks no module of a crate of the check as unproved, and the library of Rattle declares no foreign function.
  const crateName = unprovedItemPath.split(PATH_SEPARATOR, 1)[0] ?? '';

  return { kind: crateNames.has(crateName) ? 'foreign' : 'unproved-module', name: unprovedItemPath };
};

// What the errors of a failed verdict name as open; empty for errors that name nothing. Rattle lists every item of one
// kind, and an item of the second message hides those of the first.
export const findVerdictAssumptions = (params: {
  errors: RattleError[];
  // Every crate of the check.
  crateNames: PackageName[];
}): OpenAssumption[] =>
{
  const crateNames = new Set<string>(params.crateNames);

  return params.errors.flatMap((error) => findMessageAssumption(error.message, crateNames) ?? []);
};
