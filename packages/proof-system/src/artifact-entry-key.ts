import type { ArtifactEntryInputs, ArtifactEntryKey, ArtifactEntryKind } from '@rattlebell/contract/artifact-entry';
import type { Result } from '@rattlebell/contract/errors';

import { computeJsonIntegrity } from '@rattlebell/archive/integrity';
import {
  ARTIFACT_ENTRY_FORMAT_VERSION,
  artifactEntryInputsSchema,
  artifactEntryKeySchema,
} from '@rattlebell/contract/artifact-entry';
import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { formatInvalidFields } from '@rattlebell/contract/errors';
import { listSortedPackageEntries } from '@rattlebell/contract/names';
import { integrityToHexDigest } from '@rattlebell/contract/versions';

// It names a published version by its tarball, where computeProofInputDigest covers the files of a working copy. Fails with
// the first rule of the schema the inputs break. The parse drops what is no input and gives the fields in the order of the
// schema, so neither changes the key.
export const computeArtifactEntryKey = (
  kind: ArtifactEntryKind,
  inputs: ArtifactEntryInputs,
): Result<ArtifactEntryKey, string> =>
{
  const parsedInputs = artifactEntryInputsSchema.safeParse(inputs);

  if (!parsedInputs.success)
  {
    return { success: false, error: formatInvalidFields(parsedInputs.error.issues.slice(0, 1)) };
  }

  const crates = parsedInputs.data.crates
    .toSorted((left, right) => compareCodeUnits(left.name, right.name))
    .map((crate) => ({ ...crate, dependencyNames: crate.dependencyNames.toSorted(compareCodeUnits) }));
  const integrity = computeJsonIntegrity({
    formatVersion: ARTIFACT_ENTRY_FORMAT_VERSION,
    kind: kind,
    ...parsedInputs.data,
    crates: crates,
    packagesBelow: listSortedPackageEntries(parsedInputs.data.packagesBelow),
  });

  return { success: true, value: artifactEntryKeySchema.parse(integrityToHexDigest(integrity)) };
};
