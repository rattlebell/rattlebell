import type { PathLike } from 'node:fs';
import type * as FileSystem from 'node:fs/promises';

import { chmod, mkdir, readdir, readFile, rename, utimes, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ArchiveFixtureEntry } from '@rattlebell/archive/archive.fixtures';
import type { BellResult } from '@rattlebell/contract/errors';
import type { Integrity } from '@rattlebell/contract/versions';

import type { FreeDiskBytesLoader } from './unpacked-archive-store.ts';

import {
  buildToolchainTarball,
  buildZstdArchive,
  PROOF_KIT_FIXTURE_ENTRIES,
  sumFixtureFileBodyBytes,
  TOOLCHAIN_FIXTURE_ENTRIES,
} from '@rattlebell/archive/archive.fixtures';
import { computeIntegrity } from '@rattlebell/archive/integrity';
import { proofKitArchiveRules } from '@rattlebell/archive/proof-kit-rules';
import { rattleRevisionSchema, toolchainTargetSchema } from '@rattlebell/contract/toolchains';
import { integrityToHexDigest } from '@rattlebell/contract/versions';

import { getSpecValue } from '../testing/bell-result.ts';
import { loadPermissionBits } from '../testing/permission-bits.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { createProofKitStore, createToolchainStore, PROOF_KIT_INTEGRITY_RECORD_PATH } from './toolchain-store.ts';
import { buildWorkFolderOwnerHash, loadCurrentPidNamespace } from './unpacked-archive-store.ts';

// Every call stays real; a spec may let a concurrent replace place its tree just before a rename.
vi.mock('node:fs/promises', async (importOriginal) =>
{
  const actual = await importOriginal<typeof FileSystem>();

  return { ...actual, rename: vi.fn(actual.rename) };
});

const actualFileSystem = await vi.importActual<typeof FileSystem>('node:fs/promises');

beforeEach(() =>
{
  vi.mocked(rename).mockReset();
});

const TOOLCHAIN_KEY = {
  target: toolchainTargetSchema.parse('x86_64-linux'),
  rattle: rattleRevisionSchema.parse('c'.repeat(40)),
  integrity: computeIntegrity(buildToolchainTarball(TOOLCHAIN_FIXTURE_ENTRIES)),
};

const buildToolchainStream = (entries: ArchiveFixtureEntry[]): Readable =>
{
  return Readable.from([buildToolchainTarball(entries)]);
};

describe('createToolchainStore', () =>
{
  it('adds a toolchain at the folder of its target, commit, and hex integrity whole and read-only, with build/rattle executable', async () =>
  {
    const rootFolderPath = await createTemporaryFolder();
    const store = createToolchainStore(rootFolderPath);
    const folderPath = join(
      rootFolderPath,
      'x86_64-linux',
      TOOLCHAIN_KEY.rattle,
      integrityToHexDigest(TOOLCHAIN_KEY.integrity),
    );

    expect(store.getFolderPath(TOOLCHAIN_KEY)).toBe(folderPath);
    expect(await store.has(TOOLCHAIN_KEY)).toBe(false);

    const outcome = await store.add({
      key: TOOLCHAIN_KEY,
      archive: buildToolchainStream(TOOLCHAIN_FIXTURE_ENTRIES),
      expectedIntegrity: computeIntegrity(buildToolchainTarball(TOOLCHAIN_FIXTURE_ENTRIES)),
      expectedSizeBytes: null,
    });

    expect(outcome).toEqual({ success: true, value: { folderPath: folderPath } });
    expect(await store.has(TOOLCHAIN_KEY)).toBe(true);
    expect(await readFile(join(folderPath, 'library', 'core', 'lib.rt'), 'utf8')).toBe('fn main() {}');
    expect(await loadPermissionBits(join(folderPath, 'build', 'rattle'))).toBe(0o555);
    expect(await loadPermissionBits(folderPath) & 0o222).toBe(0);
    expect(await readdir(join(rootFolderPath, 'x86_64-linux', TOOLCHAIN_KEY.rattle))).toEqual([
      integrityToHexDigest(TOOLCHAIN_KEY.integrity),
    ]);
  });

  it('answers the folder of a present toolchain and unpacks nothing again', async () =>
  {
    const rootFolderPath = await createTemporaryFolder();
    const store = createToolchainStore(rootFolderPath);
    const bytes = buildToolchainTarball(TOOLCHAIN_FIXTURE_ENTRIES);
    const expectedIntegrity = computeIntegrity(bytes);

    await store.add({
      key: TOOLCHAIN_KEY,
      archive: Readable.from([bytes]),
      expectedIntegrity: expectedIntegrity,
      expectedSizeBytes: null,
    });
    const again = await store.add({
      key: TOOLCHAIN_KEY,
      archive: Readable.from([bytes]),
      expectedIntegrity: expectedIntegrity,
      expectedSizeBytes: null,
    });

    expect(again).toEqual({ success: true, value: { folderPath: store.getFolderPath(TOOLCHAIN_KEY) } });
    expect(await readdir(join(rootFolderPath, 'x86_64-linux', TOOLCHAIN_KEY.rattle))).toEqual([
      integrityToHexDigest(TOOLCHAIN_KEY.integrity),
    ]);
  });

  it('refuses an integrity mismatch before any byte is unpacked, and leaves no folder', async () =>
  {
    const rootFolderPath = await createTemporaryFolder();
    const store = createToolchainStore(rootFolderPath);

    const outcome = await store.add({
      key: TOOLCHAIN_KEY,
      archive: buildToolchainStream(TOOLCHAIN_FIXTURE_ENTRIES),
      expectedIntegrity: computeIntegrity(Buffer.from('other')),
      expectedSizeBytes: null,
    });

    expect(outcome.success ? '' : outcome.error.code).toBe('integrity-mismatch');
    expect(await store.has(TOOLCHAIN_KEY)).toBe(false);
    expect(await readdir(join(rootFolderPath, 'x86_64-linux', TOOLCHAIN_KEY.rattle))).toEqual([]);
  });

  it.each<{ title: string; extraEntry: ArchiveFixtureEntry; cause: string; }>([
    {
      title: 'an executable file under library/',
      extraEntry: { path: 'library/core/tool.rt', type: 'File', mode: 0o755, body: 'fn tool() {}' },
      cause: 'only the compiler of a toolchain may be executable',
    },
    {
      title: 'a link',
      extraEntry: { path: 'library/core/link.rt', type: 'SymbolicLink', mode: 0o777, body: 'lib.rt' },
      cause: 'it is neither a regular file nor a directory',
    },
    {
      title: 'a path outside the allowlist',
      extraEntry: { path: 'share/doc.txt', type: 'File', mode: 0o644, body: 'doc' },
      cause: 'its path is outside the allowlist of a toolchain',
    },
  ])('refuses an archive with $title and leaves no folder', async (testCase) =>
  {
    const rootFolderPath = await createTemporaryFolder();
    const store = createToolchainStore(rootFolderPath);

    const outcome = await store.add({
      key: TOOLCHAIN_KEY,
      archive: buildToolchainStream([...TOOLCHAIN_FIXTURE_ENTRIES, testCase.extraEntry]),
      expectedIntegrity: computeIntegrity(buildToolchainTarball([...TOOLCHAIN_FIXTURE_ENTRIES, testCase.extraEntry])),
      expectedSizeBytes: null,
    });

    expect(outcome.success ? '' : outcome.error.code).toBe('archive-entry-refused');
    expect(outcome.success ? '' : outcome.error.message).toContain(testCase.cause);
    expect(await store.has(TOOLCHAIN_KEY)).toBe(false);
    expect(await readdir(join(rootFolderPath, 'x86_64-linux', TOOLCHAIN_KEY.rattle))).toEqual([]);
  });
});

const KIT_BYTES = buildZstdArchive(PROOF_KIT_FIXTURE_ENTRIES);
const OTHER_KIT_BYTES = buildZstdArchive(
  PROOF_KIT_FIXTURE_ENTRIES.map((entry) =>
  {
    return entry.path === 'build/checked/logic.tar' ? { ...entry, body: 'other recorded results' } : entry;
  }),
);
const NO_INTEGRITY = { success: true, value: null };

const buildIntegrityAnswer = (bytes: Buffer): BellResult<Integrity | null> =>
{
  return { success: true, value: computeIntegrity(bytes) };
};

const PID_NAMESPACE = getSpecValue(await loadCurrentPidNamespace());
const WORK_FOLDER_HOST = buildWorkFolderOwnerHash(hostname(), PID_NAMESPACE);
// The owner of a process on this host name in another pid namespace, such as a container on the network of the host.
const OTHER_PID_NAMESPACE_HOST = buildWorkFolderOwnerHash(hostname(), `${PID_NAMESPACE}-other`);
const WORK_FOLDER_START_MS = Math.round(performance.timeOrigin);
// Above the largest pid Linux and macOS hand out, so no process runs under it.
const DEAD_PID = 2147483646;
const OTHER_HOST = WORK_FOLDER_HOST === 'f'.repeat(12) ? 'e'.repeat(12) : 'f'.repeat(12);
const EIGHT_DAYS_MS = 8 * 24 * 60 * 60 * 1000;

const prepareNothing = (): Promise<BellResult<null>> =>
{
  return Promise.resolve({ success: true, value: null });
};

const replaceKit = (params: {
  proofKits: ReturnType<typeof createProofKitStore>;
  bytes: Buffer;
  prepareTree?: (treeFolderPath: string) => Promise<BellResult<null>>;
  archive?: Readable;
}): ReturnType<ReturnType<typeof createProofKitStore>['replace']> =>
{
  return params.proofKits.replace({
    key: TOOLCHAIN_KEY,
    archive: params.archive ?? Readable.from([params.bytes]),
    expectedIntegrity: computeIntegrity(params.bytes),
    expectedSizeBytes: params.bytes.length,
    prepareTree: params.prepareTree ?? prepareNothing,
  });
};

const getKeyParentFolderPath = (rootFolderPath: string): string =>
{
  return join(rootFolderPath, 'x86_64-linux', TOOLCHAIN_KEY.rattle);
};

const readLogicTar = async (folderPath: string): Promise<string> =>
{
  return readFile(join(folderPath, 'build', 'checked', 'logic.tar'), 'utf8');
};

const buildFreeDiskBytesSequence = (answers: number[]): FreeDiskBytesLoader =>
{
  const pending = [...answers];

  return () =>
  {
    return Promise.resolve({ success: true, value: pending.shift() ?? 0 });
  };
};

describe('createProofKitStore', () =>
{
  it('places a first kit whole with its integrity record, prepared, and answers that integrity', async () =>
  {
    const rootFolderPath = await createTemporaryFolder();
    const proofKits = createProofKitStore(rootFolderPath);
    const preparedFolderPaths: string[] = [];

    expect(await proofKits.loadIntegrity(TOOLCHAIN_KEY)).toEqual(NO_INTEGRITY);

    const outcome = await replaceKit({
      proofKits: proofKits,
      bytes: KIT_BYTES,
      prepareTree: async (treeFolderPath) =>
      {
        preparedFolderPaths.push(treeFolderPath);
        await writeFile(join(treeFolderPath, 'prepared.txt'), 'prepared');

        return { success: true, value: null };
      },
    });

    const folderPath = proofKits.getFolderPath(TOOLCHAIN_KEY);
    expect(outcome).toEqual({ success: true, value: { folderPath: folderPath } });
    expect(await readLogicTar(folderPath)).toBe('recorded results');
    expect(await readFile(join(folderPath, 'prepared.txt'), 'utf8')).toBe('prepared');
    expect(preparedFolderPaths).toHaveLength(1);
    expect(preparedFolderPaths[0]).not.toBe(folderPath);
    expect(await readFile(join(folderPath, PROOF_KIT_INTEGRITY_RECORD_PATH), 'utf8')).toBe(
      `${computeIntegrity(KIT_BYTES)}\n`,
    );
    expect(await proofKits.loadIntegrity(TOOLCHAIN_KEY)).toEqual(buildIntegrityAnswer(KIT_BYTES));
    expect(await readdir(getKeyParentFolderPath(rootFolderPath))).toEqual([
      integrityToHexDigest(TOOLCHAIN_KEY.integrity),
    ]);
  });

  it('places the kit read-only, its top folder included', async () =>
  {
    const rootFolderPath = await createTemporaryFolder();
    const proofKits = createProofKitStore(rootFolderPath);

    await replaceKit({ proofKits: proofKits, bytes: KIT_BYTES });

    const folderPath = proofKits.getFolderPath(TOOLCHAIN_KEY);

    const entryPaths = [
      '',
      'build',
      'build/checked',
      'build/checked/logic.tar',
      'MODULE.bazel',
      PROOF_KIT_INTEGRITY_RECORD_PATH,
    ];

    for (const path of entryPaths)
    {
      expect(await loadPermissionBits(join(folderPath, path)) & 0o222).toBe(0);
    }
  });

  it('replaces a kit by one of another integrity', async () =>
  {
    const rootFolderPath = await createTemporaryFolder();
    const proofKits = createProofKitStore(rootFolderPath);

    await replaceKit({ proofKits: proofKits, bytes: KIT_BYTES });
    const outcome = await replaceKit({ proofKits: proofKits, bytes: OTHER_KIT_BYTES });

    const folderPath = proofKits.getFolderPath(TOOLCHAIN_KEY);
    expect(outcome).toEqual({ success: true, value: { folderPath: folderPath } });
    expect(await readLogicTar(folderPath)).toBe('other recorded results');
    expect(await proofKits.loadIntegrity(TOOLCHAIN_KEY)).toEqual(buildIntegrityAnswer(OTHER_KIT_BYTES));
    expect(await readdir(getKeyParentFolderPath(rootFolderPath))).toEqual([
      integrityToHexDigest(TOOLCHAIN_KEY.integrity),
    ]);
  });

  it('answers the failure of the prepare and leaves the kit that stood', async () =>
  {
    const rootFolderPath = await createTemporaryFolder();
    const proofKits = createProofKitStore(rootFolderPath);
    const prepareFailure = { code: 'build-failed', message: 'The prepare failed.', fix: 'Mend the prepare.' } as const;

    await replaceKit({ proofKits: proofKits, bytes: KIT_BYTES });
    const outcome = await replaceKit({
      proofKits: proofKits,
      bytes: OTHER_KIT_BYTES,
      prepareTree: () => Promise.resolve({ success: false, error: prepareFailure }),
    });

    expect(outcome).toEqual({ success: false, error: prepareFailure });
    expect(await readLogicTar(proofKits.getFolderPath(TOOLCHAIN_KEY))).toBe('recorded results');
    expect(await proofKits.loadIntegrity(TOOLCHAIN_KEY)).toEqual(buildIntegrityAnswer(KIT_BYTES));
    expect(await readdir(getKeyParentFolderPath(rootFolderPath))).toEqual([
      integrityToHexDigest(TOOLCHAIN_KEY.integrity),
    ]);
  });

  it('answers no integrity for a kit whose record is missing or holds no integrity', async () =>
  {
    const rootFolderPath = await createTemporaryFolder();
    const proofKits = createProofKitStore(rootFolderPath);
    const folderPath = proofKits.getFolderPath(TOOLCHAIN_KEY);
    await mkdir(join(folderPath, 'build'), { recursive: true });

    expect(await proofKits.loadIntegrity(TOOLCHAIN_KEY)).toEqual(NO_INTEGRITY);

    await writeFile(join(folderPath, PROOF_KIT_INTEGRITY_RECORD_PATH), 'no integrity\n');

    expect(await proofKits.loadIntegrity(TOOLCHAIN_KEY)).toEqual(NO_INTEGRITY);
  });

  it('answers no integrity where a file stands at the place of the kit', async () =>
  {
    const rootFolderPath = await createTemporaryFolder();
    const proofKits = createProofKitStore(rootFolderPath);
    await mkdir(getKeyParentFolderPath(rootFolderPath), { recursive: true });
    await writeFile(proofKits.getFolderPath(TOOLCHAIN_KEY), 'no kit');

    expect(await proofKits.loadIntegrity(TOOLCHAIN_KEY)).toEqual(NO_INTEGRITY);
  });

  it('answers the failure of a read of the record that fails for another cause', async () =>
  {
    const rootFolderPath = await createTemporaryFolder();
    const proofKits = createProofKitStore(rootFolderPath);
    const recordFilePath = join(proofKits.getFolderPath(TOOLCHAIN_KEY), PROOF_KIT_INTEGRITY_RECORD_PATH);
    // A folder at the path of the record fails the read with EISDIR, as a broken disk fails it with EIO.
    await mkdir(recordFilePath, { recursive: true });

    const loaded = await proofKits.loadIntegrity(TOOLCHAIN_KEY);

    expect(loaded.success ? null : loaded.error).toEqual({
      code: 'file-system-failed',
      message: `rattlebell could not read the integrity record ${recordFilePath}: the file system answered EISDIR.`,
      fix: expect.stringContaining('EISDIR') as unknown,
    });
  });

  it('places one whole kit of two concurrent replaces, whose record names its integrity', async () =>
  {
    const rootFolderPath = await createTemporaryFolder();
    const proofKits = createProofKitStore(rootFolderPath);

    const outcomes = await Promise.all([
      replaceKit({ proofKits: proofKits, bytes: KIT_BYTES }),
      replaceKit({ proofKits: proofKits, bytes: OTHER_KIT_BYTES }),
    ]);

    const folderPath = proofKits.getFolderPath(TOOLCHAIN_KEY);
    const placed = { success: true, value: { folderPath: folderPath } };
    expect(outcomes).toEqual([placed, placed]);
    const expectedIntegrity = (await readLogicTar(folderPath)) === 'recorded results'
      ? computeIntegrity(KIT_BYTES)
      : computeIntegrity(OTHER_KIT_BYTES);
    expect(await proofKits.loadIntegrity(TOOLCHAIN_KEY)).toEqual({ success: true, value: expectedIntegrity });
    expect(await readdir(getKeyParentFolderPath(rootFolderPath))).toEqual([
      integrityToHexDigest(TOOLCHAIN_KEY.integrity),
    ]);
  });

  it('places one whole kit of three concurrent replaces of a kit that stands, read-only', async () =>
  {
    const rootFolderPath = await createTemporaryFolder();
    const proofKits = createProofKitStore(rootFolderPath);
    await replaceKit({ proofKits: proofKits, bytes: KIT_BYTES });

    const outcomes = await Promise.all([
      replaceKit({ proofKits: proofKits, bytes: OTHER_KIT_BYTES }),
      replaceKit({ proofKits: proofKits, bytes: KIT_BYTES }),
      replaceKit({ proofKits: proofKits, bytes: OTHER_KIT_BYTES }),
    ]);

    const folderPath = proofKits.getFolderPath(TOOLCHAIN_KEY);
    const placed = { success: true, value: { folderPath: folderPath } };
    expect(outcomes).toEqual([placed, placed, placed]);
    const expectedIntegrity = (await readLogicTar(folderPath)) === 'recorded results'
      ? computeIntegrity(KIT_BYTES)
      : computeIntegrity(OTHER_KIT_BYTES);
    expect(await proofKits.loadIntegrity(TOOLCHAIN_KEY)).toEqual({ success: true, value: expectedIntegrity });
    expect(await loadPermissionBits(folderPath) & 0o222).toBe(0);
    expect(await readdir(getKeyParentFolderPath(rootFolderPath))).toEqual([
      integrityToHexDigest(TOOLCHAIN_KEY.integrity),
    ]);
  });

  it('moves aside a tree a concurrent replace placed between its two renames, and places its own', async () =>
  {
    const rootFolderPath = await createTemporaryFolder();
    const proofKits = createProofKitStore(rootFolderPath);
    const folderPath = proofKits.getFolderPath(TOOLCHAIN_KEY);
    vi.mocked(rename).mockImplementationOnce(async (oldPath: PathLike, newPath: PathLike) =>
    {
      await mkdir(folderPath);
      await writeFile(join(folderPath, 'intruder.txt'), 'placed in the gap');

      return actualFileSystem.rename(oldPath, newPath);
    });

    const outcome = await replaceKit({ proofKits: proofKits, bytes: KIT_BYTES });

    expect(outcome).toEqual({ success: true, value: { folderPath: folderPath } });
    expect(await readLogicTar(folderPath)).toBe('recorded results');
    expect(await readdir(folderPath)).not.toContain('intruder.txt');
    expect(await readdir(getKeyParentFolderPath(rootFolderPath))).toEqual([
      integrityToHexDigest(TOOLCHAIN_KEY.integrity),
    ]);
  });

  it('places its tree though a third replace took the tree that stood in the way of its rename', async () =>
  {
    const rootFolderPath = await createTemporaryFolder();
    const proofKits = createProofKitStore(rootFolderPath);
    const folderPath = proofKits.getFolderPath(TOOLCHAIN_KEY);
    vi.mocked(rename).mockImplementationOnce(async (oldPath: PathLike, newPath: PathLike) =>
    {
      await mkdir(folderPath);
      await writeFile(join(folderPath, 'intruder.txt'), 'placed in the gap');

      try
      {
        await actualFileSystem.rename(oldPath, newPath);
      }
      finally
      {
        await actualFileSystem.rename(folderPath, join(rootFolderPath, 'taken'));
      }
    });

    const outcome = await replaceKit({ proofKits: proofKits, bytes: KIT_BYTES });

    expect(outcome).toEqual({ success: true, value: { folderPath: folderPath } });
    expect(await readLogicTar(folderPath)).toBe('recorded results');
    expect(await readdir(getKeyParentFolderPath(rootFolderPath))).toEqual([
      integrityToHexDigest(TOOLCHAIN_KEY.integrity),
    ]);
  });

  it('moves aside a tree whose write right a concurrent replace removed between the two steps of the move, and places its own', async () =>
  {
    const rootFolderPath = await createTemporaryFolder();
    const proofKits = createProofKitStore(rootFolderPath);
    const folderPath = proofKits.getFolderPath(TOOLCHAIN_KEY);
    await replaceKit({ proofKits: proofKits, bytes: KIT_BYTES });
    vi.mocked(rename).mockImplementationOnce(async (oldPath: PathLike, newPath: PathLike) =>
    {
      await chmod(folderPath, 0o555);

      return actualFileSystem.rename(oldPath, newPath);
    });

    const outcome = await replaceKit({ proofKits: proofKits, bytes: OTHER_KIT_BYTES });

    expect(outcome).toEqual({ success: true, value: { folderPath: folderPath } });
    expect(await readLogicTar(folderPath)).toBe('other recorded results');
    expect(await readdir(getKeyParentFolderPath(rootFolderPath))).toEqual([
      integrityToHexDigest(TOOLCHAIN_KEY.integrity),
    ]);
  });

  it('moves aside the tree a concurrent replace placed after it took the tree that stood, and places its own', async () =>
  {
    const rootFolderPath = await createTemporaryFolder();
    const proofKits = createProofKitStore(rootFolderPath);
    const folderPath = proofKits.getFolderPath(TOOLCHAIN_KEY);
    await replaceKit({ proofKits: proofKits, bytes: KIT_BYTES });
    vi.mocked(rename).mockImplementationOnce(async (oldPath: PathLike, newPath: PathLike) =>
    {
      await actualFileSystem.rename(folderPath, join(rootFolderPath, 'taken'));

      try
      {
        await actualFileSystem.rename(oldPath, newPath);
      }
      finally
      {
        await mkdir(folderPath);
        await writeFile(join(folderPath, 'intruder.txt'), 'placed in the gap');
      }
    });

    const outcome = await replaceKit({ proofKits: proofKits, bytes: OTHER_KIT_BYTES });

    expect(outcome).toEqual({ success: true, value: { folderPath: folderPath } });
    expect(await readLogicTar(folderPath)).toBe('other recorded results');
    expect(await readdir(folderPath)).not.toContain('intruder.txt');
    expect(await readdir(getKeyParentFolderPath(rootFolderPath))).toEqual([
      integrityToHexDigest(TOOLCHAIN_KEY.integrity),
    ]);
  });

  it('answers the place of its tree though a concurrent replace moved the tree aside before its write right went', async () =>
  {
    const rootFolderPath = await createTemporaryFolder();
    const proofKits = createProofKitStore(rootFolderPath);
    const folderPath = proofKits.getFolderPath(TOOLCHAIN_KEY);
    const takenFolderPath = join(rootFolderPath, 'taken');
    vi.mocked(rename).mockImplementationOnce(async (oldPath: PathLike, newPath: PathLike) =>
    {
      await actualFileSystem.rename(oldPath, newPath);
      await actualFileSystem.rename(folderPath, takenFolderPath);
    });

    const outcome = await replaceKit({ proofKits: proofKits, bytes: KIT_BYTES });

    expect(outcome).toEqual({ success: true, value: { folderPath: folderPath } });
    expect(await readLogicTar(takenFolderPath)).toBe('recorded results');
    expect(await readdir(getKeyParentFolderPath(rootFolderPath))).toEqual([]);
  });

  it('leaves the write right of a tree a concurrent replace placed over its own to that replace', async () =>
  {
    const rootFolderPath = await createTemporaryFolder();
    const proofKits = createProofKitStore(rootFolderPath);
    const folderPath = proofKits.getFolderPath(TOOLCHAIN_KEY);
    vi.mocked(rename).mockImplementationOnce(async (oldPath: PathLike, newPath: PathLike) =>
    {
      await actualFileSystem.rename(oldPath, newPath);
      await actualFileSystem.rename(folderPath, join(rootFolderPath, 'taken'));
      await mkdir(folderPath);
    });

    const outcome = await replaceKit({ proofKits: proofKits, bytes: KIT_BYTES });

    expect(outcome).toEqual({ success: true, value: { folderPath: folderPath } });
    expect(await loadPermissionBits(folderPath) & 0o200).toBe(0o200);
  });

  it('answers the refusal of a move aside that fails twice on the tree that stands, and tries no third time', async () =>
  {
    const rootFolderPath = await createTemporaryFolder();
    const proofKits = createProofKitStore(rootFolderPath);
    const folderPath = proofKits.getFolderPath(TOOLCHAIN_KEY);
    await replaceKit({ proofKits: proofKits, bytes: KIT_BYTES });
    const refuseMoveAside = (): Promise<void> =>
    {
      return Promise.reject(Object.assign(new Error('refused'), { code: 'EACCES' }));
    };
    vi.mocked(rename).mockClear();
    vi.mocked(rename).mockImplementationOnce(refuseMoveAside).mockImplementationOnce(refuseMoveAside);

    const outcome = await replaceKit({ proofKits: proofKits, bytes: OTHER_KIT_BYTES });

    expect(outcome.success ? null : outcome.error).toEqual({
      code: 'file-system-failed',
      message: expect.stringMatching(
        new RegExp(
          `^rattlebell could not move the folder ${folderPath} to .+/replaced-1: the file system answered EACCES\\.$`,
        ),
      ) as unknown,
      fix: expect.stringContaining('EACCES') as unknown,
    });
    expect(vi.mocked(rename)).toHaveBeenCalledTimes(2);
    expect(await readLogicTar(folderPath)).toBe('recorded results');
  });

  it('sweeps the dead work folders beside the key and keeps the live, the young foreign, and the unnamed', async () =>
  {
    const rootFolderPath = await createTemporaryFolder();
    const proofKits = createProofKitStore(rootFolderPath);
    const parentFolderPath = getKeyParentFolderPath(rootFolderPath);
    const oldForeignFolderName = `.unpack-${OTHER_HOST}-${process.pid}-${WORK_FOLDER_START_MS}-cccccc`;
    const deadFolderNames = [
      `.unpack-${WORK_FOLDER_HOST}-${DEAD_PID}-${WORK_FOLDER_START_MS}-aaaaaa`,
      `.unpack-${WORK_FOLDER_HOST}-${process.pid}-1-bbbbbb`,
      oldForeignFolderName,
    ];
    const liveFolderNames = [
      `.unpack-${WORK_FOLDER_HOST}-${process.pid}-${WORK_FOLDER_START_MS}-dddddd`,
      `.unpack-${WORK_FOLDER_HOST}-${process.ppid}-1-eeeeee`,
      `.unpack-${OTHER_HOST}-${DEAD_PID}-1-ffffff`,
      '.unpack-a1B2c3',
    ];

    for (const name of [...deadFolderNames, ...liveFolderNames])
    {
      await mkdir(join(parentFolderPath, name, 'tree'), { recursive: true });
      await writeFile(join(parentFolderPath, name, 'tree', 'file.txt'), 'left behind');
      await chmod(join(parentFolderPath, name, 'tree'), 0o555);
    }

    const oldTime = new Date(Date.now() - EIGHT_DAYS_MS);
    await utimes(join(parentFolderPath, oldForeignFolderName), oldTime, oldTime);

    await replaceKit({ proofKits: proofKits, bytes: KIT_BYTES });

    expect((await readdir(parentFolderPath)).toSorted()).toEqual(
      [...liveFolderNames, integrityToHexDigest(TOOLCHAIN_KEY.integrity)].toSorted(),
    );
  });

  it('keeps the young work folder of a pid of this host name in another pid namespace, whose pid says nothing here', async () =>
  {
    const rootFolderPath = await createTemporaryFolder();
    const proofKits = createProofKitStore(rootFolderPath);
    const parentFolderPath = getKeyParentFolderPath(rootFolderPath);
    const otherNamespaceFolderName = `.unpack-${OTHER_PID_NAMESPACE_HOST}-${DEAD_PID}-${WORK_FOLDER_START_MS}-gggggg`;
    await mkdir(join(parentFolderPath, otherNamespaceFolderName, 'tree'), { recursive: true });

    await replaceKit({ proofKits: proofKits, bytes: KIT_BYTES });

    expect((await readdir(parentFolderPath)).toSorted()).toEqual(
      [otherNamespaceFolderName, integrityToHexDigest(TOOLCHAIN_KEY.integrity)].toSorted(),
    );
  });

  it('refuses a kit whose archive the free space cannot hold before it reads a byte', async () =>
  {
    const rootFolderPath = await createTemporaryFolder();
    const proofKits = createProofKitStore(rootFolderPath, buildFreeDiskBytesSequence([KIT_BYTES.length - 1]));
    const archive = Readable.from([KIT_BYTES]);

    const outcome = await replaceKit({ proofKits: proofKits, bytes: KIT_BYTES, archive: archive });

    const parentFolderPath = getKeyParentFolderPath(rootFolderPath);
    expect(outcome.success ? null : outcome.error.code).toBe('disk-space-insufficient');
    expect(outcome.success ? null : outcome.error.message).toBe(
      `rattlebell needs ${KIT_BYTES.length} bytes free in ${parentFolderPath} for the archive, but its file system has ${
        KIT_BYTES.length - 1
      } bytes free.`,
    );
    expect(outcome.success ? null : outcome.error.fix).toContain('RATTLEBELL_HOME');
    expect(archive.destroyed).toBe(true);
    expect(await readdir(parentFolderPath)).toEqual([]);
  });

  it('refuses a kit whose unpacked files the free space cannot hold before it writes one', async () =>
  {
    const rootFolderPath = await createTemporaryFolder();
    const proofKits = createProofKitStore(rootFolderPath, buildFreeDiskBytesSequence([KIT_BYTES.length, 0]));

    const outcome = await replaceKit({ proofKits: proofKits, bytes: KIT_BYTES });

    const parentFolderPath = getKeyParentFolderPath(rootFolderPath);
    expect(outcome.success ? null : outcome.error.code).toBe('disk-space-insufficient');
    expect(outcome.success ? null : outcome.error.message).toBe(
      `rattlebell needs ${
        sumFixtureFileBodyBytes(PROOF_KIT_FIXTURE_ENTRIES)
      } bytes free in ${parentFolderPath} for the unpacked archive, but its file system has 0 bytes free.`,
    );
    expect(await proofKits.has(TOOLCHAIN_KEY)).toBe(false);
    expect(await readdir(parentFolderPath)).toEqual([]);
  });

  it('keeps the path of the integrity record out of every kit archive', () =>
  {
    const recordEntry = {
      path: PROOF_KIT_INTEGRITY_RECORD_PATH,
      kind: 'file' as const,
      sizeBytes: 1,
      isExecutable: false,
    };

    expect(proofKitArchiveRules.findEntryFault(recordEntry)).not.toBeNull();
  });

  it('finds the proof kit of a toolchain at the folder of its target, commit, and hex integrity', async () =>
  {
    const rootFolderPath = await createTemporaryFolder();
    const proofKits = createProofKitStore(rootFolderPath);
    const folderPath = join(
      rootFolderPath,
      'x86_64-linux',
      TOOLCHAIN_KEY.rattle,
      integrityToHexDigest(TOOLCHAIN_KEY.integrity),
    );

    expect(proofKits.getFolderPath(TOOLCHAIN_KEY)).toBe(folderPath);
    expect(await proofKits.has(TOOLCHAIN_KEY)).toBe(false);

    await mkdir(folderPath, { recursive: true });

    expect(await proofKits.has(TOOLCHAIN_KEY)).toBe(true);
  });
});
