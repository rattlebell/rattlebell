import type { BellErrorCode, BellResult } from './errors.ts';

import { describe, expect, it, vi } from 'vitest';

import { downloadSignedFile, loadMembersFirst } from './member-reading.ts';

const buildFailure = (code: BellErrorCode, message = 'A message.'): BellResult<never> =>
{
  return { success: false, error: { code: code, message: message, fix: 'A fix.' } };
};

type OwnedValue = { owner: string; };

const createLoad = (answer: BellResult<OwnedValue>) =>
{
  return vi.fn<() => Promise<BellResult<OwnedValue>>>().mockResolvedValue(answer);
};

const isOfAcme = (value: OwnedValue): boolean =>
{
  return value.owner === 'acme';
};

describe('loadMembersFirst', () =>
{
  const acmeAnswer: BellResult<OwnedValue> = { success: true, value: { owner: 'acme' } };
  const notFoundForMembers = buildFailure('not-found', 'The members have no such package.');

  it('answers what the members read as private, and asks nobody else', async () =>
  {
    const loadForEverybody = createLoad(acmeAnswer);

    expect(
      await loadMembersFirst({
        loadForMembers: createLoad(acmeAnswer),
        loadForEverybody: loadForEverybody,
        isOfScope: isOfAcme,
      }),
    ).toEqual({ visibility: 'private', result: acmeAnswer });
    expect(loadForEverybody).not.toHaveBeenCalled();
  });

  it.each<BellErrorCode>(['unauthenticated', 'token-kind-refused', 'rate-limited', 'internal', 'registry-unreachable'])(
    'answers %s of the members as it is, and asks nobody else',
    async (code) =>
    {
      const loadForEverybody = createLoad(acmeAnswer);

      expect(
        await loadMembersFirst({
          loadForMembers: createLoad(buildFailure(code)),
          loadForEverybody: loadForEverybody,
          isOfScope: isOfAcme,
        }),
      ).toEqual({ visibility: null, result: buildFailure(code) });
      expect(loadForEverybody).not.toHaveBeenCalled();
    },
  );

  it.each<{ title: string; forEverybody: BellResult<OwnedValue>; expected: unknown; }>([
    {
      title: 'the answer for everybody as public',
      forEverybody: acmeAnswer,
      expected: { visibility: 'public', result: acmeAnswer },
    },
    {
      title: 'the error for everybody',
      forEverybody: buildFailure('internal'),
      expected: { visibility: null, result: buildFailure('internal') },
    },
    {
      title: 'the not-found of the members where another scope owns the answer for everybody',
      forEverybody: { success: true, value: { owner: 'globex' } },
      expected: { visibility: null, result: notFoundForMembers },
    },
  ])('answers $title once the members get not-found', async ({ forEverybody, expected }) =>
  {
    const loadForMembers = createLoad(notFoundForMembers);
    const loadForEverybody = createLoad(forEverybody);

    expect(
      await loadMembersFirst({
        loadForMembers: loadForMembers,
        loadForEverybody: loadForEverybody,
        isOfScope: isOfAcme,
      }),
    ).toEqual(expected);
    expect(loadForMembers).toHaveBeenCalledOnce();
    expect(loadForEverybody).toHaveBeenCalledOnce();
  });
});

describe('downloadSignedFile', () =>
{
  const file: BellResult<Response> = { success: true, value: new Response('file bytes') };
  const firstAddress: BellResult<string> = { success: true, value: 'https://storage.example.com/file?signature=1' };
  const secondAddress: BellResult<string> = { success: true, value: 'https://storage.example.com/file?signature=2' };
  const refusal = buildFailure('not-found', 'The first refusal.');
  const secondRefusal = buildFailure('not-found', 'The second refusal.');
  const unanswered = buildFailure('registry-unreachable');
  const failedAddress = buildFailure('internal');

  it.each<{
    title: string;
    addresses: BellResult<string>[];
    downloads: BellResult<Response>[];
    expected: BellResult<Response>;
  }>([
    { title: 'the first download', addresses: [firstAddress], downloads: [file], expected: file },
    {
      title: 'a storage without an answer, with no further address',
      addresses: [firstAddress],
      downloads: [unanswered],
      expected: unanswered,
    },
    {
      title: 'a failed address, with no download and no further address',
      addresses: [failedAddress],
      downloads: [],
      expected: failedAddress,
    },
    {
      title: 'the download at a second address after a refusal',
      addresses: [firstAddress, secondAddress],
      downloads: [refusal, file],
      expected: file,
    },
    {
      title: 'the second refusal, with no third address',
      addresses: [firstAddress, secondAddress],
      downloads: [refusal, secondRefusal],
      expected: secondRefusal,
    },
    {
      title: 'the error of a second address that fails after a refusal',
      addresses: [firstAddress, failedAddress],
      downloads: [refusal],
      expected: failedAddress,
    },
  ])('answers $title', async ({ addresses, downloads, expected }) =>
  {
    const loadAddress = vi.fn<() => Promise<BellResult<string>>>();
    const download = vi.fn<(signedUrl: string) => Promise<BellResult<Response>>>();

    for (const address of addresses)
    {
      loadAddress.mockResolvedValueOnce(address);
    }

    for (const answer of downloads)
    {
      download.mockResolvedValueOnce(answer);
    }

    expect(await downloadSignedFile({ loadAddress: loadAddress, download: download })).toBe(expected);
    expect(loadAddress).toHaveBeenCalledTimes(addresses.length);
    expect(download.mock.calls).toEqual(
      addresses.flatMap((address) => address.success ? [[address.value]] : []),
    );
  });
});
