import { z } from 'zod';

import type { CompilerIdentity, CompilerPin, CompilerTarget } from './compilers.ts';
import type { Integrity } from './versions.ts';

import {
  compilerIdentitySchema,
  compilerPinToRelease,
  DEFAULT_COMPILER_DISTRIBUTION,
  isCompilerOfRelease,
  isSameCompiler,
  knownCompilerMarkerSchema,
  PROVING_COMPILER_TARGET,
  sortCompilersNewestFirst,
} from './compilers.ts';
import { buildKindMarkerSchema, buildKnownListSchema } from './known-values.ts';
import { integritySchema, sizedIntegritySchema } from './versions.ts';

// The registry publishes an archive it built itself once this many independent builds of it have the same SHA-256.
export const TOOLCHAIN_VERIFYING_BUILD_COUNT = 2;

// One run of the builder of the registry, which the website shows as evidence.
export const toolchainBuildSchema = z.object({
  // The id of the run of the builder.
  id: z.string().min(1),
  availabilityZone: z.string(),
  cpuModel: z.string(),
  finishedAt: z.iso.datetime(),
});

export type ToolchainBuild = z.infer<typeof toolchainBuildSchema>;

export const listedArchiveSchema = sizedIntegritySchema.extend({
  sizeBytes: sizedIntegritySchema.shape.sizeBytes.positive(),
});

export type ListedArchive = z.infer<typeof listedArchiveSchema>;

// A toolchain taken from a release of its distribution, which bell installs.
const importedToolchainSchema = z.object({
  kind: z.literal('imported'),
  compiler: compilerIdentitySchema,
  // Of the executable of the compiler, as the release holds it.
  compilerIntegrity: integritySchema,
  // What the registry packed from the release, served at buildCompilerArchivePath.
  archives: z.object({
    // Enough to build a project.
    build: listedArchiveSchema,
    // What a proof needs beside it; null while the registry holds none.
    proofKit: listedArchiveSchema.nullable(),
  }),
  // The archive of the release, which the registry checked against the SHA-256 it pins before it unpacked it.
  upstreamArchive: listedArchiveSchema.extend({ url: z.url({ protocol: /^https$/u }) }),
  // A release imported late is not newer for it: this orders only what sortCompilersNewestFirst does not tell apart.
  importedAt: z.iso.datetime(),
  // The compiler the registry built from the source of the same commit; null until that build has finished.
  rebuild: z.object({ build: toolchainBuildSchema, compilerIntegrity: integritySchema }).nullable(),
});

export type ImportedToolchain = z.infer<typeof importedToolchainSchema>;

// A toolchain the registry built from source, as each one of Anthropic was. It stands here as evidence alone: its
// archive has the form bell read before version 0.9.0, and no path of a compiler serves it.
const builtToolchainSchema = z.object({
  kind: z.literal('built'),
  compiler: compilerIdentitySchema,
  // The one archive all its builds gave.
  archive: listedArchiveSchema,
  builds: z.array(toolchainBuildSchema).min(TOOLCHAIN_VERIFYING_BUILD_COUNT),
  // When the registry recorded the build that made the equal builds TOOLCHAIN_VERIFYING_BUILD_COUNT.
  verifiedAt: z.iso.datetime(),
});

export const listedToolchainSchema = z.discriminatedUnion('kind', [importedToolchainSchema, builtToolchainSchema]);

export type ListedToolchain = z.infer<typeof listedToolchainSchema>;

const knownToolchainMarkerSchema = buildKindMarkerSchema(listedToolchainSchema)
  .extend({ compiler: knownCompilerMarkerSchema });

// The toolchains of the registry. It changes only by adding fields and entries, so its schemas drop what they do not
// know.
export const toolchainListSchema = z.object({
  // As sortCompilersNewestFirst orders them. Of compilers it does not tell apart, such as two commits of one version,
  // the one with the latest importedAt or verifiedAt stands first.
  toolchains: buildKnownListSchema({ entry: listedToolchainSchema, marker: knownToolchainMarkerSchema }),
});

export type ToolchainList = z.infer<typeof toolchainListSchema>;

export type RebuildState = 'pending' | 'same-bytes' | 'other-bytes';

// Whether the source of an imported compiler gave the registry the bytes of the release.
export const getRebuildState = (toolchain: Pick<ImportedToolchain, 'compilerIntegrity' | 'rebuild'>): RebuildState =>
{
  if (toolchain.rebuild === null)
  {
    return 'pending';
  }

  return toolchain.rebuild.compilerIntegrity === toolchain.compilerIntegrity ? 'same-bytes' : 'other-bytes';
};

// Every hash of a toolchain, as the lockfile pins it and as the provenance of a check names it.
export const toolchainIntegritiesSchema = z.object({
  compilerIntegrity: integritySchema,
  buildIntegrity: integritySchema,
  // null where the registry holds no proof kit for the compiler, or none is installed.
  proofKitIntegrity: integritySchema.nullable(),
});

export type ToolchainIntegrities = z.infer<typeof toolchainIntegritiesSchema>;

export const getToolchainIntegrities = (toolchain: ImportedToolchain): ToolchainIntegrities =>
{
  return {
    compilerIntegrity: toolchain.compilerIntegrity,
    buildIntegrity: toolchain.archives.build.integrity,
    proofKitIntegrity: toolchain.archives.proofKit?.integrity ?? null,
  };
};

export const isToolchainOfPin = (toolchain: Pick<ImportedToolchain, 'compiler'>, pin: CompilerPin): boolean =>
{
  return isCompilerOfRelease(toolchain.compiler, compilerPinToRelease(pin))
    && toolchain.compiler.target === PROVING_COMPILER_TARGET;
};

// A toolchain the registry built itself has no archive bell installs, so the list counts as if it held none.
export const listImportedToolchains = (toolchains: ListedToolchain[]): ImportedToolchain[] =>
{
  return toolchains.filter((toolchain) => toolchain.kind === 'imported');
};

// The first of the list, which holds the newest of two commits of one version first; null when bell can install none.
export const findPinnedToolchain = (toolchains: ListedToolchain[], pin: CompilerPin): ImportedToolchain | null =>
{
  return listImportedToolchains(toolchains).find((toolchain) => isToolchainOfPin(toolchain, pin)) ?? null;
};

// The first imported toolchain of the very compiler; null when the registry lists none bell can install.
export const findImportedToolchain = (
  toolchains: ListedToolchain[],
  compiler: CompilerIdentity,
): ImportedToolchain | null =>
{
  return listImportedToolchains(toolchains)
    .find((toolchain) => isSameCompiler(toolchain.compiler, compiler)) ?? null;
};

// What a project without a pin installs; null when the registry lists none for the target.
export const findNewestInstallableToolchain = (
  toolchains: ListedToolchain[],
  target: CompilerTarget,
): ImportedToolchain | null =>
{
  const installable = listImportedToolchains(toolchains)
    .filter((toolchain) => toolchain.compiler.distribution === DEFAULT_COMPILER_DISTRIBUTION)
    .filter((toolchain) => toolchain.compiler.target === target);

  return sortCompilersNewestFirst(installable)[0] ?? null;
};

// The kinds of archive a toolchain has, as they stand in its path.
export const compilerArchiveKinds = ['build', 'proof-kit'] as const;

export type CompilerArchiveKind = (typeof compilerArchiveKinds)[number];

// What names one archive of a toolchain: its compiler, its kind, and its own SHA-256, so an archive packed anew takes
// another name.
export type CompilerArchive = {
  compiler: CompilerIdentity;
  kind: CompilerArchiveKind;
  integrity: Integrity;
};

export type ProofKitArchive = CompilerArchive & { kind: 'proof-kit'; };

export type ListedCompilerArchive = CompilerArchive & { sizeBytes: number; };

export type ListedProofKitArchive = ProofKitArchive & ListedCompilerArchive;

// The archives of a toolchain, each with the names it is served by; a null kit is one the registry does not hold.
export const getCompilerArchives = (
  toolchain: ImportedToolchain,
): { build: ListedCompilerArchive; proofKit: ListedProofKitArchive | null; } =>
{
  const { build, proofKit } = toolchain.archives;

  return {
    build: {
      compiler: toolchain.compiler,
      kind: 'build',
      integrity: build.integrity,
      sizeBytes: build.sizeBytes,
    },
    proofKit: proofKit === null ? null : {
      compiler: toolchain.compiler,
      kind: 'proof-kit',
      integrity: proofKit.integrity,
      sizeBytes: proofKit.sizeBytes,
    },
  };
};

export const listProofKitArchives = (toolchains: ListedToolchain[]): ListedProofKitArchive[] =>
{
  return listImportedToolchains(toolchains)
    .map((toolchain) => getCompilerArchives(toolchain).proofKit)
    .filter((proofKit) => proofKit !== null);
};
