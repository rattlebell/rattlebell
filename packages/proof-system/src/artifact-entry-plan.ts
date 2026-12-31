import type { ArtifactEntryInputs, ArtifactEntryKey } from '@rattlebell/contract/artifact-entry';
import type { Result } from '@rattlebell/contract/errors';
import type { CrateName } from '@rattlebell/contract/names';

import { computeArtifactEntryKey } from './artifact-entry-key.ts';
import { buildCrateClosures } from './crate/graph.ts';

// Raise it to retire every entry at once, as ArtifactEntryInputs says.
const ARTIFACT_ENTRY_GENERATION = 1;

export type ArtifactEntryPackage = Pick<ArtifactEntryInputs, 'name' | 'version' | 'integrity' | 'crates'>;

export type ArtifactEntryPlan = {
  inputs: ArtifactEntryInputs;
  key: ArtifactEntryKey;
};

// The inputs and the key of the entry of the last package. The packages are that one and every one below it, each after
// those it depends on. A dependency that stands later or nowhere breaks a rule of the inputs, so the plan fails.
export const planArtifactEntry = (
  params: Pick<ArtifactEntryInputs, 'compiler' | 'provenance'> & { packages: ArtifactEntryPackage[]; },
): Result<ArtifactEntryPlan, string> =>
{
  const closures = buildCrateClosures<CrateName>(params.packages.map((entry) =>
  {
    const dependencyNames = new Set(entry.crates.flatMap((crate) => crate.dependencyNames));

    return { name: entry.name, dependencyNames: [...dependencyNames] };
  }));
  const plans = new Map<CrateName, ArtifactEntryPlan>();
  let lastPlan: ArtifactEntryPlan | null = null;

  for (const entry of params.packages)
  {
    const packagesBelow = [...closures.get(entry.name) ?? []].flatMap((name) =>
    {
      const plan = plans.get(name);

      // The closure holds the package itself too, which has no plan yet.
      return plan === undefined ? [] : [[name, { version: plan.inputs.version, key: plan.key }] as const];
    });
    const inputs: ArtifactEntryInputs = {
      ...entry,
      compiler: params.compiler,
      provenance: params.provenance,
      packagesBelow: Object.fromEntries(packagesBelow),
      generation: ARTIFACT_ENTRY_GENERATION,
    };
    const key = computeArtifactEntryKey('proof', inputs);

    if (!key.success)
    {
      return { success: false, error: `the inputs of ${entry.name} have no key: ${key.error}` };
    }

    lastPlan = { inputs: inputs, key: key.value };
    plans.set(entry.name, lastPlan);
  }

  return lastPlan === null
    ? { success: false, error: 'there is no package to plan an entry of' }
    : { success: true, value: lastPlan };
};
