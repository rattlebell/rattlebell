import type { RangeRequirement } from '@rattlebell/resolver/search';

import { rangeSchema } from '@rattlebell/contract/versions';
import { describe, expect, it } from 'vitest';

import type { HeldBackPackage, ResolvedGraph } from './held-back-packages.ts';

import {
  buildLockedRegistryPackage,
  buildSpecLockfile,
  toSpecName,
  toSpecVersion,
} from '../../testing/dependency-commands.ts';
import {
  buildSpecLostClause,
  buildSpecReviewedPackage,
  buildSpecUncomparedPackage,
} from './contract-review.fixtures.ts';
import { listHeldBackPackages } from './held-back-packages.ts';

// The version of each package with the ranges it asks for; app is the project.
type SpecGraph = Record<string, { version: string; asks?: Record<string, string>; }>;

const buildGraph = (packages: SpecGraph): ResolvedGraph =>
{
  return {
    lockfile: buildSpecLockfile(Object.fromEntries(
      Object.entries(packages).map(([name, { version, asks }]) =>
      {
        return [name, buildLockedRegistryPackage(name, version, Object.keys(asks ?? {}))];
      }),
    )),
    requirements: Object.entries(packages).flatMap(([requester, { version, asks }]) =>
    {
      return Object.entries(asks ?? {}).map(([name, range]): RangeRequirement =>
      {
        return {
          name: toSpecName(name),
          range: rangeSchema.parse(range),
          overriddenRange: null,
          requester: { kind: 'registry', name: toSpecName(requester), version: toSpecVersion(version) },
        };
      });
    }),
  };
};

const buildWeaker = (name: string, version: string): HeldBackPackage['causes'][number] =>
{
  return buildSpecReviewedPackage(
    { name: name, previousVersion: '1.0.0', version: version },
    [buildSpecLostClause(`${name}::parse`)],
  );
};

const listHeldBack = (params: {
  // The plan, which moves nothing.
  plan: SpecGraph;
  unrestricted: SpecGraph;
  hidden: HeldBackPackage['causes'];
}): HeldBackPackage[] =>
{
  const plan = buildGraph(params.plan);

  return listHeldBackPackages({
    previous: plan.lockfile,
    unrestricted: buildGraph(params.unrestricted),
    plan: plan,
    hidden: params.hidden,
    documents: new Map(),
    updateOptions: {},
    registry: null,
  });
};

const findHeldBack = (heldBack: HeldBackPackage[], name: string): HeldBackPackage | undefined =>
{
  return heldBack.find((held) => held.name === name);
};

describe('listHeldBackPackages', () =>
{
  it('finds a cause behind a package between, and names no package whose range admits the version', () =>
  {
    const json = buildWeaker('json', '1.1.0');
    const heldBack = listHeldBack({
      plan: {
        http: { version: '1.0.0', asks: { codec: '^1.0.0', log: '^1.0.0' } },
        codec: { version: '1.0.0', asks: { json: '^1.0.0' } },
        json: { version: '1.0.0' },
        log: { version: '1.0.0', asks: { json: '^1.0.0' } },
      },
      unrestricted: {
        http: { version: '1.1.0', asks: { codec: '^1.1.0', log: '^1.0.0' } },
        codec: { version: '1.1.0', asks: { json: '^1.1.0' } },
        json: { version: '1.1.0' },
        log: { version: '1.0.0', asks: { json: '^1.0.0' } },
      },
      hidden: [json],
    });

    expect(findHeldBack(heldBack, 'http')).toMatchObject({
      causes: [json],
      updateCommand: 'bell update http codec json',
    });
    expect(findHeldBack(heldBack, 'json')).toMatchObject({ causes: [json], updateCommand: 'bell update json' });
    expect(findHeldBack(heldBack, 'log')).toBeUndefined();
  });

  it('names the dependents of a package the update would drop, since they have to stop asking for it', () =>
  {
    const http = buildWeaker('http', '2.0.0');
    const heldBack = listHeldBack({
      plan: {
        http: { version: '1.0.0', asks: { legacy: '^1.0.0' } },
        legacy: { version: '1.0.0', asks: { json: '^1.0.0' } },
        json: { version: '1.0.0' },
      },
      unrestricted: { http: { version: '2.0.0' }, json: { version: '2.0.0' } },
      hidden: [http],
    });

    expect(findHeldBack(heldBack, 'json')).toMatchObject({
      causes: [http],
      updateCommand: 'bell update json legacy http',
    });
    expect(findHeldBack(heldBack, 'legacy')).toBeUndefined();
  });

  it('follows a package the plan lacks, and leaves it out of the command', () =>
  {
    const json = buildWeaker('json', '1.1.0');
    const heldBack = listHeldBack({
      plan: { http: { version: '1.0.0' }, json: { version: '1.0.0' } },
      unrestricted: {
        http: { version: '1.1.0', asks: { codec: '^1.0.0' } },
        codec: { version: '1.0.0', asks: { json: '^1.1.0' } },
        json: { version: '1.1.0' },
      },
      hidden: [json],
    });

    expect(findHeldBack(heldBack, 'http')).toMatchObject({ causes: [json], updateCommand: 'bell update http json' });
  });

  it('names its own version first, then the hidden ones below it, newest first', () =>
  {
    const [newest, middle, lowest] = ['1.3.0', '1.2.0', '1.1.0'].map((version) => buildWeaker('json', version));

    if (newest === undefined || middle === undefined || lowest === undefined)
    {
      throw new Error('The spec builds three versions.');
    }

    const heldBack = listHeldBack({
      plan: { json: { version: '1.0.0' } },
      unrestricted: { json: { version: '1.3.0' } },
      hidden: [lowest, buildWeaker('yaml', '1.2.0'), newest, middle],
    });

    expect(heldBack).toMatchObject([{ causes: [newest, middle, lowest] }]);
    expect(heldBack[0]?.causes).toHaveLength(3);
  });

  it('takes the entry of a locked version without contracts for every other version', () =>
  {
    const compared = buildSpecUncomparedPackage({ name: 'json', previousVersion: '1.0.0', version: '1.1.0' });
    const missing: HeldBackPackage['causes'][number] = {
      ...compared,
      comparison: {
        kind: 'not-compared',
        reason: 'The registry holds no contracts of json 1.0.0.',
        missingVersion: toSpecVersion('1.0.0'),
        cause: 'none',
        fix: 'Build them.',
      },
    };
    const heldBack = listHeldBack({
      plan: { json: { version: '1.0.0' } },
      unrestricted: { json: { version: '1.3.0' } },
      hidden: [buildWeaker('yaml', '1.1.0'), missing],
    });

    expect(heldBack.map(({ causes }) => causes)).toEqual([[missing]]);
  });

  it('names a package kept from an older version of its own, and none that only stays with it', () =>
  {
    const json: HeldBackPackage['causes'][number] = {
      ...buildWeaker('json', '1.1.0'),
      previousVersion: toSpecVersion('1.2.0'),
    };
    const heldBack = listHeldBack({
      plan: { codec: { version: '1.2.0' }, json: { version: '1.2.0', asks: { codec: '^1.2.0' } } },
      unrestricted: { codec: { version: '1.1.0' }, json: { version: '1.1.0', asks: { codec: '~1.1.0' } } },
      hidden: [json],
    });

    expect(heldBack).toMatchObject([
      { name: 'json', tookVersion: '1.2.0', heldBackVersion: '1.1.0', causes: [json] },
    ]);
  });

  it('names every version left out where no range tells the cause', () =>
  {
    const hidden: HeldBackPackage['causes'] = [buildWeaker('json', '1.1.0'), buildWeaker('yaml', '1.1.0')];
    const heldBack = listHeldBack({
      plan: { http: { version: '1.0.0' } },
      unrestricted: { http: { version: '1.1.0' } },
      hidden: hidden,
    });

    expect(heldBack).toMatchObject([{ name: 'http', causes: hidden, updateCommand: 'bell update http' }]);
  });
});
