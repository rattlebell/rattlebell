import { describe, expect, it } from 'vitest';

import { listCommandAliases, listCommandNames } from './command.ts';

describe('listCommandAliases', () =>
{
  it('answers no alias for a command without an alias', () =>
  {
    expect(listCommandAliases({ description: { alias: null } })).toEqual([]);
  });

  it('answers the alias of a command with an alias', () =>
  {
    expect(listCommandAliases({ description: { alias: 'i' } })).toEqual(['i']);
  });
});

describe('listCommandNames', () =>
{
  it('answers the name alone for a command without an alias', () =>
  {
    expect(listCommandNames({ name: 'install', description: { alias: null } })).toEqual(['install']);
  });

  it('answers the name, then the alias', () =>
  {
    expect(listCommandNames({ name: 'install', description: { alias: 'i' } })).toEqual(['install', 'i']);
  });
});
