import type { BellResult } from '@rattlebell/contract/errors';

import { Readable } from 'node:stream';

// The archive a registry response carries, as a stream; archiveText names the archive, such as "the toolchain of
// Rattle <rattle> for <target>".
export const toArchiveStream = (params: {
  response: Response;
  archiveText: string;
}): BellResult<Readable> =>
{
  if (params.response.body === null)
  {
    return {
      success: false,
      error: {
        code: 'internal',
        message: `The registry answered ${params.archiveText} without a body.`,
        fix:
          `Run the command again. When the registry keeps answering ${params.archiveText} without a body, report it to the maintainers of the registry.`,
      },
    };
  }

  return { success: true, value: Readable.fromWeb(params.response.body) };
};
