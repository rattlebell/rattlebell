import { describe, expect, it } from 'vitest';

import { listSearchedNames } from './searched-names.ts';

describe('listSearchedNames', () =>
{
  it.each([
    { text: '@acme/secret', names: ['acme__secret'] },
    { text: 'http acme__secret', names: ['acme__secret'] },
    { text: '@acme/secret@1.0.0', names: ['acme__secret'] },
    { text: '"@acme/secret"', names: ['acme__secret'] },
    { text: '@acme/secret,', names: ['acme__secret'] },
    { text: '@acme/secret,@acme/other', names: ['acme__secret', 'acme__other'] },
    { text: 'https://rattlebell.com/packages/@acme/secret/1.0.0', names: ['acme__secret'] },
    { text: '@My-Org/My-Secret', names: ['my_org__my_secret'] },
    { text: 'acme__secret___internal', names: ['acme__secret'] },
    { text: '_acme__secret_', names: ['acme__secret'] },
    { text: "&'a mut [acme__secret::Key<acme__other>]", names: ['acme__secret', 'acme__other'] },
    { text: 'acme__secret @acme/secret', names: ['acme__secret'] },
    { text: 'acme__secret_box', names: ['acme__secret_box'] },
    { text: '@acme/secret-1.0.0', names: ['acme__secret', 'acme__secret_1'] },
    { text: 'acme__secret-1.0.0-beta.2.tgz', names: ['acme__secret', 'acme__secret_1'] },
    { text: 'acme__secret-v1.0', names: ['acme__secret', 'acme__secret_v1'] },
    { text: 'acme__secret-1', names: ['acme__secret_1'] },
    { text: 'secret my_json @acme acme/ 1.0.0', names: [] },
  ])('finds $names in $text', ({ text, names }) =>
  {
    expect(listSearchedNames(text)).toEqual(names);
  });
});
