import { describe, expect, it } from 'vitest';

import type { RangeRequirement } from '@rattlebell/resolver/search';
import type { YoungVersion } from '@rattlebell/resolver/version-refusals';

import type { HeldFix, HeldFixAge, HeldFixReason } from './held-fix.ts';

import { packageNameSchema } from '@rattlebell/contract/names';
import { rangeSchema, versionSchema } from '@rattlebell/contract/versions';

import { buildSpecManifest } from '../testing/dependency-commands.ts';
import { findYoungCall, listFixSteps, listHeldFixTexts } from './held-fix.ts';
import { buildHeldBackWaiver } from './resolution-errors.ts';

const jsonName = packageNameSchema.parse('acme__json');
const httpName = packageNameSchema.parse('http');
const fixedVersion = versionSchema.parse('2.0.0');

const wait = { comesOfAgeAt: '2026-06-02T00:00:00.000Z', remainingMs: 86_400_000 };

const buildYoungVersion = (name: string, version: string): YoungVersion =>
{
  return {
    name: packageNameSchema.parse(name),
    version: versionSchema.parse(version),
    publishedAt: '2026-05-30T00:00:00.000Z',
    reason: { kind: 'too-young', ...wait, acceptanceRefusal: null },
  };
};

const releaseAge: HeldFixAge = {
  wait: wait,
  entries: ['acme__json'],
  youngVersions: [buildYoungVersion('acme__json', '1.4.2')],
};

const bytesReleaseAge: HeldFixAge = {
  wait: wait,
  entries: ['bytes'],
  youngVersions: [buildYoungVersion('bytes', '3.1.0')],
};

const httpRequirement: RangeRequirement = {
  name: jsonName,
  range: rangeSchema.parse('^1.0.0'),
  overriddenRange: null,
  requester: { kind: 'registry', name: httpName, version: versionSchema.parse('1.0.0') },
};

const declaredReason: HeldFixReason = {
  kind: 'out-of-range',
  version: fixedVersion,
  rangeChanges: [{
    kind: 'declared',
    requirement: {
      name: jsonName,
      declaredRange: rangeSchema.parse('^1.0.0'),
      requester: { kind: 'root', name: packageNameSchema.parse('app') },
    },
    accepted: { name: jsonName, version: fixedVersion },
  }],
  releaseAge: null,
};

const buildNotAcceptedReason = (requirements: RangeRequirement[]): HeldFixReason =>
{
  const pending = { version: fixedVersion, reason: { kind: 'not-accepted' as const, state: 'pending' as const } };

  return {
    kind: 'not-accepted',
    version: fixedVersion,
    versions: [pending],
    waiver: buildHeldBackWaiver(
      { name: jsonName, unaccepted: [pending], commandRange: rangeSchema.parse('^2.0.0') },
      { young: { kind: 'wait' }, registry: null },
    ),
    requirements: requirements,
  };
};

const buildFailedProofReason = (): HeldFixReason =>
{
  const refused = { version: fixedVersion, reason: { kind: 'not-accepted' as const, state: 'refused' as const } };

  return {
    kind: 'not-accepted',
    version: fixedVersion,
    versions: [refused],
    waiver: buildHeldBackWaiver(
      { name: jsonName, unaccepted: [refused], commandRange: null },
      { young: { kind: 'wait' }, registry: null },
    ),
    requirements: [],
  };
};

const listTexts = (reason: HeldFixReason, held: Partial<HeldFix> = {}): string[] =>
{
  const manifest = buildSpecManifest({ acme__json: '^1.0.0' });

  return listHeldFixTexts({
    name: jsonName,
    lockedVersion: versionSchema.parse('1.2.0'),
    tookVersion: null,
    reason: reason,
    steps: listFixSteps({
      manifest: manifest,
      registry: null,
      name: jsonName,
      tookVersion: held.tookVersion ?? null,
      reason: reason,
      youngCall: findYoungCall({ manifest: manifest, name: jsonName, reason: reason }),
    }),
    ...held,
  });
};

const WAIVER_WARNING =
  'Do not add @acme/json to unsafeDependencies yourself: only your user decides to build with a package the platform has not accepted for this project.';

describe('listHeldFixTexts', () =>
{
  it.each<{
    title: string;
    reason: HeldFixReason;
    texts: string[];
    // The one text that changes where the version is older than the locked one.
    olderText?: string;
  }>([
    {
      title: 'too-young',
      reason: { kind: 'too-young', version: versionSchema.parse('1.4.2'), releaseAge: releaseAge },
      texts: [
        'Stays locked, because the minimum release age keeps out 1.4.2, which no advisory reaches. An install takes it from 2026-06-02T00:00:00.000Z, in 24 hours.',
        'Run `bell add --allow-young @acme/json@^1.0.0`.',
        'Run `bell audit --fix`.',
      ],
      olderText:
        'Stays locked, because the minimum release age keeps out 1.4.2, an older version no advisory reaches. An install takes it from 2026-06-02T00:00:00.000Z, in 24 hours.',
    },
    {
      title: 'too-young for another package alone',
      reason: { kind: 'too-young', version: versionSchema.parse('1.4.2'), releaseAge: bytesReleaseAge },
      texts: [
        'Stays locked, because the minimum release age keeps out 1.4.2, which no advisory reaches. An install takes it together with bytes 3.1.0, which is too young, from 2026-06-02T00:00:00.000Z, in 24 hours.',
        'Run `bell add --allow-young @acme/json@^1.0.0`.',
        'Run `bell audit --fix`.',
      ],
      olderText:
        'Stays locked, because the minimum release age keeps out 1.4.2, an older version no advisory reaches. An install takes it together with bytes 3.1.0, which is too young, from 2026-06-02T00:00:00.000Z, in 24 hours.',
    },
    {
      title: 'out-of-range',
      reason: declaredReason,
      texts: [
        'Stays locked, because the ranges of the dependencies keep out 2.0.0, which no advisory reaches.',
        'Run `bell add @acme/json@^2.0.0`.',
        'Run `bell audit --fix`.',
      ],
      olderText:
        'Stays locked, because the ranges of the dependencies keep out 2.0.0, an older version no advisory reaches.',
    },
    {
      title: 'out-of-range with the age',
      reason: { ...declaredReason, releaseAge: releaseAge },
      texts: [
        'Stays locked, because the ranges of the dependencies keep out 2.0.0, which no advisory reaches, and so does the minimum release age. Once the ranges admit it, the age still counts. An install takes it from 2026-06-02T00:00:00.000Z, in 24 hours.',
        'Run `bell add --allow-young @acme/json@^2.0.0`.',
        'Run `bell audit --fix`.',
      ],
      olderText:
        'Stays locked, because the ranges of the dependencies keep out 2.0.0, an older version no advisory reaches, and so does the minimum release age. Once the ranges admit it, the age still counts. An install takes it from 2026-06-02T00:00:00.000Z, in 24 hours.',
    },
    {
      title: 'kept-out',
      reason: { kind: 'kept-out', version: fixedVersion, requirements: [httpRequirement] },
      texts: [
        'Stays locked, because the range ^1.0.0 from http 1.0.0 keeps out 2.0.0, which no advisory reaches.',
        'Depend on another version of http, whose range on @acme/json the accepted version 2.0.0 satisfies, or ask its maintainers to publish one.',
        'Run `bell audit --fix`.',
      ],
      olderText:
        'Stays locked, because the range ^1.0.0 from http 1.0.0 keeps out 2.0.0, an older version no advisory reaches.',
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
        `To build with @acme/json anyway, add it to unsafeDependencies: \`bell add @acme/json@^2.0.0 --unsafe\`. ${WAIVER_WARNING}`,
      ],
      olderText:
        `To build with @acme/json anyway, add it to unsafeDependencies: \`bell add @acme/json@^2.0.0 --unsafe\`. The command can take an older version. ${WAIVER_WARNING}`,
    },
    {
      title: 'not-accepted beside the range of another package',
      reason: buildNotAcceptedReason([httpRequirement]),
      texts: [
        'Stays locked, because every version without an advisory that this project could take is held back: 2.0.0 (its check at the platform still runs).',
        `To build with @acme/json anyway, add it to unsafeDependencies: \`bell add @acme/json@^2.0.0 --unsafe\`. That is not enough: the range ^1.0.0 from http 1.0.0 keeps out that version as well, and the command does not change this. ${WAIVER_WARNING}`,
      ],
      olderText:
        `To build with @acme/json anyway, add it to unsafeDependencies: \`bell add @acme/json@^2.0.0 --unsafe\`. That is not enough: the range ^1.0.0 from http 1.0.0 keeps out that version as well, and the command does not change this. The command can take an older version. ${WAIVER_WARNING}`,
    },
    {
      title: 'not-accepted for a failed proof',
      reason: buildFailedProofReason(),
      texts: [
        'Stays locked, because every version without an advisory that this project could take is held back: 2.0.0 (the platform refused its proof).',
        'To build with @acme/json anyway, add it to failedProofDependencies: `bell add @acme/json@2.0.0 --allow-failed-proof`. --unsafe never takes a version the platform refused. Do not add @acme/json to failedProofDependencies yourself: only your user decides to build with a package whose proof failed.',
      ],
      olderText:
        'To build with @acme/json anyway, add it to failedProofDependencies: `bell add @acme/json@2.0.0 --allow-failed-proof`. --unsafe never takes a version the platform refused. The command can take an older version. Do not add @acme/json to failedProofDependencies yourself: only your user decides to build with a package whose proof failed.',
    },
    {
      title: 'none-published',
      reason: { kind: 'none-published' },
      texts: ['Stays locked, because an advisory reaches every published version.'],
    },
    {
      title: 'no-graph',
      reason: { kind: 'no-graph', version: fixedVersion, hasGivenUp: false },
      texts: [
        'Stays locked, because no versions were found that fit together with 2.0.0, which no advisory reaches.',
      ],
      olderText:
        'Stays locked, because no versions were found that fit together with 2.0.0, an older version no advisory reaches.',
    },
    {
      title: 'no-graph of a search that gave up',
      reason: { kind: 'no-graph', version: fixedVersion, hasGivenUp: true },
      texts: [
        'Stays locked, because the search for versions that fit together with 2.0.0, which no advisory reaches, gave up; it found none, and it did not prove that there are none.',
      ],
      olderText:
        'Stays locked, because the search for versions that fit together with 2.0.0, an older version no advisory reaches, gave up; it found none, and it did not prove that there are none.',
    },
  ])('says why and what to do for $title, and of an older version that it is one', ({ reason, texts, olderText }) =>
  {
    const textsBelowLock = listTexts(reason, { lockedVersion: versionSchema.parse('3.0.0') });

    expect(listTexts(reason)).toEqual(texts);
    expect(textsBelowLock).toHaveLength(texts.length);
    expect(textsBelowLock.filter((text) => !texts.includes(text))).toEqual(olderText === undefined ? [] : [olderText]);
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
  it('names the entries before the call for the range where no call with --allow-young takes the version', () =>
  {
    const steps = listFixSteps({
      manifest: buildSpecManifest({ acme__json: '^1.0.0' }),
      registry: 'https://r.test',
      name: jsonName,
      tookVersion: null,
      reason: { ...declaredReason, releaseAge: { ...releaseAge, entries: ['http'] } },
      youngCall: null,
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
      name: jsonName,
      tookVersion: null,
      reason: declaredReason,
      youngCall: null,
    });

    expect(steps[0]).toEqual({ kind: 'command', command: 'bell add @acme/json@^2.0.0' });
  });

  it.each<{ title: string; reason: HeldFixReason; commands: string[]; }>([
    {
      title: 'after another version of the package above it',
      reason: { kind: 'kept-out', version: fixedVersion, requirements: [httpRequirement] },
      commands: ['bell update --registry https://r.test @acme/json', 'bell audit --fix --registry https://r.test'],
    },
    {
      title: 'after a call that names only the package above it',
      reason: {
        kind: 'out-of-range',
        version: fixedVersion,
        rangeChanges: [{
          kind: 'declared',
          requirement: {
            name: httpName,
            declaredRange: rangeSchema.parse('^1.0.0'),
            requester: { kind: 'root', name: packageNameSchema.parse('app') },
          },
          accepted: { name: httpName, version: fixedVersion },
        }],
        releaseAge: null,
      },
      commands: [
        'bell add --registry https://r.test http@^2.0.0',
        'bell update --registry https://r.test @acme/json',
        'bell audit --fix --registry https://r.test',
      ],
    },
    {
      title: 'also after a call that names the package itself',
      reason: declaredReason,
      commands: [
        'bell add --registry https://r.test @acme/json@^2.0.0',
        'bell update --registry https://r.test @acme/json',
        'bell audit --fix --registry https://r.test',
      ],
    },
  ])('updates a package the fix moved to an older version $title', ({ reason, commands }) =>
  {
    const steps = listFixSteps({
      manifest: buildSpecManifest({ acme__json: '^1.0.0', http: '^1.0.0' }),
      registry: 'https://r.test',
      name: jsonName,
      tookVersion: versionSchema.parse('1.1.0'),
      reason: reason,
      youngCall: null,
    });

    expect(steps.flatMap((step) => step.kind === 'command' ? [step.command] : [])).toEqual(commands);
  });
});
