import { z } from 'zod';

import type { CompilerCommit, CompilerTarget } from './compilers.ts';
import type { Integrity } from './versions.ts';

import { compilerCommitSchema, compilerTargetSchema } from './compilers.ts';
import { buildKnownListSchema } from './known-values.ts';
import { TOOLCHAIN_VERIFYING_BUILD_COUNT, toolchainBuildSchema } from './listed-toolchains.ts';
import { libraryCrateNameSchema } from './names.ts';
import { integritySchema } from './versions.ts';

// The toolchains by the commit of the Anthropic compiler, as bell up to 0.8.0 reads them. compilers.ts and
// listed-toolchains.ts replace this module: it goes whole once no caller imports it.

export { TOOLCHAIN_VERIFYING_BUILD_COUNT, toolchainBuildSchema } from './listed-toolchains.ts';
export type { ToolchainBuild } from './listed-toolchains.ts';

/** @deprecated Replaced by compilerCommitSchema of compilers.ts; a project pins by compilerPinSchema there. */
export const rattleRevisionSchema = compilerCommitSchema;

/** @deprecated Replaced by CompilerCommit of compilers.ts. */
export type RattleRevision = CompilerCommit;

/** @deprecated Replaced by compilerTargetSchema of compilers.ts. */
export const toolchainTargetSchema = compilerTargetSchema;

/** @deprecated Replaced by CompilerTarget of compilers.ts. */
export type ToolchainTarget = CompilerTarget;

/** @deprecated Replaced by compilerIdentitySchema of compilers.ts. */
export const toolchainIdentitySchema = z.object({
  rattle: rattleRevisionSchema,
  target: toolchainTargetSchema,
});

/** @deprecated Replaced by CompilerIdentity of compilers.ts. */
export type ToolchainIdentity = z.infer<typeof toolchainIdentitySchema>;

/** @deprecated Replaced by isSameCompiler of compilers.ts. */
export const isSameToolchain = (left: ToolchainIdentity, right: ToolchainIdentity): boolean =>
{
  return left.rattle === right.rattle && left.target === right.target;
};

// The proof kit the registry built for a toolchain: the Bazel module of Rattle with the recorded results of its proofs.
// Its evidence is the one build whose archive the registry serves; no second build of it is compared.
/** @deprecated Replaced by the archives of an ImportedToolchain in listed-toolchains.ts. */
export const indexProofKitSchema = z.object({
  integrity: integritySchema,
  sizeBytes: z.number().int().positive(),
  build: toolchainBuildSchema,
  // The crates of the library of Rattle whose proofs the records of the kit hold, each once: crates, never record files.
  // Absent in a kit built before the registry recorded them. No refine of their uniqueness, since its refusal would
  // refuse the whole document for a released bell.
  /** @deprecated It ends without a successor: the proof kit of a release does not record it. */
  provedLibraryCrates: z.array(libraryCrateNameSchema).optional(),
});

/** @deprecated Replaced by the archives of an ImportedToolchain in listed-toolchains.ts. */
export type IndexProofKit = z.infer<typeof indexProofKitSchema>;

/** @deprecated Replaced by listedToolchainSchema of listed-toolchains.ts. */
export const indexToolchainSchema = toolchainIdentitySchema.extend({
  integrity: integritySchema,
  sizeBytes: z.number().int().positive(),
  // When the registry recorded the build that made the equal builds TOOLCHAIN_VERIFYING_BUILD_COUNT.
  verifiedAt: z.iso.datetime(),
  builds: z.array(toolchainBuildSchema).min(TOOLCHAIN_VERIFYING_BUILD_COUNT),
  // Absent while the registry has built no proof kit for the toolchain.
  proofKit: indexProofKitSchema.optional(),
});

/** @deprecated Replaced by ListedToolchain of listed-toolchains.ts. */
export type IndexToolchain = z.infer<typeof indexToolchainSchema>;

// The verified toolchains of the registry. It changes only by adding fields and entries, so its schemas drop what they do
// not know.
/** @deprecated Replaced by toolchainListSchema of listed-toolchains.ts. */
export const toolchainIndexDocumentSchema = z.object({
  // The newest verifiedAt first, so the first entry is the newest verified toolchain.
  toolchains: buildKnownListSchema({ entry: indexToolchainSchema, marker: toolchainIdentitySchema }),
});

/** @deprecated Replaced by ToolchainList of listed-toolchains.ts. */
export type ToolchainIndexDocument = z.infer<typeof toolchainIndexDocumentSchema>;

// What names one proof kit archive: its toolchain and its own SHA-256.
/** @deprecated Replaced by CompilerArchive of listed-toolchains.ts. */
export type ProofKitIdentity = ToolchainIdentity & {
  proofKitIntegrity: Integrity;
};

/** @deprecated Replaced by ListedProofKitArchive of listed-toolchains.ts. */
export type ListedProofKit = ProofKitIdentity & {
  sizeBytes: number;
};

/** @deprecated Replaced by listProofKitArchives of listed-toolchains.ts. */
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
/** @deprecated It ends without a successor: the proof kit of a release records no proved crates. */
export const getNewestToolchainProvedLibraryCrateCount = (document: ToolchainIndexDocument): number | null =>
{
  const provedLibraryCrates = document.toolchains[0]?.proofKit?.provedLibraryCrates;

  if (provedLibraryCrates === undefined)
  {
    return null;
  }

  return new Set(provedLibraryCrates).size;
};
