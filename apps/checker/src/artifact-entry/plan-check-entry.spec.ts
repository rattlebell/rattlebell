import type { CheckProvenance } from '@rattlebell/contract/checks';

import type { CrateList } from '../prover-job.ts';

import { buildSpecIntegrity, specIntegrities } from '@rattlebell/contract/listed-toolchains.fixtures';
import { packageNameSchema } from '@rattlebell/contract/names';
import { versionSchema } from '@rattlebell/contract/versions';
import { planArtifactEntries } from '@rattlebell/proof-system/artifact-entry-plan';
import { describe, expect, it } from 'vitest';

import { checkIdentity, parserName, parserVersion, textName, textVersion } from '../checked-packages.fixtures.ts';
import { parseCrateList } from '../prover-job.ts';
import { planCheckEntries } from './plan-check-entry.ts';

const grammarName = packageNameSchema.parse('acme__grammar');

const entryProvenance = { ...specIntegrities, proofSystem: { name: 'cargo-rattle', methodVersion: 3 } };
const provenance: CheckProvenance = { ...entryProvenance, bellVersion: versionSchema.parse('0.9.0') };

const parserVersionEntry = { name: parserName, version: parserVersion, integrity: buildSpecIntegrity('a') };
const textVersionEntry = { name: textName, version: textVersion, integrity: buildSpecIntegrity('b') };

const buildCrateList = (
  packages: { name: string; crates: { name: string; dependencyNames: string[]; }[]; }[],
): CrateList =>
{
  const crateList = parseCrateList(JSON.stringify({ packages: packages }));

  if (!crateList.success)
  {
    throw new Error(crateList.error);
  }

  return crateList.value;
};

const textCrates = { name: 'core_text', crates: [{ name: 'core_text', dependencyNames: [] }] };
const parserCrates = {
  name: 'acme__parser',
  crates: [
    { name: 'acme__parser___codec', dependencyNames: ['core_text'] },
    { name: 'acme__parser', dependencyNames: ['core_text', 'acme__parser___codec'] },
  ],
};

const planSpecEntries = (
  packages: Parameters<typeof buildCrateList>[0],
  changes: Partial<Parameters<typeof planCheckEntries>[0]> = {},
): ReturnType<typeof planCheckEntries> =>
{
  return planCheckEntries({
    crateList: buildCrateList(packages),
    // In another order than the list, which alone knows what depends on what.
    versions: [parserVersionEntry, textVersionEntry],
    rootName: parserName,
    compiler: checkIdentity.compiler,
    provenance: provenance,
    ...changes,
  });
};

describe('planCheckEntries', () =>
{
  it('plans the own entry and that of each package below, over the versions and the integrities of the runner', () =>
  {
    const [text, parser] = buildCrateList([textCrates, parserCrates]).packages;

    if (text === undefined || parser === undefined)
    {
      throw new Error('The crate list of the spec names two packages.');
    }

    const plans = planSpecEntries([textCrates, parserCrates]);
    const expectedPlans = planArtifactEntries({
      packages: [
        { ...textVersionEntry, crates: text.crates },
        { ...parserVersionEntry, crates: parser.crates },
      ],
      compiler: checkIdentity.compiler,
      provenance: entryProvenance,
    });
    const [textPlan, parserPlan] = expectedPlans.success ? expectedPlans.value : [];

    expect(plans).toEqual({ success: true, value: { own: parserPlan, below: [textPlan] } });
    expect(plans).toMatchObject({
      value: {
        own: { inputs: { name: parserName, version: parserVersion, integrity: buildSpecIntegrity('a') } },
        below: [{ inputs: { name: textName, version: textVersion, integrity: buildSpecIntegrity('b') } }],
      },
    });
    expect(JSON.stringify(plans)).not.toContain('bellVersion');
  });

  it.each<{ title: string; packages: Parameters<typeof buildCrateList>[0]; error: unknown; }>([
    {
      title: 'names a package the check does not name',
      packages: [{ name: grammarName, crates: [] }, textCrates, parserCrates],
      error: 'the crate list names acme__grammar twice, or the check does not name it',
    },
    {
      title: 'names a package twice',
      packages: [textCrates, textCrates, parserCrates],
      error: 'the crate list names core_text twice, or the check does not name it',
    },
    { title: 'leaves a package out', packages: [parserCrates], error: 'the crate list leaves out core_text' },
    { title: 'is empty', packages: [], error: 'the crate list leaves out acme__parser, core_text' },
    {
      title: 'does not name the version under check last',
      packages: [{ name: 'acme__parser', crates: [{ name: 'acme__parser', dependencyNames: [] }] }, textCrates],
      error: 'the crate list does not end with acme__parser',
    },
    {
      title: 'names the version under check before a package it depends on',
      packages: [parserCrates, textCrates],
      error: expect.stringMatching(/^the inputs of acme__parser have no key: /u),
    },
    {
      title: 'breaks a rule of the inputs',
      packages: [textCrates, { name: 'acme__parser', crates: [{ name: 'core_text', dependencyNames: [] }] }],
      error: expect.stringMatching(/^the inputs of acme__parser have no key: /u),
    },
  ])('has no plan for a list that $title', (testCase) =>
  {
    expect(planSpecEntries(testCase.packages)).toEqual({ success: false, error: testCase.error });
  });
});
