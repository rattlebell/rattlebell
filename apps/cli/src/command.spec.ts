import { describe, expect, it } from 'vitest';

import type { CommandEntry } from './command.ts';

import { listCommandNames, toCommandEntry } from './command.ts';

const buildSpecInstallEntry = (alias: string | null): CommandEntry =>
{
  return toCommandEntry({
    name: 'install',
    description: {
      alias: alias,
      summary: 'Install the dependencies.',
      usage: 'bell install',
      options: {},
      allowPositionals: false,
      guide: { title: 'Installing', slug: 'installing' },
      note: null,
    },
    implementation: {
      run: () =>
      {
        return Promise.resolve({ success: true, value: null });
      },
      text: () =>
      {
        return '';
      },
    },
  });
};

describe('listCommandNames', () =>
{
  it('answers the name alone for a command without an alias', () =>
  {
    expect(listCommandNames(buildSpecInstallEntry(null))).toEqual(['install']);
  });

  it('answers the name, then the alias', () =>
  {
    expect(listCommandNames(buildSpecInstallEntry('i'))).toEqual(['install', 'i']);
  });
});
