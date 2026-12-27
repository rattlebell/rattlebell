import parseSpdxExpression from 'spdx-expression-parse';
import { z } from 'zod';

import type { BellError } from './errors.ts';
import type { PackageName } from './names.ts';
import type { Range } from './versions.ts';

import { compilerCommitSchema, compilerPinSchema, parseCompilerPin } from './compilers.ts';
import {
  MANIFEST_DEPENDENCY_MAX_COUNT,
  MANIFEST_DESCRIPTION_MAX_LENGTH,
  MINIMUM_RELEASE_AGE_DEFAULT_HOURS,
  MINIMUM_RELEASE_AGE_MAX_HOURS,
  SCRIPT_NAME_MAX_LENGTH,
} from './limits.ts';
import { findOwnEntry, listPackageEntries, packageNameSchema, scopeSchema, scriptNameSchema } from './names.ts';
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
  // The Markdown file the page of the package shows as its README; null stands for README.md at the root, if the
  // archive holds one.
  readme: packagePathSchema.nullable().default(null),
  keywords: z.array(z.string().min(1)).default([]),
  // The root file of the crate: one package is one crate.
  root: packagePathSchema.default(MANIFEST_ROOT_DEFAULT),
  targets: z.array(z.string().min(1)).default([]),
  proof: proofDeclarationSchema.nullable().default(null),
  // A version younger than this is not installed, unless an exclusion names its package.
  minimumReleaseAgeHours: z.number().int().min(0).max(MINIMUM_RELEASE_AGE_MAX_HOURS).default(
    MINIMUM_RELEASE_AGE_DEFAULT_HOURS,
  ),
  minimumReleaseAgeExclude: z.array(releaseAgeExclusionSchema).default([]),
};

// The range the resolver takes for a name in place of every range the graph declares on it. Only the manifest of the
// project counts.
export const overridesSchema = z.record(packageNameSchema, rangeSchema);

export type Overrides = z.infer<typeof overridesSchema>;

// Every control character but the tab, a line break among them, and what makes a person read another command than
// /bin/sh does: the characters that reorder a text on the screen, and the separators only an editor breaks a line at.
const refusedCommandCharacterExpression = /[^\P{Cc}\t]|[\p{Bidi_Control}\u2028\u2029]/u;

// One line for /bin/sh: `bell run` appends the arguments of its call to it, and behind a line break they would follow
// the wrong command.
const scriptCommandSchema = z.string()
  .refine((text) => text.trim() !== '', 'a blank command')
  .refine((text) => !refusedCommandCharacterExpression.test(text), 'not one line without control characters');

const scriptsSchema = z.record(scriptNameSchema, scriptCommandSchema, {
  error: (issue) =>
  {
    return issue.code === 'invalid_key'
      ? `not a script name, which has up to ${SCRIPT_NAME_MAX_LENGTH} characters: letters, digits, -, _, ., and :, with a letter or a digit first`
      : undefined;
  },
});

// The keys of the manifest that list dependencies.
export const dependencyListNames = ['dependencies', 'unsafeDependencies', 'failedProofDependencies'] as const;

export type DependencyListName = (typeof dependencyListNames)[number];

// The lists whose entries in the root manifest waive the platform check.
export type WaivingListName = Exclude<DependencyListName, 'dependencies'>;

const dependencyListsSchema = z.strictObject({
  // A range of the registry, or a path for local work.
  dependencies: z.record(packageNameSchema, z.union([rangeSchema, pathDependencySchema])).default({}),
  // The dependencies the project builds with although the platform accepted no version of their range. Only the
  // entries of the root manifest waive the platform check; in any other manifest they are plain dependencies. A pack
  // moves them into dependencies.
  unsafeDependencies: z.record(packageNameSchema, rangeSchema).default({}),
  // The exact versions the project builds with although their proof failed at the platform. The entries of the root
  // manifest count alone here too, and a project that holds one is not packed.
  failedProofDependencies: z.record(packageNameSchema, versionSchema).default({}),
});

export type ManifestDependencyLists = z.infer<typeof dependencyListsSchema>;

const refuseNameInTwoLists = (lists: ManifestDependencyLists, context: z.RefinementCtx): void =>
{
  const listByName = new Map<string, DependencyListName>();

  for (const listName of dependencyListNames)
  {
    for (const name of Object.keys(lists[listName]))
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
};

// rattlebell.json as it stands in a project of bell from 0.9.0 on. bell saves its keys in the order they stand here.
export const projectManifestSchema = z.strictObject({
  ...manifestFields,
  // Only the project form knows the key: older bell versions read a published rattlebell.json and refuse an
  // unknown key.
  private: z.boolean().default(false),
  // The compiler the project builds with, such as `rattle-foundation@0.1.0-preview.3`; only the pin of the root project
  // counts, and like private it never leaves the machine.
  rattle: compilerPinSchema.nullable().default(null),
  // What `bell run <name>` starts by its name, in the order of the author. Nothing else runs a script, and no script
  // leaves the machine.
  scripts: scriptsSchema.default({}),
  ...dependencyListsSchema.shape,
  overrides: overridesSchema.default({}),
}).superRefine(refuseNameInTwoLists);

export type ProjectManifest = z.infer<typeof projectManifestSchema>;

/** @deprecated Replaced by projectManifestSchema, whose pin names a distribution. */
export const manifestSchema = z.strictObject({
  ...projectManifestSchema.shape,
  rattle: compilerCommitSchema.nullable().default(null),
}).superRefine(refuseNameInTwoLists);

/** @deprecated Replaced by ProjectManifest. */
export type Manifest = z.infer<typeof manifestSchema>;

const manifestPinSchema = z.object({ rattle: z.string() });

// The error for a rattlebell.json whose pin does not parse, such as the bare commit bell read before version 0.9.0. It
// says what to run, which the plain fault of projectManifestSchema does not; null leaves the judgment to that schema.
export const findManifestPinError = (params: {
  // The content of the file, before any schema parsed it.
  json: unknown;
  filePath: string;
}): BellError | null =>
{
  const manifest = manifestPinSchema.safeParse(params.json);

  if (!manifest.success)
  {
    return null;
  }

  const pin = parseCompilerPin(manifest.data.rattle);

  if (pin.success)
  {
    return null;
  }

  return {
    code: 'invalid-manifest',
    message: `${params.filePath} is not a valid manifest: ${pin.error.message}`,
    fix: pin.error.fix,
  };
};

// Every dependency of a manifest, the waived ones among them: the crates its crate builds against.
export const getDirectDependencies = (manifest: ManifestDependencyLists): ManifestDependencyLists['dependencies'] =>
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

// Takes each name out of whichever list holds it.
export const removeManifestDependencies = <TManifest extends ManifestDependencyLists>(
  manifest: TManifest,
  names: PackageName[],
): TManifest =>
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

const publishedDependenciesSchema = z.record(packageNameSchema, rangeSchema).default({});

// rattlebell.json as it leaves the machine: every dependency is a range of the registry, so each resolves to an
// immutable version with a hash.
export const publishedManifestSchema = z.strictObject({
  ...manifestFields,
  dependencies: publishedDependenciesSchema,
}).refine(
  (manifest) => Object.keys(manifest.dependencies).length <= MANIFEST_DEPENDENCY_MAX_COUNT,
  `more than ${MANIFEST_DEPENDENCY_MAX_COUNT} dependencies`,
).refine(
  (manifest) => !Object.keys(manifest.dependencies).includes(manifest.name),
  'a package cannot depend on itself',
);

export type PublishedManifest = z.infer<typeof publishedManifestSchema>;

// The published form as a project reads it from an installed crate. A later release may add a key to it, and nobody can
// edit the file of a published version, so a key this release does not know is dropped, inside proof too. The keys only
// the project form knows take their defaults.
export const installedManifestSchema = z.object({
  ...manifestFields,
  proof: z.object(proofDeclarationSchema.shape).nullable().default(null),
  dependencies: publishedDependenciesSchema,
}).transform((manifest) =>
{
  // Each field above is one of the project form, so this parse only adds the defaults of the others.
  return projectManifestSchema.parse(manifest);
});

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
  const override = findOwnEntry(params.overrides, params.name);

  if (override === null || override === params.declaredRange)
  {
    return { range: params.declaredRange, overriddenRange: null };
  }

  return { range: override, overriddenRange: params.declaredRange };
};
