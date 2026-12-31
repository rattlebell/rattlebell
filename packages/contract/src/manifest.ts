import parseSpdxExpression from 'spdx-expression-parse';
import { z } from 'zod';

import type { BellError } from './errors.ts';
import type { Feature } from './feature-support.ts';
import type { PackageName } from './names.ts';
import type { PlannedKey } from './planned-forms.ts';
import type { Range, Version } from './versions.ts';

import { capabilitySchema } from './capabilities.ts';
import { compilerCommitSchema, compilerPinSchema, parseCompilerPin } from './compilers.ts';
import { featureSupport } from './feature-support.ts';
import { formatChoices } from './format-choices.ts';
import { gitObjectIdSchema, gitRefNameSchema, gitRepositoryUrlSchema } from './git-source.ts';
import {
  MANIFEST_DEPENDENCY_MAX_COUNT,
  MANIFEST_DESCRIPTION_MAX_LENGTH,
  MINIMUM_RELEASE_AGE_DEFAULT_HOURS,
  MINIMUM_RELEASE_AGE_MAX_HOURS,
  SCRIPT_NAME_MAX_LENGTH,
} from './limits.ts';
import { findOwnEntry, listPackageEntries, packageNameSchema, scopeSchema, scriptNameSchema } from './names.ts';
import { chooseForm, findUnsupportedKeysFault } from './planned-forms.ts';
import { PRODUCTION_ORIGIN, UPDATE_FIX } from './site.ts';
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

const rangeOrPathSchema = z.union([rangeSchema, pathDependencySchema], {
  error: 'neither a range, such as "^2.1.0", nor a path, such as { "path": "../foo" }',
});

const gitRepositoryField = gitRepositoryUrlSchema.meta({
  description:
    'The `git` is the URL of the git repository that holds the package, over `https://` or `ssh://`, and never with a password.',
  examples: ['https://github.com/acme/strings', 'ssh://git@github.com/acme/strings.git'],
});

const gitPackageFields = {
  folder: packagePathSchema.optional().meta({
    description:
      'The `folder` is the folder of the package in the repository. Leave it out for a package at the root of its repository.',
    examples: ['crates/strings'],
  }),
  version: rangeSchema.optional().meta({
    description:
      'The `version` is a range the package in the repository must satisfy, which `bell publish` publishes in place of the repository. A publish refuses a git dependency without a `version`.',
    examples: ['^2.1.0'],
  }),
};

// Exactly one of a tag, a branch, and a commit. Without any, the default branch of the repository would count, which its
// owner can change with no trace in the manifest.
const gitDependencySchema = z.union([
  z.strictObject({
    git: gitRepositoryField,
    tag: gitRefNameSchema.meta({
      description: 'The `tag` is the tag whose commit the project builds with.',
      examples: ['v2.1.0'],
    }),
    ...gitPackageFields,
  }),
  z.strictObject({
    git: gitRepositoryField,
    branch: gitRefNameSchema.meta({
      description: 'The `branch` is the branch the project follows. The lockfile holds the commit it builds with.',
      examples: ['main'],
    }),
    ...gitPackageFields,
  }),
  z.strictObject({
    git: gitRepositoryField,
    commit: gitObjectIdSchema.meta({
      description: 'The `commit` is the full id of the commit the project builds with.',
      examples: ['0123456789abcdef0123456789abcdef01234567'],
    }),
    ...gitPackageFields,
  }),
]);

export type GitDependency = z.infer<typeof gitDependencySchema>;

const rangeOrGitSchema = z.union([rangeSchema, ...gitDependencySchema.options], {
  error:
    'neither a range, such as "^2.1.0", nor a git repository with one of "tag", "branch", and "commit", such as { "git": "https://github.com/acme/strings", "tag": "v2.1.0" }',
});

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

// One package by its name, or every package of a scope as `scope__*`.
const packageSelectionSchema = z.union([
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
  minimumReleaseAgeExclude: z.array(packageSelectionSchema).default([]).meta({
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

const devDependenciesSchema = z.record(packageNameSchema, rangeOrPathSchema).default({}).meta({
  description:
    'The dependencies only the tests of the package need, which `bell test` builds with. Each key is a package name, and each value is a semver range of the registry or a path, as in `dependencies`. They are never published, so a project that depends on the package never sees them.',
  examples: [{ text_utf8: '^2.1.0', acme__samples: { path: '../samples' } }],
});

// Only the entries of the root manifest waive the platform check; in any other manifest they are plain dependencies. A
// pack moves them into dependencies.
const unsafeDependenciesSchema = chooseForm(featureSupport.gitDependencies, {
  supported: z.record(packageNameSchema, rangeOrGitSchema).default({}).meta({
    description:
      'The dependencies the project builds with although the platform has not accepted them, or not with the pinned `rattle`, or not together with the other versions of the graph. An entry covers its own package only, and no package above it. Each key is a package name, and each value is either a semver range of the registry, such as `"^2.1.0"`, or a git repository, such as `{ "git": "https://github.com/acme/strings", "tag": "v2.1.0" }`, never a path.',
    examples: [{
      text_utf8: '^2.1.0',
      acme__strings: { git: 'https://github.com/acme/strings', tag: 'v2.1.0', version: '^2.1.0' },
    }],
  }),
  unsupported: z.record(packageNameSchema, rangeSchema).default({}).meta({
    description:
      'The dependencies the project builds with although the platform has not accepted them, or not with the pinned `rattle`, or not together with the other versions of the graph. An entry covers its own package only, and no package above it. Each key is a package name, and each value is a semver range of the registry, such as `"^2.1.0"`, never a path.',
    examples: [{ text_utf8: '^2.1.0' }],
  }),
});

const dependencyListsSchema = z.strictObject({
  dependencies: z.record(packageNameSchema, rangeOrPathSchema).default({}).meta({
    description:
      `The dependencies of the package, at most ${MANIFEST_DEPENDENCY_MAX_COUNT} entries. Each key is a package name, and each value is either a semver range of the registry, such as \`"^2.1.0"\`, or a path for local work, such as \`{ "path": "../foo" }\`.`,
    examples: [{ text_utf8: '^2.1.0', acme__strings: { path: '../strings', version: '^2.1.0' } }],
  }),
  ...chooseForm(featureSupport.devDependencies, {
    supported: { devDependencies: devDependenciesSchema },
    unsupported: {},
  }),
  unsafeDependencies: unsafeDependenciesSchema,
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
export type WaivingListName = 'unsafeDependencies' | 'failedProofDependencies';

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

// What a package needs trust for: what it may do to the machine, or that no proof stands behind it. A new kind is one more
// name here, and a bell that does not know it refuses it, so none passes over a limit.
const trustKindSchema = z.enum([...capabilitySchema.options, 'unproved']);

const trustBudgetSchema = z.partialRecord(trustKindSchema, z.array(packageSelectionSchema)).default({}).meta({
  description: `The trust the project gives its packages. Each key is a kind of trust, ${
    formatChoices(trustKindSchema.options.map((kind) => `\`${kind}\``))
  }, and each value lists the packages that may have it, by name or as \`scope__*\` for every package of a scope. An empty list allows no package, and a kind that is left out sets no limit. Only the manifest of the project itself counts.`,
  examples: [{ 'any-io': ['acme__http'], 'foreign-code': [], 'unproved': ['acme__*'] }],
});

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
  ...chooseForm(featureSupport.trustBudget, { supported: { trustBudget: trustBudgetSchema }, unsupported: {} }),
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

// The places of the keys whose feature this bell may not act on yet, which chooseForm leaves out of the schemas above.
const plannedManifestKeys: Record<Exclude<Feature, 'capabilityLock'>, PlannedKey> = {
  devDependencies: { isSupported: featureSupport.devDependencies, holder: null, key: 'devDependencies' },
  gitDependencies: { isSupported: featureSupport.gitDependencies, holder: 'unsafeDependencies', key: 'git' },
  trustBudget: { isSupported: featureSupport.trustBudget, holder: null, key: 'trustBudget' },
};

// The error for a rattlebell.json that holds a form this bell does not act on yet; null leaves the judgment to
// projectManifestSchema, which refuses such a form too, as an unknown key.
export const findUnsupportedManifestError = (params: {
  // The content of the file, before any schema parsed it.
  json: unknown;
  filePath: string;
}): BellError | null =>
{
  const fault = findUnsupportedKeysFault({
    json: params.json,
    plannedKeys: Object.values(plannedManifestKeys),
    filePath: params.filePath,
  });

  return fault === null ? null : {
    code: 'invalid-manifest',
    message: fault,
    fix:
      `${UPDATE_FIX} If the newest version does not support it either, remove it from ${params.filePath} until one does.`,
  };
};

// What the lists hold of a package the crate builds against; the exact version of a failed proof stands as its range.
export type DirectDependency = ManifestDependencyLists['dependencies' | 'unsafeDependencies'][PackageName];

// Every dependency of a manifest, the waived ones among them: the crates its crate builds against.
export const getDirectDependencies = (manifest: ManifestDependencyLists): Record<PackageName, DirectDependency> =>
{
  const failedProofEntries = listPackageEntries(manifest.failedProofDependencies)
    .map(([name, version]): [PackageName, DirectDependency] => [name, buildExactRange(version)]);

  return {
    ...manifest.dependencies,
    ...manifest.unsafeDependencies,
    ...Object.fromEntries(failedProofEntries),
  };
};

// The range a published manifest names for the dependency; null for one from another source than the registry that names
// none beside it.
export const findPublishedRange = (dependency: DirectDependency): Range | null =>
{
  return typeof dependency === 'string' ? dependency : dependency.version ?? null;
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
