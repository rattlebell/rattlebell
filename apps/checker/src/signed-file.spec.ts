import type { RequestListener } from 'node:http';

import { buffer } from 'node:stream/consumers';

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

  it('names nothing of the error of a fetch, which can quote the address', async () =>
  {
    const loaded = await loadSignedFile({
      fetch: (input) => Promise.reject(new TypeError(`Failed to fetch ${JSON.stringify(input)}`)),
      signedUrl: `https://files.example.com${SIGNED_PATH}`,
      fileText: 'the file',
    });

    expect(loaded).toMatchObject({ success: false, error: { message: UNANSWERED_MESSAGE } });
    expect(JSON.stringify(loaded)).not.toMatch(/made-up|example\.com/u);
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
