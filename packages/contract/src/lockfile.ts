import { z } from 'zod';

import type { BellError } from './errors.ts';
import type { PackageName } from './names.ts';

import { compilerCommitSchema, compilerIdentitySchema, compilerTargetSchema } from './compilers.ts';
import { buildClosedSchema } from './known-values.ts';
import { toolchainIntegritiesSchema } from './listed-toolchains.ts';
import { LOCKFILE_FILE_NAME } from './lockfile-name.ts';
import { overridesSchema } from './manifest.ts';
import { findOwnEntry, packageNameSchema } from './names.ts';
import { UPDATE_FIX } from './site.ts';
import { integritySchema, versionSchema } from './versions.ts';

export { LOCKFILE_FILE_NAME };

const lockedRegistryPackageSchema = z.strictObject({
  source: z.literal('registry'),
  version: versionSchema,
  integrity: integritySchema,
  dependencies: z.array(packageNameSchema),
});

const lockedPathPackageSchema = z.strictObject({
  source: z.literal('path'),
  // Relative to the folder of the lockfile.
  path: z.string().min(1),
  dependencies: z.array(packageNameSchema),
});

// One entry per crate name of the whole graph, since a build holds each crate name once.
// The root package of the project has no entry.
const lockedPackagesSchema = z.record(
  packageNameSchema,
  z.discriminatedUnion('source', [lockedRegistryPackageSchema, lockedPathPackageSchema]),
);

type LockedPackages = z.infer<typeof lockedPackagesSchema>;

export type LockedPackage = LockedPackages[keyof LockedPackages];

export const lockedCompilerToolchainSchema = z.strictObject({
  compiler: buildClosedSchema(compilerIdentitySchema),
  // A frozen install reads no list of the registry, so each hash it checks stands here.
  ...toolchainIntegritiesSchema.shape,
});

export type LockedCompilerToolchain = z.infer<typeof lockedCompilerToolchainSchema>;

const lockfileGraphShape = {
  // The overrides of the root manifest the packages were resolved under, so a frozen install sees when they changed.
  // Present only while the root holds one.
  overrides: overridesSchema.optional(),
  packages: lockedPackagesSchema,
};

const LOCKFILE_FORMAT_VERSION = 2;
const MAC_LOCKFILE_FORMAT_VERSION = 3;

// rattlebell.lock of bell from 0.9.0 on. It has format 3 while the project holds the pinned compiler for a Mac too, so a
// bell that reads format 2 alone says to update it, and does not call the file damaged for a key it does not know.
export const lockfileFormat2Schema = z.discriminatedUnion('formatVersion', [
  z.strictObject({
    formatVersion: z.literal(LOCKFILE_FORMAT_VERSION),
    // Present only while the project pins a compiler.
    toolchain: lockedCompilerToolchainSchema.optional(),
    macToolchain: z.undefined().optional(),
    ...lockfileGraphShape,
  }),
  z.strictObject({
    formatVersion: z.literal(MAC_LOCKFILE_FORMAT_VERSION),
    toolchain: lockedCompilerToolchainSchema,
    // The same compiler for a Mac, which decides nothing about the packages.
    macToolchain: lockedCompilerToolchainSchema,
    ...lockfileGraphShape,
  }),
]);

export type LockfileFormat2 = z.infer<typeof lockfileFormat2Schema>;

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

// The error for a lockfile of another format than lockfileFormat2Schema reads, which says what to run; null leaves the
// judgment to that schema.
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

  if (formatVersion === LOCKFILE_FORMAT_VERSION || formatVersion === MAC_LOCKFILE_FORMAT_VERSION)
  {
    return null;
  }

  if (formatVersion > MAC_LOCKFILE_FORMAT_VERSION)
  {
    return {
      code: 'invalid-lockfile',
      message:
        `${params.filePath} has the format ${formatVersion}, written by a newer bell than this one, which reads the formats ${LOCKFILE_FORMAT_VERSION} and ${MAC_LOCKFILE_FORMAT_VERSION}.`,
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
