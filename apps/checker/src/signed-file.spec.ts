import type { RequestListener } from 'node:http';

import { buffer } from 'node:stream/consumers';
import { gzipSync } from 'node:zlib';

import { answerBytes, answerRedirect, startSpecRegistry } from '@rattlebell/child-process/spec-registry.fixtures';
import { describe, expect, it } from 'vitest';

import { forbidRedirects, loadSignedFile } from './signed-file.ts';

const SIGNED_PATH = '/made-up-folder/file.bin?signature=made-up-signature';

const UNANSWERED_MESSAGE = 'the download got no answer, or one that sends it on to another address';

// The bytes of the file, or the message of why there are none.
const loadSpecFile = async (answer: RequestListener): Promise<Buffer | string> =>
{
  const host = await startSpecRegistry({ [SIGNED_PATH]: answer });
  const loaded = await loadSignedFile({ fetch: fetch, signedUrl: `${host.url}${SIGNED_PATH}`, fileText: 'the file' });

  return loaded.success ? buffer(loaded.value) : loaded.error.message;
};

describe('loadSignedFile', () =>
{
  it('answers the bytes of the file', async () =>
  {
    expect(await loadSpecFile(answerBytes(Buffer.from('a file')))).toEqual(Buffer.from('a file'));
  });

  it('follows no redirect, and names neither address', async () =>
  {
    const otherHost = await startSpecRegistry({ '/other': answerBytes(Buffer.from('another file')) });

    expect(await loadSpecFile(answerRedirect(`${otherHost.url}/other`))).toBe(UNANSWERED_MESSAGE);
    expect(otherHost.requests).toEqual([]);
  });

  it('names the status of a refusal, and nothing of its body', async () =>
  {
    const message = await loadSpecFile((request, response) =>
    {
      response.writeHead(403).end(`<Resource>${request.url ?? ''}</Resource>`);
    });

    expect(message).toBe('the download was refused with the status 403');
  });

  it.each<{ title: string; cause: unknown; }>([
    { title: 'without a cause', cause: undefined },
    {
      title: 'of a host name nobody knows',
      cause: Object.assign(new Error('getaddrinfo ENOTFOUND files.example.com'), { code: 'ENOTFOUND' }),
    },
    {
      title: 'of a refused connection',
      cause: Object.assign(new Error('connect ECONNREFUSED files.example.com:443'), { code: 'ECONNREFUSED' }),
    },
    {
      title: 'of a certificate',
      cause: Object.assign(new Error('certificate of files.example.com'), { code: 'CERT_HAS_EXPIRED' }),
    },
  ])('names nothing of the error of a fetch $title, which can quote the address', async ({ cause }) =>
  {
    const loaded = await loadSignedFile({
      fetch: (input) => Promise.reject(new TypeError(`Failed to fetch ${JSON.stringify(input)}`, { cause: cause })),
      signedUrl: `https://files.example.com${SIGNED_PATH}`,
      fileText: 'the file',
    });

    expect(loaded).toMatchObject({ success: false, error: { message: UNANSWERED_MESSAGE } });
    expect(JSON.stringify(loaded)).not.toMatch(/made-up|example\.com/u);
  });

  it('asks for the bytes as they are stored', async () =>
  {
    const encodings: unknown[] = [];

    await loadSpecFile((request, response) =>
    {
      encodings.push(request.headers['accept-encoding']);
      response.end('a file');
    });

    expect(encodings).toEqual(['identity']);
  });

  it('takes an answer that names the encoding identity', async () =>
  {
    const loaded = await loadSpecFile((_request, response) =>
    {
      response.writeHead(200, { 'content-encoding': 'Identity' }).end('a file');
    });

    expect(loaded).toEqual(Buffer.from('a file'));
  });

  it('refuses an encoded answer, and names no address', async () =>
  {
    const loaded = await loadSpecFile((_request, response) =>
    {
      response.writeHead(200, { 'content-encoding': 'gzip' }).end(gzipSync('a file'));
    });

    expect(loaded).toBe('the download came encoded, not with the bytes of the file as they are stored');
  });
});

describe('forbidRedirects', () =>
{
  it('keeps what else a request says', async () =>
  {
    const inits: (RequestInit | undefined)[] = [];
    const fetchFile = forbidRedirects((_input, init) =>
    {
      inits.push(init);

      return Promise.resolve(new Response());
    });

    await fetchFile('https://files.example.com', { headers: { accept: 'text/plain' }, redirect: 'follow' });

    expect(inits).toEqual([{ headers: { accept: 'text/plain' }, redirect: 'error' }]);
  });
});
