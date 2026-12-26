import type { FakeRegistryAnswer } from '@rattlebell/contract/client.fixtures';
import type {
  CompilerArchiveKind,
  ImportedToolchain,
  ListedCompilerArchive,
  ListedToolchain,
} from '@rattlebell/contract/listed-toolchains';

import type { RunGh } from './gh.ts';
import type { KitPublisherRunEnd } from './publish-proof-kits.ts';
import type { ProofKitRelease } from './release-plan.ts';

import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import { Readable } from 'node:stream';

import { computeIntegrity } from '@rattlebell/archive/integrity';
import { startLoopbackServer } from '@rattlebell/child-process/loopback-server.fixtures';
import { createRegistryClient } from '@rattlebell/contract/client';
import {
  buildBytesAnswer,
  buildJsonAnswer,
  createFakeRegistry,
  UNREACHABLE_ANSWER,
} from '@rattlebell/contract/client.fixtures';
import { buildSpecFoundationCompiler } from '@rattlebell/contract/compilers.fixtures';
import { buildSpecImportedToolchain, SPEC_BUILT_TOOLCHAIN } from '@rattlebell/contract/listed-toolchains.fixtures';
import { buildCompilerArchivePath, buildCompilerProofKitReleaseAssetName } from '@rattlebell/contract/registry-layout';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { createDeadlineFetch } from './deadline-fetch.ts';
import { publishProofKits } from './publish-proof-kits.ts';
import { getSpecRelease } from './release-plan.fixtures.ts';
import { buildReleaseBody, buildReleaseTitle } from './release-text.ts';

const REGISTRY_ORIGIN = 'https://registry.test';
const LIST_ROUTE = 'GET /api/v1/toolchain-list';
const RELEASES_CALL = 'api --paginate --slurp repos/rattlebell/rattlebell/releases?per_page=100';

const archiveKinds: CompilerArchiveKind[] = ['build', 'proof-kit'];

type SpecKit = {
  toolchain: ImportedToolchain;
  release: ProofKitRelease;
  bytes: Record<CompilerArchiveKind, Buffer>;
};

// A listed toolchain whose archives are bytes that name the version, with the release the registry asks for.
const buildSpecKit = (version: string): SpecKit =>
{
  const buildBytes = Buffer.from(`the build archive of ${version}`);
  const proofKitBytes = Buffer.from(`the proof kit of ${version}`);
  const imported = buildSpecImportedToolchain({
    compiler: buildSpecFoundationCompiler(version),
    importedAt: '2026-12-21T09:00:00.000Z',
    proofKit: { integrity: computeIntegrity(proofKitBytes), sizeBytes: proofKitBytes.length },
  });
  const toolchain: ImportedToolchain = {
    ...imported,
    archives: {
      ...imported.archives,
      build: { integrity: computeIntegrity(buildBytes), sizeBytes: buildBytes.length },
    },
  };

  return {
    toolchain: toolchain,
    release: getSpecRelease(toolchain),
    bytes: { 'build': buildBytes, 'proof-kit': proofKitBytes },
  };
};

const getArchive = (kit: SpecKit, kind: CompilerArchiveKind): ListedCompilerArchive =>
{
  const archive = kit.release.archives.find((candidate) => candidate.kind === kind);

  if (archive === undefined)
  {
    throw new Error(`The release holds no archive ${kind}.`);
  }

  return archive;
};

const getAssetName = (kit: SpecKit, kind: CompilerArchiveKind): string =>
{
  return buildCompilerProofKitReleaseAssetName(getArchive(kit, kind));
};

const firstKit = buildSpecKit('0.1.0');
const secondKit = buildSpecKit('0.2.0');
const firstTag = firstKit.release.tag;
const secondTag = secondKit.release.tag;

// By the route of createFakeRegistry.
type RegistryAnswers = Record<string, FakeRegistryAnswer>;

const buildArchiveRoute = (kit: SpecKit, kind: CompilerArchiveKind): string =>
{
  return `GET ${buildCompilerArchivePath(getArchive(kit, kind))}`;
};

const buildListAnswer = (toolchains: ListedToolchain[]): FakeRegistryAnswer =>
{
  return buildJsonAnswer(200, { toolchains: toolchains });
};

// The list of the kits and the bytes of their archives.
const buildKitAnswers = (kits: SpecKit[]): RegistryAnswers =>
{
  const archiveAnswers = kits.flatMap((kit) =>
  {
    return archiveKinds.map((kind) => [buildArchiveRoute(kit, kind), buildBytesAnswer(200, kit.bytes[kind])] as const);
  });

  return { [LIST_ROUTE]: buildListAnswer(kits.map((kit) => kit.toolchain)), ...Object.fromEntries(archiveAnswers) };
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

const buildStandInRelease = (kit: SpecKit, isDraft: boolean): StandInRelease =>
{
  return {
    tag_name: kit.release.tag,
    draft: isDraft,
    assets: archiveKinds.map((kind) => buildStandInAsset(getAssetName(kit, kind), kit.bytes[kind])),
    title: '',
    body: '',
  };
};

const buildOtherRelease = (tag: string, isDraft: boolean): StandInRelease =>
{
  return { tag_name: tag, draft: isDraft, assets: [], title: '', body: '' };
};

type StandInGithub = {
  runGh: RunGh;
  releases: StandInRelease[];
  // The first three arguments of each call, with the whole of a read.
  calls: string[];
  // The files of each release create.
  uploads: string[][];
};

// Keeps the releases the calls of gh leave, as GitHub would: a draft becomes a release by an edit. A delete takes the
// published release of a tag first, the worse of the two gh may take.
const createStandInGithub = (params: {
  releases?: StandInRelease[];
  // The asset whose upload arrives with other bytes.
  corruptedAssetName?: string;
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
    uploads: [],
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

  const storeAsset = async (filePath: string): Promise<StandInAsset> =>
  {
    const name = basename(filePath);
    const bytes = await readFile(filePath);

    return buildStandInAsset(name, name === params.corruptedAssetName ? Buffer.alloc(bytes.length) : bytes);
  };

  const createRelease = async (args: string[]): Promise<void> =>
  {
    const [, , tag = '', ...rest] = args;
    const filePaths = rest.slice(0, rest.findIndex((argument) => argument.startsWith('--')));
    const release: StandInRelease = {
      tag_name: tag,
      draft: args.includes('--draft'),
      assets: await Promise.all(filePaths.map(storeAsset)),
      title: args[args.indexOf('--title') + 1] ?? '',
      body: await readFile(args[args.indexOf('--notes-file') + 1] ?? '', 'utf8'),
    };

    github.uploads.push(filePaths);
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

const bothKitAnswers = buildKitAnswers([firstKit, secondKit]);

describe('publishProofKits', () =>
{
  it('uploads both archives in one call as a draft, reads them back, publishes, and deletes the files', async () =>
  {
    const github = createStandInGithub({});

    const run = await runPublisher(buildKitAnswers([firstKit]), github);

    expect(run).toEqual({ end: 'complete', lines: [`Published ${firstTag}.`] });
    expect(github.calls).toEqual([
      RELEASES_CALL,
      `release create ${firstTag}`,
      RELEASES_CALL,
      `release edit ${firstTag}`,
    ]);
    expect(github.releases).toEqual([{
      ...buildStandInRelease(firstKit, false),
      title: buildReleaseTitle(firstKit.release),
      body: buildReleaseBody(firstKit.release),
    }]);
    expect(github.uploads.map((filePaths) => filePaths.map((filePath) => basename(filePath)))).toEqual([
      [getAssetName(firstKit, 'build'), getAssetName(firstKit, 'proof-kit')],
    ]);
    await expect(stat(dirname(github.uploads[0]?.[0] ?? ''))).rejects.toThrow('ENOENT');
  });

  it('changes nothing when every listed kit has its release', async () =>
  {
    const github = createStandInGithub({ releases: [buildStandInRelease(firstKit, false)] });

    const run = await runPublisher({ [LIST_ROUTE]: buildListAnswer([firstKit.toolchain]) }, github);

    expect(run).toEqual({ end: 'complete', lines: [] });
    expect(github.calls).toEqual([RELEASES_CALL]);
  });

  it.each(archiveKinds)(
    'warns of a kit whose archive %s the registry does not serve at the moment, publishes the next, and ends complete',
    async (kind) =>
    {
      const github = createStandInGithub({});

      const run = await runPublisher(
        { ...bothKitAnswers, [buildArchiveRoute(firstKit, kind)]: buildBytesAnswer(403, null) },
        github,
      );

      expect(run.end).toBe('complete');
      expect(run.lines).toHaveLength(2);
      expect(run.lines[0]).toContain(
        `::warning::${firstTag} is not published for want of ${getAssetName(firstKit, kind)}: `,
      );
      expect(run.lines[0]).toMatch(/ the status 403\.$/u);
      expect(run.lines[1]).toBe(`Published ${secondTag}.`);
      expect(listReleaseStates(github)).toEqual([`published ${secondTag}`]);
    },
  );

  it.each(archiveKinds)(
    'uploads nothing of a kit whose archive %s is not found or has other bytes, and ends faulty',
    async (kind) =>
    {
      const github = createStandInGithub({});
      const notFound = { code: 'not-found', message: 'No such archive.\n::notice::x', fix: 'None.' };

      const run = await runPublisher({
        ...bothKitAnswers,
        [buildArchiveRoute(firstKit, kind)]: buildJsonAnswer(404, notFound),
        [buildArchiveRoute(secondKit, kind)]: buildBytesAnswer(200, Buffer.alloc(secondKit.bytes[kind].length)),
      }, github);

      expect(run.end).toBe('faulty');
      expect(run.lines).toEqual([
        `::error::${firstTag} is not published for want of ${
          getAssetName(firstKit, kind)
        }: No such archive.%0A::notice::x`,
        expect.stringContaining(
          `::error::${secondTag} is not published for want of ${getAssetName(secondKit, kind)}: `,
        ),
      ]);
      expect(github.calls).toEqual([RELEASES_CALL]);
    },
  );

  it.each(archiveKinds)(
    'leaves a release whose asset %s arrived with another digest as a draft, which the next run makes anew',
    async (kind) =>
    {
      const github = createStandInGithub({ corruptedAssetName: getAssetName(firstKit, kind) });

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
    },
  );

  it('publishes no kit whose earlier draft it could not discard, since gh names both by one tag', async () =>
  {
    const github = createStandInGithub({
      releases: [buildOtherRelease(firstTag, true)],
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
    const github = createStandInGithub({
      releases: [
        buildOtherRelease('cli-v0.7.0', false),
        buildStandInRelease(firstKit, false),
        buildStandInRelease(secondKit, false),
      ],
    });

    expect(await runPublisher({ [LIST_ROUTE]: buildListAnswer([secondKit.toolchain]) }, github)).toEqual({
      end: 'complete',
      lines: [`Withdrew the release ${firstTag}, whose kit the registry no longer lists.`],
    });
    expect(listReleaseStates(github)).toEqual(['published cli-v0.7.0', `published ${secondTag}`]);
  });

  it('leaves a release and a draft of the older tag form untouched while it publishes a kit', async () =>
  {
    const publishedOldTag = `proof-kit-x86_64-linux-${'a'.repeat(40)}-${'0'.repeat(64)}`;
    const draftOldTag = `proof-kit-x86_64-linux-${'b'.repeat(40)}-${'0'.repeat(64)}`;
    const github = createStandInGithub({
      releases: [buildOtherRelease(publishedOldTag, false), buildOtherRelease(draftOldTag, true)],
    });

    expect(await runPublisher(buildKitAnswers([firstKit]), github)).toEqual({
      end: 'complete',
      lines: [`Published ${firstTag}.`],
    });
    expect(listReleaseStates(github)).toEqual([
      `published ${publishedOldTag}`,
      `draft ${draftOldTag}`,
      `published ${firstTag}`,
    ]);
  });

  it('discards the drafts first, then withdraws, and publishes last, so a slow copy delays no withdrawal', async () =>
  {
    const thirdKit = buildSpecKit('0.3.0');
    const github = createStandInGithub({
      releases: [buildStandInRelease(secondKit, false), buildStandInRelease(thirdKit, true)],
    });

    await runPublisher(buildKitAnswers([firstKit]), github);

    expect(github.calls.filter((call) => call !== RELEASES_CALL)).toEqual([
      `release delete ${thirdKit.release.tag}`,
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
          response.write(firstKit.bytes['proof-kit'].subarray(0, 5));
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
    const firstKitUrl = `${REGISTRY_ORIGIN}${buildCompilerArchivePath(getArchive(firstKit, 'proof-kit'))}`;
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
    expect(run.lines[0]).toContain(
      `::error::${firstTag} is not published for want of ${
        getAssetName(firstKit, 'proof-kit')
      }: Reading the archive stream failed`,
    );
    expect(run.lines[1]).toBe(`Published ${secondTag}.`);
    expect(emit.mock.results.filter((result) => result.type === 'throw')).toEqual([]);
    expect(listReleaseStates(github)).toEqual([`published ${secondTag}`]);
  });

  it.each<{ case: string; answers: RegistryAnswers; }>([
    { case: 'does not load', answers: { [LIST_ROUTE]: UNREACHABLE_ANSWER } },
    { case: 'does not parse', answers: { [LIST_ROUTE]: buildJsonAnswer(200, { toolchains: 'none' }) } },
  ])('calls no gh and ends faulty when the list $case', async (testCase) =>
  {
    const github = createStandInGithub({
      releases: [buildStandInRelease(firstKit, false), buildStandInRelease(secondKit, true)],
    });

    const run = await runPublisher(testCase.answers, github);

    expect(run.end).toBe('faulty');
    expect(run.lines).toHaveLength(1);
    expect(run.lines[0]?.startsWith('::error::')).toBe(true);
    expect(github.calls).toEqual([]);
  });

  describe.each<{ case: string; listAnswer: FakeRegistryAnswer; }>([
    { case: 'names no toolchain', listAnswer: buildListAnswer([]) },
    { case: 'names built toolchains alone', listAnswer: buildListAnswer([SPEC_BUILT_TOOLCHAIN]) },
    {
      case: 'is not found',
      listAnswer: buildJsonAnswer(404, { code: 'not-found', message: 'No such route.', fix: 'None.' }),
    },
  ])('when the list $case', (listCase) =>
  {
    it('warns, changes nothing, and ends complete without a release of a kit', async () =>
    {
      const github = createStandInGithub({ releases: [buildOtherRelease('cli-v0.7.0', false)] });

      const run = await runPublisher({ [LIST_ROUTE]: listCase.listAnswer }, github);

      expect(run).toEqual({
        end: 'complete',
        lines: ['::warning::The registry lists no imported toolchain yet, so this run changes no release.'],
      });
      expect(github.calls).toEqual([RELEASES_CALL]);
    });

    it.each([
      { state: 'a published release', isDraft: false },
      { state: 'a draft', isDraft: true },
    ])('changes nothing and ends faulty with $state of a kit', async (testCase) =>
    {
      const github = createStandInGithub({ releases: [buildStandInRelease(firstKit, testCase.isDraft)] });

      const run = await runPublisher({ [LIST_ROUTE]: listCase.listAnswer }, github);

      expect(run.end).toBe('faulty');
      expect(run.lines).toEqual([expect.stringContaining('::error::The registry lists no imported toolchain, but ')]);
      expect(github.calls).toEqual([RELEASES_CALL]);
    });
  });

  it('changes nothing and ends faulty when the releases do not load', async () =>
  {
    const github = createStandInGithub({ failingCall: RELEASES_CALL });

    expect((await runPublisher(bothKitAnswers, github)).end).toBe('faulty');
    expect(github.calls).toEqual([RELEASES_CALL]);
  });

  it.each(archiveKinds)(
    'warns of an archive %s too large for an asset by its name and size, and ends complete',
    async (kind) =>
    {
      const { build, proofKit } = firstKit.toolchain.archives;
      const toolchain: ImportedToolchain = {
        ...firstKit.toolchain,
        archives: kind === 'build'
          ? { build: { ...build, sizeBytes: 2 ** 31 }, proofKit: proofKit }
          : { build: build, proofKit: { integrity: getArchive(firstKit, kind).integrity, sizeBytes: 2 ** 31 } },
      };
      const github = createStandInGithub({});

      const run = await runPublisher({ [LIST_ROUTE]: buildListAnswer([toolchain]) }, github);

      expect(run.end).toBe('complete');
      expect(run.lines).toHaveLength(1);
      expect(run.lines[0]?.startsWith(`::warning::${firstTag} is not published`)).toBe(true);
      expect(run.lines[0]).toContain(`: ${getAssetName(firstKit, kind)} with 2147483648 bytes.`);
      expect(github.calls).toEqual([RELEASES_CALL]);
    },
  );

  it.each<{ case: string; assets: StandInAsset[]; }>([
    {
      case: 'other bytes',
      assets: archiveKinds.map((kind) => buildStandInAsset(getAssetName(firstKit, kind), Buffer.from('changed'))),
    },
    {
      case: 'no build archive',
      assets: [buildStandInAsset(getAssetName(firstKit, 'proof-kit'), firstKit.bytes['proof-kit'])],
    },
  ])('ends faulty for a published release with $case, and overwrites nothing', async (testCase) =>
  {
    const github = createStandInGithub({
      releases: [{ ...buildStandInRelease(firstKit, false), assets: testCase.assets }],
    });

    const run = await runPublisher({ [LIST_ROUTE]: buildListAnswer([firstKit.toolchain]) }, github);

    expect(run.end).toBe('faulty');
    expect(run.lines).toEqual([expect.stringContaining(`::error::The published release ${firstTag} `)]);
    expect(github.calls).toEqual([RELEASES_CALL]);
  });
});
