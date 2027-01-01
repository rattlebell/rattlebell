import type { CheckProvenance } from '@rattlebell/contract/checks';
import type { CompilerIdentity } from '@rattlebell/contract/compilers';
import type { Result } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { ArtifactEntryPackage, ArtifactEntryPlan } from '@rattlebell/proof-system/artifact-entry-plan';

import type { CheckedVersion } from '../check/versions.ts';
import type { CrateList } from '../prover-job.ts';

import { artifactEntryInputsSchema } from '@rattlebell/contract/artifact-entry';
import { planArtifactEntries } from '@rattlebell/proof-system/artifact-entry-plan';

// The plan of the entry of every package of a check, that of the version under check last, or why there is none. The names
// and the crates of the list come from a process that read the packages; every version and integrity is one the runner
// knows.
export const planCheckEntries = (params: {
  crateList: CrateList;
  // The version under check and every version below it.
  versions: Pick<CheckedVersion, 'name' | 'version' | 'integrity'>[];
  rootName: PackageName;
  compiler: CompilerIdentity;
  provenance: CheckProvenance;
}): Result<ArtifactEntryPlan[], string> =>
{
  const unlistedVersions = new Map(params.versions.map((version) => [version.name, version]));
  const packages: ArtifactEntryPackage[] = [];

  for (const listed of params.crateList.packages)
  {
    const version = unlistedVersions.get(listed.name);

    if (version === undefined)
    {
      return {
        success: false,
        error: `the crate list names ${listed.name} twice, or the check does not name it`,
      };
    }

    unlistedVersions.delete(listed.name);
    packages.push({
      name: version.name,
      version: version.version,
      integrity: version.integrity,
      crates: listed.crates,
    });
  }

  if (unlistedVersions.size > 0)
  {
    return { success: false, error: `the crate list leaves out ${[...unlistedVersions.keys()].join(', ')}` };
  }

  if (packages.at(-1)?.name !== params.rootName)
  {
    return { success: false, error: `the crate list does not end with ${params.rootName}` };
  }

  return planArtifactEntries({
    packages: packages,
    compiler: params.compiler,
    // The schema drops what is no input of an entry.
    provenance: artifactEntryInputsSchema.shape.provenance.parse(params.provenance),
  });
};
