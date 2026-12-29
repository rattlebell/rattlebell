import { describe, expect, it } from 'vitest';

import type { RangeRequirement } from '@rattlebell/resolver/search';

import type { HeldFix, HeldFixAge, HeldFixReason } from './held-fix.ts';

import { packageNameSchema } from '@rattlebell/contract/names';
import { rangeSchema, versionSchema } from '@rattlebell/contract/versions';

import { buildSpecManifest } from '../testing/dependency-commands.ts';
import { listFixSteps, listHeldFixTexts } from './held-fix.ts';
import { buildHeldBackWaiver } from './resolution-errors.ts';

const JSON_NAME = packageNameSchema.parse('acme__json');
const HTTP_NAME = packageNameSchema.parse('http');
const FIXED_VERSION = versionSchema.parse('2.0.0');

const releaseAge: HeldFixAge = {
  wait: { comesOfAgeAt: '2026-06-02T00:00:00.000Z', remainingMs: 86_400_000 },
  entries: ['acme__json'],
};

const httpRequirement: RangeRequirement = {
  name: JSON_NAME,
  range: rangeSchema.parse('^1.0.0'),
  overriddenRange: null,
  requester: { kind: 'registry', name: HTTP_NAME, version: versionSchema.parse('1.0.0') },
};

const declaredReason: HeldFixReason = {
  kind: 'out-of-range',
  version: FIXED_VERSION,
  rangeChanges: [{
    kind: 'declared',
    requirement: {
      name: JSON_NAME,
      declaredRange: rangeSchema.parse('^1.0.0'),
      requester: { kind: 'root', name: packageNameSchema.parse('app') },
    },
    accepted: { name: JSON_NAME, version: FIXED_VERSION },
  }],
  releaseAge: null,
};

const buildNotAcceptedReason = (requirements: RangeRequirement[]): HeldFixReason =>
{
  const pending = { version: FIXED_VERSION, reason: { kind: 'not-accepted' as const, state: 'pending' as const } };

  return {
    kind: 'not-accepted',
    versions: [pending],
    waiver: buildHeldBackWaiver(
      { name: JSON_NAME, unaccepted: [pending], commandRange: rangeSchema.parse('^2.0.0') },
      { young: { kind: 'wait' }, registry: null },
    ),
    requirements: requirements,
  };
};

const buildFailedProofReason = (): HeldFixReason =>
{
  const refused = { version: FIXED_VERSION, reason: { kind: 'not-accepted' as const, state: 'refused' as const } };

  return {
    kind: 'not-accepted',
    versions: [refused],
    waiver: buildHeldBackWaiver(
      { name: JSON_NAME, unaccepted: [refused], commandRange: null },
      { young: { kind: 'wait' }, registry: null },
    ),
    requirements: [],
  };
};

const listTexts = (reason: HeldFixReason, held: Partial<HeldFix> = {}): string[] =>
{
  return listHeldFixTexts({
    name: JSON_NAME,
    lockedVersion: versionSchema.parse('1.2.0'),
    tookVersion: null,
    reason: reason,
    steps: listFixSteps({
      manifest: buildSpecManifest({ acme__json: '^1.0.0' }),
      registry: null,
      name: JSON_NAME,
      reason: reason,
      needsYoungVersion: true,
    }),
    ...held,
  });
};

const waiverWarning =
  'Do not add @acme/json to unsafeDependencies yourself: only your user decides to build with a package the platform has not accepted for this project.';

describe('listHeldFixTexts', () =>
{
  it.each<{ title: string; reason: HeldFixReason; texts: string[]; }>([
    {
      title: 'too-young',
      reason: { kind: 'too-young', version: versionSchema.parse('1.4.2'), releaseAge: releaseAge },
      texts: [
        'Stays locked, because the minimum release age keeps out 1.4.2, which no advisory reaches, until 2026-06-02T00:00:00.000Z, in 24 hours.',
        'Run `bell add --allow-young @acme/json@^1.0.0`.',
        'Run `bell audit --fix`.',
      ],
    },
    {
      title: 'out-of-range',
      reason: declaredReason,
      texts: [
        'Stays locked, because the ranges of the dependencies keep out 2.0.0, which no advisory reaches.',
        'Run `bell add @acme/json@^2.0.0`.',
        'Run `bell audit --fix`.',
      ],
    },
    {
      title: 'out-of-range with the age',
      reason: { ...declaredReason, releaseAge: releaseAge },
      texts: [
        'Stays locked, because the ranges of the dependencies keep out 2.0.0, which no advisory reaches, and so does the minimum release age until 2026-06-02T00:00:00.000Z, in 24 hours.',
        'Run `bell add --allow-young @acme/json@^2.0.0`.',
        'Run `bell audit --fix`.',
      ],
    },
    {
      title: 'kept-out',
      reason: { kind: 'kept-out', version: FIXED_VERSION, requirements: [httpRequirement] },
      texts: [
        'Stays locked, because the range ^1.0.0 from http 1.0.0 keeps out 2.0.0, which no advisory reaches.',
        'Depend on another version of http, whose range on @acme/json the accepted version 2.0.0 satisfies, or ask its maintainers to publish one.',
        'Run `bell audit --fix`.',
      ],
    },
    {
      title: 'yanked',
      reason: { kind: 'yanked', versions: ['1.4.3', '1.4.2'].map((version) => versionSchema.parse(version)) },
      texts: [
        'Stays locked, because every version without an advisory that this project could take is yanked: 1.4.3, 1.4.2.',
      ],
    },
    {
      title: 'not-accepted',
      reason: buildNotAcceptedReason([]),
      texts: [
        'Stays locked, because every version without an advisory that this project could take is held back: 2.0.0 (its check at the platform still runs).',
        `To build with @acme/json anyway, add it to unsafeDependencies: \`bell add @acme/json@^2.0.0 --unsafe\`. ${waiverWarning}`,
      ],
    },
    {
      title: 'not-accepted beside the range of another package',
      reason: buildNotAcceptedReason([httpRequirement]),
      texts: [
        'Stays locked, because every version without an advisory that this project could take is held back: 2.0.0 (its check at the platform still runs).',
        `To build with @acme/json anyway, add it to unsafeDependencies: \`bell add @acme/json@^2.0.0 --unsafe\`. That is not enough: the range ^1.0.0 from http 1.0.0 keeps out that version as well, and the command does not change this. ${waiverWarning}`,
      ],
    },
    {
      title: 'not-accepted for a failed proof',
      reason: buildFailedProofReason(),
      texts: [
        'Stays locked, because every version without an advisory that this project could take is held back: 2.0.0 (the platform refused its proof).',
        'To build with @acme/json anyway, add it to failedProofDependencies: `bell add @acme/json@2.0.0 --allow-failed-proof`. --unsafe never takes a version the platform refused. Do not add @acme/json to failedProofDependencies yourself: only your user decides to build with a package whose proof failed.',
      ],
    },
    {
      title: 'none-published',
      reason: { kind: 'none-published' },
      texts: ['Stays locked, because an advisory reaches every published version.'],
    },
    {
      title: 'no-graph',
      reason: { kind: 'no-graph', version: FIXED_VERSION, hasGivenUp: false },
      texts: [
        'Stays locked, because no versions were found that fit together with 2.0.0, which no advisory reaches.',
      ],
    },
    {
      title: 'no-graph of a search that gave up',
      reason: { kind: 'no-graph', version: FIXED_VERSION, hasGivenUp: true },
      texts: [
        'Stays locked, because the search for versions that fit together with 2.0.0, which no advisory reaches, gave up; it found none, and it did not prove that there are none.',
      ],
    },
  ])('says why and what to do for $title', ({ reason, texts }) =>
  {
    expect(listTexts(reason)).toEqual(texts);
  });

  it('says that the fix took an older version, and which newer one it could not take', () =>
  {
    const tookVersion = versionSchema.parse('1.1.0');

    expect(listTexts(declaredReason, { tookVersion: tookVersion })[0]).toBe(
      'Moved to 1.1.0, an older version, because the ranges of the dependencies keep out 2.0.0, which no advisory reaches.',
    );
    expect(listTexts({ kind: 'none-published' }, { tookVersion: tookVersion })).toEqual([
      'Moved to 1.1.0, an older version, because an advisory reaches every newer published version.',
    ]);
  });
});

describe('listFixSteps', () =>
{
  it('names the entries before the call for a listed package that needs no young version itself', () =>
  {
    const steps = listFixSteps({
      manifest: buildSpecManifest({ acme__json: '^1.0.0' }),
      registry: 'https://r.test',
      name: JSON_NAME,
      reason: { ...declaredReason, releaseAge: { ...releaseAge, entries: ['http'] } },
      needsYoungVersion: false,
    });

    expect(steps).toEqual([
      { kind: 'edit', text: 'Add "http" to minimumReleaseAgeExclude in rattlebell.json.' },
      { kind: 'command', command: 'bell add --registry https://r.test @acme/json@^2.0.0' },
      { kind: 'command', command: 'bell audit --fix --registry https://r.test' },
    ]);
  });

  it('takes a package out of failedProofDependencies, whose entry holds one version', () =>
  {
    const steps = listFixSteps({
      manifest: buildSpecManifest({}, { failedProofDependencies: { acme__json: '1.2.0' } }),
      registry: null,
      name: JSON_NAME,
      reason: declaredReason,
      needsYoungVersion: false,
    });

    expect(steps[0]).toEqual({ kind: 'command', command: 'bell add @acme/json@^2.0.0' });
  });
});
