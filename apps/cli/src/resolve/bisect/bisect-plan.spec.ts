import { describe, expect, it } from 'vitest';

import type { ChangeGroup, PackageNeeds, SteppedPackage } from './bisect-plan.ts';

import { toSpecName, toSpecVersion } from '../../testing/dependency-commands.ts';
import { buildChangeGroups, getStepVersions, listVersionsBetween, orderChangeGroups } from './bisect-plan.ts';
import { specBisectPlan } from './bisect.fixtures.ts';

const buildStepped = (name: string): SteppedPackage =>
{
  const leftVersion = toSpecVersion('1.0.0');
  const tookVersion = toSpecVersion('2.0.0');

  return {
    change: { kind: 'moved', name: toSpecName(name), leftVersion: leftVersion, tookVersion: tookVersion },
    versions: [leftVersion, tookVersion],
    leftOut: [],
  };
};

const buildGroup = (name: string, fields: { needs?: string[]; isTiedToCurrent?: boolean; } = {}): ChangeGroup =>
{
  return {
    packages: [buildStepped(name)],
    neededNames: (fields.needs ?? []).map(toSpecName),
    isTiedToCurrent: fields.isTiedToCurrent ?? false,
  };
};

const listGroupedNames = (groups: ChangeGroup[]): string[][] =>
{
  return groups.map(({ packages }) => packages.map(({ change }) => change.name));
};

describe('getStepVersions', () =>
{
  it('reads a step of the change, and refuses one it does not hold', () =>
  {
    const [change] = specBisectPlan.changes;

    if (change === undefined)
    {
      throw new Error('Expected a change in the plan.');
    }

    expect([...getStepVersions(change, 1)]).toEqual([['http', '1.0.0'], ['json', '1.2.0']]);
    expect(() => getStepVersions(change, 4)).toThrow('A change of the bisect holds no step 4.');
  });
});

describe('listVersionsBetween', () =>
{
  const entries = ['2.0.0', '1.2.0', '1.0.0', '3.0.0', '1.10.0'].map((version) =>
  {
    return { version: toSpecVersion(version) };
  });

  it.each([
    { title: 'up', from: '1.0.0', to: '2.0.0', between: ['1.2.0', '1.10.0'] },
    { title: 'down', from: '3.0.0', to: '1.0.0', between: ['2.0.0', '1.10.0', '1.2.0'] },
    { title: 'between one version and itself', from: '2.0.0', to: '2.0.0', between: [] },
  ])('lists those strictly between, on the way $title', ({ from, to, between }) =>
  {
    const listed = listVersionsBetween(entries, { from: toSpecVersion(from), to: toSpecVersion(to) });

    expect(listed.map(({ version }) => version)).toEqual(between);
  });
});

describe('buildChangeGroups', () =>
{
  it.each<{ title: string; needs: Record<string, string[]>; groups: object[]; }>([
    {
      title: 'leaves packages without needs apart',
      needs: { http: [], json: [] },
      groups: [{ names: ['http'], neededNames: [] }, { names: ['json'], neededNames: [] }],
    },
    {
      title: 'names what a package needs, also in turn',
      needs: { http: ['json'], json: ['text'], text: [] },
      groups: [
        { names: ['http'], neededNames: ['json', 'text'] },
        { names: ['json'], neededNames: ['text'] },
        { names: ['text'], neededNames: [] },
      ],
    },
    {
      title: 'joins packages that need each other, also around another one',
      needs: { http: ['json'], json: ['text'], text: ['http', 'yaml'], yaml: [] },
      groups: [{ names: ['http', 'json', 'text'], neededNames: ['yaml'] }, { names: ['yaml'], neededNames: [] }],
    },
  ])('$title', ({ needs, groups }) =>
  {
    const needsByName = new Map(
      Object.entries(needs).map(([name, neededNames]) =>
      {
        const packageNeeds: PackageNeeds = { neededNames: neededNames.map(toSpecName), isTiedToCurrent: false };

        return [toSpecName(name), packageNeeds];
      }),
    );
    const built = buildChangeGroups(Object.keys(needs).map(buildStepped), needsByName);

    expect(built.map(({ packages, neededNames }) =>
    {
      return { names: packages.map(({ change }) => change.name), neededNames: neededNames.toSorted() };
    })).toEqual(groups);
  });
});

describe('orderChangeGroups', () =>
{
  it.each<{ title: string; groups: ChangeGroup[]; names: string[]; }>([
    {
      title: 'by name',
      groups: [buildGroup('yaml'), buildGroup('http'), buildGroup('json')],
      names: ['http', 'json', 'yaml'],
    },
    {
      title: 'behind what each needs',
      groups: [buildGroup('api', { needs: ['yaml'] }), buildGroup('http'), buildGroup('yaml')],
      names: ['http', 'yaml', 'api'],
    },
    {
      title: 'with one tied to the current graph behind every other one but those that need it',
      groups: [
        buildGroup('http', { needs: ['json'] }),
        buildGroup('json', { isTiedToCurrent: true }),
        buildGroup('yaml'),
      ],
      names: ['yaml', 'json', 'http'],
    },
  ])('orders $title', ({ groups, names }) =>
  {
    expect(listGroupedNames(orderChangeGroups(groups)).flat()).toEqual(names);
  });

  it('refuses two groups that need each other', () =>
  {
    const groups = [buildGroup('http', { needs: ['json'] }), buildGroup('json', { needs: ['http'] })];

    expect(() => orderChangeGroups(groups)).toThrow('Two changes of a bisect need each other, and stand as two.');
  });
});
