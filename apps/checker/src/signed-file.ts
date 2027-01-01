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

// Its failure names no part of the address: the query opens the file, and the path says where it lies.
export const fetchSignedFile = (fetchFile: typeof fetch, signedUrl: string): Promise<BellResult<Response>> =>
{
  return fetchServedFile({
    fetch: forbidRedirects(fetchFile),
    url: signedUrl,
    buildUnansweredError: () =>
    {
      return {
        code: 'registry-unreachable',
        message: 'the download got no answer, or one that sends it on to another address',
        fix: DOWNLOAD_FIX,
      };
    },
    readRefusedError: (_address, answer) =>
    {
      return {
        code: 'not-found',
        message: `the download was refused with the status ${answer.status}`,
        fix: DOWNLOAD_FIX,
      };
    },
  });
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
