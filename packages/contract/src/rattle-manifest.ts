import { z } from 'zod';

import { crateNameSchema, libraryCrateNameSchema, packageNameSchema } from './names.ts';
import { versionSchema } from './versions.ts';

// The manifest the tools of the Rattle Foundation read. An author writes rattlebell.json alone, and this one is
// generated from it. Its name and its fields stand in this module alone, so a manifest shared with the Foundation
// changes one place.
export const RATTLE_MANIFEST_FILE_NAME = 'Rattle.json';

const rattleManifestCrateSchema = z.strictObject({
  // The folder of the crate, relative to the folder of this file; `.` for that folder itself.
  path: z.string().min(1),
  // Other crates of this file, and crates of the library of the compiler, such as std.
  deps: z.array(z.union([crateNameSchema, libraryCrateNameSchema])),
});

const rattleManifestPackageSchema = z.strictObject({
  version: versionSchema,
  // The folder that holds its own manifest, relative to the folder of this file.
  path: z.string().min(1),
});

// The fields rattlebell generates, not every one the tools of the Foundation take.
export const rattleManifestSchema = z.strictObject({
  name: packageNameSchema,
  version: versionSchema,
  crates: z.record(crateNameSchema, rattleManifestCrateSchema),
  // Every other package a crate of this one links, directly or through another. The tools compile them, and count them
  // as no part of this package, so a test run leaves their tests out.
  packages: z.record(packageNameSchema, rattleManifestPackageSchema).optional(),
});

export type RattleManifest = z.infer<typeof rattleManifestSchema>;
