import type { ArtifactEntryInputs } from '@rattlebell/contract/artifact-entry';
import type { CompilerIdentity } from '@rattlebell/contract/compilers';
import type { Result } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { ArtifactEntryPackage, ArtifactEntryPlan } from '@rattlebell/proof-system/artifact-entry-plan';

import type { CheckedVersion } from '../check/versions.ts';
import type { CrateList } from '../prover-job.ts';

import { artifactEntryInputsSchema } from '@rattlebell/contract/artifact-entry';
import { planArtifactEntries } from '@rattlebell/proof-system/artifact-entry-plan';

export type CheckEntryPlans = {
  // Of the version under check.
  own: ArtifactEntryPlan;
  // Of every package below it, and of those alone.
  below: ArtifactEntryPlan[];
};

// The plan of the entry of every package of a check, or why there is none. The names and the crates of the list come from
// a process that read the packages; every version and integrity is one the runner knows.
export const planCheckEntries = (params: {
  crateList: CrateList;
  // The version under check and every version below it.
  versions: Pick<CheckedVersion, 'name' | 'version' | 'integrity'>[];
  rootName: PackageName;
  compiler: CompilerIdentity;
  // That of a check fits too, whose version of bell is no input of an entry.
  provenance: ArtifactEntryInputs['provenance'];
}): Result<CheckEntryPlans, string> =>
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

  const plans = planArtifactEntries({
    packages: packages,
    compiler: params.compiler,
    // The schema drops what is no input of an entry.
    provenance: artifactEntryInputsSchema.shape.provenance.parse(params.provenance),
  });

  if (!plans.success)
  {
    return plans;
  }

  // In the order of the packages.
  const own = plans.value.at(-1);

  return own === undefined || own.inputs.name !== params.rootName
    ? { success: false, error: `the crate list does not end with ${params.rootName}` }
    : { success: true, value: { own: own, below: plans.value.slice(0, -1) } };
};
