import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { gzipSync, zstdCompressSync } from 'node:zlib';

import { create, Header, Pax } from 'tar';

export const PACKAGE_MANIFEST = {
  name: 'acme__demo',
  version: '1.0.0',
  description: 'A demo package.',
  license: 'MIT',
};

const temporaryFolders: string[] = [];

export const createTemporaryFolder = async (): Promise<string> =>
{
  const folderPath = await fs.mkdtemp(path.join(os.tmpdir(), 'bell-archive-'));
  temporaryFolders.push(folderPath);

  return folderPath;
};

export const removeTemporaryFolders = async (): Promise<void> =>
{
  for (const folderPath of temporaryFolders.splice(0))
  {
    await fs.rm(folderPath, { recursive: true, force: true });
  }
};

export const writeFolderFiles = async (folderPath: string, files: Record<string, string>): Promise<void> =>
{
  for (const [filePath, content] of Object.entries(files))
  {
    await fs.mkdir(path.dirname(path.join(folderPath, filePath)), { recursive: true });
    await fs.writeFile(path.join(folderPath, filePath), content);
  }
};

export const buildGzipTarball = async (params: {
  files: Record<string, string>;
  entryPaths: string[];
  symlinks?: Record<string, string>;
}): Promise<Buffer> =>
{
  const folderPath = await createTemporaryFolder();
  await writeFolderFiles(folderPath, params.files);

  for (const [linkPath, linkTarget] of Object.entries(params.symlinks ?? {}))
  {
    await fs.symlink(linkTarget, path.join(folderPath, linkPath));
  }

  const chunks: Buffer[] = [];
  const stream = create({ gzip: true, cwd: folderPath, portable: true, preservePaths: true }, params.entryPaths);

  for await (const chunk of stream)
  {
    chunks.push(Buffer.from(chunk));
  }

  return Buffer.concat(chunks);
};

const TAR_BLOCK_BYTE_COUNT = 512;

// A pax header that sets the size of the entry after it (local), or of every entry after it (global).
export const buildPaxSizeBlock = (params: { sizeBytes: number; isGlobal: boolean; }): Buffer =>
{
  return new Pax({ size: params.sizeBytes }, params.isGlobal).encode();
};

// The header block of a regular file, then its body padded to whole blocks, as tar writes them.
export const buildFileEntryBlocks = (params: { path: string; body: Buffer; }): Buffer[] =>
{
  const headerBlock = Buffer.alloc(TAR_BLOCK_BYTE_COUNT);
  const header = new Header({ path: params.path, mode: 0o644, size: params.body.length, type: 'File' });
  header.encode(headerBlock);
  const paddingByteCount = (TAR_BLOCK_BYTE_COUNT - (params.body.length % TAR_BLOCK_BYTE_COUNT)) % TAR_BLOCK_BYTE_COUNT;

  return [headerBlock, Buffer.concat([params.body, Buffer.alloc(paddingByteCount)])];
};

export type ArchiveFixtureEntry = {
  path: string;
  type: 'File' | 'Directory' | 'SymbolicLink';
  mode: number;
  body: string;
};

export const TOOLCHAIN_FIXTURE_ENTRIES: ArchiveFixtureEntry[] = [
  { path: 'build/', type: 'Directory', mode: 0o755, body: '' },
  { path: 'build/rattle', type: 'File', mode: 0o755, body: '#!/bin/sh\necho rattle\n' },
  { path: 'library/core/lib.rt', type: 'File', mode: 0o644, body: 'fn main() {}' },
  { path: 'LICENSE', type: 'File', mode: 0o644, body: 'MIT' },
  { path: 'NOTICE', type: 'File', mode: 0o644, body: 'Notice' },
];

// A proof kit as the registry would build one: the module of a Rattle tree and its recorded results, no compiler.
export const PROOF_KIT_FIXTURE_ENTRIES: ArchiveFixtureEntry[] = [
  { path: 'MODULE.bazel', type: 'File', mode: 0o644, body: 'module(name = "rattle")\n' },
  { path: '.bazelversion', type: 'File', mode: 0o644, body: '9.3.1\n' },
  { path: 'bazel/', type: 'Directory', mode: 0o755, body: '' },
  { path: 'bazel/rules.bzl', type: 'File', mode: 0o644, body: '# The rules of Rattle.\n' },
  { path: 'build/', type: 'Directory', mode: 0o755, body: '' },
  { path: 'build/checked/', type: 'Directory', mode: 0o755, body: '' },
  { path: 'build/checked/logic.tar', type: 'File', mode: 0o755, body: 'recorded results' },
  { path: 'library/core/lib.rt', type: 'File', mode: 0o644, body: 'fn main() {}' },
];

// The bytes the files of the entries take on disk once unpacked.
export const sumFixtureFileBodyBytes = (entries: ArchiveFixtureEntry[]): number =>
{
  return entries
    .filter((entry) => entry.type === 'File')
    .reduce((sum, entry) => sum + Buffer.byteLength(entry.body), 0);
};

// The blocks in the order given, ended by the two zero blocks that mark the end of a tar.
const concatTarBlocks = (blocks: Buffer[]): Buffer =>
{
  return Buffer.concat([...blocks, Buffer.alloc(2 * TAR_BLOCK_BYTE_COUNT)]);
};

// The tar of the entries with the mode and the type of each as given; a link points at build/rattle.
const buildFixtureTarBytes = (entries: ArchiveFixtureEntry[]): Buffer =>
{
  const blocks = entries.flatMap((entry) =>
  {
    const body = Buffer.from(entry.body);
    const headerBlock = Buffer.alloc(TAR_BLOCK_BYTE_COUNT);
    const header = new Header({
      path: entry.path,
      mode: entry.mode,
      size: entry.type === 'File' ? body.length : 0,
      type: entry.type,
      linkpath: entry.type === 'SymbolicLink' ? 'build/rattle' : '',
    });
    header.encode(headerBlock);

    if (entry.type !== 'File')
    {
      return [headerBlock];
    }

    const paddingByteCount = (TAR_BLOCK_BYTE_COUNT - (body.length % TAR_BLOCK_BYTE_COUNT)) % TAR_BLOCK_BYTE_COUNT;

    return [headerBlock, body, Buffer.alloc(paddingByteCount)];
  });

  return concatTarBlocks(blocks);
};

// A gzip tar of a toolchain with the mode and the type of each entry as given; a link points at build/rattle.
export const buildToolchainTarball = (entries: ArchiveFixtureEntry[]): Buffer =>
{
  return gzipSync(buildFixtureTarBytes(entries));
};

// A zstd tar of a proof kit with the mode and the type of each entry as given; a link points at build/rattle.
export const buildProofKitArchive = (entries: ArchiveFixtureEntry[]): Buffer =>
{
  return zstdCompressSync(buildFixtureTarBytes(entries));
};

// Gzips the blocks in the order given, ended by the two zero blocks that mark the end of a tar.
export const buildRawGzipTarball = (params: { blocks: Buffer[]; }): Buffer =>
{
  return gzipSync(concatTarBlocks(params.blocks));
};

export type CountingSource = {
  source: Readable;
  getPulledByteCount: () => number;
};

// Pushes the bytes in chunks of chunkSize and counts the bytes its reader pulled.
export const buildCountingSource = (bytes: Buffer, chunkSize: number): CountingSource =>
{
  let pulledByteCount = 0;
  const source = new Readable({
    read(): void
    {
      const chunk = bytes.subarray(pulledByteCount, pulledByteCount + chunkSize);
      pulledByteCount += chunk.length;
      this.push(chunk.length === 0 ? null : chunk);
    },
  });

  return {
    source: source,
    getPulledByteCount: (): number =>
    {
      return pulledByteCount;
    },
  };
};
