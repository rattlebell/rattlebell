import { describe, expect, it } from 'vitest';

import type { ManifestListName } from './manifest-text.ts';

import { planSpecEntry } from './judged-entries.fixtures.ts';
import { planEntry, planNameSearch, planRangeCompletion } from './lookup-plan.ts';
import { getCursorAtBar, readTextAtBar } from './manifest-cursors.fixtures.ts';
import { readManifestText } from './manifest-text.ts';

const listLookedUpNames = (manifest: object): string[] =>
{
  const reading = readManifestText(JSON.stringify(manifest));

  return reading.entries.flatMap((entry) =>
  {
    const plan = planEntry(reading, entry);

    return plan.kind === 'lookup' ? [`${plan.list} ${plan.lookup.name}`] : [];
  });
};

describe('planEntry', () =>
{
  it('looks up the entries of every list that read, and no path dependency', () =>
  {
    expect(listLookedUpNames({
      dependencies: { a: '^1.0.0', b: { path: '../b' }, c: 'latest' },
      unsafeDependencies: { d: '*' },
      failedProofDependencies: { e: '1.0.0' },
      overrides: { f: '^2.0.0' },
    })).toEqual(['dependencies a', 'unsafeDependencies d', 'failedProofDependencies e', 'overrides f']);
  });

  it('looks up an overridden package through its override alone', () =>
  {
    expect(listLookedUpNames({ dependencies: { a: '^1.0.0' }, overrides: { a: '^2.0.0' } })).toEqual(['overrides a']);
  });

  it('looks up both entries where the override is of the same text', () =>
  {
    expect(listLookedUpNames({ dependencies: { a: '^1.0.0' }, overrides: { a: '^1.0.0' } })).toEqual([
      'dependencies a',
      'overrides a',
    ]);
  });

  it('leaves out the entry of an unreadable override alone', () =>
  {
    const manifest = {
      dependencies: { acme__http: '^1.0.0', b: '^1.0.0' },
      overrides: { acme__http: '^', c: '1.0.0' },
    };

    expect(listLookedUpNames(manifest)).toEqual(['dependencies b', 'overrides c']);
    expect(planSpecEntry(manifest)).toMatchObject({ judgment: { reason: { kind: 'unreadable-override' } } });
    expect(planSpecEntry(manifest, 'overrides')).toMatchObject({ judgment: { reason: { kind: 'unreadable-value' } } });
  });

  it.each([
    { key: 'rattle', value: 'rattle-foundation@' },
    { key: 'minimumReleaseAgeHours', value: 'x' },
    { key: 'minimumReleaseAgeExclude', value: ['A'] },
  ])('looks up nothing while $key does not read', ({ key, value }) =>
  {
    const manifest = {
      [key]: value,
      dependencies: { acme__http: '^1.0.0', b: { path: '../b' } },
      overrides: { c: '^1.0.0' },
    };

    expect(listLookedUpNames(manifest)).toEqual([]);
    expect(planSpecEntry(manifest)).toEqual({
      kind: 'settled',
      judgment: { kind: 'unjudged', reason: { kind: 'unreadable-rules', key: key } },
    });
  });

  it.each<{ title: string; dependency: object; list: ManifestListName; }>([
    { title: 'an override', dependency: { path: '../http' }, list: 'overrides' },
    { title: 'an entry of another list', dependency: { path: '../http' }, list: 'unsafeDependencies' },
    { title: 'an override, the path half typed,', dependency: { path: '' }, list: 'overrides' },
    { title: 'an override, the version half typed,', dependency: { path: '../http', version: '^' }, list: 'overrides' },
  ])('settles $title of a path dependency as a path', ({ dependency, list }) =>
  {
    const manifest = { dependencies: { acme__http: dependency }, [list]: { acme__http: '^1.0.0' } };

    expect(listLookedUpNames(manifest)).toEqual([]);
    expect(planSpecEntry(manifest, list)).toEqual({
      kind: 'settled',
      judgment: { kind: 'unjudged', reason: { kind: 'path' } },
    });
  });

  it('settles a path dependency, a value that does not read, and an overridden entry', () =>
  {
    expect(planSpecEntry({ dependencies: { acme__http: { path: '../http' } } })).toEqual({
      kind: 'settled',
      judgment: { kind: 'unjudged', reason: { kind: 'path' } },
    });
    expect(planSpecEntry({ dependencies: { acme__http: '^' } })).toEqual({
      kind: 'settled',
      judgment: { kind: 'unjudged', reason: { kind: 'unreadable-value' } },
    });
    expect(planSpecEntry({ dependencies: { acme__http: '^1.0.0' }, overrides: { acme__http: '^2.0.0' } })).toEqual({
      kind: 'settled',
      judgment: { kind: 'overridden', range: '^2.0.0' },
    });
  });
});

describe('planRangeCompletion', () =>
{
  it.each([
    '{ "dependencies": { "acme__http": "|" } }',
    '{ "failedProofDependencies": { "acme__http": "not a ran|ge" } }',
    '{ "overrides": { "acme__http": | } }',
    '{ "dependencies": { "acme__http": "^1|" }, "overrides": { "acme__http": "^" } }',
  ])('asks for the package of the entry in %s', (textWithBar) =>
  {
    const { reading } = readTextAtBar(textWithBar);

    expect(planRangeCompletion(reading, getCursorAtBar(textWithBar, 'range'))).toEqual({
      name: 'acme__http',
      rules: reading.rules,
    });
  });

  it.each([
    '{ "dependencies": { "acme__http": { "path": "../http" } }, "overrides": { "acme__http": "^1|" } }',
    '{ "dependencies": { "acme__http": { "path": "" } }, "overrides": { "acme__http": "|" } }',
    '{ "dependencies": { "acme__http": { "path": "../http" } }, "unsafeDependencies": { "acme__http": "|" } }',
  ])('asks for nothing of a path dependency in %s', (textWithBar) =>
  {
    const { reading } = readTextAtBar(textWithBar);

    expect(planRangeCompletion(reading, getCursorAtBar(textWithBar, 'range'))).toBeNull();
  });

  it.each(['"rattle": "x"', '"minimumReleaseAgeHours": ""', '"minimumReleaseAgeExclude": 1'])(
    'asks for nothing beside %s',
    (member) =>
    {
      const textWithBar = `{ ${member}, "dependencies": { "acme__http": "|" } }`;
      const { reading } = readTextAtBar(textWithBar);

      expect(planRangeCompletion(reading, getCursorAtBar(textWithBar, 'range'))).toBeNull();
    },
  );
});

describe('planNameSearch', () =>
{
  it.each([
    { typed: 'acme__ht|tp', text: 'acme__ht' },
    { typed: '@acme/ht|', text: 'acme__ht' },
    { typed: 'File-P|', text: 'file_p' },
  ])('sends the typed start of $typed alone', ({ typed, text }) =>
  {
    expect(planNameSearch(getCursorAtBar(`{ "dependencies": { "${typed}": "^1.0.0" } }`, 'name'))).toBe(text);
  });

  it.each(['|', ' |', `${'a'.repeat(1000)}|`])('sends nothing for %j', (typed) =>
  {
    expect(planNameSearch(getCursorAtBar(`{ "dependencies": { "${typed}" } }`, 'name'))).toBeNull();
  });
});
