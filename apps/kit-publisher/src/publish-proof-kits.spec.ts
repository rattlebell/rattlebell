import type { FakeRegistryAnswer } from '@rattlebell/contract/client.fixtures';
import type { ListedProofKit } from '@rattlebell/contract/toolchains';

import type { RunGh } from './gh.ts';
import type { KitPublisherRunEnd } from './publish-proof-kits.ts';

import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import { Readable } from 'node:stream';

import { startLoopbackServer } from '@rattlebell/child-process/loopback-server.fixtures';
import { createRegistryClient } from '@rattlebell/contract/client';
import {
  buildBytesAnswer,
  buildJsonAnswer,
  createFakeRegistry,
  UNREACHABLE_ANSWER,
} from '@rattlebell/contract/client.fixtures';
import {
  buildProofKitArchivePath,
  buildProofKitReleaseAssetName,
  buildProofKitReleaseTag,
} from '@rattlebell/contract/registry-layout';
import { buildSpecIndexToolchain } from '@rattlebell/contract/toolchains.fixtures';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { createDeadlineFetch } from './deadline-fetch.ts';
import { buildSpecKit } from './listed-kits.fixtures.ts';
import { publishProofKits } from './publish-proof-kits.ts';
import { buildReleaseBody, buildReleaseTitle } from './release-text.ts';

const REGISTRY_ORIGIN = 'https://registry.test';
const LIST_ROUTE = 'GET /api/v1/toolchains';
const RELEASES_CALL = 'api --paginate --slurp repos/rattlebell/rattlebell/releases?per_page=100';

const firstBytes = Buffer.from('the archive of the first kit');
const secondBytes = Buffer.from('the archive of the second kit');
const firstKit = buildSpecKit('a', firstBytes);
const secondKit = buildSpecKit('b', secondBytes);
const firstTag = buildProofKitReleaseTag(firstKit);
const secondTag = buildProofKitReleaseTag(secondKit);

// By the route of createFakeRegistry.
type RegistryAnswers = Record<string, FakeRegistryAnswer>;

const buildKitRoute = (kit: ListedProofKit): string =>
{
  return `GET ${buildProofKitArchivePath(kit)}`;
};

const buildListAnswer = (kits: ListedProofKit[]): FakeRegistryAnswer =>
{
  const toolchains = kits.map((kit) =>
  {
    return buildSpecIndexToolchain({
      rattle: kit.rattle,
      verifiedAt: '2026-12-21T10:00:00Z',
      archive: { integrity: kit.proofKitIntegrity, sizeBytes: 1 },
      proofKit: { integrity: kit.proofKitIntegrity, sizeBytes: kit.sizeBytes },
    });
  });

  return buildJsonAnswer(200, { toolchains: toolchains });
};

type StandInAsset = {
  name: string;
  size: number;
  state: string;
  digest: string;
};

const buildStandInAsset = (name: string, bytes: Buffer): StandInAsset =>
{
  return {
    name: name,
    size: bytes.length,
    state: 'uploaded',
    digest: `sha256:${createHash('sha256').update(bytes).digest('hex')}`,
  };
};

// A release as the REST API of GitHub answers it, with the text it was created with.
type StandInRelease = {
  tag_name: string;
  draft: boolean;
  assets: StandInAsset[];
  title: string;
  body: string;
};

const buildStandInRelease = (params: { kit: ListedProofKit; bytes: Buffer; isDraft: boolean; }): StandInRelease =>
{
  return {
    tag_name: buildProofKitReleaseTag(params.kit),
    draft: params.isDraft,
    assets: [buildStandInAsset(buildProofKitReleaseAssetName(params.kit), params.bytes)],
    title: '',
    body: '',
  };
};

type StandInGithub = {
  runGh: RunGh;
  releases: StandInRelease[];
  // The first three arguments of each call, with the whole of a read.
  calls: string[];
  uploadedFilePaths: string[];
};

// Keeps the releases the calls of gh leave, as GitHub would: a draft becomes a release by an edit. A delete takes the
// published release of a tag first, the worse of the two gh may take.
const createStandInGithub = (params: {
  releases?: StandInRelease[];
  // The tag whose upload arrives with other bytes.
  corruptedTag?: string;
  // The call, in the form of the calls below, that fails.
  failingCall?: string;
  // Which of the equal calls fails, counted from 1; the first when left out.
  failingOccurrence?: number;
}): StandInGithub =>
{
  const github: StandInGithub = {
    runGh: () => Promise.resolve({ success: true, value: '' }),
    releases: [],
    calls: [],
    uploadedFilePaths: [],
  };
  github.releases.push(...(params.releases ?? []));

  const findRelease = (tag: string): StandInRelease =>
  {
    const release = github.releases.find((candidate) => candidate.tag_name === tag && !candidate.draft)
      ?? github.releases.find((candidate) => candidate.tag_name === tag);

    if (release === undefined)
    {
      throw new Error(`release not found: ${tag}`);
    }

    return release;
  };

  const createRelease = async (args: string[]): Promise<void> =>
  {
    const [, , tag = '', filePath = ''] = args;
    const bytes = await readFile(filePath);
    const storedBytes = tag === params.corruptedTag ? Buffer.alloc(bytes.length) : bytes;
    const release: StandInRelease = {
      tag_name: tag,
      draft: args.includes('--draft'),
      assets: [buildStandInAsset(basename(filePath), storedBytes)],
      title: args[args.indexOf('--title') + 1] ?? '',
      body: await readFile(args[args.indexOf('--notes-file') + 1] ?? '', 'utf8'),
    };

    github.uploadedFilePaths.push(filePath);
    github.releases.push(release);
  };

  github.runGh = async (args) =>
  {
    const isRead = args[0] === 'api';
    const call = isRead ? args.join(' ') : args.slice(0, 3).join(' ');

    github.calls.push(call);

    const occurrence = github.calls.filter((earlierCall) => earlierCall === call).length;

    if (call === params.failingCall && occurrence === (params.failingOccurrence ?? 1))
    {
      return { success: false, error: `gh ${call} exited with the code 1.\nHTTP 502` };
    }

    if (isRead)
    {
      return { success: true, value: JSON.stringify([github.releases]) };
    }

    expect(args[args.indexOf('--repo') + 1]).toBe('rattlebell/rattlebell');

    const [, action, tag = ''] = args;

    switch (action)
    {
      case 'create':
        await createRelease(args);
        break;
      case 'edit':
        expect(args).toContain('--latest=false');
        findRelease(tag).draft = !args.includes('--draft=false');
        break;
      case 'delete':
      {
        const release = findRelease(tag);

        // A draft has no tag to clean up.
        expect(args.includes('--cleanup-tag')).toBe(!release.draft);
        github.releases.splice(github.releases.indexOf(release), 1);
        break;
      }
      default:
        throw new Error(`The spec expected no call gh ${call}.`);
    }

    return { success: true, value: '' };
  };

  return github;
};

const createAnsweringFetch = (answers: RegistryAnswers): typeof fetch =>
{
  const registry = createFakeRegistry();

  for (const [route, answer] of Object.entries(answers))
  {
    registry.answerRoute(route, [answer]);
  }

  return registry.fetch;
};

const runPublisherWithFetch = async (
  registryFetch: typeof fetch,
  github: StandInGithub,
): Promise<{ end: KitPublisherRunEnd; lines: string[]; }> =>
{
  const lines: string[] = [];
  const end = await publishProofKits({
    registry: createRegistryClient({ baseUrl: REGISTRY_ORIGIN, token: null, fetch: registryFetch }),
    runGh: github.runGh,
    writeLine: (line) =>
    {
      lines.push(line);
    },
  });

  return { end: end, lines: lines };
};

const runPublisher = (
  answers: RegistryAnswers,
  github: StandInGithub,
): Promise<{ end: KitPublisherRunEnd; lines: string[]; }> =>
{
  return runPublisherWithFetch(createAnsweringFetch(answers), github);
};

const listReleaseStates = (github: StandInGithub): string[] =>
{
  return github.releases.map((release) => `${release.draft ? 'draft' : 'published'} ${release.tag_name}`);
};

const bothKitAnswers: RegistryAnswers = {
  [LIST_ROUTE]: buildListAnswer([firstKit, secondKit]),
  [buildKitRoute(firstKit)]: buildBytesAnswer(200, firstBytes),
  [buildKitRoute(secondKit)]: buildBytesAnswer(200, secondBytes),
};

describe('publishProofKits', () =>
{
  it('uploads a kit as a draft, reads it back, publishes it, and deletes the downloaded file', async () =>
  {
    const github = createStandInGithub({});

    const run = await runPublisher(
      { [LIST_ROUTE]: buildListAnswer([firstKit]), [buildKitRoute(firstKit)]: buildBytesAnswer(200, firstBytes) },
      github,
    );

    expect(run).toEqual({ end: 'complete', lines: [`Published ${firstTag}.`] });
    expect(github.calls).toEqual([
      RELEASES_CALL,
      `release create ${firstTag}`,
      RELEASES_CALL,
      `release edit ${firstTag}`,
    ]);
    expect(github.releases).toEqual([{
      ...buildStandInRelease({ kit: firstKit, bytes: firstBytes, isDraft: false }),
      title: buildReleaseTitle(firstKit),
      body: buildReleaseBody(firstKit),
    }]);
    await expect(stat(dirname(github.uploadedFilePaths[0] ?? ''))).rejects.toThrow('ENOENT');
  });

  it('changes nothing when every listed kit has its release', async () =>
  {
    const github = createStandInGithub({
      releases: [buildStandInRelease({ kit: firstKit, bytes: firstBytes, isDraft: false })],
    });

    const run = await runPublisher({ [LIST_ROUTE]: buildListAnswer([firstKit]) }, github);

    expect(run).toEqual({ end: 'complete', lines: [] });
    expect(github.calls).toEqual([RELEASES_CALL]);
  });

  it('warns of a kit the registry does not serve at the moment, publishes the next, and ends complete', async () =>
  {
    const github = createStandInGithub({});

    const run = await runPublisher(
      { ...bothKitAnswers, [buildKitRoute(firstKit)]: buildBytesAnswer(403, null) },
      github,
    );

    expect(run.end).toBe('complete');
    expect(run.lines).toEqual([
      expect.stringMatching(new RegExp(`^::warning::${firstTag} is not published: .* the status 403\\.$`, 'u')),
      `Published ${secondTag}.`,
    ]);
    expect(listReleaseStates(github)).toEqual([`published ${secondTag}`]);
  });

  it('uploads nothing of a kit the registry answers as not found or with other bytes, and ends faulty', async () =>
  {
    const github = createStandInGithub({});
    const notFound = { code: 'proof-kit-not-found', message: 'No such kit.\n::notice::x', fix: 'None.' };

    const run = await runPublisher({
      [LIST_ROUTE]: buildListAnswer([firstKit, secondKit]),
      [buildKitRoute(firstKit)]: buildJsonAnswer(404, notFound),
      [buildKitRoute(secondKit)]: buildBytesAnswer(200, Buffer.alloc(secondBytes.length)),
    }, github);

    expect(run.end).toBe('faulty');
    expect(run.lines).toHaveLength(2);
    expect(run.lines[0]).toBe(`::error::${firstTag} is not published: No such kit.%0A::notice::x`);
    expect(run.lines[1]?.startsWith(`::error::${secondTag} is not published: `)).toBe(true);
    expect(github.calls).toEqual([RELEASES_CALL]);
  });

  it('leaves an asset that arrived with another digest as a draft, which the next run makes anew', async () =>
  {
    const github = createStandInGithub({ corruptedTag: firstTag });

    const run = await runPublisher(bothKitAnswers, github);

    expect(run.end).toBe('faulty');
    expect(run.lines[0]?.startsWith(`::error::GitHub holds no single draft ${firstTag} `)).toBe(true);
    expect(listReleaseStates(github)).toEqual([`draft ${firstTag}`, `published ${secondTag}`]);

    const nextGithub = createStandInGithub({ releases: github.releases });

    expect(await runPublisher(bothKitAnswers, nextGithub)).toEqual({
      end: 'complete',
      lines: [`Discarded the draft ${firstTag}, which an earlier run left.`, `Published ${firstTag}.`],
    });
    expect(listReleaseStates(nextGithub)).toEqual([`published ${secondTag}`, `published ${firstTag}`]);
  });

  it('publishes no kit whose earlier draft it could not discard, since gh names both by one tag', async () =>
  {
    const github = createStandInGithub({
      releases: [buildStandInRelease({ kit: firstKit, bytes: Buffer.from('broken'), isDraft: true })],
      failingCall: `release delete ${firstTag}`,
    });

    const run = await runPublisher(bothKitAnswers, github);

    expect(run.end).toBe('faulty');
    expect(listReleaseStates(github)).toEqual([`draft ${firstTag}`, `draft ${firstTag}`, `published ${secondTag}`]);
  });

  it('goes on with the next kit after a call of gh failed, and ends faulty', async () =>
  {
    const github = createStandInGithub({ failingCall: `release create ${firstTag}` });

    expect(await runPublisher(bothKitAnswers, github)).toEqual({
      end: 'faulty',
      lines: [
        `::error::gh release create ${firstTag} exited with the code 1.%0AHTTP 502`,
        `Published ${secondTag}.`,
      ],
    });
    expect(github.calls).toEqual([
      RELEASES_CALL,
      `release create ${firstTag}`,
      `release create ${secondTag}`,
      RELEASES_CALL,
      `release edit ${secondTag}`,
    ]);
  });

  it.each([
    { case: 'the read of its draft', failingCall: RELEASES_CALL, failingOccurrence: 2 },
    { case: 'its edit', failingCall: `release edit ${firstTag}`, failingOccurrence: 1 },
  ])('leaves a kit as a draft when $case fails, publishes the next, and ends faulty', async (testCase) =>
  {
    const github = createStandInGithub({
      failingCall: testCase.failingCall,
      failingOccurrence: testCase.failingOccurrence,
    });

    expect(await runPublisher(bothKitAnswers, github)).toEqual({
      end: 'faulty',
      lines: [
        `::error::gh ${testCase.failingCall} exited with the code 1.%0AHTTP 502`,
        `Published ${secondTag}.`,
      ],
    });
    expect(listReleaseStates(github)).toEqual([`draft ${firstTag}`, `published ${secondTag}`]);
  });

  it('withdraws the release of a kit the registry no longer lists, with its tag, and no release of another kind', async () =>
  {
    const cliRelease: StandInRelease = { tag_name: 'cli-v0.7.0', draft: false, assets: [], title: '', body: '' };
    const github = createStandInGithub({
      releases: [
        cliRelease,
        buildStandInRelease({ kit: firstKit, bytes: firstBytes, isDraft: false }),
        buildStandInRelease({ kit: secondKit, bytes: secondBytes, isDraft: false }),
      ],
    });

    expect(await runPublisher({ [LIST_ROUTE]: buildListAnswer([secondKit]) }, github)).toEqual({
      end: 'complete',
      lines: [`Withdrew the release ${firstTag}, whose kit the registry no longer lists.`],
    });
    expect(listReleaseStates(github)).toEqual(['published cli-v0.7.0', `published ${secondTag}`]);
  });

  it('discards the drafts first, then withdraws, and publishes last, so a slow copy delays no withdrawal', async () =>
  {
    const thirdBytes = Buffer.from('the archive of the third kit');
    const thirdKit = buildSpecKit('c', thirdBytes);
    const github = createStandInGithub({
      releases: [
        buildStandInRelease({ kit: secondKit, bytes: secondBytes, isDraft: false }),
        buildStandInRelease({ kit: thirdKit, bytes: thirdBytes, isDraft: true }),
      ],
    });

    await runPublisher(
      { [LIST_ROUTE]: buildListAnswer([firstKit]), [buildKitRoute(firstKit)]: buildBytesAnswer(200, firstBytes) },
      github,
    );

    expect(github.calls.filter((call) => call !== RELEASES_CALL)).toEqual([
      `release delete ${buildProofKitReleaseTag(thirdKit)}`,
      `release delete ${secondTag}`,
      `release create ${firstTag}`,
      `release edit ${firstTag}`,
    ]);
  });

  it.each<{ case: string; fetchFirstKit: () => Promise<Response>; }>([
    {
      case: 'stalls in its body until the deadline',
      fetchFirstKit: async () =>
      {
        const stallingUrl = await startLoopbackServer((_, response) =>
        {
          response.write(firstBytes.subarray(0, 5));
        });

        return createDeadlineFetch(300)(stallingUrl);
      },
    },
    {
      case: 'breaks off right after its headers',
      fetchFirstKit: () =>
      {
        const body = new ReadableStream({
          start: (controller) =>
          {
            controller.error(new Error('connection reset'));
          },
        });

        return Promise.resolve(new Response(body));
      },
    },
  ])('reports a download that $case as an error, and publishes the next kit', async (testCase) =>
  {
    const firstKitUrl = `${REGISTRY_ORIGIN}${buildProofKitArchivePath(firstKit)}`;
    const answerOthers = createAnsweringFetch(bothKitAnswers);
    const github = createStandInGithub({});
    // An error event without a listener throws out of emit and ends the process, which no test of Vitest fails for.
    const emit = vi.spyOn(Readable.prototype, 'emit');
    onTestFinished(() =>
    {
      emit.mockRestore();
    });

    const run = await runPublisherWithFetch(
      (input, init) => input === firstKitUrl ? testCase.fetchFirstKit() : answerOthers(input, init),
      github,
    );

    expect(run.end).toBe('faulty');
    expect(run.lines).toHaveLength(2);
    expect(run.lines[0]).toMatch(`::error::${firstTag} is not published: Reading the archive stream failed`);
    expect(run.lines[1]).toBe(`Published ${secondTag}.`);
    expect(emit.mock.results.filter((result) => result.type === 'throw')).toEqual([]);
    expect(listReleaseStates(github)).toEqual([`published ${secondTag}`]);
  });

  it.each<{ case: string; answers: RegistryAnswers; }>([
    { case: 'names no toolchain', answers: { [LIST_ROUTE]: buildListAnswer([]) } },
    { case: 'does not load', answers: { [LIST_ROUTE]: UNREACHABLE_ANSWER } },
    { case: 'does not parse', answers: { [LIST_ROUTE]: buildJsonAnswer(200, { toolchains: 'none' }) } },
  ])('calls no gh and ends faulty when the list $case', async (testCase) =>
  {
    const github = createStandInGithub({
      releases: [
        buildStandInRelease({ kit: firstKit, bytes: firstBytes, isDraft: false }),
        buildStandInRelease({ kit: secondKit, bytes: secondBytes, isDraft: true }),
      ],
    });

    const run = await runPublisher(testCase.answers, github);

    expect(run.end).toBe('faulty');
    expect(run.lines).toHaveLength(1);
    expect(run.lines[0]?.startsWith('::error::')).toBe(true);
    expect(github.calls).toEqual([]);
  });

  it('changes nothing and ends faulty when the releases do not load', async () =>
  {
    const github = createStandInGithub({ failingCall: RELEASES_CALL });

    expect((await runPublisher(bothKitAnswers, github)).end).toBe('faulty');
    expect(github.calls).toEqual([RELEASES_CALL]);
  });

  it('warns of a kit too large for an asset, and ends faulty for a published release with other bytes', async () =>
  {
    const tooLargeKit = { ...firstKit, sizeBytes: 2 ** 31 };
    const github = createStandInGithub({
      releases: [buildStandInRelease({ kit: secondKit, bytes: Buffer.from('changed'), isDraft: false })],
    });

    const run = await runPublisher({ [LIST_ROUTE]: buildListAnswer([tooLargeKit, secondKit]) }, github);

    expect(run.end).toBe('faulty');
    expect(run.lines).toHaveLength(2);
    expect(run.lines[0]?.startsWith(`::warning::${firstTag} is not published: `)).toBe(true);
    expect(run.lines[1]?.startsWith(`::error::The published release ${secondTag} `)).toBe(true);
    expect(github.calls).toEqual([RELEASES_CALL]);
  });
});
