import type { BellResult } from '@rattlebell/contract/errors';

import { findOwnEntry, isLibraryCrateName } from '@rattlebell/contract/names';
import { rootFilePathsByKind } from '@rattlebell/contract/rattle-manifest';
import { z } from 'zod';

import type { CrateFolder } from './foreign/folders.ts';
import type { NearKeys } from './foreign/keys.ts';
import type {
  ForeignDependency,
  ForeignDependencySource,
  ForeignFile,
  ForeignFiles,
  ForeignKey,
  ForeignPackage,
} from './foreign/package.ts';

import { quoteShortLine } from '../resolve/foreign-text.ts';
import { parseForeignDocument } from './foreign/documents.ts';
import { buildNoCrateHereError, toForeignFolderPath } from './foreign/folders.ts';
import { listForeignKeys, takeFirstStatement } from './foreign/keys.ts';
import { formatCrateList, listOtherNames, toCrateName } from './foreign/names.ts';
import { buildInvalidForeignManifestError } from './foreign/package.ts';
import { cargoRattleVersionToRange } from './foreign/ranges.ts';
import { toOriginSource, toPathSource } from './foreign/sources.ts';
import { optionalTextSchema, readRattleToml } from './rattle-toml.ts';

const isFolderInPackage = (text: string): boolean =>
{
  const folderPath = toForeignFolderPath(text);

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
  crates: z.record(z.string(), crateSchema).default({}),
  packages: z.record(z.string(), listedPackageSchema).default({}),
  requires: z.record(z.string(), requirementSchema).default({}),
});

type CargoRattleManifest = z.infer<typeof cargoRattleSchema>;

// Maraca reads the last three from a Rattle.json too.
const manifestNearKeys: NearKeys = {
  rattle: 'rattle',
  description: 'description',
  license: 'license',
  repository: 'repository',
};

const crateNearKeys: NearKeys = { proved: 'proof', unproved: 'proof', axioms: 'proof' };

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
    return { crateName: name, folderPath: toForeignFolderPath(crate.path) ?? '' };
  });

  const [firstCrate, ...furtherCrates] = crates;

  if (firstCrate === undefined)
  {
    return {
      success: false,
      error: buildInvalidForeignManifestError({ file: file.path, ...findNoCrateError(file, document) }),
    };
  }

  const cratesHere = crates.filter((crate) => crate.folderPath === file.currentFolderPath);
  const ownCrateName = toCrateName(document.value.name ?? '');
  const crate = cratesHere.find((crateHere) => crateHere.crateName === ownCrateName) ?? cratesHere[0];

  if (crate === undefined)
  {
    return { success: false, error: buildNoCrateHereError(file, [firstCrate, ...furtherCrates]) };
  }

  if (cratesHere.length > 1 && crate.crateName !== ownCrateName)
  {
    return {
      success: false,
      error: buildInvalidForeignManifestError({
        file: file.path,
        problem: `the current folder holds several of its crates, which are ${
          formatCrateList(cratesHere.map((crateHere) => quoteShortLine(crateHere.crateName)))
        }`,
        fix: 'Move each of them into a folder of its own, then run the command again.',
      }),
    };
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

const resolvePackageCrate = (params: {
  file: ForeignFile;
  crateName: string;
  namedPackage: NamedPackage;
}): ResolvedCrate =>
{
  const { listed, required } = params.namedPackage;
  const requirement = required?.entry.version ?? listed?.entry.version ?? null;
  const path = listed?.entry.path;
  const from = required?.entry.from;
  const origin = from ?? listed?.entry.url;
  const originSource: ForeignDependencySource = origin === undefined ? { kind: 'unnamed' } : toOriginSource(origin);
  const listedKeys = path === undefined && from === undefined ? ['version', 'url'] : ['version', 'path'];
  const requiredKeys = path === undefined ? ['version', 'from'] : ['version'];
  const pickKeys = (entry: Record<string, unknown>, keys: string[]): Record<string, unknown> =>
  {
    return Object.fromEntries(Object.entries(entry).filter(([key]) => keys.includes(key)));
  };

  return {
    dependency: {
      crateName: params.crateName,
      requirement: requirement,
      range: requirement === null ? null : cargoRattleVersionToRange(requirement),
      source: path === undefined ? originSource : toPathSource(params.file.path, path),
    },
    packages: listed === null ? {} : { [listed.name]: pickKeys(listed.entry, listedKeys) },
    requires: required === null ? {} : { [required.name]: pickKeys(required.entry, requiredKeys) },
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
    source = toForeignFolderPath(ownCrate.path) === params.file.currentFolderPath
      ? { kind: 'same-folder' }
      : toPathSource(params.file.path, ownCrate.path);
  }

  return {
    dependency: { crateName: params.crateName, requirement: null, range: null, source: source },
    packages: {},
    requires: {},
  };
};

const listManifestKeys = (params: {
  file: ForeignFile;
  input: unknown;
  manifest: CargoRattleManifest;
  crateName: string;
  resolvedCrates: ResolvedCrate[];
}): ForeignKey[] =>
{
  const cratePath = `crates.${params.crateName}.`;
  const nearKeys = Object.fromEntries(
    Object.entries(crateNearKeys).map(([key, nearKey]) => [`${cratePath}${key}`, nearKey]),
  );

  return listForeignKeys({
    file: params.file.path,
    input: params.input,
    // An entry no dependency rests on is missing here, so it is listed as a whole.
    output: {
      ...params.manifest,
      packages: Object.fromEntries(params.resolvedCrates.flatMap((crate) => Object.entries(crate.packages))),
      requires: Object.fromEntries(params.resolvedCrates.flatMap((crate) => Object.entries(crate.requires))),
    },
    nearKeys: { ...manifestNearKeys, ...nearKeys },
  })
    // The settings of another crate belong to its own import.
    .filter((foreignKey) => !foreignKey.key.startsWith('crates.') || foreignKey.key.startsWith(cratePath));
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
  const version = takeFirstStatement('version', [
    { file: file.path, key: 'version', value: manifest.version },
    statements.version,
  ]);
  const packages = collectPackagesByCrateName(manifest);
  const crateNames = findOwnEntry(manifest.crates, crateName)?.deps ?? [];
  const resolvedCrates = crateNames
    .map((name) => resolveCrate({ file: file, manifest: manifest, packages: packages, crateName: name }))
    .filter((crate) => crate !== null);
  const resolvedNames = new Set(resolvedCrates.map((crate) => crate.dependency.crateName));

  return {
    success: true,
    value: {
      tool: 'cargo-rattle',
      crateName: crateName,
      version: version.value,
      description: statements.description.value,
      license: statements.license.value,
      repository: statements.repository.value,
      readme: null,
      keywords: [],
      // The tool goes by the files that stand, and takes a library before a program of the same folder.
      root: { kind: 'sought', paths: [...rootFilePathsByKind.library, ...rootFilePathsByKind.program] },
      dependencies: resolvedCrates.map((crate) => crate.dependency),
      libraryCrateNames: crateNames.filter((name) => !resolvedNames.has(name)),
      otherCrates: found.value.otherCrates.map((crate) =>
      {
        return { crateName: crate.crateName, folder: { file: file.path, path: crate.folderPath } };
      }),
      foreignKeys: [
        ...listOtherNames(crateName, [{ file: file.path, key: 'name', value: manifest.name }, statements.name]),
        ...version.overruledKeys,
        ...listManifestKeys({
          file: file,
          input: document.value.input,
          manifest: manifest,
          crateName: crateName,
          resolvedCrates: resolvedCrates,
        }),
        ...rattleToml.value.foreignKeys,
      ],
      unreadParts: [],
      decisions: [],
    },
  };
};
