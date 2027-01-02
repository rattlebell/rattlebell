import { z } from 'zod';

import type { PlatformCheckTask } from './checks.ts';
import type { Result } from './errors.ts';
import type { CrateName, LibraryCrateName } from './names.ts';

import { buildBoundedListSchema, buildBoundedRecordSchema } from './bounded-collections.ts';
import { buildPlatformCheckObjectKey, checkIdentitySchema, checkProvenanceSchema } from './checks.ts';
import { knownCompilerMarkerSchema } from './compilers.ts';
import { formatInvalidFields } from './errors.ts';
import { parseJsonText } from './json-text.ts';
import { buildKnownKindListSchema, buildUnknownNameSchema } from './known-values.ts';
import {
  ARTIFACT_ENTRY_ARTIFACT_MAX_COUNT,
  ARTIFACT_ENTRY_CRATE_DEPENDENCY_MAX_COUNT,
  ARTIFACT_ENTRY_CRATE_MAX_COUNT,
  ARTIFACT_ENTRY_MAX_BYTES,
  ARTIFACT_ENTRY_PACKAGE_BELOW_MAX_COUNT,
  ARTIFACT_ENTRY_PACKED_MAX_BYTES,
  ARTIFACT_ENTRY_PLAIN_MAX_BYTES,
} from './limits.ts';
import { listedArchiveSchema } from './listed-toolchains.ts';
import { crateNameSchema, isCrateOfPackage, listPackageNames, packageNameSchema } from './names.ts';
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

// What an entry has to hold of each crate. The proof tool builds rtb again and can do without contracts.records, so both
// may be absent. No part of the format, so a change here takes no new number: a reader then finds an entry written before
// it incomplete, never malformed.
export const requiredArtifactKinds: Record<ArtifactEntryKind, ArtifactKind[]> = {
  proof: ['rti', 'rtc', 'contracts', 'contracts.below', 'contracts.layouts', 'typing'],
};

// The name of the file as the compiler and the proof tool look for it.
export const buildArtifactFileName = (crateName: CrateName | LibraryCrateName, kind: ArtifactKind): string =>
{
  return `${crateName}.${kind}`;
};

// The name of the same file once it is packed.
export const buildPackedArtifactFileName = (artifactFileName: string): string =>
{
  return `${artifactFileName}.zst`;
};

// The key of one packed artifact below the folder of the checker task that built it.
export const buildPlatformCheckArtifactKey = (
  params: PlatformCheckTask & { crateName: CrateName; kind: ArtifactKind; },
): string =>
{
  const packedFileName = buildPackedArtifactFileName(buildArtifactFileName(params.crateName, params.kind));

  return buildPlatformCheckObjectKey(params, `artifacts/${packedFileName}`);
};

// The key of the document of the entry beside its artifacts, whose hash the result document names.
export const buildPlatformCheckArtifactEntryKey = (task: PlatformCheckTask): string =>
{
  return buildPlatformCheckObjectKey(task, 'artifacts/entry.json');
};

// A SHA-256 in hex, so it is safe as the name of a file and in a path.
export const artifactEntryKeySchema = z.string().regex(sha256HexDigestExpression).brand<'ArtifactEntryKey'>();

export type ArtifactEntryKey = z.infer<typeof artifactEntryKeySchema>;

// All the key of an entry covers beside its format and its kind. What changes no artifact is none of them, such as a
// folder or the number of threads.
export const artifactEntryInputsSchema = checkIdentitySchema.extend({
  // Of the tarball.
  integrity: integritySchema,
  // Without the version of bell, since most releases change no artifact. The generation covers one that does.
  provenance: checkProvenanceSchema.pick({
    proofSystem: true,
    compilerIntegrity: true,
    buildIntegrity: true,
    proofKitIntegrity: true,
  }),
  // The main crate and every internal one, also one the main crate does not reach, so the package has one key whether it
  // is the root of a project or stands below another package. No program below bins/: no package can depend on one.
  crates: buildBoundedListSchema(
    ARTIFACT_ENTRY_CRATE_MAX_COUNT,
    z.array(z.object({
      name: crateNameSchema,
      dependencyNames: buildBoundedListSchema(ARTIFACT_ENTRY_CRATE_DEPENDENCY_MAX_COUNT, z.array(crateNameSchema)),
    })),
  ),
  // Every package below the version, not only its direct dependencies, each with the key of its own entry.
  packagesBelow: buildBoundedRecordSchema(
    ARTIFACT_ENTRY_PACKAGE_BELOW_MAX_COUNT,
    z.record(packageNameSchema, z.object({ version: versionSchema, key: artifactEntryKeySchema })),
  ),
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

export type Artifact = z.infer<typeof artifactSchema>;

export const sumSizeBytes = (artifacts: Pick<Artifact, 'plain' | 'packed'>[], form: 'plain' | 'packed'): number =>
{
  return artifacts.reduce((sum, artifact) => sum + artifact[form].sizeBytes, 0);
};

// The form of a document this reader knows. It drops each field and each artifact of a kind it does not know.
const artifactEntrySchema = z.object({
  formatVersion: z.literal(ARTIFACT_ENTRY_FORMAT_VERSION),
  kind: z.enum(artifactEntryKinds),
  // As the writer states it. The parse does not compare it with the inputs, whose key computeArtifactEntryKey of the
  // proof system answers.
  key: artifactEntryKeySchema,
  // In plain form, so a person can tell what an entry stands for.
  inputs: artifactEntryInputsSchema,
  artifacts: buildKnownKindListSchema({ entry: artifactSchema, maxCount: ARTIFACT_ENTRY_ARTIFACT_MAX_COUNT }),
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

// Each names one well-formed value this reader does not know, as a newer writer states it.
const unknownEntrySchema = z.union([
  z.object({
    formatVersion: z.number().int().positive().refine((version) => version !== ARTIFACT_ENTRY_FORMAT_VERSION),
  }),
  z.object({ kind: buildUnknownNameSchema(artifactEntryKinds) }),
  ...Object.entries(knownCompilerMarkerSchema.shape).map(([fieldName, fieldSchema]) =>
  {
    return z.object({
      inputs: z.object({ compiler: z.object({ [fieldName]: buildUnknownNameSchema(fieldSchema.options) }) }),
    });
  }),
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
    // The first fault alone, since a document within its counts can still hold thousands of them.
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
