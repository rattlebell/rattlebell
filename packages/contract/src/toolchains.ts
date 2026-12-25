import { z } from 'zod';

import type { Integrity } from './versions.ts';

import { buildKnownListSchema } from './known-values.ts';
import { libraryCrateNameSchema } from './names.ts';
import { isSpdxExpression } from './spdx.ts';
import { integritySchema } from './versions.ts';

// A commit of the Rattle repository as git prints its full object id: Rattle has no versions yet, so a toolchain is
// named by the commit it was built from.
export const rattleRevisionSchema = z.string().regex(/^[0-9a-f]{40}$/u).brand<'RattleRevision'>();

export type RattleRevision = z.infer<typeof rattleRevisionSchema>;

// The target of the compiler of the Rattle repository itself, x86-64 Linux with AVX2: the only one a verified build, the
// platform check, and a proof kit know.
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

// The targets only a port of Rattle builds for. What such a toolchain builds is tested, not proved: it never counts as
// accepted, and no verified build runs with it.
export const testedToolchainTargetSchema = z.enum(['aarch64-darwin']);

export type TestedToolchainTarget = z.infer<typeof testedToolchainTargetSchema>;

const spdxExpressionSchema = z.string().refine(isSpdxExpression, 'not an SPDX license expression');

// The port of Rattle that built a tested toolchain: a property of the toolchain, since several ports serve one target.
// bell runs the programs of a port as separate programs and holds none of its code.
export const toolchainPortSchema = z.object({
  // The repository of the port; plain characters alone, since bell prints it.
  repository: z.string().regex(/^https:\/\/[\w.-]+(?:\/[\w.-]+)+$/u),
  // The commit of the port as git prints its full object id. The commit of Rattle it is based on is the `rattle` of its
  // toolchain.
  commit: z.string().regex(/^[0-9a-f]{40}$/u),
  license: spdxExpressionSchema,
  // The license of the code of the port that becomes part of every program the toolchain builds, such as its runtime,
  // which binds whoever passes such a program on; null when no code of the port does.
  programLicense: spdxExpressionSchema.nullable(),
});

export type ToolchainPort = z.infer<typeof toolchainPortSchema>;

// How far the proofs of a port reach on the way from the source to the executable, each reach including those before
// it. It says what the port can prove at all, never that a program was proved: bell build runs no proof.
export const toolchainProofReachStatements = {
  'none': 'No proof of the port covers any step of a build for this target.',
  'mir':
    'The proofs of the port end at MIR, the intermediate code of the compiler. No proof covers the steps from MIR to the executable.',
  'machine-code':
    'The proofs of the port cover the machine code of each function. No proof covers the executable as a whole, such as its start, its linking, and its calls to the system.',
  'executable': 'The proofs of the port cover the executable, under the assumptions the port states.',
} as const satisfies Record<string, string>;

export type ToolchainProofReach = keyof typeof toolchainProofReachStatements;

// Object.keys widens the keys of the table to string; the table itself declares them.
const toolchainProofReaches = Object.keys(toolchainProofReachStatements) as [
  ToolchainProofReach,
  ...ToolchainProofReach[],
];

// Text a reader may print as it stands: no control character, and none that hides or reorders the text beside it.
const printableTextSchema = z.string().regex(/^\P{C}+$/u);

// One run of the test programs of the port with the compiler of the archive, on a machine of the target: what "tested"
// stands on.
export const toolchainTestRunSchema = z.object({
  id: printableTextSchema,
  passedCount: z.number().int().positive(),
  // The programs that failed, those the port knows to fail on the target among them.
  failedCount: z.number().int().nonnegative(),
  skippedCount: z.number().int().nonnegative(),
  finishedAt: z.iso.datetime(),
});

// A build as toolchainBuildSchema holds it, its texts printable.
const testedToolchainBuildSchema = toolchainBuildSchema.extend({
  id: printableTextSchema,
  availabilityZone: printableTextSchema,
  cpuModel: printableTextSchema,
});

export const indexTestedToolchainSchema = z.object({
  // The commit of the Rattle repository the port is based on, whose language and library the toolchain holds.
  rattle: rattleRevisionSchema,
  target: testedToolchainTargetSchema,
  port: toolchainPortSchema,
  integrity: integritySchema,
  sizeBytes: z.number().int().positive(),
  publishedAt: z.iso.datetime(),
  proofReach: z.enum(toolchainProofReaches),
  testRun: toolchainTestRunSchema,
  // Each build that gave the archive of the integrity, byte for byte; getTestedToolchainBuildEvidence reads what they show.
  builds: z.array(testedToolchainBuildSchema).min(1),
});

export type IndexTestedToolchain = z.infer<typeof indexTestedToolchainSchema>;

// `reproduced`: at least TOOLCHAIN_VERIFYING_BUILD_COUNT builds of distinct ids gave the same bytes. That they were
// independent, each on a machine of its own, is the word of the registry that lists them; the document cannot show it.
// `single-build`: one build gave
// the archive, so its evidence is where it came from, and nothing shows that the source gives these bytes. Neither says
// anything about the correctness of what the toolchain builds.
export type TestedToolchainBuildEvidence = 'reproduced' | 'single-build';

export const getTestedToolchainBuildEvidence = (
  toolchain: Pick<IndexTestedToolchain, 'builds'>,
): TestedToolchainBuildEvidence =>
{
  const buildIds = new Set(toolchain.builds.map((build) => build.id));

  return buildIds.size >= TOOLCHAIN_VERIFYING_BUILD_COUNT ? 'reproduced' : 'single-build';
};

// Drops each entry this bell cannot read, such as one of a target or a proof reach added later, so a tested toolchain
// never costs a reader the verified ones. The registry checks what it serves with indexTestedToolchainSchema.
const readableTestedToolchainsSchema = z.array(z.unknown()).transform((entries): IndexTestedToolchain[] =>
{
  return entries.flatMap((entry) =>
  {
    const toolchain = indexTestedToolchainSchema.safeParse(entry);

    return toolchain.success ? [toolchain.data] : [];
  });
});

// The toolchains of the registry. It changes only by adding fields and entries, so its schemas drop what they do not
// know.
export const toolchainIndexDocumentSchema = z.object({
  // The newest verifiedAt first, so the first entry is the newest verified toolchain. Its entries hold x86_64-linux
  // alone: a bell from before the tested toolchains drops an entry of a target it does not know, and an older one
  // refuses the whole document for it.
  toolchains: buildKnownListSchema({ entry: indexToolchainSchema, marker: toolchainIdentitySchema }),
  // The newest publishedAt first. Empty from a registry that serves none.
  testedToolchains: readableTestedToolchainsSchema.default([]),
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
