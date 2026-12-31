import type { ProgramStore } from './program-store.ts';

import { execFile } from 'node:child_process';
import { chmod, mkdir, readdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { promisify } from 'node:util';

import { describe, expect, it } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';

import { buildBrokenSource } from '@rattlebell/archive/archive.fixtures';
import { computeIntegrity } from '@rattlebell/archive/integrity';
import { skipWithoutPosixShell } from '@rattlebell/child-process/program.fixtures';
import { programNameSchema } from '@rattlebell/contract/names';
import { integrityToHexDigest } from '@rattlebell/contract/versions';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { loadPermissionBits } from '../testing/permission-bits.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { createProgramStore, PROGRAMS_FOLDER_NAME } from './program-store.ts';

const PROGRAM_BYTES = Buffer.from('#!/bin/sh\necho served\n');
const PROGRAM = { name: programNameSchema.parse('serve'), integrity: computeIntegrity(PROGRAM_BYTES) };

type StoreFixture = {
  store: ProgramStore;
  rootFolderPath: string;
  programFilePath: string;
};

// The root does not exist yet, so an add has to create it.
const createStoreFixture = async (): Promise<StoreFixture> =>
{
  const rootFolderPath = join(await createTemporaryFolder(), PROGRAMS_FOLDER_NAME);

  return {
    store: createProgramStore(rootFolderPath),
    rootFolderPath: rootFolderPath,
    programFilePath: join(rootFolderPath, integrityToHexDigest(PROGRAM.integrity), 'serve'),
  };
};

const addProgram = (
  store: ProgramStore,
  content: Readable = Readable.from([PROGRAM_BYTES]),
  mayBePrivate = false,
): Promise<BellResult<string>> =>
{
  return store.addProgram({
    program: PROGRAM,
    sizeBytes: PROGRAM_BYTES.length,
    content: content,
    mayBePrivate: mayBePrivate,
  });
};

const replaceStoredBytes = async (programFilePath: string, bytes: Buffer): Promise<void> =>
{
  await chmod(programFilePath, 0o755);
  await writeFile(programFilePath, bytes);
};

describe('createProgramStore', () =>
{
  it('answers null for a program it does not hold', async () =>
  {
    const { store } = await createStoreFixture();

    expect(await store.loadProgram(PROGRAM)).toEqual({ success: true, value: null });
  });

  it('places a program that starts under its SHA-256, without the write right, and nothing beside it', async () =>
  {
    skipWithoutPosixShell();

    const { store, rootFolderPath, programFilePath } = await createStoreFixture();

    expect(await addProgram(store)).toEqual({ success: true, value: programFilePath });
    expect(await store.loadProgram(PROGRAM)).toEqual({ success: true, value: programFilePath });
    expect(await loadPermissionBits(programFilePath)).toBe(0o555);
    expect(await readdir(rootFolderPath)).toEqual([integrityToHexDigest(PROGRAM.integrity)]);
    expect((await promisify(execFile)(programFilePath)).stdout).toBe('served\n');
  });

  it.each([
    { case: 'one byte too long', bytes: Buffer.concat([PROGRAM_BYTES, Buffer.from('x')]) },
    { case: 'one byte too short', bytes: PROGRAM_BYTES.subarray(0, -1) },
    { case: 'with another SHA-256', bytes: Buffer.alloc(PROGRAM_BYTES.length) },
  ])('refuses a file $case and leaves nothing in the store', async (testCase) =>
  {
    const { store, rootFolderPath } = await createStoreFixture();

    const error = getSpecError(await addProgram(store, Readable.from([testCase.bytes])));

    expect(error.code).toBe('integrity-mismatch');
    expect(await readdir(rootFolderPath)).toEqual([]);
  });

  it('leaves nothing in the store when the stream breaks off', async () =>
  {
    const { store, rootFolderPath } = await createStoreFixture();
    const content = buildBrokenSource(PROGRAM_BYTES.subarray(0, 5), new Error('connection reset'));

    const error = getSpecError(await addProgram(store, content));

    expect(error.fix).toContain('Run the same command again');
    expect(await readdir(rootFolderPath)).toEqual([]);
  });

  it('refuses a program the free space cannot hold, and frees its stream', async () =>
  {
    const { store, rootFolderPath } = await createStoreFixture();
    const content = Readable.from([PROGRAM_BYTES]);

    const added = await store.addProgram({
      program: PROGRAM,
      sizeBytes: Number.MAX_SAFE_INTEGER,
      content: content,
      mayBePrivate: false,
    });

    expect(getSpecError(added).code).toBe('disk-space-insufficient');
    expect(content.destroyed).toBe(true);
    expect(await readdir(rootFolderPath)).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')('closes itself for a program that may be private alone', async () =>
  {
    const { store, rootFolderPath } = await createStoreFixture();
    await mkdir(rootFolderPath, { mode: 0o755 });
    const otherBytes = Buffer.from('#!/bin/sh\necho public\n');

    getSpecValue(
      await store.addProgram({
        program: { ...PROGRAM, integrity: computeIntegrity(otherBytes) },
        sizeBytes: otherBytes.length,
        content: Readable.from([otherBytes]),
        mayBePrivate: false,
      }),
    );

    expect(await loadPermissionBits(rootFolderPath)).toBe(0o755);

    getSpecValue(await addProgram(store, Readable.from([PROGRAM_BYTES]), true));

    expect(await loadPermissionBits(rootFolderPath)).toBe(0o700);
  });

  it('writes nothing and frees the stream where it cannot close itself', async () =>
  {
    const { store, rootFolderPath } = await createStoreFixture();
    const content = Readable.from([PROGRAM_BYTES]);
    await writeFile(rootFolderPath, 'a file in the place of the store');

    expect(getSpecError(await addProgram(store, content, true)).code).toBe('file-system-failed');
    expect(content.destroyed).toBe(true);
  });

  it('refuses a stored file whose bytes changed, names it, and never replaces it', async () =>
  {
    const { store, programFilePath } = await createStoreFixture();
    const changedBytes = Buffer.from(PROGRAM_BYTES);
    changedBytes[changedBytes.length - 2] = 0x21;
    getSpecValue(await addProgram(store));
    await replaceStoredBytes(programFilePath, changedBytes);

    const error = getSpecError(await store.loadProgram(PROGRAM));

    expect(error.code).toBe('integrity-mismatch');
    expect(error.fix).toBe(`Delete ${programFilePath}, then run the same command again.`);
    expect(await addProgram(store)).toEqual({ success: false, error: error });
    expect(await readFile(programFilePath)).toEqual(changedBytes);
  });

  it('refuses a link to the very bytes in the place of a program', async () =>
  {
    const { store, rootFolderPath, programFilePath } = await createStoreFixture();
    const targetFilePath = join(dirname(rootFolderPath), 'target');
    await mkdir(dirname(programFilePath), { recursive: true });
    await writeFile(targetFilePath, PROGRAM_BYTES);
    await symlink(targetFilePath, programFilePath);

    expect(getSpecError(await store.loadProgram(PROGRAM)).code).toBe('integrity-mismatch');
    expect(getSpecError(await addProgram(store)).code).toBe('integrity-mismatch');
  });

  it('refuses a folder in the place of a program', async () =>
  {
    const { store, programFilePath } = await createStoreFixture();
    await mkdir(programFilePath, { recursive: true });

    expect(getSpecError(await store.loadProgram(PROGRAM)).code).toBe('integrity-mismatch');
  });

  it('answers the path to both of two adds at once', async () =>
  {
    const { store, rootFolderPath, programFilePath } = await createStoreFixture();

    const added = await Promise.all([addProgram(store), addProgram(createProgramStore(rootFolderPath))]);

    expect(added).toEqual([
      { success: true, value: programFilePath },
      { success: true, value: programFilePath },
    ]);
    expect(await store.loadProgram(PROGRAM)).toEqual({ success: true, value: programFilePath });
    expect(await readdir(rootFolderPath)).toEqual([integrityToHexDigest(PROGRAM.integrity)]);
  });

  it('reads nothing of the stream of a program it holds, and frees it', async () =>
  {
    const { store, programFilePath } = await createStoreFixture();
    const content = Readable.from([Buffer.from('never read')]);
    getSpecValue(await addProgram(store));

    expect(await addProgram(store, content)).toEqual({ success: true, value: programFilePath });
    expect(content.destroyed).toBe(true);
  });

  it('knows the place of a program of a name by its path alone, under any SHA-256', async () =>
  {
    const { store, rootFolderPath, programFilePath } = await createStoreFixture();
    const hexDigest = 'a'.repeat(64);

    expect(store.isProgramFilePath(programFilePath, PROGRAM.name)).toBe(true);
    expect(store.isProgramFilePath(join(rootFolderPath, hexDigest, 'serve'), PROGRAM.name)).toBe(true);

    for (
      const path of [
        join(rootFolderPath, hexDigest, 'other'),
        join(rootFolderPath, 'A'.repeat(64), 'serve'),
        join(rootFolderPath, 'serve'),
        join(rootFolderPath, hexDigest, 'inner', 'serve'),
        join(dirname(rootFolderPath), hexDigest, 'serve'),
        `${rootFolderPath}/../${PROGRAMS_FOLDER_NAME}/${hexDigest}/serve`,
        join(hexDigest, 'serve'),
      ]
    )
    {
      expect(store.isProgramFilePath(path, PROGRAM.name), path).toBe(false);
    }
  });
});
