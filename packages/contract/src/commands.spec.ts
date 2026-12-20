import { describe, expect, it } from 'vitest';

import { buildCommandOptionRows } from './commands.ts';

describe('buildCommandOptionRows', () =>
{
  it('writes a flag with its default, a switch with its --no- form, and a value option with its value name', () =>
  {
    const rows = buildCommandOptionRows({
      loud: { type: 'boolean', default: false, description: 'Shout.' },
      polite: {
        type: 'boolean',
        default: null,
        description: 'Say please.',
        negatedDescription: 'Say no please, also in CI.',
      },
      salutation: { type: 'string', default: null, valueName: 'word', description: 'The word to greet with.' },
    });

    expect(rows).toEqual([
      { flag: '--loud', description: 'Shout. Default: false.' },
      { flag: '--polite', description: 'Say please.' },
      { flag: '--no-polite', description: 'Say no please, also in CI.' },
      { flag: '--salutation <word>', description: 'The word to greet with.' },
    ]);
  });

  it('writes no row for a command without options', () =>
  {
    expect(buildCommandOptionRows({})).toEqual([]);
  });
});
