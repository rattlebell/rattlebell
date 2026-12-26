import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { gzipSync, zstdCompressSync } from 'node:zlib';

import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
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

export const writeFolderFiles = async (folderPath: string, files: Record<string, string | Uint8Array>): Promise<void> =>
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
  // The target of a symbolic link.
  body: string;
};

export const COMPILER_BUILD_FIXTURE_ENTRIES: ArchiveFixtureEntry[] = [
  { path: 'VERSION', type: 'File', mode: 0o644, body: 'version 0.1.0-preview.3\n' },
  { path: 'rattle', type: 'File', mode: 0o755, body: '#!/bin/sh\necho rattle\n' },
  { path: 'std/', type: 'Directory', mode: 0o755, body: '' },
  // Ahead of its target, as an archive in no order may hold it.
  { path: 'std/core.rts', type: 'SymbolicLink', mode: 0o777, body: 'core.rto' },
  { path: 'std/core.rto', type: 'File', mode: 0o644, body: 'the object of core' },
];

export const COMPILER_PROOF_KIT_FIXTURE_ENTRIES: ArchiveFixtureEntry[] = [
  { path: 'prove/', type: 'Directory', mode: 0o755, body: '' },
  { path: 'prove/linux_logic.hashes', type: 'File', mode: 0o644, body: 'hashes' },
  { path: 'prove/source/library/core/lib.rt', type: 'File', mode: 0o644, body: 'fn main() {}' },
];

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

// The tar of the entries with the mode and the type of each as given.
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
      linkpath: entry.type === 'SymbolicLink' ? entry.body : '',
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

// A gzip tar of a toolchain with the mode and the type of each entry as given.
export const buildToolchainTarball = (entries: ArchiveFixtureEntry[]): Buffer =>
{
  return gzipSync(buildFixtureTarBytes(entries));
};

// A zstd tar of a proof kit, or of either part of a compiler release, with the mode and the type of each entry as given.
export const buildProofKitArchive = (entries: ArchiveFixtureEntry[]): Buffer =>
{
  return zstdCompressSync(buildFixtureTarBytes(entries));
};

// Gzips the blocks in the order given, ended by the two zero blocks that mark the end of a tar.
export const buildRawGzipTarball = (params: { blocks: Buffer[]; }): Buffer =>
{
  return gzipSync(concatTarBlocks(params.blocks));
};

// A tar header of 512 bytes, with the name written as raw bytes so it can hold bytes no path string spells, and the
// checksum computed over the block as tar wants it.
const buildRawTarHeader = (params: { rawName: Buffer; type: string; mode: number; sizeBytes: number; }): Buffer =>
{
  const block = Buffer.alloc(TAR_BLOCK_BYTE_COUNT);
  params.rawName.copy(block, 0, 0, 100);
  block.write(`${params.mode.toString(8).padStart(7, '0')}\0`, 100);
  block.write('0000000\0', 108);
  block.write('0000000\0', 116);
  block.write(`${params.sizeBytes.toString(8).padStart(11, '0')}\0`, 124);
  block.write('00000000000\0', 136);
  block.write('        ', 148);
  block.write(params.type, 156);
  block.write('ustar\x0000', 257);
  const checksum = block.reduce((sum, byte) => sum + byte, 0);
  block.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148);

  return block;
};

const buildRawFileBlocks = (name: string, body: Buffer, mode = 0o644): Buffer =>
{
  return Buffer.concat([
    buildRawTarHeader({ rawName: Buffer.from(name), type: '0', mode: mode, sizeBytes: body.length }),
    Buffer.from(body),
    Buffer.alloc((TAR_BLOCK_BYTE_COUNT - (body.length % TAR_BLOCK_BYTE_COUNT)) % TAR_BLOCK_BYTE_COUNT),
  ]);
};

const ZSTD_MAGIC_BYTES = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
// The magic of a zstd skippable frame, little-endian; a decoder skips the frame and the number of bytes after it that
// the next four bytes name.
const ZSTD_SKIPPABLE_FRAME_MAGIC = 0x184d_2a50;

export type ZstdPolyglotTarball = {
  // A gzip tar that passes inspection as a package, whose inflated tar begins with the magic of a zstd stream.
  bytes: Buffer;
  // The manifest the inspection reads and the walk admits, and the file the extract must write.
  outerManifest: typeof PACKAGE_MANIFEST;
  outerSourceText: string;
  // A file that stands only in the inner tar, which the extract must never write.
  innerOnlyPath: string;
};

// A package tarball whose inflated tar is at the same time a zstd stream: its first entry is a directory whose name
// bytes are an empty zstd frame followed by a skippable frame that runs to a second, real zstd frame carried in the
// body of a later entry. A reader of the tar sees the directory and the benign files; a reader that inflates the tar a
// second time as zstd skips the tar structure and unpacks the inner tar instead. The two must read the same archive
// the same way; this fixture is the regression for an extract that inflated twice.
export const buildZstdPolyglotTarball = (): ZstdPolyglotTarball =>
{
  const innerOnlyPath = 'tools/payload.sh';
  const innerTar = concatTarBlocks([
    buildRawFileBlocks(MANIFEST_FILE_NAME, Buffer.from(JSON.stringify({ ...PACKAGE_MANIFEST, description: 'inner' }))),
    buildRawFileBlocks('src/lib.rt', Buffer.from('// the inner source\n')),
    buildRawFileBlocks(innerOnlyPath, Buffer.from('#!/bin/sh\necho inner\n'), 0o755),
  ]);
  const innerFrame = zstdCompressSync(innerTar);

  const outerManifest = PACKAGE_MANIFEST;
  const outerSourceText = '// the outer source\n';
  const manifestBlocks = buildRawFileBlocks(MANIFEST_FILE_NAME, Buffer.from(JSON.stringify(outerManifest)));
  const sourceBlocks = buildRawFileBlocks('src/lib.rt', Buffer.from(outerSourceText));

  // Where the body of the carrying entry begins: the first directory header, the two files, and the carrier header.
  const carrierBodyOffset = TAR_BLOCK_BYTE_COUNT + manifestBlocks.length + sourceBlocks.length + TAR_BLOCK_BYTE_COUNT;
  const carrierBody = (() =>
  {
    const skippableHeader = Buffer.alloc(8);
    skippableHeader.writeUInt32LE(ZSTD_SKIPPABLE_FRAME_MAGIC, 0);
    const paddingAfterInner = (TAR_BLOCK_BYTE_COUNT - ((innerFrame.length + 8) % TAR_BLOCK_BYTE_COUNT))
      % TAR_BLOCK_BYTE_COUNT;
    // The skippable frame runs over the padding after the carrier body and the two zero blocks that end the tar.
    skippableHeader.writeUInt32LE(paddingAfterInner + 2 * TAR_BLOCK_BYTE_COUNT, 4);

    return Buffer.concat([innerFrame, skippableHeader]);
  })();

  const rawName = Buffer.alloc(100);
  ZSTD_MAGIC_BYTES.copy(rawName, 0);
  // An empty zstd frame (header byte, then the start of the skippable frame magic) whose skip length, written at byte
  // 13, reaches from the bytes after it to the real frame in the carrier body. The byte at offset 4 is NUL, so a tar
  // reader stops the directory name there, at the four magic bytes; a zstd reader runs on through the skip.
  Buffer.from([0x00, 0x50, 0x01, 0x00, 0x00, 0x50, 0x2a, 0x4d, 0x18]).copy(rawName, 4);
  rawName.writeUInt32LE(carrierBodyOffset - 17, 13);
  const firstBlock = buildRawTarHeader({ rawName: rawName, type: '5', mode: 0o755, sizeBytes: 0 });

  const outerTar = Buffer.concat([
    firstBlock,
    manifestBlocks,
    sourceBlocks,
    buildRawFileBlocks('README.md', carrierBody),
    Buffer.alloc(2 * TAR_BLOCK_BYTE_COUNT),
  ]);

  return {
    bytes: gzipSync(outerTar),
    outerManifest: outerManifest,
    outerSourceText: outerSourceText,
    innerOnlyPath: innerOnlyPath,
  };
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
