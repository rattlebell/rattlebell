import { describe, expect, it } from 'vitest';

import type { PlannedKey } from './planned-forms.ts';

import { chooseForm, findUnsupportedKeysFault } from './planned-forms.ts';

describe('chooseForm', () =>
{
  it('answers the form that counts', () =>
  {
    const forms = { supported: 'with the feature', unsupported: 'without it' };

    expect(chooseForm(true, forms)).toBe('with the feature');
    expect(chooseForm(false, forms)).toBe('without it');
  });
});

describe('findUnsupportedKeysFault', () =>
{
  const topLevelKey: PlannedKey = { isSupported: false, holder: null, key: 'colour' };
  const entryKey: PlannedKey = { isSupported: false, holder: 'packages', key: 'shade' };

  const findFault = (json: unknown, plannedKeys: PlannedKey[] = [topLevelKey, entryKey]): string | null =>
  {
    return findUnsupportedKeysFault({ json: json, plannedKeys: plannedKeys, filePath: 'demo/file.json' });
  };

  it.each([
    { case: 'a top-level key, whatever its value', json: { colour: null }, keyText: '"colour"' },
    {
      case: 'a key of one entry among others',
      json: { packages: { json: '1.0.0', text: { shade: 1 } } },
      keyText: '"shade" in "packages"',
    },
    {
      case: 'each of them',
      json: { packages: { text: { shade: 1 } }, colour: 'red' },
      keyText: '"colour" and "shade" in "packages"',
    },
  ])('names $case', ({ json, keyText }) =>
  {
    expect(findFault(json)).toBe(
      `demo/file.json holds ${keyText}, which this version of bell does not support yet.`,
    );
  });

  it('finds none once bell supports the key', () =>
  {
    expect(findFault({ colour: 'red' }, [{ ...topLevelKey, isSupported: true }])).toBeNull();
  });

  it.each([
    { case: 'a document without the keys', json: { name: 'demo', packages: { text: { version: '1.0.0' } } } },
    { case: 'the key of an entry at the top level', json: { shade: 1 } },
    { case: 'a holder that is no object', json: { packages: [{ shade: 1 }] } },
    { case: 'a document that is no object', json: [{ colour: 'red' }] },
    { case: 'a text that is no JSON', json: undefined },
  ])('leaves $case to the schema', ({ json }) =>
  {
    expect(findFault(json)).toBeNull();
  });
});
