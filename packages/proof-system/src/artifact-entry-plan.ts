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

// The inputs and the key of the entry of each package, in the order of the packages, which each stand after those they
// depend on. A dependency that stands later or nowhere breaks a rule of the inputs, so the plan fails.
export const planArtifactEntries = (
  params: Pick<ArtifactEntryInputs, 'compiler' | 'provenance'> & { packages: ArtifactEntryPackage[]; },
): Result<ArtifactEntryPlan[], string> =>
{
  const closures = buildCrateClosures<CrateName>(params.packages.map((entry) =>
  {
    const dependencyNames = new Set(entry.crates.flatMap((crate) => crate.dependencyNames));

    return { name: entry.name, dependencyNames: [...dependencyNames] };
  }));
  const plans = new Map<CrateName, ArtifactEntryPlan>();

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

    plans.set(entry.name, { inputs: inputs, key: key.value });
  }

  return { success: true, value: [...plans.values()] };
};

// The plan of the last package alone, over that one and every one below it.
export const planArtifactEntry = (
  params: Parameters<typeof planArtifactEntries>[0],
): Result<ArtifactEntryPlan, string> =>
{
  const plans = planArtifactEntries(params);

  if (!plans.success)
  {
    return plans;
  }

  const lastPlan = plans.value.at(-1);

  return lastPlan === undefined
    ? { success: false, error: 'there is no package to plan an entry of' }
    : { success: true, value: lastPlan };
};
