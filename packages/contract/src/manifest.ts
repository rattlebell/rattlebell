import parseSpdxExpression from 'spdx-expression-parse';
import { z } from 'zod';

import type { PackageName } from './names.ts';
import type { Range, Version } from './versions.ts';

import {
  MANIFEST_DEPENDENCY_MAX_COUNT,
  MANIFEST_DESCRIPTION_MAX_LENGTH,
  MINIMUM_RELEASE_AGE_DEFAULT_HOURS,
} from './limits.ts';
import { findPackageEntry, listPackageEntries, packageNameSchema, scopeSchema } from './names.ts';
import { rattleRevisionSchema } from './toolchains.ts';
import { buildExactRange, rangeSchema, versionSchema } from './versions.ts';

export const MANIFEST_FILE_NAME = 'rattlebell.json';

export const MANIFEST_ROOT_DEFAULT = 'src/lib.rt';

const isSpdxExpression = (text: string): boolean =>
{
  try
  {
    parseSpdxExpression(text);

    return true;
  }
  catch
  {
    return false;
  }
};

// A path inside the package, with forward slashes: it never starts at the root of the disk and never climbs.
const packagePathSchema = z.string().min(1).refine(
  (text) => !text.startsWith('/') && !text.includes('\\') && !text.split('/').includes('..'),
  'not a path inside the package',
);

const pathDependencySchema = z.strictObject({
  // The folder of another package on this machine, relative to the folder of this manifest.
  path: z.string().min(1),
  // The range the package in the folder must satisfy; bell publish packs it in place of the path.
  version: rangeSchema.optional(),
});

export type PathDependency = z.infer<typeof pathDependencySchema>;

// What a publisher declares about the proofs of the crate. The registry shows it as declared and verifies none of it.
const proofDeclarationSchema = z.strictObject({
  proved: z.boolean(),
  unprovedModules: z.array(z.string().min(1)).default([]),
  axioms: z.array(z.string().min(1)).default([]),
});

export type ProofDeclaration = z.infer<typeof proofDeclarationSchema>;

// A package the minimum release age does not hold back: one name, or every package of a scope as `scope__*`.
const releaseAgeExclusionSchema = z.union([
  packageNameSchema,
  z.templateLiteral([scopeSchema, '__*']),
]);

const manifestFields = {
  name: packageNameSchema,
  version: versionSchema,
  description: z.string().min(1).max(MANIFEST_DESCRIPTION_MAX_LENGTH),
  license: z.string().refine(isSpdxExpression, 'not an SPDX license expression'),
  repository: z.url().nullable().default(null),
  keywords: z.array(z.string().min(1)).default([]),
  // The root file of the crate: one package is one crate.
  root: packagePathSchema.default(MANIFEST_ROOT_DEFAULT),
  targets: z.array(z.string().min(1)).default([]),
  proof: proofDeclarationSchema.nullable().default(null),
  // A version younger than this is not installed, unless an exclusion names its package.
  minimumReleaseAgeHours: z.number().int().min(0).default(MINIMUM_RELEASE_AGE_DEFAULT_HOURS),
  minimumReleaseAgeExclude: z.array(releaseAgeExclusionSchema).default([]),
};

// The range the resolver takes for a name in place of every range the graph declares on it. Only the manifest of the
// project counts.
export const overridesSchema = z.record(packageNameSchema, rangeSchema);

export type Overrides = z.infer<typeof overridesSchema>;

// The keys of the manifest that list dependencies.
export const dependencyListNames = ['dependencies', 'unsafeDependencies', 'failedProofDependencies'] as const;

export type DependencyListName = (typeof dependencyListNames)[number];

// rattlebell.json as it stands in a project: a dependency is a range of the registry, or a path for local work.
export const manifestSchema = z.strictObject({
  ...manifestFields,
  // Only the project form knows the key: older bell versions read a published rattlebell.json and refuse an unknown key.
  private: z.boolean().default(false),
  // The pin of the Rattle toolchain the project builds with; only the pin of the root project counts, and like private
  // it never leaves the machine.
  rattle: rattleRevisionSchema.nullable().default(null),
  dependencies: z.record(packageNameSchema, z.union([rangeSchema, pathDependencySchema])).default({}),
  // The dependencies the project builds with although the platform accepted no version of their range. Only the
  // entries of the root manifest waive the platform check; in any other manifest they are plain dependencies. A pack
  // moves them into dependencies.
  unsafeDependencies: z.record(packageNameSchema, rangeSchema).default({}),
  // The exact versions the project builds with although their proof failed at the platform. The entries of the root
  // manifest count alone here too, and a project that holds one is not packed.
  failedProofDependencies: z.record(packageNameSchema, versionSchema).default({}),
  overrides: overridesSchema.default({}),
}).superRefine((manifest, context) =>
{
  const listByName = new Map<string, DependencyListName>();

  for (const listName of dependencyListNames)
  {
    for (const name of Object.keys(manifest[listName]))
    {
      const otherListName = listByName.get(name);

      if (otherListName !== undefined)
      {
        context.addIssue({
          code: 'custom',
          path: [listName, name],
          message: `stands in ${otherListName} too, but a name stands in one list only`,
        });
      }

      listByName.set(name, listName);
    }
  }
});

export type Manifest = z.infer<typeof manifestSchema>;

export type ManifestDependencyLists = Pick<Manifest, DependencyListName>;

// Every dependency of a manifest, the waived ones among them: the crates its crate builds against.
export const getDirectDependencies = (manifest: ManifestDependencyLists): Manifest['dependencies'] =>
{
  const failedProofEntries = listPackageEntries(manifest.failedProofDependencies).map(([name, version]) =>
  {
    return [name, buildExactRange(version)] as const;
  });

  return {
    ...manifest.dependencies,
    ...manifest.unsafeDependencies,
    ...Object.fromEntries(failedProofEntries),
  };
};

export const findDependencyList = (manifest: ManifestDependencyLists, name: PackageName): DependencyListName | null =>
{
  return dependencyListNames.find((listName) => Object.hasOwn(manifest[listName], name)) ?? null;
};

type PlatformWaiverNone = { kind: 'none'; };

type PlatformWaiverUnsafe = { kind: 'unsafe'; };

type PlatformWaiverFailedProof = {
  kind: 'failed-proof';
  // The one version the entry covers.
  version: Version;
};

export type PlatformWaiver = PlatformWaiverNone | PlatformWaiverUnsafe | PlatformWaiverFailedProof;

// Read on the root manifest, whose entries alone waive the platform check.
export const getPlatformWaiver = (manifest: ManifestDependencyLists, name: PackageName): PlatformWaiver =>
{
  const failedProofVersion = findPackageEntry(manifest.failedProofDependencies, name);

  if (failedProofVersion !== null)
  {
    return { kind: 'failed-proof', version: failedProofVersion };
  }

  if (findPackageEntry(manifest.unsafeDependencies, name) !== null)
  {
    return { kind: 'unsafe' };
  }

  return { kind: 'none' };
};

// Read on the root manifest, whose entries alone waive the platform check.
export const isUnsafeDependency = (manifest: Pick<Manifest, 'unsafeDependencies'>, name: PackageName): boolean =>
{
  return findPackageEntry(manifest.unsafeDependencies, name) !== null;
};

// Takes each name out of whichever list holds it.
export const removeManifestDependencies = (manifest: Manifest, names: PackageName[]): Manifest =>
{
  const removedNames = new Set(names);
  const removeNames = <TEntry>(list: Record<PackageName, TEntry>): Record<PackageName, TEntry> =>
  {
    return Object.fromEntries(listPackageEntries(list).filter(([name]) => !removedNames.has(name)));
  };
  // Typed on its own, so the compiler reports a list that is missing here.
  const keptLists: ManifestDependencyLists = {
    dependencies: removeNames(manifest.dependencies),
    unsafeDependencies: removeNames(manifest.unsafeDependencies),
    failedProofDependencies: removeNames(manifest.failedProofDependencies),
  };

  return { ...manifest, ...keptLists };
};

// rattlebell.json as it leaves the machine: every dependency is a range of the registry, so each resolves to an
// immutable version with a hash.
export const publishedManifestSchema = z.strictObject({
  ...manifestFields,
  dependencies: z.record(packageNameSchema, rangeSchema).default({}),
}).refine(
  (manifest) => Object.keys(manifest.dependencies).length <= MANIFEST_DEPENDENCY_MAX_COUNT,
  `more than ${MANIFEST_DEPENDENCY_MAX_COUNT} dependencies`,
).refine(
  (manifest) => !Object.keys(manifest.dependencies).includes(manifest.name),
  'a package cannot depend on itself',
);

export type PublishedManifest = z.infer<typeof publishedManifestSchema>;

// The range the graph takes for a dependency, and the declared range an override replaces in it.
export type EffectiveRange = {
  range: Range;
  // null when no override stands for the name, or when the override equals the declared range.
  overriddenRange: Range | null;
};

export const getEffectiveRange = (params: {
  overrides: Overrides;
  name: PackageName;
  declaredRange: Range;
}): EffectiveRange =>
{
  const override = findPackageEntry(params.overrides, params.name);

  if (override === null || override === params.declaredRange)
  {
    return { range: params.declaredRange, overriddenRange: null };
  }

  return { range: override, overriddenRange: params.declaredRange };
};
