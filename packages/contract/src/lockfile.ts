import { z } from 'zod';

import type { Capability } from './capability-names.ts';
import type { BellError } from './errors.ts';
import type { LockfileFeature } from './feature-support.ts';
import type { PackageName } from './names.ts';
import type { PlannedKey } from './planned-forms.ts';

import { compareCodeUnits } from './code-unit-order.ts';
import { compilerCommitSchema, compilerIdentitySchema, compilerTargetSchema } from './compilers.ts';
import { featureSupport } from './feature-support.ts';
import { formatTextList } from './format-choices.ts';
import { gitObjectIdSchema, gitRefNameSchema, gitRepositoryUrlSchema } from './git-source.ts';
import { buildClosedSchema } from './known-values.ts';
import { toolchainIntegritiesSchema } from './listed-toolchains.ts';
import { LOCKFILE_FILE_NAME } from './lockfile-name.ts';
import { overridesSchema, packagePathSchema } from './manifest.ts';
import { findOwnEntry, packageNameSchema, sortPackageEntries } from './names.ts';
import { chooseForm, findUnsupportedKeysFault } from './planned-forms.ts';
import { UPDATE_FIX } from './site.ts';
import { integritySchema, versionSchema } from './versions.ts';

export { LOCKFILE_FILE_NAME };

// The keys of each schema of this file stand in the order bell writes them in, and what has no order of its own is sorted
// by name, so every machine writes the same bytes for one project.

const lockedDependenciesSchema = z.array(packageNameSchema).transform((names) => names.toSorted(compareCodeUnits));

const lockedRegistryPackageSchema = z.strictObject({
  source: z.literal('registry'),
  version: versionSchema,
  integrity: integritySchema,
  dependencies: lockedDependenciesSchema,
});

const lockedPathPackageSchema = z.strictObject({
  source: z.literal('path'),
  // Relative to the folder of the lockfile.
  path: z.string().min(1),
  dependencies: lockedDependenciesSchema,
});

const lockedGitPackageSchema = z.strictObject({
  source: z.literal('git'),
  git: gitRepositoryUrlSchema,
  // What the manifest asks for, so a frozen install sees offline that it asks for something else now. Absent where the
  // manifest names the commit itself.
  reference: z.union([
    z.strictObject({ tag: gitRefNameSchema }),
    z.strictObject({ branch: gitRefNameSchema }),
  ], { error: 'neither a tag, such as { "tag": "v2.1.0" }, nor a branch, such as { "branch": "main" }' }).optional(),
  commit: gitObjectIdSchema,
  // The folder of the package in the repository; absent for the root.
  folder: packagePathSchema.optional(),
  // A frozen install checks the ranges on the package before its files are on the machine.
  version: versionSchema,
  // The number of the rule the integrity was built by. A bell that packs one commit into other bytes has another number,
  // and locks the entry anew in place of calling the repository tampered with.
  packRule: z.number().int().positive(),
  // Of the tar before its compression, since two releases of zlib compress one tar into other bytes.
  integrity: integritySchema,
  dependencies: lockedDependenciesSchema,
});

const lockedPackageSchema = z.discriminatedUnion('source', [lockedRegistryPackageSchema, lockedPathPackageSchema]);

const format4PackageSchema = chooseForm(featureSupport.gitDependencies, {
  supported: z.discriminatedUnion('source', [...lockedPackageSchema.options, lockedGitPackageSchema]),
  unsupported: lockedPackageSchema,
});

const buildPackageMapSchema = <TEntry extends z.ZodType>(entrySchema: TEntry) =>
{
  return z.record(packageNameSchema, entrySchema).transform(sortPackageEntries);
};

const lockedCompilerToolchainSchema = z.strictObject({
  compiler: buildClosedSchema(compilerIdentitySchema),
  // A frozen install reads no list of the registry, so each hash it checks stands here.
  ...toolchainIntegritiesSchema.shape,
});

export type LockedCompilerToolchain = z.infer<typeof lockedCompilerToolchainSchema>;

// The overrides of the root manifest the packages were resolved under, so a frozen install sees when they changed.
// Present only while the root holds one.
const lockedOverridesSchema = overridesSchema.transform(sortPackageEntries).optional();

const lockfileGraphShape = {
  overrides: lockedOverridesSchema,
  // One entry per crate name of the whole graph, since a build holds each crate name once.
  // The root package of the project has no entry.
  packages: buildPackageMapSchema(lockedPackageSchema),
};

// accepted: somebody agreed that the package has it. absent: the package did not have it. unknown: nobody could settle
// then whether it has it. An absent or an unknown one that turns out present is a gain, which somebody has to accept.
const capabilityStateSchema = z.enum(['accepted', 'unknown', 'absent']);

// What somebody accepted that one package may do.
const capabilityRecordSchema = z.strictObject({
  // Every capability has its state, so a missing one is a damaged file, never one that reads as absent. A new capability
  // takes the next formatVersion, since a bell that knows this one refuses its name.
  states: z.strictObject(
    {
      'any-io': capabilityStateSchema,
      'contract-io': capabilityStateSchema,
      'foreign-code': capabilityStateSchema,
    } satisfies Record<Capability, z.ZodType>,
  ),
  // The digest of the sources and the compiler the states were read from, by which an install without a compiler sees
  // whether they still hold.
  sources: integritySchema,
});

// Apart from the packages, which an install builds anew. The key marks a project that holds its packages to what
// somebody accepted, also while it is empty; a package without a record has nothing accepted. In memory null stands for a
// project without the key, so whatever builds a lockfile has to say what becomes of the records.
const format4CapabilitiesShape = chooseForm(featureSupport.capabilityLock, {
  supported: { capabilities: buildPackageMapSchema(capabilityRecordSchema).nullable().default(null) },
  unsupported: {},
});

const missingCapabilitiesShape = chooseForm(featureSupport.capabilityLock, {
  supported: { capabilities: z.null().default(null) },
  unsupported: {},
});

const format4DocumentSchema = z.strictObject({
  formatVersion: z.literal(4),
  overrides: lockedOverridesSchema,
  packages: buildPackageMapSchema(format4PackageSchema),
  ...format4CapabilitiesShape,
  toolchain: lockedCompilerToolchainSchema.optional(),
  macToolchain: lockedCompilerToolchainSchema.optional(),
});

// rattlebell.lock of bell from 0.9.0 on, from the lowest format up. A project has the lowest format that holds what it
// uses, so a bell that does not know a newer one says to update it, and does not call the file damaged for a key it does
// not know. Format 3 came with the pinned compiler for a Mac, format 4 with git sources and accepted capabilities.
const lockfileDocumentSchema = z.discriminatedUnion('formatVersion', [
  z.strictObject({
    formatVersion: z.literal(2),
    ...lockfileGraphShape,
    ...missingCapabilitiesShape,
    // Present only while the project pins a compiler.
    toolchain: lockedCompilerToolchainSchema.optional(),
    macToolchain: z.undefined().optional(),
  }),
  z.strictObject({
    formatVersion: z.literal(3),
    ...lockfileGraphShape,
    ...missingCapabilitiesShape,
    toolchain: lockedCompilerToolchainSchema,
    // The same compiler for a Mac, which decides nothing about the packages.
    macToolchain: lockedCompilerToolchainSchema,
  }),
  // Format 4 is read once bell acts on one of its two forms.
  ...chooseForm(featureSupport.gitDependencies || featureSupport.capabilityLock, {
    supported: [format4DocumentSchema],
    unsupported: [],
  }),
]);

// The content of a lockfile. The number of its format is a fact of the file, which buildLockfileDocument alone decides.
export const lockfileFormat2Schema = lockfileDocumentSchema.transform((document, context) =>
{
  const { formatVersion, macToolchain, ...content } = document;

  if (macToolchain === undefined)
  {
    // The type names the key here too, so a reader of a lockfile can ask for macToolchain without telling the two apart.
    const contentWithoutMac: typeof content & { macToolchain?: undefined; } = content;

    return contentWithoutMac;
  }

  if (content.toolchain === undefined)
  {
    context.addIssue({
      code: 'custom',
      path: ['macToolchain'],
      message: `stands without a toolchain in the format ${formatVersion}`,
    });

    return z.NEVER;
  }

  return { ...content, toolchain: content.toolchain, macToolchain: macToolchain };
});

export type LockfileFormat2 = z.infer<typeof lockfileFormat2Schema>;

export type LockedPackage = LockfileFormat2['packages'][PackageName];

// What rattlebell.lock holds of a lockfile, in the lowest format that takes it.
export const buildLockfileDocument = (lockfile: LockfileFormat2): Record<string, unknown> =>
{
  for (const documentSchema of lockfileDocumentSchema.options)
  {
    const document = documentSchema.safeParse({
      formatVersion: documentSchema.shape.formatVersion.value,
      ...lockfile,
    });

    if (document.success)
    {
      return Object.fromEntries(Object.entries(document.data).filter(([, value]) => value !== null));
    }
  }

  throw new Error('No format of rattlebell.lock takes the lockfile.');
};

export type LockedRegistryPackage = Extract<LockedPackage, { source: 'registry'; }>;

export const findLockedRegistryPackage = (
  locked: LockfileFormat2 | null,
  name: PackageName,
): LockedRegistryPackage | null =>
{
  if (locked === null)
  {
    return null;
  }

  const entry = findOwnEntry(locked.packages, name);

  if (entry === null || entry.source !== 'registry')
  {
    return null;
  }

  return entry;
};

const anyLockfileFormatSchema = z.object({ formatVersion: z.number().int().positive() });

const readLockfileFormats: number[] = lockfileDocumentSchema.options.map((option) => option.shape.formatVersion.value);

// The places of the keys whose feature this bell may not act on yet, which chooseForm leaves out of the schemas above.
const plannedLockfileKeys: Record<LockfileFeature, PlannedKey> = {
  gitDependencies: { isSupported: featureSupport.gitDependencies, holder: 'packages', key: 'git' },
  capabilityLock: { isSupported: featureSupport.capabilityLock, holder: null, key: 'capabilities' },
};

// The error for a lockfile of a format lockfileFormat2Schema does not read, or with a form of format 4 this bell does not
// act on yet, which says what to run; null leaves the judgment to that schema.
export const findLockfileFormatError = (params: {
  // The content of the file, before any schema parsed it.
  json: unknown;
  filePath: string;
}): BellError | null =>
{
  const lockfile = anyLockfileFormatSchema.safeParse(params.json);

  if (!lockfile.success)
  {
    return null;
  }

  const { formatVersion } = lockfile.data;

  if (readLockfileFormats.includes(formatVersion))
  {
    // One form of format 4 may have come to bell before the other.
    const fault = formatVersion === format4DocumentSchema.shape.formatVersion.value
      ? findUnsupportedKeysFault({
        json: params.json,
        plannedKeys: Object.values(plannedLockfileKeys),
        filePath: params.filePath,
      })
      : null;

    return fault === null ? null : { code: 'invalid-lockfile', message: fault, fix: UPDATE_FIX };
  }

  if (formatVersion > Math.max(...readLockfileFormats))
  {
    const formatsText = formatTextList(readLockfileFormats.map(String));

    return {
      code: 'invalid-lockfile',
      message:
        `${params.filePath} has the format ${formatVersion}, written by a newer bell than this one, which reads the formats ${formatsText}.`,
      fix: UPDATE_FIX,
    };
  }

  return {
    code: 'invalid-lockfile',
    message:
      `${params.filePath} has the format ${formatVersion}, which bell wrote before version 0.9.0 and no longer reads.`,
    fix:
      `Delete ${params.filePath} and run \`bell install --no-frozen-lockfile\` outside CI, then commit the new ${LOCKFILE_FILE_NAME}.`,
  };
};

const lockedToolchainSchema = z.strictObject({
  rattle: compilerCommitSchema,
  target: compilerTargetSchema,
  integrity: integritySchema,
});

/** @deprecated Replaced by lockfileFormat2Schema, whose toolchain names a distribution. */
export const lockfileSchema = z.strictObject({
  formatVersion: z.literal(1),
  // Present only while the project pins a toolchain, so the lockfile of a project without a pin keeps its bytes and
  // still parses in an older bell, which refuses a key it does not know.
  toolchain: lockedToolchainSchema.optional(),
  ...lockfileGraphShape,
});

/** @deprecated Replaced by LockfileFormat2. */
export type Lockfile = z.infer<typeof lockfileSchema>;

/** @deprecated Replaced by LockedCompilerToolchain. */
export type LockedToolchain = z.infer<typeof lockedToolchainSchema>;
