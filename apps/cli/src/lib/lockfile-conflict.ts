import { isDeepStrictEqual } from 'node:util';

import type { BellResult } from '@rattlebell/contract/errors';
import type { LockedPackage, LockfileFormat2 } from '@rattlebell/contract/lockfile';

import { LOCKFILE_FILE_NAME, lockfileFormat2Schema } from '@rattlebell/contract/lockfile';
import { findOwnEntry, formatPackageDisplayName, listPackageEntries } from '@rattlebell/contract/names';
import { stripByteOrderMark } from '@rattlebell/contract/project-json';

import { parseJsonFileText } from './json-file.ts';

type Sides = {
  ours: string[];
  theirs: string[];
  base: string[] | null;
};

// Put back the whole documents, since Git can split a conflict in the middle of any entry. A diff3 base counts
// only when every conflict supplies one. Never silently discard a nested or unmatched marker.
const splitSides = (text: string): Sides | null =>
{
  const ours: string[] = [];
  const theirs: string[] = [];
  const base: string[] = [];
  const sides = { ours: ours, theirs: theirs, base: base };
  let part: 'common' | 'ours' | 'theirs' | 'base' = 'common';
  let conflicts = 0;
  let bases = 0;

  for (const line of stripByteOrderMark(text).split(/\r?\n/u))
  {
    if (part === 'common' && /^<<<<<<<(?: |$)/u.test(line))
    {
      part = 'ours';
      conflicts++;
    }
    else if (part === 'ours' && /^\|{7}(?: |$)/u.test(line))
    {
      part = 'base';
      bases++;
    }
    else if ((part === 'ours' || part === 'base') && line === '=======')
    {
      part = 'theirs';
    }
    else if (part === 'theirs' && /^>>>>>>>(?: |$)/u.test(line))
    {
      part = 'common';
    }
    else if (/^(?:<<<<<<<|\|{7}|=======|>>>>>>>)/u.test(line))
    {
      return null;
    }
    else if (part === 'common')
    {
      ours.push(line);
      theirs.push(line);
      base.push(line);
    }
    else
    {
      sides[part].push(line);
    }
  }

  return part === 'common' && conflicts > 0 && (bases === 0 || bases === conflicts)
    ? { ours: ours, theirs: theirs, base: bases === 0 ? null : base }
    : null;
};

const readSide = (lines: string[]): LockfileFormat2 | null =>
{
  const file = parseJsonFileText(lines.join('\n'), lockfileFormat2Schema, 'project');

  return file.kind === 'parsed' ? file.value : null;
};

// When one branch alone moved off the common version, retain its change. Never pick between different files for
// the same version, or between sources, from the order Git put the branches in.
const chooseLock = (ours: LockedPackage, theirs: LockedPackage, base: LockedPackage | null): LockedPackage | null =>
{
  if (isDeepStrictEqual(ours, theirs))
  {
    return ours;
  }

  if (
    ours.source !== 'registry' || theirs.source !== 'registry' || base?.source !== 'registry'
    || ours.version === theirs.version
  )
  {
    return null;
  }

  if (isDeepStrictEqual(ours, base))
  {
    return theirs;
  }

  return isDeepStrictEqual(theirs, base) ? ours : null;
};

// Only an input to the usual resolver. It drops entries no manifest reaches and checks every version it takes.
export const mergeLockfileConflict = (filePath: string, text: string): BellResult<LockfileFormat2> =>
{
  const refuse = (reason: string): BellResult<LockfileFormat2> =>
  {
    return {
      success: false,
      error: {
        code: 'invalid-lockfile',
        message: `bell cannot settle the merge conflict in ${filePath}. ${reason}`,
        fix:
          `Resolve the conflict in ${LOCKFILE_FILE_NAME} by hand, then run \`bell install --no-frozen-lockfile\` and review the result.`,
      },
    };
  };
  const sides = splitSides(text);

  if (sides === null)
  {
    return refuse('The conflict markers do not form complete pairs.');
  }

  const ours = readSide(sides.ours);
  const theirs = readSide(sides.theirs);
  // Git's zdiff3 moves shared lines outside a conflict. They belong to both sides but may not belong to the base.
  // A base that cannot be reconstructed gives no evidence for choosing one of two versions.
  const base = sides.base === null ? null : readSide(sides.base);

  if (ours === null || theirs === null)
  {
    return refuse('Each side must be a complete lockfile of a supported format.');
  }

  if (!isDeepStrictEqual({ ...ours, packages: {} }, { ...theirs, packages: {} }))
  {
    return refuse('The two sides differ in more than their packages, such as in toolchains or overrides.');
  }

  const packages = { ...ours.packages };

  for (const [name, other] of listPackageEntries(theirs.packages))
  {
    const own = findOwnEntry(ours.packages, name);
    const before = base === null ? null : findOwnEntry(base.packages, name);
    const chosen = own === null ? other : chooseLock(own, other, before);

    if (chosen === null)
    {
      return refuse(`The two sides lock ${formatPackageDisplayName(name)} differently.`);
    }

    packages[name] = chosen;
  }

  return { success: true, value: { ...ours, packages: packages } };
};
