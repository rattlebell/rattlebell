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

  const stream = Readable.fromWeb(params.response.body);

  // A body that breaks off before the caller reads emits its error to nobody, and an error event without a listener ends
  // the process. The stream still answers the error to its reader.
  stream.on('error', () => null);

  return { success: true, value: stream };
};
