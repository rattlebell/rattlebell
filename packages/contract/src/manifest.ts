import parseSpdxExpression from 'spdx-expression-parse';
import { z } from 'zod';

import type { BellError } from './errors.ts';
import type { PackageName } from './names.ts';
import type { Range, Version } from './versions.ts';

import { compilerCommitSchema, compilerPinSchema, parseCompilerPin } from './compilers.ts';
import {
  MANIFEST_DEPENDENCY_MAX_COUNT,
  MANIFEST_DESCRIPTION_MAX_LENGTH,
  MINIMUM_RELEASE_AGE_DEFAULT_HOURS,
  MINIMUM_RELEASE_AGE_MAX_HOURS,
  SCRIPT_NAME_MAX_LENGTH,
} from './limits.ts';
import { findOwnEntry, listPackageEntries, packageNameSchema, scopeSchema, scriptNameSchema } from './names.ts';
import { PRODUCTION_ORIGIN } from './site.ts';
import { buildExactRange, rangeSchema, versionSchema } from './versions.ts';
import { WEB_MANIFEST_SCHEMA_PATH } from './web-paths.ts';

export { MANIFEST_FILE_NAME } from './manifest-file-name.ts';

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

// The description of each key below is a passage, word for word, of the section of docs/manifest.md of its top-level
// key, which docs/src/manifest.spec.ts holds.

// A path inside the package, with forward slashes: it never starts at the root of the disk and never climbs.
export const packagePathSchema = z.string().min(1).regex(
  /^(?!\/)(?!(?:[^\\]*\/)?\.\.(?:\/|$))[^\\]*$/u,
  'not a path inside the package',
);

const pathDependencySchema = z.strictObject({
  path: z.string().min(1).meta({
    description:
      'The `path` is the folder of another package on this machine, relative to the folder of this manifest.',
    examples: ['../strings'],
  }),
  version: rangeSchema.optional().meta({
    description:
      'The `version` is a range the package in the folder must satisfy, which `bell publish` publishes in place of the path. A publish refuses a path dependency without a `version`.',
    examples: ['^2.1.0'],
  }),
});

export type PathDependency = z.infer<typeof pathDependencySchema>;

const proofDeclarationSchema = z.strictObject({
  proved: z.boolean().meta({
    description: 'Whether the publisher declares the crate proved, `true` or `false`.',
  }),
  unprovedModules: z.array(z.string().min(1)).default([]).meta({
    description: 'The modules without a proof.',
    examples: [['join']],
  }),
  axioms: z.array(z.string().min(1)).default([]).meta({
    description: 'The axioms the proofs rest on.',
  }),
});

export type ProofDeclaration = z.infer<typeof proofDeclarationSchema>;

// A package the minimum release age does not hold back: one name, or every package of a scope as `scope__*`.
const releaseAgeExclusionSchema = z.union([
  packageNameSchema,
  z.templateLiteral([scopeSchema, '__*']),
]);

// An editor takes any text with a colon in it for a URI, such as git@github.com:acme/file_path, so the pattern asks for a
// scheme. bell itself judges by z.url() alone.
const repositorySchema = z.url().meta({ pattern: '^[A-Za-z][A-Za-z0-9+.-]*:' });

const manifestFields = {
  name: packageNameSchema.meta({
    description:
      'The name of the package, which is also the name of its crate. Write the crate name, such as `acme__file_path` for the package shown as `@acme/file_path`.',
    examples: ['acme__file_path', 'file_path'],
  }),
  version: versionSchema.meta({
    description: 'The version of the package, a semantic version such as `1.2.0`.',
    examples: ['1.2.0'],
  }),
  description: z.string().min(1).max(MANIFEST_DESCRIPTION_MAX_LENGTH).meta({
    description: `A description of the package in at most ${MANIFEST_DESCRIPTION_MAX_LENGTH} characters.`,
    examples: ['Paths of files, parsed and joined without surprises.'],
  }),
  license: z.string().refine(isSpdxExpression, 'not an SPDX license expression').meta({
    description: 'The license of the package as an SPDX expression, such as `MIT` or `MIT OR Apache-2.0`.',
    examples: ['MIT', 'MIT OR Apache-2.0'],
  }),
  repository: repositorySchema.nullable().default(null).meta({
    description: 'The URL of the source repository of the package.',
    examples: ['https://github.com/acme/file_path'],
  }),
  // null stands for README.md at the root, if the archive holds one.
  readme: packagePathSchema.nullable().default(null).meta({
    description:
      'The Markdown file the package page shows as the README, as a path from the root of the package, such as `docs/OVERVIEW.md`.',
    examples: ['docs/OVERVIEW.md'],
  }),
  keywords: z.array(z.string().min(1)).default([]).meta({
    description: 'A list of keywords that help people find the package.',
    examples: [['path', 'file']],
  }),
  root: packagePathSchema.default(MANIFEST_ROOT_DEFAULT).meta({
    description: 'The root file of the main crate, the one named like the package.',
    examples: ['src/lib.rt', 'src/main.rt'],
  }),
  targets: z.array(z.string().min(1)).default([]).meta({
    description: 'A list of targets of the package.',
  }),
  proof: proofDeclarationSchema.nullable().default(null).meta({
    description:
      'What the publisher declares about the proofs of the crate. The website shows it as declared and not verified: the registry checks none of it.',
    examples: [{ proved: false, unprovedModules: ['join'], axioms: [] }],
  }),
  minimumReleaseAgeHours: z.number().int().min(0).max(MINIMUM_RELEASE_AGE_MAX_HOURS).default(
    MINIMUM_RELEASE_AGE_DEFAULT_HOURS,
  ).meta({
    description:
      'The minimum age in hours of a version before it is installed. A version younger than this is not installed, unless `minimumReleaseAgeExclude` names its package.',
  }),
  minimumReleaseAgeExclude: z.array(releaseAgeExclusionSchema).default([]).meta({
    description:
      'The packages the minimum release age does not hold back. Each entry is a package name, or `scope__*` for every package of a scope.',
    examples: [['acme__*']],
  }),
};

// The range the resolver takes for a name in place of every range the graph declares on it. Only the manifest of the
// project counts.
export const overridesSchema = z.record(packageNameSchema, rangeSchema);

export type Overrides = z.infer<typeof overridesSchema>;

// No control character but the tab, so no line break, none of the characters that reorder a text on the screen, and
// none of the separators an editor breaks a line at and /bin/sh does not. It spells out \p{Cc} and \p{Bidi_Control},
// because the regex engines of some editors do not know the name Bidi_Control.
const commandLineExpression =
  /^[^\u0000-\u0008\u000A-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2028\u2029\u2066-\u2069]*$/u;

// One line for /bin/sh: `bell run` appends the arguments of its call to it, and behind a line break they would follow
// the wrong command.
const scriptCommandSchema = z.string()
  .regex(/\S/u, 'a blank command')
  .regex(commandLineExpression, 'not one line without control characters');

const scriptsSchema = z.record(scriptNameSchema, scriptCommandSchema, {
  error: (issue) =>
  {
    return issue.code === 'invalid_key'
      ? `not a script name, which has up to ${SCRIPT_NAME_MAX_LENGTH} characters: letters, digits, -, _, ., and :, with a letter or a digit first`
      : undefined;
  },
});

const dependencyListsSchema = z.strictObject({
  dependencies: z.record(packageNameSchema, z.union([rangeSchema, pathDependencySchema])).default({}).meta({
    description:
      `The dependencies of the package, at most ${MANIFEST_DEPENDENCY_MAX_COUNT} entries. Each key is a package name, and each value is either a semver range of the registry, such as \`"^2.1.0"\`, or a path for local work, such as \`{ "path": "../foo" }\`.`,
    examples: [{ text_utf8: '^2.1.0', acme__strings: { path: '../strings', version: '^2.1.0' } }],
  }),
  // Only the entries of the root manifest waive the platform check; in any other manifest they are plain dependencies. A
  // pack moves them into dependencies.
  unsafeDependencies: z.record(packageNameSchema, rangeSchema).default({}).meta({
    description:
      'The dependencies the project builds with although the platform has not accepted them, or not with the pinned `rattle`, or not together with the other versions of the graph. An entry covers its own package only, and no package above it. Each key is a package name, and each value is a semver range of the registry, such as `"^2.1.0"`, never a path.',
    examples: [{ text_utf8: '^2.1.0' }],
  }),
  // The entries of the root manifest count alone here too, and a project that holds one is not packed.
  failedProofDependencies: z.record(packageNameSchema, versionSchema).default({}).meta({
    description:
      'The dependencies the project builds with although the platform refused their proofs. Each key is a package name, and each value is one exact version, such as `"2.1.0"`, never a range or a path.',
    examples: [{ text_utf8: '2.1.0' }],
  }),
});

export type ManifestDependencyLists = z.infer<typeof dependencyListsSchema>;

// The keys of the manifest that list dependencies.
export const dependencyListNames = dependencyListsSchema.keyof().options;

export type DependencyListName = keyof ManifestDependencyLists;

// The lists whose entries in the root manifest waive the platform check.
export type WaivingListName = Exclude<DependencyListName, 'dependencies'>;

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
  private: z.boolean().default(false).meta({
    description: '`true` marks a package that is never published, such as an application.',
  }),
  // Only the pin of the root project counts, and like private it never leaves the machine.
  rattle: compilerPinSchema.nullable().default(null).meta({
    description:
      'The pin: the release of the Rattle compiler that builds and checks the project, as its distribution and its version joined by `@`, such as `rattle-foundation@0.1.0-preview.3`.',
    examples: ['rattle-foundation@0.1.0-preview.3'],
  }),
  // In the order of the author. Nothing but `bell run` runs a script, and no script leaves the machine.
  scripts: scriptsSchema.default({}).meta({
    description:
      'The scripts of the project: shell commands that `bell run` starts by their names. Each key is the name of a script, and each value its command.',
    examples: [{ 'dev': 'bell run --bin serve -- --port 8000', 'docs:build': 'mkdocs build' }],
  }),
  ...dependencyListsSchema.shape,
  overrides: overridesSchema.default({}).meta({
    description:
      'Ranges that replace the ranges of the graph. Each key is a package name, and each value is a semver range of the registry, such as `"^2.1.0"`.',
    examples: [{ text_utf8: '^2.1.0' }],
  }),
}).superRefine(refuseNameInTwoLists).meta({
  $id: `${PRODUCTION_ORIGIN}${WEB_MANIFEST_SCHEMA_PATH}`,
  title: 'Manifest of a rattlebell package',
  description: 'rattlebell.json, the manifest of a package of the language Rattle, which bell reads.',
});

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

type ManifestAdditionRanges = {
  list: 'dependencies' | 'unsafeDependencies';
  entries: [name: PackageName, range: Range][];
};

type ManifestAdditionFailedProofs = {
  list: 'failedProofDependencies';
  entries: [name: PackageName, version: Version][];
};

// What goes into one list of the manifest, each name once.
export type ManifestAddition = ManifestAdditionRanges | ManifestAdditionFailedProofs;

// A name stands in one of the lists only, so an added dependency leaves the list it stood in.
export const setManifestDependencies = <TManifest extends ManifestDependencyLists>(
  manifest: TManifest,
  addition: ManifestAddition,
): TManifest =>
{
  const cleared = removeManifestDependencies(manifest, addition.entries.map(([name]) => name));

  switch (addition.list)
  {
    case 'dependencies':
      return {
        ...cleared,
        dependencies: { ...cleared.dependencies, ...Object.fromEntries(addition.entries) },
      };
    case 'unsafeDependencies':
      return {
        ...cleared,
        unsafeDependencies: { ...cleared.unsafeDependencies, ...Object.fromEntries(addition.entries) },
      };
    case 'failedProofDependencies':
      return {
        ...cleared,
        failedProofDependencies: { ...cleared.failedProofDependencies, ...Object.fromEntries(addition.entries) },
      };
  }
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
