import type { BellResult } from '@rattlebell/contract/errors';

import { isLibraryCrateName } from '@rattlebell/contract/names';
import { rootFilePathsByKind } from '@rattlebell/contract/rattle-manifest';
import { z } from 'zod';

import type { NearKeys } from './foreign/keys.ts';
import type {
  ForeignDependency,
  ForeignDependencySource,
  ForeignFile,
  ForeignFiles,
  ForeignPackage,
} from './foreign/package.ts';

import { parseForeignDocument } from './foreign/documents.ts';
import { buildNoCrateHereError } from './foreign/folders.ts';
import { listForeignKeys } from './foreign/keys.ts';
import { buildInvalidForeignManifestError } from './foreign/package.ts';
import { cargoRequirementToRange } from './foreign/ranges.ts';
import { toOriginSource, toPathSource } from './foreign/sources.ts';
import { optionalTextSchema } from './rattle-toml.ts';

const packageSchema = z.object({
  name: optionalTextSchema,
  crate_name: optionalTextSchema,
  root: optionalTextSchema,
  version: optionalTextSchema,
  kind: z.enum(['lib', 'bin', 'root']).default('lib'),
  description: optionalTextSchema,
  license: optionalTextSchema,
  repository: optionalTextSchema,
  readme: optionalTextSchema,
  keywords: z.array(z.string()).default([]),
});

const dependencyTableSchema = z.object({
  version: z.string().optional(),
  path: z.string().optional(),
  git: z.string().optional(),
  registry: z.string().optional(),
});

type DependencyTable = z.infer<typeof dependencyTableSchema>;

// Maraca takes the first place a table names, in this order, so a further one is a key bell takes no value of.
const removeOverruledPlaces = ({ path, git, registry, ...rest }: DependencyTable): DependencyTable =>
{
  if (path !== undefined)
  {
    return { ...rest, path: path };
  }

  if (git !== undefined)
  {
    return { ...rest, git: git };
  }

  return registry === undefined ? rest : { ...rest, registry: registry };
};

const dependencySchema = z.union([z.string(), dependencyTableSchema.transform(removeOverruledPlaces)]);

const maracaSchema = z.object({
  // Maraca takes both names for one table.
  package: packageSchema.optional(),
  seed: packageSchema.optional(),
  dependencies: z.record(z.string(), dependencySchema).default({}),
  // Named for the keys in them, each of which is left to the user.
  toolchain: z.object({}).optional(),
  policy: z.object({}).optional(),
  audit: z.object({}).optional(),
});

const nearKeys: NearKeys = {
  'package.proved': 'proof',
  'seed.proved': 'proof',
  'toolchain.rattle': 'rattle',
  'policy.cooldown_hours': 'minimumReleaseAgeHours',
  'policy.cooldown-hours': 'minimumReleaseAgeHours',
  'policy.allow_unproved': 'unsafeDependencies',
  'policy.allow-unproved': 'unsafeDependencies',
  'audit.cooldown_hours': 'minimumReleaseAgeHours',
  'audit.cooldown-hours': 'minimumReleaseAgeHours',
  'audit.allow_unproved': 'unsafeDependencies',
  'audit.allow-unproved': 'unsafeDependencies',
};

const toDependencySource = (file: ForeignFile, table: DependencyTable): ForeignDependencySource =>
{
  if (table.path !== undefined)
  {
    return toPathSource(file.path, table.path);
  }

  const origin = table.git ?? table.registry;

  return origin === undefined ? { kind: 'unnamed' } : toOriginSource(origin);
};

const buildDependency = (params: {
  file: ForeignFile;
  crateName: string;
  entry: z.infer<typeof dependencySchema>;
}): ForeignDependency =>
{
  const table = typeof params.entry === 'string' ? { version: params.entry } : params.entry;

  return {
    crateName: params.crateName,
    requirement: table.version ?? null,
    range: table.version === undefined ? null : cargoRequirementToRange(table.version),
    source: toDependencySource(params.file, table),
  };
};

type MaracaCrate = {
  crateName: string;
  table: z.infer<typeof packageSchema>;
};

const findCrate = (file: ForeignFile, manifest: z.infer<typeof maracaSchema>): BellResult<MaracaCrate> =>
{
  const refuse = (problem: string, fix: string): BellResult<MaracaCrate> =>
  {
    return {
      success: false,
      error: buildInvalidForeignManifestError({ file: file.path, problem: problem, fix: fix }),
    };
  };

  if (manifest.package !== undefined && manifest.seed !== undefined)
  {
    return refuse(
      'it holds both [package] and [seed], which name one table',
      `Keep one of them in ${file.path}, then run the command again.`,
    );
  }

  const table = manifest.package ?? manifest.seed;
  const crateName = table?.crate_name ?? table?.name ?? null;

  if (table === undefined || crateName === null)
  {
    return refuse(
      'it names no package',
      'Run the command in the folder of a package, whose file has a name in [package].',
    );
  }

  if (table.kind === 'root')
  {
    return refuse(
      'its kind is "root", a library of proofs alone, and rattlebell builds no proof library without Rattle code',
      'Keep the package in Maraca, or move its proofs into a package that has a root file in Rattle.',
    );
  }

  return file.currentFolderPath === ''
    ? { success: true, value: { crateName: crateName, table: table } }
    : { success: false, error: buildNoCrateHereError(file, [{ crateName: crateName, folderPath: '' }]) };
};

export const readMaracaPackage = (files: ForeignFiles): BellResult<ForeignPackage> =>
{
  const [file] = files;
  const document = parseForeignDocument(file, maracaSchema);

  if (!document.success)
  {
    return document;
  }

  const manifest = document.value.value;
  const crate = findCrate(file, manifest);

  if (!crate.success)
  {
    return crate;
  }

  const { crateName, table } = crate.value;
  const dependencies = Object.entries(manifest.dependencies);

  return {
    success: true,
    value: {
      tool: 'maraca',
      crateName: crateName,
      version: table.version,
      description: table.description,
      license: table.license,
      repository: table.repository,
      readme: table.readme,
      keywords: table.keywords,
      root: table.root !== null ? { kind: 'named', path: table.root } : {
        kind: 'sought',
        paths: table.kind === 'lib'
          ? [...rootFilePathsByKind.library, 'lib.rt', 'lib.rs']
          : [...rootFilePathsByKind.program, 'main.rt', 'main.rs'],
      },
      dependencies: dependencies
        .filter(([name]) => !isLibraryCrateName(name))
        .map(([name, entry]) => buildDependency({ file: file, crateName: name, entry: entry })),
      libraryCrateNames: dependencies.map(([name]) => name).filter(isLibraryCrateName),
      otherCrates: [],
      foreignKeys: listForeignKeys({
        file: file.path,
        input: document.value.input,
        output: manifest,
        nearKeys: nearKeys,
      }),
      unreadParts: [],
      decisions: [],
    },
  };
};
