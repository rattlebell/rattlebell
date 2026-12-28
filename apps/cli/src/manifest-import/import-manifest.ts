import type { BellError, BellResult } from '@rattlebell/contract/errors';

import { packageSearchTextSchema } from '@rattlebell/contract/package-search';

import type { CommandContext } from '../command.ts';
import type { DependencyMatch, DocumentLookup } from './dependency-match.ts';
import type { ForeignDependency } from './foreign-package.ts';
import type { DependencyCandidate, ImportedManifest } from './import-draft.ts';

import { startCountedActivity } from '../lib/counted-activity.ts';
import { formatPackageCall } from '../lib/package-arguments.ts';
import { isCandidateHelpful, listLookupNames, matchDependency } from './dependency-match.ts';
import { loadForeignFiles, probeForeignPackage } from './foreign-files.ts';
import { draftImport, parseImportedName } from './import-draft.ts';

// More of them help nobody to choose; the closest one stands first.
const CANDIDATE_MAX_COUNT = 5;

type Answered<TValue> = {
  dependency: ForeignDependency;
  value: TValue;
  // The first request the registry did not answer; null when it answered each one.
  error: BellError | null;
};

const lookUpDependency = async (
  context: CommandContext,
  dependency: ForeignDependency,
): Promise<Answered<DocumentLookup[]>> =>
{
  const documents = await Promise.all(
    listLookupNames(dependency).map((name) => context.registry.packages.getPackageDocument({ name: name })),
  );
  let firstError: BellError | null = null;

  const lookups = documents.map((document): DocumentLookup =>
  {
    if (document.success)
    {
      return { kind: 'found', document: document.value };
    }

    if (document.error.code === 'not-found')
    {
      return { kind: 'absent' };
    }

    firstError ??= document.error;

    return { kind: 'unanswered' };
  });

  return { dependency: dependency, value: lookups, error: firstError };
};

const searchCandidates = async (
  context: CommandContext,
  dependency: ForeignDependency,
): Promise<Answered<DependencyCandidate[]>> =>
{
  const query = packageSearchTextSchema.parse(dependency.crateName);
  const found = await context.registry.search.findPackages({ query: query });

  if (!found.success)
  {
    return { dependency: dependency, value: [], error: found.error };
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
      optionWords: [],
      name: listing.name,
      version: null,
    });

    return [{ name: listing.name, latestVersion: listing.latestVersion, addCall: addCall }];
  });

  return { dependency: dependency, value: candidates.slice(0, CANDIDATE_MAX_COUNT), error: null };
};

// Asks for every dependency at once. A failure stays with its dependency.
const askForEach = async <TValue>(params: {
  context: CommandContext;
  label: string;
  dependencies: ForeignDependency[];
  ask: (context: CommandContext, dependency: ForeignDependency) => Promise<Answered<TValue>>;
}): Promise<Answered<TValue>[]> =>
{
  const countDone = startCountedActivity({
    report: params.context.report,
    label: params.label,
    total: params.dependencies.length,
  });

  return Promise.all(params.dependencies.map(async (dependency) =>
  {
    const answered = await params.ask(params.context, dependency);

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

  const diskFacts = await probeForeignPackage(params.context.cwd, foreignPackage.value);

  if (!diskFacts.success)
  {
    return diskFacts;
  }

  const { dependencies } = foreignPackage.value;
  const lookups = await askForEach({
    context: params.context,
    label: 'Looking up the dependencies',
    dependencies: dependencies.filter((dependency) => listLookupNames(dependency).length > 0),
    ask: lookUpDependency,
  });

  const lookupsByDependency = new Map(lookups.map((answered) => [answered.dependency, answered.value]));
  const matches = new Map<ForeignDependency, DependencyMatch>();

  for (const dependency of dependencies)
  {
    const match = matchDependency(dependency, lookupsByDependency.get(dependency) ?? []);

    if (match !== null)
    {
      matches.set(dependency, match);
    }
  }

  const searches = await askForEach({
    context: params.context,
    label: 'Searching packages for the undecided dependencies',
    dependencies: dependencies.filter((dependency) =>
    {
      const match = matches.get(dependency);

      return match?.kind === 'undecided' && isCandidateHelpful[match.reason];
    }),
    ask: searchCandidates,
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
      matches: matches,
      candidates: new Map(searches.map((answered) => [answered.dependency, answered.value])),
      lookupError: lookupError,
    }),
  };
};
