import { z } from 'zod';

import type { Result } from './errors.ts';
import type { CrateName, LibraryCrateName, PackageName } from './names.ts';

import { checkIdentitySchema, checkProvenanceSchema } from './checks.ts';
import { compilerTargets } from './compiler-targets.ts';
import { compilerDistributionNames } from './compilers.ts';
import { formatInvalidFields } from './errors.ts';
import { parseJsonText } from './json-text.ts';
import { buildKnownListSchema } from './known-values.ts';
import {
  ARTIFACT_ENTRY_ARTIFACT_MAX_COUNT,
  ARTIFACT_ENTRY_MAX_BYTES,
  ARTIFACT_ENTRY_PACKED_MAX_BYTES,
  ARTIFACT_ENTRY_PLAIN_MAX_BYTES,
} from './limits.ts';
import { listedArchiveSchema } from './listed-toolchains.ts';
import {
  crateNameSchema,
  internalCrateNameSchema,
  listPackageNames,
  packageNameSchema,
  splitInternalCrateName,
} from './names.ts';
import { hasUniqueTexts } from './unique-texts.ts';
import { integritySchema, sha256HexDigestExpression, sizedIntegritySchema, versionSchema } from './versions.ts';

// An artifact is a file a proof built for one crate. An artifact entry lists the ones of every crate of one published
// version of a package, under a key that names all they were built from.

// Format 1 packs each file with zstd. Another packing, a new input of the key, and a change an older reader would misread
// take the next number. A new field and a new kind of artifact do not, since a reader passes over them.
export const ARTIFACT_ENTRY_FORMAT_VERSION = 1;

export const artifactEntryKinds = ['proof'] as const;

export type ArtifactEntryKind = (typeof artifactEntryKinds)[number];

// Each is the ending of the file behind the name of its crate.
export const artifactKinds = [
  'rti',
  'rtc',
  'contracts',
  'contracts.below',
  'contracts.layouts',
  'contracts.records',
  'typing',
  'rtb',
] as const;

export type ArtifactKind = (typeof artifactKinds)[number];

// What an entry has to hold of each crate; any other kind may be absent. No part of the format, so a change here takes no
// new number: a reader then finds an entry written before it incomplete, never malformed.
export const requiredArtifactKinds: Record<ArtifactEntryKind, ArtifactKind[]> = {
  proof: ['rti', 'rtc', 'contracts', 'contracts.below', 'contracts.layouts', 'typing'],
};

// The name of the file as the compiler and the proof tool look for it.
export const buildArtifactFileName = (crateName: CrateName | LibraryCrateName, kind: ArtifactKind): string =>
{
  return `${crateName}.${kind}`;
};

// A SHA-256 in hex, so it is safe as the name of a file and in a path.
export const artifactEntryKeySchema = z.string().regex(sha256HexDigestExpression).brand<'ArtifactEntryKey'>();

export type ArtifactEntryKey = z.infer<typeof artifactEntryKeySchema>;

const isCrateOfPackage = (crateName: CrateName, packageName: PackageName): boolean =>
{
  const internalCrateName = internalCrateNameSchema.safeParse(crateName);

  return internalCrateName.success
    ? splitInternalCrateName(internalCrateName.data).packageName === packageName
    : crateName === packageName;
};

// All the key of an entry covers beside its format and its kind. What changes no artifact is none of them, such as a
// folder or the number of threads.
export const artifactEntryInputsSchema = checkIdentitySchema.extend({
  // Of the tarball.
  integrity: integritySchema,
  provenance: checkProvenanceSchema.pick({
    proofSystem: true,
    compilerIntegrity: true,
    buildIntegrity: true,
    proofKitIntegrity: true,
  }),
  // The main crate and every internal one, also one the main crate does not reach, so the package has one key whether it
  // is the root of a project or stands below another package. No program below bins/: no package can depend on one.
  crates: z.array(z.object({ name: crateNameSchema, dependencyNames: z.array(crateNameSchema) })),
  // Every package below the version, not only its direct dependencies, each with the key of its own entry.
  packagesBelow: z.record(packageNameSchema, z.object({ version: versionSchema, key: artifactEntryKeySchema })),
  // Raised by hand to retire every entry at once, as for a change of the artifacts that no other input names.
  generation: z.number().int().positive(),
}).superRefine((inputs, context) =>
{
  const crateNames = inputs.crates.map((crate) => crate.name);
  const namesBelow = listPackageNames(inputs.packagesBelow);
  const knownNames = new Set<CrateName>([...crateNames, ...namesBelow]);

  if (!hasUniqueTexts(crateNames))
  {
    context.addIssue('two crates have one name');
  }

  if (!crateNames.some((name) => name === inputs.name))
  {
    context.addIssue('the main crate of the package is missing');
  }

  if (namesBelow.includes(inputs.name))
  {
    context.addIssue('the package stands below itself');
  }

  for (const crate of inputs.crates)
  {
    if (!isCrateOfPackage(crate.name, inputs.name))
    {
      context.addIssue(`${crate.name} is no crate of the package`);
    }

    if (!hasUniqueTexts(crate.dependencyNames))
    {
      context.addIssue(`${crate.name} names a dependency twice`);
    }

    if (!crate.dependencyNames.every((name) => knownNames.has(name)))
    {
      context.addIssue(`${crate.name} depends on a crate that is neither of the package nor below it`);
    }
  }
});

export type ArtifactEntryInputs = z.infer<typeof artifactEntryInputsSchema>;

const artifactSchema = z.object({
  crateName: crateNameSchema,
  kind: z.enum(artifactKinds),
  plain: sizedIntegritySchema,
  packed: listedArchiveSchema,
});

type Artifact = z.infer<typeof artifactSchema>;

const VALUE_NAME_MAX_LENGTH = 64;

// What a document can call a value of a closed set, known to this reader or not. Never a path.
const valueNameSchema = z.string().max(VALUE_NAME_MAX_LENGTH).regex(/^[a-z0-9]+(?:[._-][a-z0-9]+)*$/u);

const sumSizeBytes = (artifacts: Artifact[], form: 'plain' | 'packed'): number =>
{
  return artifacts.reduce((sum, artifact) => sum + artifact[form].sizeBytes, 0);
};

// The form of a document this reader knows. It drops each field and each artifact of a kind it does not know.
export const artifactEntrySchema = z.object({
  formatVersion: z.literal(ARTIFACT_ENTRY_FORMAT_VERSION),
  kind: z.enum(artifactEntryKinds),
  key: artifactEntryKeySchema,
  // In plain form, so a person can tell what an entry stands for.
  inputs: artifactEntryInputsSchema,
  artifacts: z.array(z.looseObject({ kind: valueNameSchema }))
    .max(ARTIFACT_ENTRY_ARTIFACT_MAX_COUNT)
    .pipe(buildKnownListSchema({ entry: artifactSchema, marker: artifactSchema.pick({ kind: true }) })),
}).transform((entry, context) =>
{
  // No refinement, since zod runs one over a document with a malformed field too, whose artifacts are not parsed yet.
  const crateNames = new Set(entry.inputs.crates.map((crate) => crate.name));

  if (!entry.artifacts.every((artifact) => crateNames.has(artifact.crateName)))
  {
    context.addIssue('an artifact is of a crate the inputs do not name');
  }

  if (!hasUniqueTexts(entry.artifacts.map((artifact) => buildArtifactFileName(artifact.crateName, artifact.kind))))
  {
    context.addIssue('two artifacts of one crate have one kind');
  }

  if (sumSizeBytes(entry.artifacts, 'plain') > ARTIFACT_ENTRY_PLAIN_MAX_BYTES)
  {
    context.addIssue('the artifacts are too large');
  }

  if (sumSizeBytes(entry.artifacts, 'packed') > ARTIFACT_ENTRY_PACKED_MAX_BYTES)
  {
    context.addIssue('the packed artifacts are too large');
  }

  return entry;
});

export type ArtifactEntry = z.infer<typeof artifactEntrySchema>;

const buildUnknownNameSchema = (knownNames: readonly string[]): z.ZodType<string> =>
{
  return valueNameSchema.refine((name) => !knownNames.includes(name));
};

// Each names one well-formed value this reader does not know, as a newer writer states it. A malformed value is none, so
// it never passes for a newer one.
const unknownEntrySchema = z.union([
  z.object({
    formatVersion: z.number().int().positive().refine((version) => version !== ARTIFACT_ENTRY_FORMAT_VERSION),
  }),
  z.object({ kind: buildUnknownNameSchema(artifactEntryKinds) }),
  z.object({
    inputs: z.object({ compiler: z.object({ distribution: buildUnknownNameSchema(compilerDistributionNames) }) }),
  }),
  z.object({ inputs: z.object({ compiler: z.object({ target: buildUnknownNameSchema(compilerTargets) }) }) }),
]);

type MissingArtifact = Pick<Artifact, 'crateName' | 'kind'>;

const listMissingArtifacts = (entry: ArtifactEntry): MissingArtifact[] =>
{
  const heldFileNames = new Set(entry.artifacts.map((artifact) =>
  {
    return buildArtifactFileName(artifact.crateName, artifact.kind);
  }));

  return entry.inputs.crates.flatMap((crate) =>
  {
    return requiredArtifactKinds[entry.kind]
      .filter((kind) => !heldFileNames.has(buildArtifactFileName(crate.name, kind)))
      .map((kind) => ({ crateName: crate.name, kind: kind }));
  });
};

// Of a newer writer, which says nothing against the document.
type ArtifactEntryFaultUnknown = {
  kind: 'unknown';
};

// A sound document that lacks an artifact requiredArtifactKinds asks for.
type ArtifactEntryFaultIncomplete = {
  kind: 'incomplete';
  missingArtifacts: MissingArtifact[];
};

type ArtifactEntryFaultMalformed = {
  kind: 'malformed';
  message: string;
};

export type ArtifactEntryFault =
  | ArtifactEntryFaultUnknown
  | ArtifactEntryFaultIncomplete
  | ArtifactEntryFaultMalformed;

export const parseArtifactEntry = (text: string): Result<ArtifactEntry, ArtifactEntryFault> =>
{
  if (new TextEncoder().encode(text).length > ARTIFACT_ENTRY_MAX_BYTES)
  {
    return {
      success: false,
      error: { kind: 'malformed', message: `the document is larger than ${ARTIFACT_ENTRY_MAX_BYTES} bytes` },
    };
  }

  const document = parseJsonText(text);

  if (unknownEntrySchema.safeParse(document).success)
  {
    return { success: false, error: { kind: 'unknown' } };
  }

  const entry = artifactEntrySchema.safeParse(document);

  if (!entry.success)
  {
    // The first fault alone, since a document within its bound can hold a hundred thousand of them.
    return {
      success: false,
      error: { kind: 'malformed', message: formatInvalidFields(entry.error.issues.slice(0, 1)) },
    };
  }

  const missingArtifacts = listMissingArtifacts(entry.data);

  if (missingArtifacts.length > 0)
  {
    return { success: false, error: { kind: 'incomplete', missingArtifacts: missingArtifacts } };
  }

  return { success: true, value: entry.data };
};
