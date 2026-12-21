import parseSpdxExpression from 'spdx-expression-parse';
import { z } from 'zod';

import type { PackageName } from './names.ts';
import type { Range } from './versions.ts';

import {
  MANIFEST_DEPENDENCY_MAX_COUNT,
  MANIFEST_DESCRIPTION_MAX_LENGTH,
  MINIMUM_RELEASE_AGE_DEFAULT_HOURS,
} from './limits.ts';
import { findPackageEntry, listPackageEntries, packageNameSchema, scopeSchema } from './names.ts';
import { rattleRevisionSchema } from './toolchains.ts';
import { rangeSchema, versionSchema } from './versions.ts';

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
  overrides: overridesSchema.default({}),
}).refine(
  (manifest) => !Object.keys(manifest.unsafeDependencies).some((name) => Object.hasOwn(manifest.dependencies, name)),
  { error: 'a name stands in dependencies or in unsafeDependencies, not in both', path: ['unsafeDependencies'] },
);

export type Manifest = z.infer<typeof manifestSchema>;

// Every dependency of a manifest, the unsafe ones among them: the crates its crate builds against.
export const getDirectDependencies = (manifest: Manifest): Manifest['dependencies'] =>
{
  return { ...manifest.dependencies, ...manifest.unsafeDependencies };
};

// Read on the root manifest, whose entries alone waive the platform check.
export const isUnsafeDependency = (manifest: Pick<Manifest, 'unsafeDependencies'>, name: PackageName): boolean =>
{
  return findPackageEntry(manifest.unsafeDependencies, name) !== null;
};

// Takes each name out of whichever of the two lists holds it.
export const removeManifestDependencies = (manifest: Manifest, names: PackageName[]): Manifest =>
{
  const removedNames = new Set(names);
  const isKeptEntry = (entry: [PackageName, unknown]): boolean =>
  {
    return !removedNames.has(entry[0]);
  };

  return {
    ...manifest,
    dependencies: Object.fromEntries(listPackageEntries(manifest.dependencies).filter(isKeptEntry)),
    unsafeDependencies: Object.fromEntries(listPackageEntries(manifest.unsafeDependencies).filter(isKeptEntry)),
  };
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
