import { readdir, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { BellError } from '@rattlebell/contract/errors';
import type { ImportedToolchain, ListedToolchain } from '@rattlebell/contract/listed-toolchains';

import type { CommandEventActivity, ReportCommandEvent } from '../command.ts';
import type { CompilerStore, LockedRelease } from '../lib/compiler-store.ts';
import type { ToolchainRegistry } from './project-toolchain.ts';

import { buildSpecFoundationCompiler, SPEC_FOUNDATION_COMMIT } from '@rattlebell/contract/compilers.fixtures';
import { buildSpecIntegrity } from '@rattlebell/contract/listed-toolchains.fixtures';

import { createCompilerStore, toLockedBuild } from '../lib/compiler-store.ts';
import { formatByteSize } from '../lib/format-byte-size.ts';
import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import {
  SPEC_COMPILER_TEXT,
  specBuildBytes,
  specListedRelease,
  specLockedMacBuild,
  specLockedRelease,
  specProofKitBytes,
} from '../testing/compiler-release.ts';
import { createTemporaryCompilerStore } from '../testing/temporary-compiler-store.ts';
import {
  findFormatArchives,
  findMissingArchiveTexts,
  installArchives,
  installBuildToolchain,
  installIntoStore,
  installProofToolchain,
  toLockedRelease,
} from './project-toolchain.ts';

const otherIntegrity = buildSpecIntegrity('x');
const lockedBuild = toLockedBuild(specLockedRelease);
const LIST_REQUEST = 'request list';
const buildLog = [
  `activity Downloading and unpacking the toolchain of ${SPEC_COMPILER_TEXT}`,
  `request build ${specLockedRelease.buildIntegrity}`,
];
const proofKitLog = [
  `notice This command needs the proof kit of ${SPEC_COMPILER_TEXT}, which is not in the store yet: bell downloads ${
    formatByteSize(specProofKitBytes.length)
  }.`,
  `activity Downloading and unpacking the proof kit of ${SPEC_COMPILER_TEXT}`,
  `request proof-kit ${specLockedRelease.proofKitIntegrity}`,
];
const MISMATCH_FIX =
  'Check where rattlebell.lock got its integrity; remove its toolchain entry only once you trust the registry, then run the command again.';

type SpecWorld = {
  compilers: CompilerStore;
  registry: ToolchainRegistry;
  report: ReportCommandEvent;
  // Each request and each reported event, in order.
  log: string[];
};

const setUpSpecWorld = async (params: {
  toolchains: ListedToolchain[];
  proofKitBytes?: Buffer;
}): Promise<SpecWorld> =>
{
  const log: string[] = [];

  return {
    compilers: await createTemporaryCompilerStore(),
    registry: {
      toolchains: {
        getToolchainList: () =>
        {
          log.push(LIST_REQUEST);

          return Promise.resolve({ success: true, value: { toolchains: params.toolchains } });
        },
      },
      fetchCompilerArchive: (archive) =>
      {
        log.push(`request ${archive.kind} ${archive.integrity}`);
        const bytes = archive.kind === 'build' ? specBuildBytes : params.proofKitBytes ?? specProofKitBytes;

        return Promise.resolve({ success: true, value: new Response(bytes) });
      },
    },
    report: (event) =>
    {
      switch (event.kind)
      {
        case 'activity':
          log.push(`activity ${event.label}`);
          break;
        case 'notice':
          log.push(`notice ${event.text}`);
          break;
        case 'device-code':
        case 'compiler-output':
          throw new Error(`An install of a toolchain reports no ${event.kind}.`);
      }
    },
    log: log,
  };
};

const listWithArchives = (archives: Partial<ImportedToolchain['archives']>): ListedToolchain[] =>
{
  return [{ ...specListedRelease, archives: { ...specListedRelease.archives, ...archives } }];
};

describe('toLockedRelease', () =>
{
  it('takes the whole release for a proof', () =>
  {
    expect(toLockedRelease(specLockedRelease)).toEqual({ success: true, value: specLockedRelease });
  });

  it('refuses a lock entry without a proof kit', () =>
  {
    expect(getSpecError(toLockedRelease(lockedBuild))).toEqual({
      code: 'proof-kit-not-found',
      message: `rattlebell.lock locks no proof kit for ${SPEC_COMPILER_TEXT}, and this command needs one.`,
      fix:
        'Run `bell toolchain install`, which locks the proof kit once the registry lists one, then run the command again.',
    });
  });
});

describe('findMissingArchiveTexts', () =>
{
  it('names both parts of a release for an empty store, and the build alone for a build', async () =>
  {
    const { compilers } = await setUpSpecWorld({ toolchains: [] });

    expect(await findMissingArchiveTexts(compilers, specLockedRelease)).toEqual([
      `the toolchain of ${SPEC_COMPILER_TEXT}`,
      `the proof kit of ${SPEC_COMPILER_TEXT}`,
    ]);
    expect(await findMissingArchiveTexts(compilers, lockedBuild)).toEqual([`the toolchain of ${SPEC_COMPILER_TEXT}`]);
    expect(await findMissingArchiveTexts(compilers, toLockedBuild(specLockedMacBuild))).toEqual([
      `the toolchain of ${SPEC_COMPILER_TEXT} for macOS on Apple silicon`,
    ]);
  });

  it('names the proof kit alone beside a stored build, and nothing once the store holds the release', async () =>
  {
    const world = await setUpSpecWorld({ toolchains: [specListedRelease] });
    getSpecValue(await installBuildToolchain({ ...world, key: lockedBuild }));

    expect(await findMissingArchiveTexts(world.compilers, lockedBuild)).toEqual([]);
    expect(await findMissingArchiveTexts(world.compilers, specLockedRelease)).toEqual([
      `the proof kit of ${SPEC_COMPILER_TEXT}`,
    ]);

    getSpecValue(await installProofToolchain({ ...world, key: specLockedRelease }));

    expect(await findMissingArchiveTexts(world.compilers, specLockedRelease)).toEqual([]);
  });
});

describe('installIntoStore', () =>
{
  it('says of each part whether it was downloaded', async () =>
  {
    const world = await setUpSpecWorld({ toolchains: [specListedRelease] });

    expect(getSpecValue(await installIntoStore(world, lockedBuild))).toEqual({ installed: true, proofKit: null });
    expect(getSpecValue(await installIntoStore(world, specLockedRelease))).toEqual({
      installed: false,
      proofKit: { installed: true },
    });
    expect(getSpecValue(await installIntoStore(world, specLockedRelease))).toEqual({
      installed: false,
      proofKit: { installed: false },
    });
  });
});

const partialAnswer = (bytes: Buffer, offset: number, body?: ReadableStream<Uint8Array>): Response =>
{
  return new Response(body ?? bytes.subarray(offset), {
    status: 206,
    headers: { 'content-range': `bytes ${offset}-${bytes.length - 1}/${bytes.length}` },
  });
};

// With no read ahead, the first chunk reaches the reader before the connection breaks.
const interruptedBody = (prefix: Uint8Array, error = new TypeError('terminated')): ReadableStream<Uint8Array> =>
{
  return new ReadableStream({
    start: (controller) => controller.enqueue(prefix),
    pull: (controller) => controller.error(error),
  }, { highWaterMark: 0 });
};

// Each of the three connections of one command brings five bytes.
const breakDownload = (bytes: Buffer, offsets: number[]): ToolchainRegistry['fetchCompilerArchive'] =>
{
  return (_archive, offset = 0) =>
  {
    offsets.push(offset);
    const body = interruptedBody(bytes.subarray(offset, offset + 5));

    return Promise.resolve({
      success: true,
      value: offset === 0 ? new Response(body) : partialAnswer(bytes, offset, body),
    });
  };
};

const finishBuild = (offsets: number[]): ToolchainRegistry['fetchCompilerArchive'] =>
{
  return (_archive, offset = 0) =>
  {
    offsets.push(offset);

    return Promise.resolve({ success: true, value: partialAnswer(specBuildBytes, offset) });
  };
};

describe('an interrupted compiler download', () =>
{
  it('continues a build from the number of bytes read across two interruptions', async () =>
  {
    const world = await setUpSpecWorld({ toolchains: [specListedRelease] });
    const offsets: (number | undefined)[] = [];
    world.registry.fetchCompilerArchive = (archive, offset) =>
    {
      expect(archive).toEqual({ kind: 'build', compiler: lockedBuild.compiler, integrity: lockedBuild.buildIntegrity });
      offsets.push(offset);
      const bytes = specBuildBytes;
      const answer = offset === undefined
        ? new Response(interruptedBody(bytes.subarray(0, 7)))
        : offset === 7
        ? partialAnswer(bytes, offset, interruptedBody(bytes.subarray(7, 23)))
        : partialAnswer(bytes, offset);

      return Promise.resolve({ success: true, value: answer });
    };

    const installed = getSpecValue(await installBuildToolchain({ ...world, key: lockedBuild }));

    expect(installed.isBuildDownloaded).toBe(true);
    expect(offsets).toEqual([undefined, 7, 23]);
    expect(await world.compilers.has(lockedBuild)).toBe(true);
  });

  it.each([true, false])('continues just the proof kit, with range support %s', async (supportsRange) =>
  {
    const world = await setUpSpecWorld({ toolchains: [specListedRelease] });
    const requests: string[] = [];
    world.registry.fetchCompilerArchive = (archive, offset) =>
    {
      requests.push(`${archive.kind} ${offset ?? 0}`);
      const bytes = specProofKitBytes;
      const answer = archive.kind === 'build'
        ? new Response(specBuildBytes)
        : offset === undefined
        ? new Response(interruptedBody(bytes.subarray(0, 17)))
        : supportsRange
        ? partialAnswer(bytes, offset)
        : new Response(
          new ReadableStream({
            start: (controller) =>
            {
              controller.enqueue(bytes.subarray(0, 9));
              controller.enqueue(bytes.subarray(9, 25));
              controller.enqueue(bytes.subarray(25));
              controller.close();
            },
          }),
        );

      return Promise.resolve({ success: true, value: answer });
    };

    getSpecValue(await installProofToolchain({ ...world, key: specLockedRelease }));

    expect(requests).toEqual(['build 0', 'proof-kit 0', 'proof-kit 17']);
    expect(await world.compilers.has(specLockedRelease)).toBe(true);
  });

  it('checks the integrity of the whole build even when the range and its size fit', async () =>
  {
    const world = await setUpSpecWorld({ toolchains: [specListedRelease] });
    const changed = Buffer.from(specBuildBytes);
    changed.writeUInt8(changed.readUInt8(0) ^ 1, 0);
    world.registry.fetchCompilerArchive = (_archive, offset) =>
    {
      const answer = offset === undefined
        ? new Response(interruptedBody(changed.subarray(0, 16)))
        : partialAnswer(specBuildBytes, offset);

      return Promise.resolve({ success: true, value: answer });
    };

    expect(getSpecError(await installBuildToolchain({ ...world, key: lockedBuild })).code).toBe('integrity-mismatch');
    expect(await world.compilers.has(lockedBuild)).toBe(false);
  });

  it.each([
    { title: 'starts at another byte', range: `bytes 2-${specBuildBytes.length - 1}/${specBuildBytes.length}` },
    { title: 'names another length', range: 'bytes 1-9/10' },
    { title: 'leaves the range out', range: null },
    {
      title: 'encodes the range',
      range: `bytes 1-${specBuildBytes.length - 1}/${specBuildBytes.length}`,
      encoding: 'gzip',
    },
  ])('refuses and closes a response that $title even if the body would fit', async ({ range, encoding }) =>
  {
    const world = await setUpSpecWorld({ toolchains: [specListedRelease] });
    let cancelled = false;
    const bytes = specBuildBytes;
    const headers = new Headers();

    if (range !== null)
    {
      headers.set('content-range', range);
    }

    if (encoding !== undefined)
    {
      headers.set('content-encoding', encoding);
    }

    const body = new ReadableStream({
      start: (controller) => controller.enqueue(bytes.subarray(1)),
      cancel: () =>
      {
        cancelled = true;
      },
    });
    world.registry.fetchCompilerArchive = (_archive, offset) =>
    {
      const answer = offset === undefined
        ? new Response(interruptedBody(bytes.subarray(0, 1)))
        : new Response(body, { status: 206, headers: headers });

      return Promise.resolve({ success: true, value: answer });
    };

    expect(getSpecError(await installBuildToolchain({ ...world, key: lockedBuild })).code).toBe(
      'toolchain-unavailable',
    );
    expect(cancelled).toBe(true);
    expect(await world.compilers.has(lockedBuild)).toBe(false);
  });

  it('does not reconnect a cancelled download', async () =>
  {
    const world = await setUpSpecWorld({ toolchains: [specListedRelease] });
    let requests = 0;
    world.registry.fetchCompilerArchive = () =>
    {
      requests += 1;
      const body = interruptedBody(specBuildBytes.subarray(0, 9), new DOMException('Stopped', 'AbortError'));

      return Promise.resolve({ success: true, value: new Response(body) });
    };

    expect((await installBuildToolchain({ ...world, key: lockedBuild })).success).toBe(false);
    expect(requests).toBe(1);
    expect(await world.compilers.has(lockedBuild)).toBe(false);
    const offsets: number[] = [];
    world.registry.fetchCompilerArchive = finishBuild(offsets);
    getSpecValue(await installBuildToolchain({ ...world, key: lockedBuild }));
    expect(offsets).toEqual([0]);
  });

  it('does not keep asking for the same range after a second connection without progress', async () =>
  {
    const world = await setUpSpecWorld({ toolchains: [specListedRelease] });
    const offsets: number[] = [];
    world.registry.fetchCompilerArchive = (_archive, offset = 0) =>
    {
      offsets.push(offset);
      const body = interruptedBody(specBuildBytes.subarray(0, 9));

      return Promise.resolve({ success: true, value: new Response(body) });
    };

    expect(getSpecError(await installBuildToolchain({ ...world, key: lockedBuild })).code).toBe('registry-unreachable');
    expect(offsets).toEqual([0, 9]);
    expect(await world.compilers.has(lockedBuild)).toBe(false);
  });

  it('closes the response when another install has filled the store before the first read', async () =>
  {
    const world = await setUpSpecWorld({ toolchains: [specListedRelease] });
    const alreadyInstalled = await setUpSpecWorld({ toolchains: [specListedRelease] });
    getSpecValue(await installBuildToolchain({ ...alreadyInstalled, key: lockedBuild }));
    world.compilers.addBuild = alreadyInstalled.compilers.addBuild;
    let cancelled = false;
    const body = new ReadableStream({
      cancel: () =>
      {
        cancelled = true;
      },
    });
    world.registry.fetchCompilerArchive = () => Promise.resolve({ success: true, value: new Response(body) });

    getSpecValue(await installBuildToolchain({ ...world, key: lockedBuild }));

    expect(cancelled).toBe(true);
  });

  it('preserves a refusal of the range request', async () =>
  {
    const world = await setUpSpecWorld({ toolchains: [specListedRelease] });
    const refusal: BellError = { code: 'rate-limited', message: 'Too many requests.', fix: 'Wait.' };
    world.registry.fetchCompilerArchive = (_archive, offset) =>
    {
      return offset === undefined
        ? Promise.resolve({ success: true, value: new Response(interruptedBody(specBuildBytes.subarray(0, 9))) })
        : Promise.resolve({ success: false, error: refusal });
    };

    expect(getSpecError(await installBuildToolchain({ ...world, key: lockedBuild }))).toEqual(refusal);
    expect(await world.compilers.has(lockedBuild)).toBe(false);
    const offsets: number[] = [];
    world.registry.fetchCompilerArchive = finishBuild(offsets);
    getSpecValue(await installBuildToolchain({ ...world, key: lockedBuild }));
    expect(offsets).toEqual([9]);
  });

  it('makes at most two further requests, even when each one brings more of the file', async () =>
  {
    const world = await setUpSpecWorld({ toolchains: [specListedRelease] });
    const offsets: number[] = [];
    world.registry.fetchCompilerArchive = breakDownload(specBuildBytes, offsets);

    expect(getSpecError(await installBuildToolchain({ ...world, key: lockedBuild })).code).toBe('registry-unreachable');
    expect(offsets).toEqual([0, 5, 10]);
    expect(await world.compilers.has(lockedBuild)).toBe(false);
  });
});

const reopenStore = (world: SpecWorld): void =>
{
  world.compilers = createCompilerStore(world.compilers.rootFolderPath);
};

describe('continuing an interrupted download with another command', () =>
{
  it('keeps new progress across two failed commands and removes it once the build is whole', async () =>
  {
    const world = await setUpSpecWorld({ toolchains: [specListedRelease] });
    const offsets: number[] = [];
    world.registry.fetchCompilerArchive = breakDownload(specBuildBytes, offsets);

    for (let attempt = 0; attempt < 2; attempt += 1)
    {
      expect(getSpecError(await installBuildToolchain({ ...world, key: lockedBuild })).code).toBe(
        'registry-unreachable',
      );
      expect(await world.compilers.has(lockedBuild)).toBe(false);
      reopenStore(world);
    }

    world.registry.fetchCompilerArchive = finishBuild(offsets);
    const installed = getSpecValue(await installBuildToolchain({ ...world, key: lockedBuild }));

    expect(offsets).toEqual([0, 5, 10, 15, 20, 25, 30]);
    expect(world.log.some((line) => line.startsWith('activity Resuming') && line.endsWith(formatByteSize(30)))).toBe(
      true,
    );
    expect(installed.isBuildDownloaded).toBe(true);
    expect(await world.compilers.has(lockedBuild)).toBe(true);
    expect(await readdir(dirname(installed.toolchain.folderPath))).toHaveLength(1);
  });

  it('resumes the proof kit without asking for the build again', async () =>
  {
    const world = await setUpSpecWorld({ toolchains: [specListedRelease] });
    getSpecValue(await installBuildToolchain({ ...world, key: lockedBuild }));
    const offsets: number[] = [];
    world.registry.fetchCompilerArchive = breakDownload(specProofKitBytes, offsets);

    expect(getSpecError(await installProofToolchain({ ...world, key: specLockedRelease })).code)
      .toBe('registry-unreachable');
    expect(await world.compilers.has(specLockedRelease)).toBe(false);
    reopenStore(world);
    world.registry.fetchCompilerArchive = (archive, offset = 0) =>
    {
      expect(archive.kind).toBe('proof-kit');
      offsets.push(offset);

      return Promise.resolve({ success: true, value: partialAnswer(specProofKitBytes, offset) });
    };

    const installed = getSpecValue(await installProofToolchain({ ...world, key: specLockedRelease }));

    expect(offsets).toEqual([0, 5, 10, 15]);
    expect(installed).toMatchObject({ isBuildDownloaded: false, isProofKitDownloaded: true });
    expect(await readdir(dirname(installed.toolchain.folderPath))).toHaveLength(2);
  });

  it('checks the saved bytes too and starts from zero after a mismatch', async () =>
  {
    const world = await setUpSpecWorld({ toolchains: [specListedRelease] });
    const offsets: number[] = [];
    const wrong = Buffer.from(specBuildBytes);
    wrong[1] = (wrong[1] ?? 0) ^ 1;
    world.registry.fetchCompilerArchive = breakDownload(wrong, offsets);
    getSpecError(await installBuildToolchain({ ...world, key: lockedBuild }));
    reopenStore(world);
    world.registry.fetchCompilerArchive = finishBuild(offsets);

    expect(getSpecError(await installBuildToolchain({ ...world, key: lockedBuild })).code).toBe('integrity-mismatch');
    expect(await world.compilers.has(lockedBuild)).toBe(false);
    reopenStore(world);
    getSpecValue(await installBuildToolchain({ ...world, key: lockedBuild }));
    expect(offsets).toEqual([0, 5, 10, 15, 0]);
  });

  it('discards a rejected range without throwing away progress another command made in the meantime', async () =>
  {
    const world = await setUpSpecWorld({ toolchains: [specListedRelease] });
    const offsets: number[] = [];
    world.registry.fetchCompilerArchive = breakDownload(specBuildBytes, offsets);
    getSpecError(await installBuildToolchain({ ...world, key: lockedBuild }));

    const other = { ...world };
    reopenStore(other);
    const failed = await installBuildToolchain({
      ...world,
      key: lockedBuild,
      registry: {
        ...world.registry,
        fetchCompilerArchive: async (_archive, offset = 0) =>
        {
          expect(offset).toBe(15);
          getSpecError(await installBuildToolchain({ ...other, key: lockedBuild }));

          return { success: true, value: partialAnswer(specBuildBytes, offset - 1) };
        },
      },
    });

    expect(getSpecError(failed).code).toBe('toolchain-unavailable');
    world.registry.fetchCompilerArchive = finishBuild(offsets);
    getSpecValue(await installBuildToolchain({ ...world, key: lockedBuild }));
    expect(offsets).toEqual([0, 5, 10, 15, 20, 25, 30]);
  });

  it('uses the entire fresh answer where the server ignores the range', async () =>
  {
    const world = await setUpSpecWorld({ toolchains: [specListedRelease] });
    const offsets: number[] = [];
    world.registry.fetchCompilerArchive = breakDownload(Buffer.alloc(specBuildBytes.length), offsets);
    getSpecError(await installBuildToolchain({ ...world, key: lockedBuild }));
    reopenStore(world);
    world.registry.fetchCompilerArchive = (_archive, offset = 0) =>
    {
      offsets.push(offset);

      return Promise.resolve({ success: true, value: new Response(specBuildBytes) });
    };

    getSpecValue(await installBuildToolchain({ ...world, key: lockedBuild }));
    expect(offsets).toEqual([0, 5, 10, 15]);
  });
});

describe('the progress of a large toolchain download', () =>
{
  const total = 2_500_000;
  const bytes = Buffer.alloc(total);
  const listed = {
    ...specListedRelease,
    archives: {
      ...specListedRelease.archives,
      build: { ...specListedRelease.archives.build, sizeBytes: total },
    },
  };
  const readProgress = async (world: SpecWorld, error: BellError['code']): Promise<CommandEventActivity[]> =>
  {
    const activities: CommandEventActivity[] = [];
    const report: ReportCommandEvent = (event) =>
    {
      if (event.kind === 'activity')
      {
        activities.push(event);
      }
    };

    // The test bytes have the right length but the wrong hash. Finishing the transfer alone
    // cannot count as a successful install.
    expect(getSpecError(await installBuildToolchain({ ...world, key: lockedBuild, report: report })).code).toBe(error);
    expect(await world.compilers.has(lockedBuild)).toBe(false);

    return activities;
  };

  it('counts unique bytes when a reconnect sends the whole archive, without a line for every chunk', async () =>
  {
    const world = await setUpSpecWorld({ toolchains: [listed] });
    world.registry.fetchCompilerArchive = (_archive, offset) =>
    {
      const body = offset === undefined ? interruptedBody(bytes.subarray(0, 1_000_000)) : new ReadableStream({
        start: (controller) =>
        {
          for (let start = 0; start < total; start += 10_000)
          {
            controller.enqueue(bytes.subarray(start, start + 10_000));
          }

          controller.close();
        },
      });

      return Promise.resolve({ success: true, value: new Response(body) });
    };

    const activities = await readProgress(world, 'integrity-mismatch');

    expect(activities).toEqual([
      ...[0, 1_000_000, 2_000_000, total].map((done) => ({
        kind: 'activity',
        label: `Downloading the toolchain of ${SPEC_COMPILER_TEXT}`,
        progress: { done: done, total: total, unit: 'bytes' },
      })),
      { kind: 'activity', label: `Checking and unpacking the toolchain of ${SPEC_COMPILER_TEXT}`, progress: null },
    ]);
  });

  it('includes the saved part and never calls a short response complete', async () =>
  {
    const world = await setUpSpecWorld({ toolchains: [listed] });
    world.registry.fetchCompilerArchive = (_archive, offset = 0) =>
    {
      const body = interruptedBody(bytes.subarray(offset, offset + 500_000));

      return Promise.resolve({ success: true, value: partialAnswer(bytes, offset, body) });
    };
    const first = await readProgress(world, 'registry-unreachable');

    expect(first.map((activity) => activity.progress?.done)).toEqual([0, 1_000_000]);
    reopenStore(world);
    world.registry.fetchCompilerArchive = (_archive, offset = 0) =>
    {
      return Promise.resolve({ success: true, value: partialAnswer(bytes, offset) });
    };
    const second = await readProgress(world, 'integrity-mismatch');

    expect(second.flatMap((activity) => activity.progress?.done ?? [])).toEqual([0, 1_500_000, total]);
  });

  it('waits for the end of the response even when it has read the listed number of bytes', async () =>
  {
    const world = await setUpSpecWorld({ toolchains: [listed] });
    world.registry.fetchCompilerArchive = () =>
      Promise.resolve({ success: true, value: new Response(interruptedBody(bytes)) });

    const activities = await readProgress(world, 'registry-unreachable');

    expect(activities.map((activity) => activity.progress?.done)).toEqual([0]);
  });
});

describe('installBuildToolchain', () =>
{
  it('downloads the build alone after one read of the list, then takes it from the store without a request', async () =>
  {
    const world = await setUpSpecWorld({ toolchains: [specListedRelease] });
    const toolchain = {
      compiler: specLockedRelease.compiler,
      integrities: {
        compilerIntegrity: specLockedRelease.compilerIntegrity,
        buildIntegrity: specLockedRelease.buildIntegrity,
        proofKitIntegrity: null,
      },
      folderPath: world.compilers.getFolderPath(lockedBuild),
    };

    const installed = await installBuildToolchain({ ...world, key: lockedBuild });

    expect(installed).toEqual({ success: true, value: { toolchain: toolchain, isBuildDownloaded: true } });
    expect((await stat(join(toolchain.folderPath, 'rattle'))).isFile()).toBe(true);
    expect(world.log).toEqual([LIST_REQUEST, ...buildLog]);

    world.log.splice(0);
    const again = await installBuildToolchain({ ...world, key: lockedBuild });

    expect(again).toEqual({ success: true, value: { toolchain: toolchain, isBuildDownloaded: false } });
    expect(world.log).toEqual([]);
  });

  it('takes a build whose proof kit the registry lists with another integrity', async () =>
  {
    const world = await setUpSpecWorld({
      toolchains: listWithArchives({ proofKit: { integrity: otherIntegrity, sizeBytes: 1 } }),
    });

    expect((await installBuildToolchain({ ...world, key: lockedBuild })).success).toBe(true);
  });

  it('answers the failure of the list and downloads nothing', async () =>
  {
    const world = await setUpSpecWorld({ toolchains: [specListedRelease] });
    const error: BellError = { code: 'registry-unreachable', message: 'No answer.', fix: 'Check the network.' };
    world.registry.toolchains.getToolchainList = () => Promise.resolve({ success: false, error: error });

    expect(await installBuildToolchain({ ...world, key: lockedBuild })).toEqual({
      success: false,
      error: error,
    });
    expect(world.log).toEqual([]);
  });

  it('answers the failure of the download and leaves no folder', async () =>
  {
    const world = await setUpSpecWorld({ toolchains: [specListedRelease] });
    const error: BellError = { code: 'toolchain-unavailable', message: 'No archive.', fix: 'Run it again.' };
    world.registry.fetchCompilerArchive = () => Promise.resolve({ success: false, error: error });

    expect(await installBuildToolchain({ ...world, key: lockedBuild })).toEqual({
      success: false,
      error: error,
    });
    expect(await world.compilers.has(lockedBuild)).toBe(false);
  });

  it('names the newest installable toolchain when the registry does not list the locked one', async () =>
  {
    const newer = { ...specListedRelease, compiler: buildSpecFoundationCompiler('0.2.0', 'f'.repeat(40)) };
    const world = await setUpSpecWorld({ toolchains: [newer] });

    expect(getSpecError(await installBuildToolchain({ ...world, key: lockedBuild }))).toEqual({
      code: 'toolchain-not-found',
      message:
        `The registry lists no toolchain of ${SPEC_COMPILER_TEXT} at the commit ${SPEC_FOUNDATION_COMMIT} for x86_64-linux, which rattlebell.lock locks.`,
      fix:
        'Install the newest toolchain with `bell toolchain install rattle-foundation@0.2.0`, or pick another from `bell toolchain ls`.',
    });
    expect(world.log).toEqual([LIST_REQUEST]);
  });

  it('names no toolchain to install when the registry lists none', async () =>
  {
    const world = await setUpSpecWorld({ toolchains: [] });

    expect(getSpecError(await installBuildToolchain({ ...world, key: lockedBuild }))).toMatchObject({
      code: 'toolchain-not-found',
      fix: 'Run the command again once `bell toolchain ls` lists a toolchain.',
    });
  });
});

describe('findFormatArchives', () =>
{
  it('takes the build alone where the store holds nothing', async () =>
  {
    const { compilers } = await setUpSpecWorld({ toolchains: [] });

    expect(await findFormatArchives(compilers, specLockedRelease)).toEqual(lockedBuild);
  });

  it('takes the whole release where the store holds it', async () =>
  {
    const world = await setUpSpecWorld({ toolchains: [specListedRelease] });
    getSpecValue(await installProofToolchain({ ...world, key: specLockedRelease }));

    expect(await findFormatArchives(world.compilers, specLockedRelease)).toEqual(specLockedRelease);
  });

  it('takes the build where the lockfile locks no proof kit, whatever the store holds', async () =>
  {
    const world = await setUpSpecWorld({ toolchains: [specListedRelease] });
    getSpecValue(await installProofToolchain({ ...world, key: specLockedRelease }));

    expect(await findFormatArchives(world.compilers, lockedBuild)).toEqual(lockedBuild);
  });
});

describe('installArchives', () =>
{
  it('downloads a build alone and says nothing of a proof kit', async () =>
  {
    const world = await setUpSpecWorld({ toolchains: [specListedRelease] });

    const installed = getSpecValue(await installArchives({ ...world, key: lockedBuild }));

    expect(installed).toMatchObject({
      toolchain: {
        integrities: { proofKitIntegrity: null },
        folderPath: world.compilers.getFolderPath(lockedBuild),
      },
      isBuildDownloaded: true,
      isProofKitDownloaded: null,
    });
    expect(world.log).toEqual([LIST_REQUEST, ...buildLog]);
  });

  it('takes a whole release from the store without a request', async () =>
  {
    const world = await setUpSpecWorld({ toolchains: [specListedRelease] });
    const proof = getSpecValue(await installProofToolchain({ ...world, key: specLockedRelease }));
    world.log.splice(0);

    expect(getSpecValue(await installArchives({ ...world, key: specLockedRelease }))).toEqual({
      toolchain: proof.toolchain,
      isBuildDownloaded: false,
      isProofKitDownloaded: false,
    });
    expect(world.log).toEqual([]);
  });
});

describe('installProofToolchain', () =>
{
  it('downloads both archives into one folder after one read of the list, the size of the proof kit named first', async () =>
  {
    const world = await setUpSpecWorld({ toolchains: [specListedRelease] });
    const releaseFolderPath = world.compilers.getFolderPath(specLockedRelease);
    const toolchain = {
      compiler: specLockedRelease.compiler,
      integrities: {
        compilerIntegrity: specLockedRelease.compilerIntegrity,
        buildIntegrity: specLockedRelease.buildIntegrity,
        proofKitIntegrity: specLockedRelease.proofKitIntegrity,
      },
      folderPath: releaseFolderPath,
    };

    const installed = await installProofToolchain({ ...world, key: specLockedRelease });

    expect(installed).toEqual({
      success: true,
      value: { toolchain: toolchain, isBuildDownloaded: true, isProofKitDownloaded: true },
    });
    expect((await stat(join(releaseFolderPath, 'rattle'))).isFile()).toBe(true);
    expect((await stat(join(releaseFolderPath, 'prove'))).isDirectory()).toBe(true);
    expect(world.log).toEqual([LIST_REQUEST, ...buildLog, ...proofKitLog]);

    world.log.splice(0);
    const again = await installProofToolchain({ ...world, key: specLockedRelease });

    expect(again).toEqual({
      success: true,
      value: { toolchain: toolchain, isBuildDownloaded: false, isProofKitDownloaded: false },
    });
    expect(world.log).toEqual([]);
  });

  it('downloads the proof kit alone when the store holds the build', async () =>
  {
    const world = await setUpSpecWorld({ toolchains: [specListedRelease] });
    await installBuildToolchain({ ...world, key: lockedBuild });
    world.log.splice(0);

    const installed = await installProofToolchain({ ...world, key: specLockedRelease });

    expect(installed).toMatchObject({
      success: true,
      value: { isBuildDownloaded: false, isProofKitDownloaded: true },
    });
    expect(world.log).toEqual([LIST_REQUEST, ...proofKitLog]);
  });

  it.each<{ title: string; locked: LockedRelease; message: string; }>([
    {
      title: 'build',
      locked: { ...specLockedRelease, buildIntegrity: otherIntegrity },
      message:
        `rattlebell.lock locks the toolchain of ${SPEC_COMPILER_TEXT} with the integrity ${otherIntegrity}, but the registry lists ${specLockedRelease.buildIntegrity}.`,
    },
    {
      title: 'compiler',
      locked: { ...specLockedRelease, compilerIntegrity: otherIntegrity },
      message:
        `rattlebell.lock locks the compiler ${SPEC_COMPILER_TEXT} with the integrity ${otherIntegrity}, but the registry lists ${specLockedRelease.compilerIntegrity}.`,
    },
    {
      title: 'proof kit',
      locked: { ...specLockedRelease, proofKitIntegrity: otherIntegrity },
      message:
        `rattlebell.lock locks the proof kit of ${SPEC_COMPILER_TEXT} with the integrity ${otherIntegrity}, but the registry lists ${specLockedRelease.proofKitIntegrity}.`,
    },
  ])('refuses a $title the registry lists with another integrity before any download', async (testCase) =>
  {
    const world = await setUpSpecWorld({ toolchains: [specListedRelease] });

    expect(getSpecError(await installProofToolchain({ ...world, key: testCase.locked }))).toEqual({
      code: 'integrity-mismatch',
      message: testCase.message,
      fix: MISMATCH_FIX,
    });
    expect(world.log).toEqual([LIST_REQUEST]);
  });

  it('refuses a locked proof kit the registry lists no more before any download', async () =>
  {
    const world = await setUpSpecWorld({ toolchains: listWithArchives({ proofKit: null }) });

    expect(getSpecError(await installProofToolchain({ ...world, key: specLockedRelease }))).toMatchObject({
      code: 'proof-kit-not-found',
      message: `rattlebell.lock locks the proof kit of ${SPEC_COMPILER_TEXT}, but the registry lists none for it.`,
    });
    expect(world.log).toEqual([LIST_REQUEST]);
  });

  it('refuses a proof kit of other bytes, and keeps the build without a folder of the release', async () =>
  {
    const world = await setUpSpecWorld({ toolchains: [specListedRelease], proofKitBytes: specBuildBytes });

    const refused = await installProofToolchain({ ...world, key: specLockedRelease });

    expect(getSpecError(refused).code).toBe('integrity-mismatch');
    expect(await world.compilers.has(specLockedRelease)).toBe(false);
    expect(await world.compilers.has(lockedBuild)).toBe(true);
  });
});
