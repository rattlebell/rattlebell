import type { BellResult } from '@rattlebell/contract/errors';

import { PassThrough, Readable } from 'node:stream';

type ServedFile = {
  answer: BellResult<Response>;
  // Such as "the toolchain of Rattle <rattle> for <target>".
  fileText: string;
};

// fetch decodes the body of an encoded answer, so its bytes have another hash than those of the file as it is stored.
export const hasStoredBytes = (answer: Response): boolean =>
{
  return (answer.headers.get('content-encoding') ?? 'identity').toLowerCase() === 'identity';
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

// Words the fault of a body itself, since a reader puts the message of the error it meets into its own, and one of the
// connection could quote a signed URL.
const relayBody = (body: Readable): Readable =>
{
  const relayed = new PassThrough();

  body.on('error', () =>
  {
    relayed.destroy(new Error('the connection of the download broke off'));
  });
  // An error event before the caller reads would end the process; the stream still answers the error to its reader.
  relayed.on('error', () => null);
  // A pipe leaves its source open when its target closes early.
  relayed.on('close', () =>
  {
    body.destroy();
  });

  return body.pipe(relayed);
};

export const toServedFileStream = (params: ServedFile): BellResult<Readable> =>
{
  const body = toServedFileBody(params);

  if (!body.success)
  {
    return body;
  }

  return { success: true, value: relayBody(Readable.fromWeb(body.value)) };
};
