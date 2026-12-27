import type { BellResult } from '@rattlebell/contract/errors';

import { Readable } from 'node:stream';

// The file the registry client answered, as a stream; a failed answer stays as it is.
export const toServedFileStream = (params: {
  answer: BellResult<Response>;
  // Such as "the toolchain of Rattle <rattle> for <target>".
  fileText: string;
}): BellResult<Readable> =>
{
  if (!params.answer.success)
  {
    return params.answer;
  }

  const { body } = params.answer.value;

  if (body === null)
  {
    return {
      success: false,
      error: {
        code: 'internal',
        message: `The registry answered ${params.fileText} without a body.`,
        fix:
          `Run the command again. When the registry keeps answering ${params.fileText} without a body, report it to the maintainers of the registry.`,
      },
    };
  }

  const stream = Readable.fromWeb(body);

  // A body that breaks off before the caller reads emits its error to nobody, and an error event without a listener ends
  // the process. The stream still answers the error to its reader.
  stream.on('error', () => null);

  return { success: true, value: stream };
};
