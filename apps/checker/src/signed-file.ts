import type { BellResult } from '@rattlebell/contract/errors';
import type { Readable } from 'node:stream';

import { toServedFileStream } from '@rattlebell/archive/served-file-stream';
import { fetchServedFile } from '@rattlebell/contract/client';

// A BellError takes a fix, which the reason of a check leaves out.
export const DOWNLOAD_FIX =
  'Queue the check again; if it keeps failing, report this message to the maintainers of rattlebell.';

// A redirect would hand a token or a signed address to a host the registry did not name.
export const forbidRedirects = (fetchFile: typeof fetch): typeof fetch =>
{
  return (input, init) =>
  {
    return fetchFile(input, { ...init, redirect: 'error' });
  };
};

// fetch decodes an answer by its content-encoding, and the hash of a signed file is that of its bytes as they are stored.
const requestStoredBytes = (fetchFile: typeof fetch): typeof fetch =>
{
  return (input, init) =>
  {
    const headers = new Headers(init?.headers);

    headers.set('accept-encoding', 'identity');

    return fetchFile(input, { ...init, headers: headers });
  };
};

// fetchServedFile names the address for a fault of the connection, which it tells by the cause of the error.
const hideFetchFaults = (fetchFile: typeof fetch): typeof fetch =>
{
  return (input, init) =>
  {
    return fetchFile(input, init).catch(() => Promise.reject(new Error('the download got no answer')));
  };
};

const hasStoredBytes = (answer: Response): boolean =>
{
  return (answer.headers.get('content-encoding') ?? 'identity').toLowerCase() === 'identity';
};

// Its failure names no part of the address: the query opens the file, and the path says where it lies.
export const fetchSignedFile = async (
  fetchFile: typeof fetch,
  signedUrl: string,
): Promise<BellResult<Response>> =>
{
  const answer = await fetchServedFile({
    fetch: hideFetchFaults(requestStoredBytes(forbidRedirects(fetchFile))),
    url: signedUrl,
    buildUnansweredError: () =>
    {
      return {
        code: 'registry-unreachable',
        message: 'the download got no answer, or one that sends it on to another address',
        fix: DOWNLOAD_FIX,
      };
    },
    readRefusedError: (_address, refusal) =>
    {
      return {
        code: 'not-found',
        message: `the download was refused with the status ${refusal.status}`,
        fix: DOWNLOAD_FIX,
      };
    },
  });

  if (!answer.success || hasStoredBytes(answer.value))
  {
    return answer;
  }

  // An open transfer nobody reads holds the process, and a body that failed already refuses the cancel.
  answer.value.body?.cancel().catch(() => null);

  return {
    success: false,
    error: {
      code: 'internal',
      message: 'the download came encoded, not with the bytes of the file as they are stored',
      fix: DOWNLOAD_FIX,
    },
  };
};

export const loadSignedFile = async (params: {
  fetch: typeof fetch;
  signedUrl: string;
  // What an error calls the file, such as `the tarball`.
  fileText: string;
}): Promise<BellResult<Readable>> =>
{
  return toServedFileStream({
    answer: await fetchSignedFile(params.fetch, params.signedUrl),
    fileText: params.fileText,
  });
};
