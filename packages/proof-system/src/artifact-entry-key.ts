import type { ArtifactEntryInputs, ArtifactEntryKey, ArtifactEntryKind } from '@rattlebell/contract/artifact-entry';

import { computeJsonIntegrity } from '@rattlebell/archive/integrity';
import {
  ARTIFACT_ENTRY_FORMAT_VERSION,
  artifactEntryInputsSchema,
  artifactEntryKeySchema,
} from '@rattlebell/contract/artifact-entry';
import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { listSortedPackageEntries } from '@rattlebell/contract/names';
import { integrityToHexDigest } from '@rattlebell/contract/versions';

// It names a published version by its tarball, where computeProofInputDigest covers the files of a working copy. Throws for
// inputs that break a rule of the schema, which is a bug of the caller. The parse drops what is no input and gives the
// fields in the order of the schema, so neither changes the key.
export const computeArtifactEntryKey = (kind: ArtifactEntryKind, inputs: ArtifactEntryInputs): ArtifactEntryKey =>
{
  const parsedInputs = artifactEntryInputsSchema.parse(inputs);
  const crates = parsedInputs.crates
    .toSorted((left, right) => compareCodeUnits(left.name, right.name))
    .map((crate) => ({ ...crate, dependencyNames: crate.dependencyNames.toSorted(compareCodeUnits) }));
  const integrity = computeJsonIntegrity({
    formatVersion: ARTIFACT_ENTRY_FORMAT_VERSION,
    kind: kind,
    ...parsedInputs,
    crates: crates,
    packagesBelow: listSortedPackageEntries(parsedInputs.packagesBelow),
  });

  return artifactEntryKeySchema.parse(integrityToHexDigest(integrity));
};
