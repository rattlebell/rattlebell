import { z } from 'zod';

import { overridesSchema } from './manifest.ts';
import { packageNameSchema } from './names.ts';
import {
  rattleRevisionSchema,
  testedToolchainTargetSchema,
  toolchainPortSchema,
  toolchainTargetSchema,
} from './toolchains.ts';
import { integritySchema, versionSchema } from './versions.ts';

export const LOCKFILE_FILE_NAME = 'rattlebell.lock';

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

const lockedToolchainSchema = z.strictObject({
  rattle: rattleRevisionSchema,
  target: toolchainTargetSchema,
  integrity: integritySchema,
});

const lockedTestedToolchainSchema = z.strictObject({
  rattle: rattleRevisionSchema,
  target: testedToolchainTargetSchema,
  integrity: integritySchema,
  // Locked too, so a review of the lockfile sees whose code builds the project, and a build reads no index for it.
  port: z.strictObject(toolchainPortSchema.shape),
});

// One entry per crate name of the whole graph, since a build holds each crate name once.
// The root package of the project has no entry.
export const lockfileSchema = z.strictObject({
  formatVersion: z.literal(1),
  // Present only while the project pins a toolchain, so the lockfile of a project without a pin keeps its bytes and
  // still parses in an older bell, which refuses a key it does not know.
  toolchain: lockedToolchainSchema.optional(),
  // Present only once the project opted in to a tested toolchain. It stands beside `toolchain` and never in its place, so
  // what the verified toolchain locks keeps its meaning.
  testedToolchain: lockedTestedToolchainSchema.optional(),
  // The overrides of the root manifest the packages were resolved under, so a frozen install sees when they changed.
  // Present only while the root holds one, so the lockfile of a project without overrides keeps its bytes.
  overrides: overridesSchema.optional(),
  packages: z.record(
    packageNameSchema,
    z.discriminatedUnion('source', [lockedRegistryPackageSchema, lockedPathPackageSchema]),
  ),
});

export type Lockfile = z.infer<typeof lockfileSchema>;

export type LockedPackage = Lockfile['packages'][keyof Lockfile['packages']];

export type LockedToolchain = z.infer<typeof lockedToolchainSchema>;

export type LockedTestedToolchain = z.infer<typeof lockedTestedToolchainSchema>;
