import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { PackageDocument } from '@rattlebell/contract/package-document';

import { packageSearchTextSchema } from '@rattlebell/contract/package-search';

import type { CommandContext } from '../command.ts';
import type { RegistryDependency } from './dependency-match.ts';
import type { ForeignDependency } from './foreign/package.ts';
import type {
  DependencyCandidate,
  ImportedManifest,
  SettledDependency,
  SettledDependencyPath,
} from './import-draft.ts';

import { startCountedActivity } from '../lib/counted-activity.ts';
import { formatPackageCall } from '../lib/package-arguments.ts';
import { findLookupError, isCandidateHelpful, listLookupNames, matchDependency } from './dependency-match.ts';
import { loadForeignFiles, probeForeignFolder, probeForeignPackage } from './foreign-files.ts';
import { draftImport, parseImportedName, validateDependencyCount } from './import-draft.ts';

// More of them help nobody to choose; the closest one stands first.
const CANDIDATE_MAX_COUNT = 5;

type ProbedDependencyRegistry = {
  kind: 'registry';
  dependency: RegistryDependency;
};

type ProbedDependency = SettledDependencyPath | ProbedDependencyRegistry;

type Answered<TValue> = {
  value: TValue;
  // The first request the registry did not answer; null when it answered each one.
  error: BellError | null;
};

type RegistryStepSettled = {
  kind: 'settled';
  dependency: SettledDependency;
};

type RegistryStepRequest = {
  kind: 'request';
  send: () => Promise<Answered<SettledDependency>>;
};

// What is left to ask the registry about one dependency.
type RegistryStep = RegistryStepSettled | RegistryStepRequest;

const probeDependencies = async (cwd: string, dependencies: ForeignDependency[]): Promise<ProbedDependency[]> =>
{
  const probedDependencies: ProbedDependency[] = [];

  for (const dependency of dependencies)
  {
    if (dependency.source.kind === 'path')
    {
      const folder = await probeForeignFolder(cwd, dependency.source.folder);

      probedDependencies.push({
        kind: 'path',
        dependency: { ...dependency, source: dependency.source },
        folder: folder,
      });
    }
    else
    {
      probedDependencies.push({ kind: 'registry', dependency: { ...dependency, source: dependency.source } });
    }
  }

  return probedDependencies;
};

const lookUpDependency = async (
  context: CommandContext,
  names: PackageName[],
): Promise<Answered<BellResult<PackageDocument>[]>> =>
{
  const answers = await Promise.all(
    names.map((name) => context.registry.packages.getPackageDocument({ name: name })),
  );

  return { value: answers, error: answers.map(findLookupError).find((error) => error !== null) ?? null };
};

const searchCandidates = async (
  context: CommandContext,
  dependency: RegistryDependency,
): Promise<Answered<DependencyCandidate[]>> =>
{
  const query = packageSearchTextSchema.parse(dependency.crateName);
  const found = await context.registry.search.findPackages({ query: query });

  if (!found.success)
  {
    return { value: [], error: found.error };
  }

  const candidates = found.value.packages.flatMap((listing): DependencyCandidate[] =>
  {
    // bell add takes no package without a version.
    if (listing.latestVersion === null)
    {
      return [];
    }

    const addCall = formatPackageCall({
      context: context,
      commandText: 'bell add',
      options: {},
      name: listing.name,
      version: null,
    });

    return [{ name: listing.name, latestVersion: listing.latestVersion, addCall: addCall }];
  });

  return { value: candidates.slice(0, CANDIDATE_MAX_COUNT), error: null };
};

const buildSettledDependency = (params: {
  dependency: RegistryDependency;
  answers: BellResult<PackageDocument>[];
  now: Date;
}): SettledDependency =>
{
  return {
    kind: 'registry',
    dependency: params.dependency,
    match: matchDependency(params),
    candidates: [],
  };
};

const planLookup = (params: {
  context: CommandContext;
  probed: ProbedDependency;
  now: Date;
}): RegistryStep =>
{
  if (params.probed.kind === 'path')
  {
    return { kind: 'settled', dependency: params.probed };
  }

  const { dependency } = params.probed;
  const names = listLookupNames(dependency);

  if (names.length === 0)
  {
    return {
      kind: 'settled',
      dependency: buildSettledDependency({ dependency: dependency, answers: [], now: params.now }),
    };
  }

  return {
    kind: 'request',
    send: async () =>
    {
      const answered = await lookUpDependency(params.context, names);
      const settled = buildSettledDependency({ dependency: dependency, answers: answered.value, now: params.now });

      return { value: settled, error: answered.error };
    },
  };
};

const planSearch = (context: CommandContext, settled: SettledDependency): RegistryStep =>
{
  if (settled.kind === 'path' || settled.match.kind === 'matched' || !isCandidateHelpful[settled.match.reason])
  {
    return { kind: 'settled', dependency: settled };
  }

  return {
    kind: 'request',
    send: async () =>
    {
      const answered = await searchCandidates(context, settled.dependency);

      return { value: { ...settled, candidates: answered.value }, error: answered.error };
    },
  };
};

// Sends every request at once and keeps the order of the steps. A failure stays with its dependency.
const runRegistrySteps = async (params: {
  context: CommandContext;
  label: string;
  steps: RegistryStep[];
}): Promise<Answered<SettledDependency>[]> =>
{
  const countDone = startCountedActivity({
    report: params.context.report,
    label: params.label,
    total: params.steps.filter((step) => step.kind === 'request').length,
  });

  return Promise.all(params.steps.map(async (step) =>
  {
    if (step.kind === 'settled')
    {
      return { value: step.dependency, error: null };
    }

    const answered = await step.send();

    countDone();

    return answered;
  }));
};

export const importManifest = async (params: {
  context: CommandContext;
  // The path of the file as the call names it; null takes the first one bell knows in the current folder.
  from: string | null;
}): Promise<BellResult<ImportedManifest>> =>
{
  const loaded = await loadForeignFiles({ cwd: params.context.cwd, from: params.from });

  if (!loaded.success)
  {
    return loaded;
  }

  const { files, format, unreadManifests } = loaded.value;
  const foreignPackage = format.readPackage(files);

  if (!foreignPackage.success)
  {
    return foreignPackage;
  }

  const name = parseImportedName(files[0].path, foreignPackage.value);

  if (!name.success)
  {
    return name;
  }

  const dependencyCount = validateDependencyCount(files[0].path, foreignPackage.value);

  if (!dependencyCount.success)
  {
    return dependencyCount;
  }

  const diskFacts = await probeForeignPackage(params.context.cwd, foreignPackage.value);

  if (!diskFacts.success)
  {
    return diskFacts;
  }

  const probedDependencies = await probeDependencies(params.context.cwd, foreignPackage.value.dependencies);
  const now = params.context.now();
  const lookups = await runRegistrySteps({
    context: params.context,
    label: 'Looking up the dependencies',
    steps: probedDependencies.map((probed) => planLookup({ context: params.context, probed: probed, now: now })),
  });
  const searches = await runRegistrySteps({
    context: params.context,
    label: 'Searching packages for the undecided dependencies',
    steps: lookups.map((answered) => planSearch(params.context, answered.value)),
  });
  const lookupError = [...lookups, ...searches].find((answered) => answered.error !== null)?.error ?? null;

  return {
    success: true,
    value: draftImport({
      name: name.value,
      foreignPackage: foreignPackage.value,
      readFiles: files.map((file) => file.path),
      unreadManifests: unreadManifests,
      diskFacts: diskFacts.value,
      dependencies: searches.map((answered) => answered.value),
      lookupError: lookupError,
    }),
  };
};
