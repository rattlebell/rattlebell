import type { ArtifactEntryPackage, ArtifactEntryPlan } from './artifact-entry-plan.ts';

import { artifactEntryInputsSchema } from '@rattlebell/contract/artifact-entry';
import { specArtifactEntryInputs } from '@rattlebell/contract/artifact-entry.fixtures';
import { buildSpecIntegrity } from '@rattlebell/contract/listed-toolchains.fixtures';
import { packageNameSchema } from '@rattlebell/contract/names';
import { versionSchema } from '@rattlebell/contract/versions';
import { describe, expect, it } from 'vitest';

import { computeArtifactEntryKey } from './artifact-entry-key.ts';
import { planArtifactEntries, planArtifactEntry } from './artifact-entry-plan.ts';

const { compiler, provenance } = specArtifactEntryInputs;

// Each crate by its name, with the names of those it depends on.
const buildPackage = (name: string, dependencyNamesByCrate: Record<string, string[]>): ArtifactEntryPackage =>
{
  return {
    name: packageNameSchema.parse(name),
    version: versionSchema.parse('1.0.0'),
    integrity: buildSpecIntegrity('a'),
    crates: artifactEntryInputsSchema.shape.crates.parse(
      Object.entries(dependencyNamesByCrate).map(([crateName, names]) => ({ name: crateName, dependencyNames: names })),
    ),
  };
};

const corePackage = buildPackage('core_text', { core_text: [] });
const stringsPackage = buildPackage('acme__strings', { acme__strings: ['core_text'] });
// Its internal crate alone depends on acme__strings.
const httpPackage = buildPackage('acme__http', {
  acme__http___codec: ['acme__strings'],
  acme__http: ['acme__http___codec'],
});

const planPackages = (packages: ArtifactEntryPackage[]): ReturnType<typeof planArtifactEntry> =>
{
  return planArtifactEntry({ packages: packages, compiler: compiler, provenance: provenance });
};

const planEntry = (packages: ArtifactEntryPackage[]): ArtifactEntryPlan =>
{
  const plan = planPackages(packages);

  if (!plan.success)
  {
    throw new Error(`The packages of the spec have no plan: ${plan.error}`);
  }

  return plan.value;
};

const packages = [corePackage, stringsPackage, httpPackage];

describe('planArtifactEntries', () =>
{
  const planAll = (plannedPackages: ArtifactEntryPackage[]): ReturnType<typeof planArtifactEntries> =>
  {
    return planArtifactEntries({ packages: plannedPackages, compiler: compiler, provenance: provenance });
  };

  it('plans each package in the order given, as a plan of that package alone over those below it does', () =>
  {
    expect(planAll(packages)).toEqual({
      success: true,
      value: [planEntry([corePackage]), planEntry([corePackage, stringsPackage]), planEntry(packages)],
    });
  });

  it('answers an empty list for no package', () =>
  {
    expect(planAll([])).toEqual({ success: true, value: [] });
  });

  it('plans none where one in the middle has no key', () =>
  {
    expect(planAll([stringsPackage, corePackage])).toEqual({
      success: false,
      error:
        'the inputs of acme__strings have no key: (root): acme__strings depends on a crate that is neither of the package nor below it',
    });
  });
});

describe('planArtifactEntry', () =>
{
  it('names every package below the last one, each with the key of its own entry', () =>
  {
    const plan = planEntry(packages);

    expect(plan.inputs).toEqual({
      ...httpPackage,
      compiler: compiler,
      provenance: provenance,
      packagesBelow: {
        core_text: { version: '1.0.0', key: planEntry([corePackage]).key },
        acme__strings: { version: '1.0.0', key: planEntry([corePackage, stringsPackage]).key },
      },
      generation: 1,
    });
    expect(computeArtifactEntryKey('proof', plan.inputs)).toEqual({ success: true, value: plan.key });
  });

  it('gives a package one key, whatever stands beside it', () =>
  {
    const jsonPackage = buildPackage('acme__json', { acme__json: [] });

    expect(planEntry([jsonPackage, ...packages])).toEqual(planEntry(packages));
  });

  it('answers another key for another tarball two packages below', () =>
  {
    const otherCorePackage = { ...corePackage, integrity: buildSpecIntegrity('b') };

    expect(planEntry([otherCorePackage, stringsPackage, httpPackage]).key).not.toBe(planEntry(packages).key);
  });

  it.each([
    {
      case: 'a dependency that is missing',
      packages: [corePackage, httpPackage],
      error:
        'the inputs of acme__http have no key: (root): acme__http___codec depends on a crate that is neither of the package nor below it',
    },
    {
      case: 'a dependency that stands later',
      packages: [stringsPackage, corePackage, httpPackage],
      error:
        'the inputs of acme__strings have no key: (root): acme__strings depends on a crate that is neither of the package nor below it',
    },
    {
      case: 'a crate of another package',
      packages: [buildPackage('acme__json', { acme__json: [], acme__http: [] })],
      error: 'the inputs of acme__json have no key: (root): acme__http is no crate of the package',
    },
    { case: 'no package', packages: [], error: 'there is no package to plan an entry of' },
  ])('refuses $case', (testCase) =>
  {
    expect(planPackages(testCase.packages)).toEqual({ success: false, error: testCase.error });
  });
});
