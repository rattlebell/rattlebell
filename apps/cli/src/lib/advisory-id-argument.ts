import type { AdvisoryId } from '@rattlebell/contract/advisories';
import type { BellResult } from '@rattlebell/contract/errors';

import { advisoryIdSchema } from '@rattlebell/contract/advisories';

import { parseSingleArgument } from './package-arguments.ts';

const ID_SOURCE_TEXT = '`bell advisory ls <name>` lists the advisories of a package with their ids.';

export const parseAdvisoryIdArgument = (positionals: string[], usage: string): BellResult<AdvisoryId> =>
{
  const fix = `Run \`${usage}\` with one advisory id, such as RATTLEBELL-2026-0001. ${ID_SOURCE_TEXT}`;

  return parseSingleArgument({
    positionals: positionals,
    usage: usage,
    expected: 'one advisory id',
    fix: fix,
    parseArgument: (text) =>
    {
      const id = advisoryIdSchema.safeParse(text);

      return id.success
        ? { success: true, value: id.data }
        : {
          success: false,
          error: { code: 'invalid-request', message: `The argument "${text}" is no advisory id.`, fix: fix },
        };
    },
  });
};
