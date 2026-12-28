import type { PackageName } from '@rattlebell/contract/names';
import type { PackageVersion } from '@rattlebell/contract/package-document';
import type { PackageListing } from '@rattlebell/contract/routes/packages';
import type { Version } from '@rattlebell/contract/versions';
import type { SearchRoot } from '@rattlebell/resolver/version-refusals';

import { toOneLine } from '@rattlebell/contract/foreign-text';
import { setManifestDependencies } from '@rattlebell/contract/manifest';
import { formatPackageDisplayName } from '@rattlebell/contract/names';
import {
  anyVersionRange,
  buildCaretRange,
  buildExactRange,
  isVersionSatisfying,
  sortVersionsNewestFirst,
} from '@rattlebell/contract/versions';
import { orderCandidates } from '@rattlebell/resolver/range-judgment';
import {
  buildCandidateContext,
  findCandidateRefusal,
  formatVersionRefusal,
  listPublishedVersions,
} from '@rattlebell/resolver/version-refusals';

import type { EntryLookupAnswered, PackageLookup } from './lookup-plan.ts';
import type { ManifestCursorName, ManifestCursorRange, ManifestEntry } from './manifest-text.ts';

export type NameChoice = {
  name: PackageName;
  displayName: string;
  // One line of plain text.
  description: string;
};

export type RangeChoice = {
  version: Version;
  // What the value becomes, without its quotes.
  rangeText: string;
  // Why bell would not take the version, as one line of plain text; null for a candidate.
  refusalText: string | null;
};

// In the order of the listings.
export const listNameChoices = (params: {
  listings: PackageListing[];
  entries: ManifestEntry[];
  cursor: ManifestCursorName;
}): NameChoice[] =>
{
  const isCursorInOverrides = params.cursor.list === 'overrides';
  const otherEntries = params.entries.filter((entry) =>
  {
    return (entry.list === 'overrides') === isCursorInOverrides
      && entry.keySpan.start !== params.cursor.span.start;
  });
  const takenNames = new Set(otherEntries.map((entry) => entry.name));

  return params.listings.filter((listing) => !takenNames.has(listing.name)).map((listing) =>
  {
    return {
      name: listing.name,
      displayName: formatPackageDisplayName(listing.name),
      description: toOneLine(listing.description),
    };
  });
};

// The root as if the entry under the cursor named exactly the version. An override waives nothing, so it changes no list.
const buildOfferingRoot = (params: {
  root: SearchRoot;
  cursor: ManifestCursorRange;
  version: Version;
}): SearchRoot =>
{
  switch (params.cursor.list)
  {
    case 'overrides':
      return params.root;
    case 'dependencies':
    case 'unsafeDependencies':
      return setManifestDependencies(params.root, {
        list: params.cursor.list,
        entries: [[params.cursor.name, buildExactRange(params.version)]],
      });
    case 'failedProofDependencies':
      return setManifestDependencies(params.root, {
        list: params.cursor.list,
        entries: [[params.cursor.name, params.version]],
      });
  }
};

const typedOperatorExpression = /^(?:\^|~|>=)/u;

const formatOfferedRange = (cursor: ManifestCursorRange, version: Version): string =>
{
  if (cursor.list === 'failedProofDependencies')
  {
    return version;
  }

  const operator = typedOperatorExpression.exec(cursor.typedText)?.[0];

  return operator === undefined ? buildCaretRange(version) : `${operator}${version}`;
};

const putPrereleasesLast = (versions: PackageVersion[]): PackageVersion[] =>
{
  const releases = versions.filter((version) => isVersionSatisfying(version.version, anyVersionRange));

  return [...releases, ...versions.filter((version) => !releases.includes(version))];
};

// The first is the best one.
export const listRangeChoices = (params: {
  cursor: ManifestCursorRange;
  lookup: PackageLookup;
  answer: EntryLookupAnswered;
  now: Date;
}): RangeChoice[] =>
{
  const refusalTexts = new Map<PackageVersion, string>();
  const candidates: PackageVersion[] = [];

  for (const version of listPublishedVersions(params.answer.document).filter((published) => published.yank === null))
  {
    const root = buildOfferingRoot({
      root: params.lookup.rules.root,
      cursor: params.cursor,
      version: version.version,
    });
    const refusal = findCandidateRefusal({
      context: buildCandidateContext({ root: root, compiler: params.answer.compiler, now: params.now }),
      name: params.lookup.name,
      version: version,
    });

    if (refusal === null)
    {
      candidates.push(version);
    }
    else
    {
      refusalTexts.set(version, formatVersionRefusal(refusal));
    }
  }

  const ordered = [
    ...putPrereleasesLast(
      orderCandidates({ candidates: candidates, keptLockedVersion: null, compiler: params.answer.compiler }),
    ),
    ...putPrereleasesLast(sortVersionsNewestFirst([...refusalTexts.keys()])),
  ];

  return ordered.map((version) =>
  {
    return {
      version: version.version,
      rangeText: formatOfferedRange(params.cursor, version.version),
      refusalText: refusalTexts.get(version) ?? null,
    };
  });
};
