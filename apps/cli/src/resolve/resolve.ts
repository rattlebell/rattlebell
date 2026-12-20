import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { IndexDocument, IndexVersion } from '@rattlebell/contract/index-document';
import type { LockedPackage, Lockfile } from '@rattlebell/contract/lockfile';
import type { Manifest, Overrides } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type { Range, Version } from '@rattlebell/contract/versions';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { isVersionResolvable } from '@rattlebell/contract/index-document';
import { getEffectiveRange } from '@rattlebell/contract/manifest';
import { formatPackageDisplayName, getPackageScope, listPackageEntries } from '@rattlebell/contract/names';
import { compareVersions, findNewestSatisfyingVersion, isVersionSatisfying } from '@rattlebell/contract/versions';

import { memoizeLoadDocument } from './load-document.ts';

export type LoadDocument = (name: PackageName) => Promise<BellResult<IndexDocument>>;

export type Resolution = Lockfile;

// A path dependency of the root, or of another path dependency.
export type LocalPackage = {
  manifest: Manifest;
  // Its folder relative to the folder of the project, as the lockfile holds it.
  path: string;
};

const MILLISECONDS_PER_HOUR = 3_600_000;

type RequesterRoot = {
  kind: 'root';
  name: PackageName;
};

type RequesterPath = {
  kind: 'path';
  name: PackageName;
};

type RequesterRegistry = {
  kind: 'registry';
  name: PackageName;
  version: Version;
};

type Requester = RequesterRoot | RequesterPath | RequesterRegistry;

type RangeRequirement = {
  name: PackageName;
  range: Range;
  // The range the requester declares, when an override of the root stands in its place.
  overriddenRange: Range | null;
  requester: Requester;
};

type FixedPathPackage = {
  local: LocalPackage;
  // The first package of the walk that depends on it by path.
  requester: Requester;
};

// The root and the path dependencies it reaches: the packages that hold no choice of version.
type FixedGraph = {
  paths: Map<PackageName, FixedPathPackage>;
  requirements: RangeRequirement[];
};

type Decision = {
  document: IndexDocument;
  version: IndexVersion;
};

type SearchState = {
  // In the order of the decisions, which orders the requirements too.
  decisions: Map<PackageName, Decision>;
  requirements: RangeRequirement[];
};

type SearchContext = {
  root: Manifest;
  now: Date;
  locked: Lockfile | null;
  released: Set<PackageName>;
  fixed: FixedGraph;
  loadDocumentOnce: LoadDocument;
};

type SearchOutcomeResolved = {
  kind: 'resolved';
  decisions: Map<PackageName, Decision>;
};

// A failure no other choice of version can mend, such as an error of loadDocument.
type SearchOutcomeAborted = {
  kind: 'aborted';
  error: BellError;
};

type SearchOutcomeConflict = {
  kind: 'conflict';
  error: BellError;
  // The decided registry names whose versions together cause the conflict: only another version of one of them can
  // mend it.
  culprits: Set<PackageName>;
};

type SearchOutcome = SearchOutcomeResolved | SearchOutcomeAborted | SearchOutcomeConflict;

type LockedRegistryPackage = Extract<LockedPackage, { source: 'registry'; }>;

type CandidateRefusal = 'yanked' | 'too-young';

const listSortedDependencyEntries = <TDependency>(
  dependencies: Record<PackageName, TDependency>,
): [PackageName, TDependency][] =>
{
  return listPackageEntries(dependencies).toSorted((left, right) => compareCodeUnits(left[0], right[0]));
};

const listSortedDependencyNames = (dependencies: Record<PackageName, unknown>): PackageName[] =>
{
  return listSortedDependencyEntries(dependencies).map((entry) => entry[0]);
};

// Only the overrides of the root manifest count; a path dependency's own overrides are never read.
const buildRangeRequirement = (params: {
  overrides: Overrides;
  name: PackageName;
  declaredRange: Range;
  requester: Requester;
}): RangeRequirement =>
{
  const effective = getEffectiveRange({
    overrides: params.overrides,
    name: params.name,
    declaredRange: params.declaredRange,
  });

  return {
    name: params.name,
    range: effective.range,
    overriddenRange: effective.overriddenRange,
    requester: params.requester,
  };
};

const formatRequester = (requester: Requester): string =>
{
  switch (requester.kind)
  {
    case 'root':
      return `the project ${formatPackageDisplayName(requester.name)}`;
    case 'path':
      return `the path dependency ${formatPackageDisplayName(requester.name)}`;
    case 'registry':
      return `${formatPackageDisplayName(requester.name)} ${requester.version}`;
  }
};

const formatRequirements = (requirements: RangeRequirement[]): string =>
{
  return requirements
    .map((requirement) =>
    {
      const overridingText = requirement.overriddenRange === null
        ? ''
        : ` (overriding ${requirement.overriddenRange})`;

      return `${requirement.range}${overridingText} from ${formatRequester(requirement.requester)}`;
    })
    .join(', ');
};

// Where the range of the requirement lives and what the user changes there; each error names the version the new range
// has to reach, such as "a published version", and where to list the versions.
const formatRangeFix = (params: {
  requirement: RangeRequirement;
  reachableVersion: string;
  versionListHint: string;
}): string =>
{
  const packageText = formatPackageDisplayName(params.requirement.name);

  if (params.requirement.overriddenRange !== null)
  {
    return `Change the override of ${packageText} in rattlebell.json to a range that ${params.reachableVersion} satisfies; ${params.versionListHint}.`;
  }

  switch (params.requirement.requester.kind)
  {
    case 'root':
      return `Change the range of ${packageText} in rattlebell.json to one that ${params.reachableVersion} satisfies; ${params.versionListHint}.`;
    case 'path':
      return `Change the range of ${packageText} in the rattlebell.json of the path dependency ${
        formatPackageDisplayName(params.requirement.requester.name)
      } to one that ${params.reachableVersion} satisfies; ${params.versionListHint}.`;
    case 'registry':
      return `Depend on another version of ${
        formatPackageDisplayName(params.requirement.requester.name)
      }, whose range on ${packageText} ${params.reachableVersion} satisfies, or ask its maintainers to publish one.`;
  }
};

const formatUnsatisfiedRequirement = (requirement: RangeRequirement): string =>
{
  if (requirement.overriddenRange === null)
  {
    return `${requirement.range}, which ${formatRequester(requirement.requester)} requires`;
  }

  return `${requirement.range}, the override of rattlebell.json in place of ${requirement.overriddenRange} from ${
    formatRequester(requirement.requester)
  }`;
};

// The declared range whose newest published version is the newest of all, so the entry resolves when its release age
// admits that version.
const buildOverrideEntryText = (params: {
  name: PackageName;
  published: IndexVersion[];
  requirements: RangeRequirement[];
}): string =>
{
  const versions = params.published.map((published) => published.version);
  const choices = params.requirements.flatMap((requirement) =>
  {
    const newest = findNewestSatisfyingVersion(versions, requirement.range);

    return newest === null ? [] : [{ range: requirement.range, newest: newest }];
  });
  const chosen = choices.toSorted((left, right) => compareVersions(right.newest, left.newest))[0];

  if (chosen === undefined)
  {
    throw new Error(`No range on ${params.name} in a range conflict has a published version.`);
  }

  return `"overrides": { "${params.name}": "${chosen.range}" }`;
};

const buildRootNameConflictError = (params: {
  name: PackageName;
  requester: Requester;
}): BellError =>
{
  const packageText = formatPackageDisplayName(params.name);

  return {
    code: 'resolution-conflict',
    message: `${
      formatRequester(params.requester)
    } depends on ${packageText}, the name of this project, but one build holds each crate name once.`,
    fix: `Remove the dependency on ${packageText}, or rename the project in rattlebell.json.`,
  };
};

const buildSourceConflictError = (params: {
  name: PackageName;
  pathRequester: Requester;
  rangeRequirement: RangeRequirement;
}): BellError =>
{
  const packageText = formatPackageDisplayName(params.name);
  const rangeText = params.rangeRequirement.overriddenRange === null
    ? params.rangeRequirement.range
    : `${params.rangeRequirement.overriddenRange}, which the override ${params.rangeRequirement.range} of rattlebell.json replaces`;

  return {
    code: 'resolution-conflict',
    message: `${packageText} is a path dependency of ${
      formatRequester(params.pathRequester)
    } and a registry dependency (${rangeText}) of ${
      formatRequester(params.rangeRequirement.requester)
    }, but one build holds each crate name once.`,
    fix:
      `Take ${packageText} from one source only: by path everywhere, or from the registry everywhere. When a package of the registry asks for it, rename the local package or drop the path dependency.`,
  };
};

const buildIntegrityMismatchError = (params: {
  name: PackageName;
  lockedPackage: LockedRegistryPackage;
  indexed: IndexVersion;
}): BellError =>
{
  const packageText = formatPackageDisplayName(params.name);

  return {
    code: 'integrity-mismatch',
    message:
      `The registry names the integrity ${params.indexed.integrity} for ${packageText} ${params.lockedPackage.version}, but rattlebell.lock holds ${params.lockedPackage.integrity}. A published version never changes, so the registry or the lockfile was tampered with.`,
    fix:
      `Install nothing. Check the history of rattlebell.lock for an unreviewed change to ${packageText}; when the lockfile is unchanged, report the mismatch to the maintainers of rattlebell.`,
  };
};

const buildFixedGraph = (params: {
  root: Manifest;
  locals: Record<PackageName, LocalPackage>;
}): BellResult<FixedGraph> =>
{
  const paths = new Map<PackageName, FixedPathPackage>();
  const requirements: RangeRequirement[] = [];
  const walk: { requester: Requester; manifest: Manifest; }[] = [
    { requester: { kind: 'root', name: params.root.name }, manifest: params.root },
  ];

  for (const visit of walk)
  {
    for (const [name, dependency] of listSortedDependencyEntries(visit.manifest.dependencies))
    {
      if (name === params.root.name)
      {
        return { success: false, error: buildRootNameConflictError({ name: name, requester: visit.requester }) };
      }

      if (typeof dependency === 'string')
      {
        requirements.push(buildRangeRequirement({
          overrides: params.root.overrides,
          name: name,
          declaredRange: dependency,
          requester: visit.requester,
        }));

        continue;
      }

      if (paths.has(name))
      {
        continue;
      }

      const local = params.locals[name];

      if (local === undefined)
      {
        throw new Error(`The locals of resolveDependencies lack the path dependency ${name}.`);
      }

      paths.set(name, { local: local, requester: visit.requester });
      walk.push({ requester: { kind: 'path', name: name }, manifest: local.manifest });
    }
  }

  for (const requirement of requirements)
  {
    const path = paths.get(requirement.name);

    if (path !== undefined)
    {
      return {
        success: false,
        error: buildSourceConflictError({
          name: requirement.name,
          pathRequester: path.requester,
          rangeRequirement: requirement,
        }),
      };
    }
  }

  return { success: true, value: { paths: paths, requirements: requirements } };
};

const isExcludedFromReleaseAge = (root: Manifest, name: PackageName): boolean =>
{
  const scope = getPackageScope(name);

  return root.minimumReleaseAgeExclude.some((exclusion) =>
  {
    return exclusion === name || (scope !== null && exclusion === `${scope}__*`);
  });
};

// null when the minimum release age of the root admits the version already.
export const findReleaseAgeComingOfAge = (params: {
  root: Manifest;
  now: Date;
  name: PackageName;
  publishedAt: string;
}): Date | null =>
{
  if (params.root.minimumReleaseAgeHours === 0 || isExcludedFromReleaseAge(params.root, params.name))
  {
    return null;
  }

  const comesOfAgeAtMs = Date.parse(params.publishedAt) + params.root.minimumReleaseAgeHours * MILLISECONDS_PER_HOUR;

  return comesOfAgeAtMs <= params.now.getTime() ? null : new Date(comesOfAgeAtMs);
};

const isAdmittedByReleaseAge = (params: {
  context: SearchContext;
  name: PackageName;
  version: IndexVersion;
}): boolean =>
{
  const comesOfAgeAt = findReleaseAgeComingOfAge({
    root: params.context.root,
    now: params.context.now,
    name: params.name,
    publishedAt: params.version.publishedAt,
  });

  return comesOfAgeAt === null;
};

const listPublishedVersions = (document: IndexDocument): IndexVersion[] =>
{
  return document.versions.filter((version) => version.state === 'published');
};

const listVersionsSatisfyingAll = (versions: IndexVersion[], requirements: RangeRequirement[]): IndexVersion[] =>
{
  return versions.filter((version) =>
  {
    return requirements.every((requirement) => isVersionSatisfying(version.version, requirement.range));
  });
};

// Why a published version that satisfies the ranges is no candidate, null when it is one. The lockfile lifts the yank of
// its own version alone, so every other condition of the rule of the contract still holds for it.
const findCandidateRefusal = (params: {
  context: SearchContext;
  name: PackageName;
  version: IndexVersion;
  lockedVersion: Version | null;
}): CandidateRefusal | null =>
{
  const judged = params.version.version === params.lockedVersion ? { ...params.version, yank: null } : params.version;

  if (!isVersionResolvable(judged))
  {
    return 'yanked';
  }

  if (!isAdmittedByReleaseAge({ context: params.context, name: params.name, version: params.version }))
  {
    return 'too-young';
  }

  return null;
};

const listCandidateVersions = (params: {
  context: SearchContext;
  name: PackageName;
  document: IndexDocument;
  requirements: RangeRequirement[];
  lockedVersion: Version | null;
}): IndexVersion[] =>
{
  const matching = listVersionsSatisfyingAll(listPublishedVersions(params.document), params.requirements);

  return matching.filter((version) =>
  {
    return findCandidateRefusal({
      context: params.context,
      name: params.name,
      version: version,
      lockedVersion: params.lockedVersion,
    }) === null;
  });
};

// The locked version a command keeps first, then newest first, a yanked candidate last: only its lock makes it one, and
// a released lock yields to every version that is not yanked. Every candidate satisfies every range on the name, so the
// range of any one requirement lets the rule of the contract order them.
const orderCandidates = (params: {
  candidates: IndexVersion[];
  range: Range;
  keptLockedVersion: Version | null;
}): IndexVersion[] =>
{
  return params.candidates.toSorted((left, right) =>
  {
    if (left.version === params.keptLockedVersion)
    {
      return -1;
    }

    if (right.version === params.keptLockedVersion)
    {
      return 1;
    }

    const leftYanked = left.yank !== null;
    const rightYanked = right.yank !== null;

    if (leftYanked !== rightYanked)
    {
      return leftYanked ? 1 : -1;
    }

    return findNewestSatisfyingVersion([left.version, right.version], params.range) === left.version ? -1 : 1;
  });
};

const buildReleaseAgeError = (params: {
  context: SearchContext;
  name: PackageName;
  requirements: RangeRequirement[];
  matching: IndexVersion[];
}): BellError =>
{
  const packageText = formatPackageDisplayName(params.name);
  const hours = params.context.root.minimumReleaseAgeHours;
  const firstPublishedAtMs = Math.min(...params.matching.map((version) => Date.parse(version.publishedAt)));
  const firstComesOfAge = findReleaseAgeComingOfAge({
    root: params.context.root,
    now: params.context.now,
    name: params.name,
    publishedAt: new Date(firstPublishedAtMs).toISOString(),
  });

  if (firstComesOfAge === null)
  {
    throw new Error(`buildReleaseAgeError ran while the minimum release age admits a version of ${params.name}.`);
  }

  const comesOfAgeAt = firstComesOfAge.toISOString();
  const scope = getPackageScope(params.name);
  const exclusions = scope === null ? [params.name] : [params.name, `${scope}__*`];
  const exclusionText = exclusions.map((exclusion) => `"${exclusion}"`).join(' or ');

  return {
    code: 'release-age-unmet',
    message: `Every published version of ${packageText} that satisfies ${
      formatRequirements(params.requirements)
    } and is not yanked is younger than ${hours} hours, the minimum release age of rattlebell.json. The first comes of age at ${comesOfAgeAt}.`,
    fix:
      `Run the command again after ${comesOfAgeAt}, or admit ${packageText} now: add ${exclusionText} to minimumReleaseAgeExclude in rattlebell.json.`,
  };
};

const formatYankedVersions = (versions: IndexVersion[]): string =>
{
  return versions
    .map((version) => version.yank === null ? version.version : `${version.version} ("${version.yank.message}")`)
    .join(', ');
};

const buildYankedError = (params: {
  name: PackageName;
  requirements: RangeRequirement[];
  yanked: IndexVersion[];
}): BellError =>
{
  const packageText = formatPackageDisplayName(params.name);
  const [onlyRequirement] = params.requirements;
  const rangesText = params.requirements.length === 1 && onlyRequirement !== undefined
    ? `${formatUnsatisfiedRequirement(onlyRequirement)},`
    : `every range on it (${formatRequirements(params.requirements)})`;
  const fixes = params.requirements.map((requirement) =>
  {
    return formatRangeFix({
      requirement: requirement,
      reachableVersion: 'a version that is not yanked',
      versionListHint: `bell info ${packageText} lists its versions and their yanks`,
    });
  });

  return {
    code: 'version-yanked',
    message: `Every published version of ${packageText} that satisfies ${rangesText} is yanked: ${
      formatYankedVersions(params.yanked)
    }. A publisher yanks a version that should not be used; only a lockfile that already holds it still installs it.`,
    fix: fixes.join(' '),
  };
};

// Each requirement alone has a published version here, which the override entry of the fix needs.
const buildRangeConflictError = (params: {
  name: PackageName;
  published: IndexVersion[];
  requirements: RangeRequirement[];
}): BellError =>
{
  const packageText = formatPackageDisplayName(params.name);

  return {
    code: 'resolution-conflict',
    message: `No version of ${packageText} satisfies every range on it: ${formatRequirements(params.requirements)}.`,
    fix:
      `Change the ranges on ${packageText} so that one published version satisfies all of them, depend on other versions of the packages that ask for it, or force one range for the whole graph: add ${
        buildOverrideEntryText({ name: params.name, published: params.published, requirements: params.requirements })
      } to rattlebell.json.`,
  };
};

// Why no version of the name stands under these requirements, as precisely as its document tells: each requirement
// alone first, then all of them together, and a yank before the release age, since waiting does not mend a yank.
const buildUnresolvableError = (params: {
  context: SearchContext;
  name: PackageName;
  document: IndexDocument;
  requirements: RangeRequirement[];
}): BellError =>
{
  const packageText = formatPackageDisplayName(params.name);
  const published = listPublishedVersions(params.document);
  const lockedVersion = findLockedRegistryPackage(params.context.locked, params.name)?.version ?? null;
  const findRefusal = (version: IndexVersion): CandidateRefusal | null =>
  {
    return findCandidateRefusal({
      context: params.context,
      name: params.name,
      version: version,
      lockedVersion: lockedVersion,
    });
  };

  for (const requirement of params.requirements)
  {
    const satisfying = listVersionsSatisfyingAll(published, [requirement]);

    if (satisfying.length === 0)
    {
      return {
        code: 'version-unsatisfied',
        message: `No published version of ${packageText} satisfies ${formatUnsatisfiedRequirement(requirement)}.`,
        fix: formatRangeFix({
          requirement: requirement,
          reachableVersion: 'a published version',
          versionListHint: `bell info ${packageText} lists its versions`,
        }),
      };
    }

    if (satisfying.every((version) => findRefusal(version) === 'yanked'))
    {
      return buildYankedError({ name: params.name, requirements: [requirement], yanked: satisfying });
    }
  }

  const matching = listVersionsSatisfyingAll(published, params.requirements);

  if (matching.length === 0)
  {
    return buildRangeConflictError({ name: params.name, published: published, requirements: params.requirements });
  }

  if (matching.every((version) => findRefusal(version) === 'yanked'))
  {
    return buildYankedError({ name: params.name, requirements: params.requirements, yanked: matching });
  }

  if (matching.every((version) => findRefusal(version) !== null))
  {
    return buildReleaseAgeError({
      context: params.context,
      name: params.name,
      requirements: params.requirements,
      matching: matching.filter((version) => findRefusal(version) === 'too-young'),
    });
  }

  return buildRangeConflictError({ name: params.name, published: published, requirements: params.requirements });
};

const findLockedRegistryPackage = (locked: Lockfile | null, name: PackageName): LockedRegistryPackage | null =>
{
  if (locked === null)
  {
    return null;
  }

  const entry = locked.packages[name];

  if (entry === undefined || entry.source !== 'registry')
  {
    return null;
  }

  return entry;
};

const findIntegrityMismatchError = (params: {
  name: PackageName;
  document: IndexDocument;
  lockedPackage: LockedRegistryPackage | null;
}): BellError | null =>
{
  if (params.lockedPackage === null)
  {
    return null;
  }

  const lockedPackage = params.lockedPackage;
  const indexed = params.document.versions.find((version) => version.version === lockedPackage.version);

  if (indexed === undefined || indexed.integrity === lockedPackage.integrity)
  {
    return null;
  }

  return buildIntegrityMismatchError({ name: params.name, lockedPackage: lockedPackage, indexed: indexed });
};

const listPendingNames = (state: SearchState): PackageName[] =>
{
  const requiredNames = new Set(state.requirements.map((requirement) => requirement.name));

  return [...requiredNames].filter((name) => !state.decisions.has(name));
};

const listRegistryRequesterNames = (requirements: RangeRequirement[]): Set<PackageName> =>
{
  return new Set(requirements.flatMap((requirement) =>
  {
    return requirement.requester.kind === 'registry' ? [requirement.requester.name] : [];
  }));
};

const listVersionRequirements = (params: {
  context: SearchContext;
  name: PackageName;
  version: IndexVersion;
}): RangeRequirement[] =>
{
  const requester: Requester = { kind: 'registry', name: params.name, version: params.version.version };

  return listSortedDependencyEntries(params.version.dependencies).map(([dependencyName, range]) =>
  {
    return buildRangeRequirement({
      overrides: params.context.root.overrides,
      name: dependencyName,
      declaredRange: range,
      requester: requester,
    });
  });
};

// A dependency of the version that breaks what stands already: the root's name, a path dependency, or a decided
// version outside its range.
const findDecisionConflict = (params: {
  context: SearchContext;
  state: SearchState;
  name: PackageName;
  versionRequirements: RangeRequirement[];
}): SearchOutcomeConflict | null =>
{
  for (const requirement of params.versionRequirements)
  {
    if (requirement.name === params.context.root.name)
    {
      return {
        kind: 'conflict',
        error: buildRootNameConflictError({ name: requirement.name, requester: requirement.requester }),
        culprits: new Set([params.name]),
      };
    }

    const path = params.context.fixed.paths.get(requirement.name);

    if (path !== undefined)
    {
      return {
        kind: 'conflict',
        error: buildSourceConflictError({
          name: requirement.name,
          pathRequester: path.requester,
          rangeRequirement: requirement,
        }),
        culprits: new Set([params.name]),
      };
    }

    const decision = params.state.decisions.get(requirement.name);

    if (decision !== undefined && !isVersionSatisfying(decision.version.version, requirement.range))
    {
      const requirements = [
        ...params.state.requirements.filter((stated) => stated.name === requirement.name),
        requirement,
      ];

      return {
        kind: 'conflict',
        error: buildUnresolvableError({
          context: params.context,
          name: requirement.name,
          document: decision.document,
          requirements: requirements,
        }),
        culprits: new Set([params.name, requirement.name]),
      };
    }
  }

  return null;
};

const searchWithDecision = async (params: {
  context: SearchContext;
  state: SearchState;
  name: PackageName;
  document: IndexDocument;
  version: IndexVersion;
}): Promise<SearchOutcome> =>
{
  const versionRequirements = listVersionRequirements({
    context: params.context,
    name: params.name,
    version: params.version,
  });
  const conflict = findDecisionConflict({
    context: params.context,
    state: params.state,
    name: params.name,
    versionRequirements: versionRequirements,
  });

  if (conflict !== null)
  {
    return conflict;
  }

  const decision: Decision = { document: params.document, version: params.version };

  return await searchDecisions(params.context, {
    decisions: new Map(params.state.decisions).set(params.name, decision),
    requirements: [...params.state.requirements, ...versionRequirements],
  });
};

const searchCandidates = async (params: {
  context: SearchContext;
  state: SearchState;
  name: PackageName;
  document: IndexDocument;
  requirements: RangeRequirement[];
  candidates: IndexVersion[];
}): Promise<SearchOutcome> =>
{
  const culprits = listRegistryRequesterNames(params.requirements);
  let firstError: BellError | null = null;

  for (const candidate of params.candidates)
  {
    const outcome = await searchWithDecision({
      context: params.context,
      state: params.state,
      name: params.name,
      document: params.document,
      version: candidate,
    });

    if (outcome.kind !== 'conflict')
    {
      return outcome;
    }

    // Another version of this name cannot mend a conflict it takes no part in: jump back to the deepest culprit.
    if (!outcome.culprits.has(params.name))
    {
      return outcome;
    }

    for (const culprit of outcome.culprits)
    {
      if (culprit !== params.name)
      {
        culprits.add(culprit);
      }
    }

    firstError ??= outcome.error;
  }

  const error = firstError ?? buildUnresolvableError({
    context: params.context,
    name: params.name,
    document: params.document,
    requirements: params.requirements,
  });

  return { kind: 'conflict', error: error, culprits: culprits };
};

// A released name goes first, so its newest version is decided before the locks of other names can bound it.
const findNextRequirement = (context: SearchContext, state: SearchState): RangeRequirement | null =>
{
  const pending = state.requirements.filter((requirement) => !state.decisions.has(requirement.name));

  return pending.find((requirement) => context.released.has(requirement.name)) ?? pending[0] ?? null;
};

// Depth first over the registry names, released names first, else in the order their first requirement stands; each
// conflict backjumps to its deepest culprit, and a conflict without one ends the search with the first failure met
// along the newest picks.
const searchDecisions = async (context: SearchContext, state: SearchState): Promise<SearchOutcome> =>
{
  const nextRequirement = findNextRequirement(context, state);

  if (nextRequirement === null)
  {
    return { kind: 'resolved', decisions: state.decisions };
  }

  // The whole frontier loads side by side; the memo keeps each answer until its name is decided.
  await Promise.all(listPendingNames(state).map((name) => context.loadDocumentOnce(name)));
  const loaded = await context.loadDocumentOnce(nextRequirement.name);

  if (!loaded.success)
  {
    return { kind: 'aborted', error: loaded.error };
  }

  const lockedPackage = findLockedRegistryPackage(context.locked, nextRequirement.name);
  const integrityError = findIntegrityMismatchError({
    name: nextRequirement.name,
    document: loaded.value,
    lockedPackage: lockedPackage,
  });

  if (integrityError !== null)
  {
    return { kind: 'aborted', error: integrityError };
  }

  const requirements = state.requirements.filter((requirement) => requirement.name === nextRequirement.name);
  const lockedVersion = lockedPackage?.version ?? null;
  const candidates = orderCandidates({
    candidates: listCandidateVersions({
      context: context,
      name: nextRequirement.name,
      document: loaded.value,
      requirements: requirements,
      lockedVersion: lockedVersion,
    }),
    range: nextRequirement.range,
    keptLockedVersion: context.released.has(nextRequirement.name) ? null : lockedVersion,
  });

  return await searchCandidates({
    context: context,
    state: state,
    name: nextRequirement.name,
    document: loaded.value,
    requirements: requirements,
    candidates: candidates,
  });
};

const buildResolution = (params: {
  root: Manifest;
  fixed: FixedGraph;
  decisions: Map<PackageName, Decision>;
}): Resolution =>
{
  const pathEntries = [...params.fixed.paths].map(([name, path]): [PackageName, LockedPackage] =>
  {
    return [name, {
      source: 'path',
      path: path.local.path,
      dependencies: listSortedDependencyNames(path.local.manifest.dependencies),
    }];
  });
  const registryEntries = [...params.decisions].map(([name, decision]): [PackageName, LockedPackage] =>
  {
    return [name, {
      source: 'registry',
      version: decision.version.version,
      integrity: decision.version.integrity,
      dependencies: listSortedDependencyNames(decision.version.dependencies),
    }];
  });
  const entries = [...pathEntries, ...registryEntries].toSorted((left, right) => compareCodeUnits(left[0], right[0]));
  const resolution: Resolution = { formatVersion: 1, packages: Object.fromEntries(entries) };

  // Only a root with overrides records them, so the lockfile a project without them has on disk equals its resolution.
  if (Object.keys(params.root.overrides).length > 0)
  {
    resolution.overrides = params.root.overrides;
  }

  return resolution;
};

export const resolveDependencies = async (params: {
  root: Manifest;
  // The path dependencies of the root and of each other, by crate name.
  locals: Record<PackageName, LocalPackage>;
  loadDocument: LoadDocument;
  now: Date;
  // The lockfile of the project, whose versions stand while they still satisfy the manifests.
  locked: Lockfile | null;
  // The names an update releases from their locked versions; their locked integrity is still checked.
  released: Set<PackageName>;
}): Promise<BellResult<Resolution>> =>
{
  const fixed = buildFixedGraph({ root: params.root, locals: params.locals });

  if (!fixed.success)
  {
    return fixed;
  }

  const context: SearchContext = {
    root: params.root,
    now: params.now,
    locked: params.locked,
    released: params.released,
    fixed: fixed.value,
    loadDocumentOnce: memoizeLoadDocument(params.loadDocument),
  };
  const outcome = await searchDecisions(context, { decisions: new Map(), requirements: fixed.value.requirements });

  switch (outcome.kind)
  {
    case 'resolved':
      return {
        success: true,
        value: buildResolution({ root: params.root, fixed: fixed.value, decisions: outcome.decisions }),
      };
    case 'aborted':
      return { success: false, error: outcome.error };
    case 'conflict':
      return { success: false, error: outcome.error };
  }
};
