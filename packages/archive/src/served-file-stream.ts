import type { BellResult } from '@rattlebell/contract/errors';

import { Readable } from 'node:stream';

type ServedFile = {
  answer: BellResult<Response>;
  // Such as "the toolchain of Rattle <rattle> for <target>".
  fileText: string;
};

// Keep a refusal from the registry and name the file if the answer came without a body.
export const toServedFileBody = (params: ServedFile): BellResult<ReadableStream<Uint8Array>> =>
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

  return { success: true, value: body };
};

export const toServedFileStream = (params: ServedFile): BellResult<Readable> =>
{
  const body = toServedFileBody(params);

  if (!body.success)
  {
    return body;
  }

  const stream = Readable.fromWeb(body.value);

  // A body that breaks off before the caller reads emits its error to nobody, and an error event without a listener ends
  // the process. The stream still answers the error to its reader.
  stream.on('error', () => null);

  return { success: true, value: stream };
};
