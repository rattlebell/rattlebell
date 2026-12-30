import type { BellResult } from '@rattlebell/contract/errors';

import { isLibraryCrateName } from '@rattlebell/contract/names';
import { crateRootFileNames, listCrateRootFilePaths } from '@rattlebell/proof-system/source-folders';
import { z } from 'zod';

import type { NearKeys } from './foreign/keys.ts';
import type {
  ForeignDependency,
  ForeignDependencySource,
  ForeignFile,
  ForeignFiles,
  ForeignPackage,
  ManifestKey,
} from './foreign/package.ts';

import { optionalTextSchema, parseForeignDocument } from './foreign/documents.ts';
import { refuseNoCrateHere } from './foreign/folders.ts';
import { buildNearKeys, listForeignKeys } from './foreign/keys.ts';
import { listOtherNames } from './foreign/names.ts';
import { refuseForeignManifest } from './foreign/package.ts';
import { cargoRequirementToRange } from './foreign/ranges.ts';
import { toOriginSource, toPathSource } from './foreign/sources.ts';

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

const policyNearKeys: Record<string, ManifestKey> = {
  cooldown_hours: 'minimumReleaseAgeHours',
  allow_unproved: 'unsafeDependencies',
};

// Maraca takes each key of a policy with a hyphen too.
const hyphenatedPolicyNearKeys = Object.fromEntries(
  Object.entries(policyNearKeys).map(([key, nearKey]) => [key.replaceAll('_', '-'), nearKey]),
);

const nearKeys: NearKeys = {
  'toolchain.rattle': 'rattle',
  ...buildNearKeys(['package', 'seed'], { proved: 'proof' }),
  ...buildNearKeys(['policy', 'audit'], { ...policyNearKeys, ...hyphenatedPolicyNearKeys }),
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
  if (manifest.package !== undefined && manifest.seed !== undefined)
  {
    return refuseForeignManifest({
      file: file.path,
      problem: 'it holds both [package] and [seed], which name one table',
      fix: `Keep one of them in ${file.path}, then run the command again.`,
    });
  }

  const table = manifest.package ?? manifest.seed;
  const crateName = table?.crate_name ?? table?.name ?? null;

  if (table === undefined || crateName === null)
  {
    return refuseForeignManifest({
      file: file.path,
      problem: 'it names no package',
      fix: 'Run the command in the folder of a package, whose file has a name in [package].',
    });
  }

  if (table.kind === 'root')
  {
    return refuseForeignManifest({
      file: file.path,
      problem:
        'its kind is "root", a library of proofs alone, and rattlebell builds no proof library without Rattle code',
      fix: 'Keep the package in Maraca, or move its proofs into a package that has a root file in Rattle.',
    });
  }

  return file.currentFolderPath === ''
    ? { success: true, value: { crateName: crateName, table: table } }
    : refuseNoCrateHere(file, [{ crateName: crateName, folderPath: '' }]);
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
  const crateKind = table.kind === 'lib' ? 'library' : 'program';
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
        paths: [...listCrateRootFilePaths(crateKind), ...crateRootFileNames[crateKind]],
      },
      dependencies: dependencies
        .filter(([name]) => !isLibraryCrateName(name))
        .map(([name, entry]) => buildDependency({ file: file, crateName: name, entry: entry })),
      libraryCrateNames: dependencies.map(([name]) => name).filter(isLibraryCrateName),
      otherCrates: [],
      foreignKeys: [
        ...listOtherNames(crateName, [{
          file: file.path,
          key: manifest.package === undefined ? 'seed.name' : 'package.name',
          // A name with a hyphen that is the crate name itself is no other name.
          value: table.name === crateName ? null : table.name,
        }]),
        ...listForeignKeys({
          file: file.path,
          input: document.value.input,
          output: manifest,
          nearKeys: nearKeys,
        }),
      ],
      unreadParts: [],
      decisions: [],
    },
  };
};
