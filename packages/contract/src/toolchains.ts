import { z } from 'zod';

import type { Integrity } from './versions.ts';

import { buildKnownListSchema } from './known-values.ts';
import { libraryCrateNameSchema } from './names.ts';
import { integritySchema } from './versions.ts';

// A commit of the Rattle repository as git prints its full object id: Rattle has no versions yet, so a toolchain is
// named by the commit it was built from.
export const rattleRevisionSchema = z.string().regex(/^[0-9a-f]{40}$/u).brand<'RattleRevision'>();

export type RattleRevision = z.infer<typeof rattleRevisionSchema>;

// Rattle runs on and targets x86-64 Linux with AVX2 alone.
export const toolchainTargetSchema = z.enum(['x86_64-linux']);

export type ToolchainTarget = z.infer<typeof toolchainTargetSchema>;

export const toolchainIdentitySchema = z.object({
  rattle: rattleRevisionSchema,
  target: toolchainTargetSchema,
});

export type ToolchainIdentity = z.infer<typeof toolchainIdentitySchema>;

export const isSameToolchain = (left: ToolchainIdentity, right: ToolchainIdentity): boolean =>
{
  return left.rattle === right.rattle && left.target === right.target;
};

// The registry publishes an archive once this many independent builds of it have the same SHA-256.
export const TOOLCHAIN_VERIFYING_BUILD_COUNT = 2;

// One build of the builder that produced the archive, which the website shows as evidence.
export const toolchainBuildSchema = z.object({
  // The id of the run of the builder.
  id: z.string().min(1),
  availabilityZone: z.string(),
  cpuModel: z.string(),
  finishedAt: z.iso.datetime(),
});

export type ToolchainBuild = z.infer<typeof toolchainBuildSchema>;

// The proof kit the registry built for a toolchain: the Bazel module of Rattle with the recorded results of its proofs.
// Its evidence is the one build whose archive the registry serves; no second build of it is compared.
export const indexProofKitSchema = z.object({
  integrity: integritySchema,
  sizeBytes: z.number().int().positive(),
  build: toolchainBuildSchema,
  // The crates of the library of Rattle whose proofs the records of the kit hold, each once: crates, never record files.
  // Absent in a kit built before the registry recorded them. No refine of their uniqueness, since its refusal would
  // refuse the whole document for a released bell.
  provedLibraryCrates: z.array(libraryCrateNameSchema).optional(),
});

export type IndexProofKit = z.infer<typeof indexProofKitSchema>;

export const indexToolchainSchema = toolchainIdentitySchema.extend({
  integrity: integritySchema,
  sizeBytes: z.number().int().positive(),
  // When the registry recorded the build that made the equal builds TOOLCHAIN_VERIFYING_BUILD_COUNT.
  verifiedAt: z.iso.datetime(),
  builds: z.array(toolchainBuildSchema).min(TOOLCHAIN_VERIFYING_BUILD_COUNT),
  // Absent while the registry has built no proof kit for the toolchain.
  proofKit: indexProofKitSchema.optional(),
});

export type IndexToolchain = z.infer<typeof indexToolchainSchema>;

// The verified toolchains of the registry. It changes only by adding fields and entries, so its schemas drop what they do
// not know.
export const toolchainIndexDocumentSchema = z.object({
  // The newest verifiedAt first, so the first entry is the newest verified toolchain.
  toolchains: buildKnownListSchema({ entry: indexToolchainSchema, marker: toolchainIdentitySchema }),
});

export type ToolchainIndexDocument = z.infer<typeof toolchainIndexDocumentSchema>;

// What names one proof kit archive: its toolchain and its own SHA-256.
export type ProofKitIdentity = ToolchainIdentity & {
  proofKitIntegrity: Integrity;
};

export type ListedProofKit = ProofKitIdentity & {
  sizeBytes: number;
};

export const listProofKits = (toolchains: IndexToolchain[]): ListedProofKit[] =>
{
  return toolchains.flatMap((toolchain) =>
  {
    if (toolchain.proofKit === undefined)
    {
      return [];
    }

    return [{
      target: toolchain.target,
      rattle: toolchain.rattle,
      proofKitIntegrity: toolchain.proofKit.integrity,
      sizeBytes: toolchain.proofKit.sizeBytes,
    }];
  });
};

// The figure of the library crates proved with the newest verified toolchain; null while that toolchain has no kit that
// names its crates, never the figure of an older kit.
export const getNewestToolchainProvedLibraryCrateCount = (document: ToolchainIndexDocument): number | null =>
{
  const provedLibraryCrates = document.toolchains[0]?.proofKit?.provedLibraryCrates;

  if (provedLibraryCrates === undefined)
  {
    return null;
  }

  return new Set(provedLibraryCrates).size;
};
