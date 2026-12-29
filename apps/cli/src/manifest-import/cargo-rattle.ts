import type { BellResult } from '@rattlebell/contract/errors';

import { quoteShortLine } from '@rattlebell/contract/foreign-text';
import { findOwnEntry, isLibraryCrateName } from '@rattlebell/contract/names';
import { crateRootFilePaths } from '@rattlebell/proof-system/source-folders';
import { formatShortList } from '@rattlebell/resolver/format-limited-list';
import { z } from 'zod';

import type { CrateFolder } from './foreign/folders.ts';
import type {
  ForeignDependency,
  ForeignDependencySource,
  ForeignFile,
  ForeignFiles,
  ForeignKey,
  ForeignPackage,
} from './foreign/package.ts';

import { optionalTextSchema, parseForeignDocument } from './foreign/documents.ts';
import { refuseNoCrateHere, toForeignPath } from './foreign/folders.ts';
import { listLackedDependencyDecisions } from './foreign/further-crates.ts';
import { buildNearKeys, listForeignKeys, proofNearKeys, takeFirstStatement } from './foreign/keys.ts';
import { listOtherNames, toCrateName } from './foreign/names.ts';
import { refuseForeignManifest } from './foreign/package.ts';
import { cargoRattleVersionToRange } from './foreign/ranges.ts';
import { toOriginSource, toPathSource } from './foreign/sources.ts';
import { readRattleToml } from './rattle-toml.ts';

const isFolderInPackage = (text: string): boolean =>
{
  const folderPath = toForeignPath(text);

  return folderPath !== null && folderPath.split('/')[0] !== '..';
};

const crateSchema = z.object({
  path: z.string().refine(isFolderInPackage, 'not a folder inside the package').default('.'),
  deps: z.array(z.string()).default([]),
});

const listedPackageSchema = z.object({
  version: z.string(),
  path: z.string().optional(),
  url: z.string().optional(),
});

const requirementSchema = z.union([z.string(), z.object({ version: z.string(), from: z.string().optional() })]);

const cargoRattleSchema = z.object({
  name: optionalTextSchema,
  version: optionalTextSchema,
  description: optionalTextSchema,
  license: optionalTextSchema,
  repository: optionalTextSchema,
  crates: z.record(z.string(), crateSchema).default({}),
  packages: z.record(z.string(), listedPackageSchema).default({}),
  requires: z.record(z.string(), requirementSchema).default({}),
});

type CargoRattleManifest = z.infer<typeof cargoRattleSchema>;

const findNoCrateError = (file: ForeignFile, document: { input: unknown; value: CargoRattleManifest; }): {
  problem: string;
  fix: string;
} =>
{
  if (typeof document.input === 'object' && document.input !== null && Object.hasOwn(document.input, 'workspace'))
  {
    return {
      problem: 'it is the root of a workspace and holds no crate',
      fix: 'Run `bell init --from Rattle.json` in the folder of each member.',
    };
  }

  if (Object.keys(document.value.packages).length > 0)
  {
    return {
      problem: 'it lists the packages of a program and holds no crate',
      fix: 'Run `bell init --from BUILD.bazel` in the folder of the program, whose crate its BUILD.bazel names.',
    };
  }

  return { problem: 'it holds no crate', fix: `Add its crates to ${file.path}, or run \`bell init\` without --from.` };
};

const findCrateHere = (file: ForeignFile, document: {
  input: unknown;
  value: CargoRattleManifest;
}): BellResult<{ crate: CrateFolder; otherCrates: CrateFolder[]; }> =>
{
  const crates = Object.entries(document.value.crates).map(([name, crate]) =>
  {
    return { crateName: name, folderPath: toForeignPath(crate.path) ?? '' };
  });

  const [firstCrate, ...furtherCrates] = crates;

  if (firstCrate === undefined)
  {
    return refuseForeignManifest({ file: file.path, ...findNoCrateError(file, document) });
  }

  const cratesHere = crates.filter((crate) => crate.folderPath === file.currentFolderPath);
  const ownCrateName = toCrateName(document.value.name ?? '');
  const crate = cratesHere.find((crateHere) => crateHere.crateName === ownCrateName) ?? cratesHere[0];

  if (crate === undefined)
  {
    return refuseNoCrateHere(file, [firstCrate, ...furtherCrates]);
  }

  if (cratesHere.length > 1 && crate.crateName !== ownCrateName)
  {
    return refuseForeignManifest({
      file: file.path,
      problem: `the current folder holds several of its crates, which are ${
        formatShortList(cratesHere.map((crateHere) => quoteShortLine(crateHere.crateName)))
      }`,
      fix: 'Move each of them into a folder of its own, then run the command again.',
    });
  }

  return { success: true, value: { crate: crate, otherCrates: crates.filter((other) => other !== crate) } };
};

// What the file says of one package, whose name packages and requires may write differently.
type NamedPackage = {
  listed: { name: string; entry: z.infer<typeof listedPackageSchema>; } | null;
  required: { name: string; entry: { version: string; from?: string | undefined; }; } | null;
};

const collectPackagesByCrateName = (manifest: CargoRattleManifest): ReadonlyMap<string, NamedPackage> =>
{
  const packages = new Map<string, NamedPackage>();

  for (const [name, entry] of Object.entries(manifest.packages))
  {
    packages.set(toCrateName(name), { listed: { name: name, entry: entry }, required: null });
  }

  for (const [name, entry] of Object.entries(manifest.requires))
  {
    packages.set(toCrateName(name), {
      listed: packages.get(toCrateName(name))?.listed ?? null,
      required: { name: name, entry: typeof entry === 'string' ? { version: entry } : entry },
    });
  }

  return packages;
};

// The search below copies the name once per underscore, and rattlebell takes no crate of a longer name anyway.
const CRATE_NAME_MAX_LENGTH = 256;

// A package NAME holds the crates NAME and NAME_…, and the longest name wins.
const findPackageOfCrate = (
  packages: ReadonlyMap<string, NamedPackage>,
  crateName: string,
): NamedPackage | null =>
{
  if (crateName.length > CRATE_NAME_MAX_LENGTH)
  {
    return null;
  }

  let ownCrateName = crateName;

  while (ownCrateName !== '')
  {
    const namedPackage = packages.get(ownCrateName);

    if (namedPackage !== undefined)
    {
      return namedPackage;
    }

    ownCrateName = ownCrateName.slice(0, Math.max(0, ownCrateName.lastIndexOf('_')));
  }

  return null;
};

type ResolvedCrate = {
  dependency: ForeignDependency;
  // The entries of packages and requires it rests on, each with the keys it takes.
  packages: Record<string, unknown>;
  requires: Record<string, unknown>;
};

// The entry that gives the place of a package; the other entries of the package are overruled by it.
type PackagePlaceKey = 'path' | 'from' | 'url';

const toPackageCrateSource = (params: {
  file: ForeignFile;
  crateName: string;
  namedPackage: NamedPackage;
}): { source: ForeignDependencySource; placeKey: PackagePlaceKey | null; } =>
{
  const listed = params.namedPackage.listed;

  if (listed?.entry.path !== undefined)
  {
    // The folder of the package NAME holds the crate NAME, and the file names no folder of a crate NAME_….
    const source: ForeignDependencySource = toCrateName(listed.name) === params.crateName
      ? toPathSource(params.file.path, listed.entry.path)
      : { kind: 'package-folder', origin: listed.entry.path };

    return { source: source, placeKey: 'path' };
  }

  const from = params.namedPackage.required?.entry.from;

  if (from !== undefined)
  {
    return { source: toOriginSource(from), placeKey: 'from' };
  }

  const url = listed?.entry.url;

  if (url !== undefined)
  {
    return { source: toOriginSource(url), placeKey: 'url' };
  }

  return { source: { kind: 'unnamed' }, placeKey: null };
};

const resolvePackageCrate = (params: {
  file: ForeignFile;
  crateName: string;
  namedPackage: NamedPackage;
}): ResolvedCrate =>
{
  const requirement = params.namedPackage.required?.entry.version ?? params.namedPackage.listed?.entry.version ?? null;
  const { source, placeKey } = toPackageCrateSource(params);
  // An entry keeps the keys of its place only, so each place it overrules stays a foreign key.
  const placeKeys = placeKey === null ? ['version'] : ['version', placeKey];
  const pickKeys = (entry: Record<string, unknown>, keys: string[]): Record<string, unknown> =>
  {
    return Object.fromEntries(Object.entries(entry).filter(([key]) => keys.includes(key)));
  };

  return {
    dependency: {
      crateName: params.crateName,
      requirement: requirement,
      range: requirement === null ? null : cargoRattleVersionToRange(requirement),
      source: source,
    },
    packages: params.namedPackage.listed === null
      ? {}
      : { [params.namedPackage.listed.name]: pickKeys(params.namedPackage.listed.entry, placeKeys) },
    requires: params.namedPackage.required === null
      ? {}
      : { [params.namedPackage.required.name]: pickKeys(params.namedPackage.required.entry, placeKeys) },
  };
};

// null for a crate of the library of the toolchain.
const resolveCrate = (params: {
  file: ForeignFile;
  manifest: CargoRattleManifest;
  packages: ReadonlyMap<string, NamedPackage>;
  crateName: string;
}): ResolvedCrate | null =>
{
  const ownCrate = findOwnEntry(params.manifest.crates, params.crateName);
  const namedPackage = findPackageOfCrate(params.packages, params.crateName);

  if (ownCrate === null && namedPackage !== null)
  {
    return resolvePackageCrate({ file: params.file, crateName: params.crateName, namedPackage: namedPackage });
  }

  if (ownCrate === null && isLibraryCrateName(params.crateName))
  {
    return null;
  }

  let source: ForeignDependencySource = { kind: 'unnamed' };

  if (ownCrate !== null)
  {
    source = toForeignPath(ownCrate.path) === params.file.currentFolderPath
      ? { kind: 'same-folder' }
      : toPathSource(params.file.path, ownCrate.path);
  }

  return {
    dependency: { crateName: params.crateName, requirement: null, range: null, source: source },
    packages: {},
    requires: {},
  };
};

// Without the crates of the toolchain.
const resolveDependencies = (params: {
  file: ForeignFile;
  manifest: CargoRattleManifest;
  packages: ReadonlyMap<string, NamedPackage>;
  // The crate whose dependencies these are.
  crateName: string;
}): ResolvedCrate[] =>
{
  const crateNames = findOwnEntry(params.manifest.crates, params.crateName)?.deps ?? [];

  return crateNames
    .map((name) => resolveCrate({ ...params, crateName: name }))
    .filter((crate) => crate !== null);
};

const removeCrates = (input: unknown, crateNames: ReadonlySet<string>): unknown =>
{
  if (typeof input !== 'object' || input === null || !('crates' in input))
  {
    return input;
  }

  const crates = Object.entries(input.crates ?? {}).filter(([name]) => !crateNames.has(name));

  return { ...input, crates: Object.fromEntries(crates) };
};

const listManifestKeys = (params: {
  file: ForeignFile;
  input: unknown;
  manifest: CargoRattleManifest;
  // The crates of the current folder.
  cratesHere: CrateFolder[];
  resolvedCrates: ResolvedCrate[];
}): ForeignKey[] =>
{
  const crateNamesHere = new Set(params.cratesHere.map((crate) => crate.crateName));
  const crateNamesElsewhere = new Set(Object.keys(params.manifest.crates).filter((name) => !crateNamesHere.has(name)));

  return listForeignKeys({
    file: params.file.path,
    // The settings of a crate in another folder belong to its own import.
    input: removeCrates(params.input, crateNamesElsewhere),
    // An entry no dependency rests on is missing here, so it is listed as a whole.
    output: {
      ...params.manifest,
      packages: Object.fromEntries(params.resolvedCrates.flatMap((crate) => Object.entries(crate.packages))),
      requires: Object.fromEntries(params.resolvedCrates.flatMap((crate) => Object.entries(crate.requires))),
    },
    nearKeys: {
      rattle: 'rattle',
      ...buildNearKeys([...crateNamesHere].map((name) => `crates.${name}`), proofNearKeys),
    },
  });
};

export const readCargoRattlePackage = (files: ForeignFiles): BellResult<ForeignPackage> =>
{
  const [file] = files;
  const document = parseForeignDocument(file, cargoRattleSchema);

  if (!document.success)
  {
    return document;
  }

  const rattleToml = readRattleToml(files);

  if (!rattleToml.success)
  {
    return rattleToml;
  }

  const manifest = document.value.value;
  const found = findCrateHere(file, document.value);

  if (!found.success)
  {
    return found;
  }

  const crateName = found.value.crate.crateName;
  const statements = rattleToml.value.statements;
  const takeField = (
    field: 'version' | 'description' | 'license' | 'repository',
  ): ReturnType<typeof takeFirstStatement> =>
  {
    return takeFirstStatement(field, [{ file: file.path, key: field, value: manifest[field] }, statements[field]]);
  };
  const version = takeField('version');
  const description = takeField('description');
  const license = takeField('license');
  const repository = takeField('repository');
  const packages = collectPackagesByCrateName(manifest);
  const crateNames = findOwnEntry(manifest.crates, crateName)?.deps ?? [];
  const resolvedCrates = resolveDependencies({
    file: file,
    manifest: manifest,
    packages: packages,
    crateName: crateName,
  });
  const dependencies = resolvedCrates.map((crate) => crate.dependency);
  const resolvedNames = new Set(dependencies.map((dependency) => dependency.crateName));
  const furtherCratesHere = found.value.otherCrates.filter((crate) => crate.folderPath === file.currentFolderPath);

  return {
    success: true,
    value: {
      tool: 'cargo-rattle',
      crateName: crateName,
      version: version.value,
      description: description.value,
      license: license.value,
      repository: repository.value,
      readme: null,
      keywords: [],
      // The tool goes by the files that stand, and takes a library before a program of the same folder.
      root: { kind: 'sought', paths: crateRootFilePaths },
      dependencies: dependencies,
      libraryCrateNames: crateNames.filter((name) => !resolvedNames.has(name)),
      otherCrates: found.value.otherCrates.map((crate) =>
      {
        return { crateName: crate.crateName, folder: { file: file.path, path: crate.folderPath } };
      }),
      foreignKeys: [
        ...listOtherNames(crateName, [{ file: file.path, key: 'name', value: manifest.name }, statements.name]),
        ...[version, description, license, repository].flatMap((field) => field.overruledKeys),
        ...listManifestKeys({
          file: file,
          input: document.value.input,
          manifest: manifest,
          cratesHere: [found.value.crate, ...furtherCratesHere],
          resolvedCrates: resolvedCrates,
        }),
        ...rattleToml.value.foreignKeys,
      ],
      unreadParts: [],
      decisions: furtherCratesHere.flatMap((crate) =>
      {
        const furtherCrates = resolveDependencies({
          file: file,
          manifest: manifest,
          packages: packages,
          crateName: crate.crateName,
        });

        return listLackedDependencyDecisions({
          crateName: crate.crateName,
          dependencies: furtherCrates.map((furtherCrate) => furtherCrate.dependency),
          packageCrateNames: resolvedNames,
        });
      }),
    },
  };
};
