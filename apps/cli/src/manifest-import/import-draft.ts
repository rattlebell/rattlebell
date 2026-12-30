import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { ProjectManifest } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type { Range, Version } from '@rattlebell/contract/versions';
import type { ProofCrate } from '@rattlebell/proof-system/proof-system';

import { cutText } from '@rattlebell/contract/cut-text';
import { quoteShortLine, toShortLine } from '@rattlebell/contract/foreign-text';
import { MANIFEST_DEPENDENCY_MAX_COUNT, MANIFEST_DESCRIPTION_MAX_LENGTH } from '@rattlebell/contract/limits';
import { MANIFEST_ROOT_DEFAULT, projectManifestSchema } from '@rattlebell/contract/manifest';
import { findOwnEntry, parsePackageName } from '@rattlebell/contract/names';
import { isVersionSatisfying } from '@rattlebell/contract/versions';
import { getCrateKind } from '@rattlebell/proof-system/proof-project';
import { crateRootFilePaths } from '@rattlebell/proof-system/source-folders';

import type { DependencyMatch, RegistryDependency, UndecidedReason } from './dependency-match.ts';
import type {
  ForeignDependency,
  ForeignDependencySource,
  ForeignFolder,
  ForeignKey,
  ForeignPackage,
  ForeignTool,
  ForeignUnreadPart,
  ImportDecision,
} from './foreign/package.ts';

import { buildDefaultManifestFields } from '../resolve/new-manifest.ts';
import { formatImportCall, toForeignPath } from './foreign/folders.ts';
import { refuseForeignManifest } from './foreign/package.ts';

export type ProbedFolder = {
  // Relative to the current folder; empty for that folder itself.
  path: string;
  // What the rattlebell.json of the folder says.
  manifest: BellResult<Pick<ProjectManifest, 'name' | 'version'>>;
};

type OtherCrate = {
  crateName: string;
  // Relative to the current folder.
  path: string;
};

export type DiskFacts = {
  // Of the named or sought root files and of those the tools of Rattle take.
  standingRootPaths: string[];
  otherCrates: OtherCrate[];
};

export type DependencyCandidate = {
  name: PackageName;
  latestVersion: Version;
  // The call that adds it from the registry of this run.
  addCall: string;
};

type PathDependency = ForeignDependency & {
  source: Extract<ForeignDependencySource, { kind: 'path'; }>;
};

export type SettledDependencyPath = {
  kind: 'path';
  dependency: PathDependency;
  folder: ProbedFolder;
};

type SettledDependencyRegistry = {
  kind: 'registry';
  dependency: RegistryDependency;
  match: DependencyMatch;
  // Empty where the registry was not searched.
  candidates: DependencyCandidate[];
};

// A dependency with what the disk or the registry says of it.
export type SettledDependency = SettledDependencyPath | SettledDependencyRegistry;

type ImportedDependencyRegistry = {
  kind: 'registry';
  crateName: string;
  name: PackageName;
  range: Range;
};

type ImportedDependencyPath = {
  kind: 'path';
  crateName: string;
  name: PackageName;
  path: string;
  range: Range | null;
};

export type ImportedDependency = ImportedDependencyRegistry | ImportedDependencyPath;

export type UndecidedDependency = {
  crateName: string;
  requirement: string | null;
  // Where the other tool takes it from; null where the file names no place.
  origin: string | null;
  reason: UndecidedReason;
  candidates: DependencyCandidate[];
};

export type ImportReport = {
  tool: ForeignTool;
  // Relative to the current folder, the named one first.
  readFiles: string[];
  // Of the current folder, only where the call named none.
  unreadManifests: string[];
  dependencies: ImportedDependency[];
  undecidedDependencies: UndecidedDependency[];
  // Crates of the toolchain, such as std, which need no entry.
  libraryCrates: string[];
  // Each a package of its own.
  otherCrates: OtherCrate[];
  decisions: ImportDecision[];
  // The value as JSON on one line, cut.
  withoutCounterpart: { file: string; key: string; value: string; }[];
  unreadParts: ForeignUnreadPart[];
  // The first request the registry did not answer; null when it answered each one.
  lookupError: BellError | null;
};

export type ImportedManifest = {
  // Each passes its schema in projectManifestSchema.
  fields: Pick<
    ProjectManifest,
    | 'name'
    | 'version'
    | 'description'
    | 'license'
    | 'repository'
    | 'readme'
    | 'keywords'
    | 'root'
    | 'dependencies'
  >;
  report: ImportReport;
};

type Drafted<TValue> = {
  value: TValue;
  decisions: ImportDecision[];
};

// A license the user has not chosen yet, which is no claim about the package as MIT would be.
const UNDECIDED_LICENSE = 'LicenseRef-undecided';

const manifestShape = projectManifestSchema.shape;

// JSON.parse reads a value nested some hundred thousand levels deep, and JSON.stringify runs out of stack on it.
const stringifyForeignValue = (value: unknown): string =>
{
  try
  {
    return JSON.stringify(value);
  }
  catch (e)
  {
    if (e instanceof RangeError)
    {
      return '...';
    }

    throw e;
  }
};

const formatForeignValue = (value: unknown): string =>
{
  return toShortLine(stringifyForeignValue(value));
};

const buildDrafted = <TValue>(value: TValue, ...decisions: ImportDecision[]): Drafted<TValue> =>
{
  return { value: value, decisions: decisions };
};

export const parseImportedName = (file: string, foreignPackage: ForeignPackage): BellResult<PackageName> =>
{
  const name = parsePackageName(foreignPackage.crateName);

  if (!name.success)
  {
    return {
      success: false,
      error: {
        code: name.error.code,
        // The file may leave the name to one beside it, as a rattlery.json does to its BUILD.bazel.
        message: `bell init cannot take a package from ${file}: its crate has the name ${
          quoteShortLine(foreignPackage.crateName)
        }, which is no package name of rattlebell.`,
        fix:
          'Rename the crate where the project names it and in the sources, to lower-case letters and digits in segments joined by single underscores, such as my_thing, then run the command again.',
      },
    };
  }

  return name;
};

export const validateDependencyCount = (file: string, foreignPackage: ForeignPackage): BellResult<null> =>
{
  if (foreignPackage.dependencies.length > MANIFEST_DEPENDENCY_MAX_COUNT)
  {
    return refuseForeignManifest({
      file: file,
      problem:
        `it names ${foreignPackage.dependencies.length} dependencies, and a package holds at most ${MANIFEST_DEPENDENCY_MAX_COUNT}`,
      fix: `Remove the dependencies the package does not use from ${file}, or split the package.`,
    });
  }

  return { success: true, value: null };
};

const draftVersion = (stated: string | null, defaultVersion: Version): Drafted<Version> =>
{
  if (stated === null)
  {
    return buildDrafted(defaultVersion, {
      key: 'version',
      text: `The files state no version, so it starts at ${defaultVersion}`,
    });
  }

  const version = manifestShape.version.safeParse(stated);

  if (version.success)
  {
    return buildDrafted(version.data);
  }

  const [release = ''] = stated.split('+');
  const releaseVersion = manifestShape.version.safeParse(release);

  return releaseVersion.success
    ? buildDrafted(releaseVersion.data, {
      key: 'version',
      text: `The build metadata of ${quoteShortLine(stated)} is dropped, since a version of rattlebell holds none`,
    })
    : buildDrafted(defaultVersion, {
      key: 'version',
      text: `${quoteShortLine(stated)} is no semantic version, so it starts at ${defaultVersion}`,
    });
};

const draftDescription = (stated: string | null, defaultDescription: string): Drafted<string> =>
{
  if (stated === null || stated.trim() === '')
  {
    return buildDrafted(defaultDescription, {
      key: 'description',
      text: 'The files state no description, so describe the package in a sentence of your own',
    });
  }

  if (stated.length > MANIFEST_DESCRIPTION_MAX_LENGTH)
  {
    return buildDrafted(cutText(stated, MANIFEST_DESCRIPTION_MAX_LENGTH), {
      key: 'description',
      text: `The description is cut after ${MANIFEST_DESCRIPTION_MAX_LENGTH} characters, the most it may have`,
    });
  }

  return buildDrafted(stated);
};

const draftLicense = (stated: string | null): Drafted<string> =>
{
  if (stated === null)
  {
    return buildDrafted(UNDECIDED_LICENSE, {
      key: 'license',
      text: `The files state no license, so it is ${UNDECIDED_LICENSE} until you choose one, such as MIT`,
    });
  }

  const license = manifestShape.license.safeParse(stated);

  return license.success
    ? buildDrafted(license.data)
    : buildDrafted(UNDECIDED_LICENSE, {
      key: 'license',
      text: `${
        quoteShortLine(stated)
      } is no SPDX expression such as MIT OR Apache-2.0, so it is ${UNDECIDED_LICENSE} until you write one`,
    });
};

const draftRepository = (stated: string | null): Drafted<string | null> =>
{
  const repository = manifestShape.repository.safeParse(stated);

  return repository.success
    ? buildDrafted(repository.data)
    : buildDrafted(null, {
      key: 'repository',
      text: `${
        quoteShortLine(stated ?? '')
      } is no URL and is left out, so write one such as https://github.com/acme/bits`,
    });
};

const draftReadme = (stated: string | null): Drafted<string | null> =>
{
  const readme = manifestShape.readme.safeParse(stated);

  return readme.success
    ? buildDrafted(readme.data)
    : buildDrafted(null, {
      key: 'readme',
      text: `${quoteShortLine(stated ?? '')} is no path inside the package and is left out`,
    });
};

const draftKeywords = (stated: string[]): Drafted<string[]> =>
{
  const refused = stated.filter((keyword) => !manifestShape.keywords.safeParse([keyword]).success);
  const keywords = stated.filter((keyword) => !refused.includes(keyword));

  return refused.length === 0
    ? buildDrafted(keywords)
    : buildDrafted(keywords, {
      key: 'keywords',
      text: `${quoteShortLine(refused.join(', '))} is no keyword and is left out`,
    });
};

const formatOtherRootText = (params: { path: string; kind: ProofCrate['kind']; root: string | null; }): string =>
{
  if (params.root === null)
  {
    return `${params.path} stands too, so write it as the root if the package is that ${params.kind}`;
  }

  if (params.kind === getCrateKind(params.root))
  {
    return `${params.path} stands beside the root ${quoteShortLine(params.root)}, and bell builds the root alone`;
  }

  return params.kind === 'program'
    ? `${params.path} is a program beside the library, so move it to bins/<name>/src/main.rt`
    : `${params.path} is a library beside the program, so make it a package of its own`;
};

// As the manifest writes it; null for a path that names no file inside the package.
export const parseNamedRootPath = (path: string): string | null =>
{
  const root = manifestShape.root.safeParse(toForeignPath(path));

  return root.success ? root.data : null;
};

const findRoot = (foreignPackage: ForeignPackage, standingRootPaths: string[]): Drafted<string | null> =>
{
  if (foreignPackage.root.kind === 'sought')
  {
    const root = foreignPackage.root.paths.find((path) => standingRootPaths.includes(path)) ?? null;

    return root === null
      ? buildDrafted(null, {
        key: 'root',
        text: `No root file was found, so it stays at ${MANIFEST_ROOT_DEFAULT}`,
      })
      : buildDrafted(root);
  }

  const root = parseNamedRootPath(foreignPackage.root.path);

  if (root === null)
  {
    return buildDrafted(null, {
      key: 'root',
      text: `${
        quoteShortLine(foreignPackage.root.path)
      } is no path inside the package, so it stays at ${MANIFEST_ROOT_DEFAULT}`,
    });
  }

  return standingRootPaths.includes(root)
    ? buildDrafted(root)
    : buildDrafted(root, {
      key: 'root',
      text: `The project names ${quoteShortLine(root)} as its root file, and no file stands there`,
    });
};

const draftRoot = (foreignPackage: ForeignPackage, standingRootPaths: string[]): Drafted<string> =>
{
  const found = findRoot(foreignPackage, standingRootPaths);
  const root = found.value;
  const decisions = [...found.decisions];

  if (root !== null && !crateRootFilePaths.includes(root))
  {
    decisions.push({
      key: 'root',
      text: `The tools of Rattle do not take ${quoteShortLine(root)} as a root file, only ${
        crateRootFilePaths.join(', ')
      }`,
    });
  }

  for (const path of crateRootFilePaths)
  {
    if (path !== root && standingRootPaths.includes(path))
    {
      decisions.push({
        key: 'root',
        text: formatOtherRootText({ path: path, kind: getCrateKind(path), root: root }),
      });
    }
  }

  return buildDrafted(root ?? MANIFEST_ROOT_DEFAULT, ...decisions);
};

type DraftedDependencyTaken = {
  kind: 'taken';
  dependency: ImportedDependency;
  // What the user settles about it, each a sentence.
  texts: string[];
};

type DraftedDependencyUndecided = {
  kind: 'undecided';
  dependency: UndecidedDependency;
};

type DraftedDependency = DraftedDependencyTaken | DraftedDependencyUndecided;

const listOtherNameTexts = (crateName: string, name: PackageName): string[] =>
{
  return crateName === name
    ? []
    : [`The crate ${quoteShortLine(crateName)} is the package ${name}, so the sources must name it ${name}`];
};

// The call names the file only for another crate of the file that was read. Any other folder is taken to hold a project
// file of its own, which --from finds there.
const formatFolderImportCall = (folder: ForeignFolder, otherCrates: ForeignPackage['otherCrates']): string =>
{
  const isFolderOfOtherCrate = otherCrates.some((crate) =>
  {
    return crate.folder.file === folder.file && crate.folder.path === folder.path;
  });

  return isFolderOfOtherCrate ? formatImportCall(folder) : 'bell init --from';
};

const formatPathPackageTexts = (
  { dependency, folder }: SettledDependencyPath,
  otherCrates: ForeignPackage['otherCrates'],
): string[] =>
{
  const { manifest } = folder;
  const pathText = quoteShortLine(folder.path);

  if (manifest.success)
  {
    return [
      ...listOtherNameTexts(dependency.crateName, manifest.value.name),
      ...(dependency.range === null || isVersionSatisfying(manifest.value.version, dependency.range)
        ? []
        : [
          `The package in ${pathText} is version ${manifest.value.version}, which the range ${
            quoteShortLine(dependency.range)
          } does not take`,
        ]),
    ];
  }

  if (manifest.error.code === 'manifest-not-found')
  {
    return [
      `The folder ${pathText} holds no rattlebell.json yet, so run \`${
        formatFolderImportCall(dependency.source.folder, otherCrates)
      }\` in it`,
    ];
  }

  return [`The rattlebell.json in ${pathText} needs a repair: ${manifest.error.message.replace(/\.$/u, '')}`];
};

const buildUndecidedPath = (
  { dependency, folder }: SettledDependencyPath,
  reason: UndecidedReason,
): DraftedDependency =>
{
  return {
    kind: 'undecided',
    dependency: {
      crateName: dependency.crateName,
      requirement: dependency.requirement,
      origin: folder.path || null,
      reason: reason,
      candidates: [],
    },
  };
};

const draftPathDependency = (
  settled: SettledDependencyPath,
  otherCrates: ForeignPackage['otherCrates'],
): DraftedDependency =>
{
  const { dependency, folder } = settled;

  if (folder.path === '')
  {
    return buildUndecidedPath(settled, 'same-folder');
  }

  const name: BellResult<PackageName> = folder.manifest.success
    ? { success: true, value: folder.manifest.value.name }
    : parsePackageName(dependency.crateName);

  if (!name.success)
  {
    return buildUndecidedPath(settled, 'no-package-name');
  }

  const texts = formatPathPackageTexts(settled, otherCrates);

  if (dependency.requirement !== null && dependency.range === null)
  {
    texts.push(
      `bell cannot read the versions ${quoteShortLine(dependency.requirement)} of ${name.value}, so it has no range`,
    );
  }

  return {
    kind: 'taken',
    dependency: {
      kind: 'path',
      crateName: dependency.crateName,
      name: name.value,
      path: folder.path,
      range: dependency.range,
    },
    texts: texts,
  };
};

const getSourceOrigin = (dependency: RegistryDependency): string | null =>
{
  switch (dependency.source.kind)
  {
    case 'github':
    case 'other':
    case 'package-folder':
      return dependency.source.origin;
    case 'same-folder':
    case 'unnamed':
      return null;
  }
};

const draftRegistryDependency = (settled: SettledDependencyRegistry): DraftedDependency =>
{
  const { dependency, match } = settled;

  if (match.kind === 'undecided')
  {
    return {
      kind: 'undecided',
      dependency: {
        crateName: dependency.crateName,
        requirement: dependency.requirement,
        origin: getSourceOrigin(dependency),
        reason: match.reason,
        candidates: settled.candidates,
      },
    };
  }

  const texts = listOtherNameTexts(dependency.crateName, match.name);

  if (dependency.requirement === null)
  {
    texts.push(
      `The files name no versions of ${match.name}, so it takes the newest one an install takes now, ${match.range}`,
    );
  }

  return {
    kind: 'taken',
    dependency: { kind: 'registry', crateName: dependency.crateName, name: match.name, range: match.range },
    texts: texts,
  };
};

const draftDependency = (
  settled: SettledDependency,
  otherCrates: ForeignPackage['otherCrates'],
): DraftedDependency =>
{
  switch (settled.kind)
  {
    case 'path':
      return draftPathDependency(settled, otherCrates);
    case 'registry':
      return draftRegistryDependency(settled);
  }
};

type DraftParams = {
  // What parseImportedName answered for the package.
  name: PackageName;
  foreignPackage: ForeignPackage;
  readFiles: string[];
  unreadManifests: string[];
  diskFacts: DiskFacts;
  // Those of the package, in its order.
  dependencies: SettledDependency[];
  lookupError: BellError | null;
};

const toManifestEntry = (dependency: ImportedDependency): ProjectManifest['dependencies'][PackageName] =>
{
  if (dependency.kind === 'registry')
  {
    return dependency.range;
  }

  return dependency.range === null
    ? { path: dependency.path }
    : { path: dependency.path, version: dependency.range };
};

type DraftedDependencies = {
  entries: ProjectManifest['dependencies'];
  taken: ImportedDependency[];
  undecided: UndecidedDependency[];
  decisions: ImportDecision[];
};

const draftDependencies = (params: DraftParams): DraftedDependencies =>
{
  const drafted: DraftedDependencies = { entries: {}, taken: [], undecided: [], decisions: [] };

  const addDecision = (text: string): void =>
  {
    drafted.decisions.push({ key: 'dependencies', text: text });
  };

  for (const settled of params.dependencies)
  {
    const draft = draftDependency(settled, params.foreignPackage.otherCrates);

    if (draft.kind === 'undecided')
    {
      drafted.undecided.push(draft.dependency);
      continue;
    }

    const { crateName, name } = draft.dependency;

    if (name === params.name)
    {
      addDecision(`The dependency ${quoteShortLine(crateName)} has the name of the package itself and is left out`);
      continue;
    }

    if (findOwnEntry(drafted.entries, name) !== null)
    {
      addDecision(
        `The dependency ${
          quoteShortLine(crateName)
        } is the package ${name} a second time, and only the first one is taken`,
      );
      continue;
    }

    drafted.entries[name] = toManifestEntry(draft.dependency);
    drafted.taken.push(draft.dependency);
    draft.texts.forEach(addDecision);
  }

  return drafted;
};

const listNearKeyDecisions = (foreignKeys: ForeignKey[]): ImportDecision[] =>
{
  return foreignKeys.flatMap((foreignKey) =>
  {
    if (foreignKey.nearKey === null)
    {
      return [];
    }

    const valueText = typeof foreignKey.value === 'string' ? foreignKey.value : formatForeignValue(foreignKey.value);

    return [{
      key: foreignKey.nearKey,
      text: `${foreignKey.file} states ${quoteShortLine(foreignKey.key)} as ${
        quoteShortLine(valueText)
      }, which bell does not carry over`,
    }];
  });
};

// Every key of the manifest in the order it stands there, so what belongs together stands together.
const sortDecisions = (decisions: ImportDecision[]): ImportDecision[] =>
{
  const keys = Object.keys(manifestShape);

  return decisions.toSorted((left, right) => keys.indexOf(left.key) - keys.indexOf(right.key));
};

export const draftImport = (params: DraftParams): ImportedManifest =>
{
  const defaults = buildDefaultManifestFields(params.name);
  const version = draftVersion(params.foreignPackage.version, defaults.version);
  const description = draftDescription(params.foreignPackage.description, defaults.description);
  const license = draftLicense(params.foreignPackage.license);
  const repository = draftRepository(params.foreignPackage.repository);
  const readme = draftReadme(params.foreignPackage.readme);
  const keywords = draftKeywords(params.foreignPackage.keywords);
  const root = draftRoot(params.foreignPackage, params.diskFacts.standingRootPaths);
  const dependencies = draftDependencies(params);
  const fieldDecisions = [version, description, license, repository, readme, keywords, root, dependencies]
    .flatMap((drafted) => drafted.decisions);

  return {
    fields: {
      name: params.name,
      version: version.value,
      description: description.value,
      license: license.value,
      repository: repository.value,
      readme: readme.value,
      keywords: keywords.value,
      root: root.value,
      dependencies: dependencies.entries,
    },
    report: {
      tool: params.foreignPackage.tool,
      readFiles: params.readFiles,
      unreadManifests: params.unreadManifests,
      dependencies: dependencies.taken,
      undecidedDependencies: dependencies.undecided,
      libraryCrates: params.foreignPackage.libraryCrateNames,
      otherCrates: params.diskFacts.otherCrates,
      decisions: sortDecisions([
        ...fieldDecisions,
        ...params.foreignPackage.decisions,
        ...listNearKeyDecisions(params.foreignPackage.foreignKeys),
      ]),
      withoutCounterpart: params.foreignPackage.foreignKeys.flatMap((foreignKey) =>
      {
        return foreignKey.nearKey === null
          ? [{ file: foreignKey.file, key: foreignKey.key, value: formatForeignValue(foreignKey.value) }]
          : [];
      }),
      unreadParts: params.foreignPackage.unreadParts,
      lookupError: params.lookupError,
    },
  };
};
