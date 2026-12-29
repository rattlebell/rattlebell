import { describe, expect, it } from 'vitest';

import { parseAdvisoryIdArgument } from './advisory-id-argument.ts';

const USAGE = 'bell advisory info <id>';
const FIX =
  'Run `bell advisory info <id>` with one advisory id, such as RATTLEBELL-2026-0001. `bell advisory ls <name>` lists the advisories of a package with their ids.';

describe('parseAdvisoryIdArgument', () =>
{
  it('reads one id', () =>
  {
    expect(parseAdvisoryIdArgument(['RATTLEBELL-2026-0001'], USAGE)).toEqual({
      success: true,
      value: 'RATTLEBELL-2026-0001',
    });
  });

  it.each([
    {
      positionals: [],
      message: 'The command takes exactly one advisory id, and got none; the usage is `bell advisory info <id>`.',
    },
    {
      positionals: ['RATTLEBELL-1', 'RATTLEBELL-2'],
      message:
        'The command takes exactly one advisory id, and got 2: RATTLEBELL-1 RATTLEBELL-2; the usage is `bell advisory info <id>`.',
    },
    { positionals: ['CVE-2026-12345'], message: 'The argument "CVE-2026-12345" is no advisory id.' },
    { positionals: ['@acme/file_path'], message: 'The argument "@acme/file_path" is no advisory id.' },
  ])('refuses $positionals and says where the ids stand', ({ positionals, message }) =>
  {
    expect(parseAdvisoryIdArgument(positionals, USAGE)).toEqual({
      success: false,
      error: { code: 'invalid-request', message: message, fix: FIX },
    });
  });
});
