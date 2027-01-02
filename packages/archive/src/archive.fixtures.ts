import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { gzipSync, zstdCompressSync } from 'node:zlib';

import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import type { Integrity } from '@rattlebell/contract/versions';
import { Header, Pax } from 'tar';

import { writeFolderFiles } from './folder-files.ts';
import { computeIntegrity } from './integrity.ts';

export const PACKAGE_MANIFEST = {
  name: 'acme__demo',
  version: '1.0.0',
  description: 'A demo package.',
  license: 'MIT',
};

export const PACKAGE_FILES: Record<string, string> = {
  [MANIFEST_FILE_NAME]: JSON.stringify(PACKAGE_MANIFEST),
  'src/lib.rt': 'fn main() {}',
  'README.md': '# Demo',
};

type RefusedReadme = {
  name: string;
  readme: string;
  // The file beside rattlebell.json that the archive holds.
  carriedPath: string;
  // A file of the package folder that a pack leaves out of the archive; null for none.
  leftOutPath: string | null;
  // What the message and the fix of the refusal hold.
  messageText: string;
  fixText: string;
};

// The values of "readme" that the pack of the CLI and the inspection of the registry both refuse.
export const refusedReadmes: RefusedReadme[] = [
  {
    name: 'a file that is missing',
    readme: 'docs/OVERVIEW.md',
    carriedPath: 'README.md',
    leftOutPath: null,
    messageText: 'readme: "docs/OVERVIEW.md" names no file of the archive',
    fixText: 'the path of a Markdown file from the root of the package folder',
  },
  {
    name: 'a file in another case',
    readme: 'docs/overview.md',
    carriedPath: 'docs/OVERVIEW.md',
    leftOutPath: null,
    messageText: 'readme: "docs/overview.md" is not the path as the archive spells it',
    fixText: 'Write "readme": "docs/OVERVIEW.md" in rattlebell.json',
  },
  {
    name: 'a Markdown file the pack leaves out for the dot of its folder',
    readme: '.github/OVERVIEW.md',
    carriedPath: 'README.md',
    leftOutPath: '.github/OVERVIEW.md',
    messageText: 'readme: ".github/OVERVIEW.md" names no file of the archive',
    fixText: 'no file or folder whose name starts with a dot',
  },
  {
    name: 'a Markdown file the pack leaves out with the package it belongs to',
    readme: 'samples/OVERVIEW.md',
    carriedPath: 'README.md',
    leftOutPath: 'samples/rattlebell.json',
    messageText: 'readme: "samples/OVERVIEW.md" names no file of the archive',
    fixText: 'no folder with a rattlebell.json of its own',
  },
  {
    name: 'a file the allowlist leaves out of the pack',
    readme: 'docs/OVERVIEW.markdown',
    carriedPath: 'README.md',
    leftOutPath: 'docs/OVERVIEW.markdown',
    messageText: 'readme: "docs/OVERVIEW.markdown" is no Markdown file, whose name ends in .md in lower case',
    fixText: 'Give the file a name that ends in .md',
  },
  {
    name: 'a file of the archive that is not Markdown',
    readme: 'LICENSE',
    carriedPath: 'LICENSE',
    leftOutPath: null,
    messageText: 'readme: "LICENSE" is no Markdown file, whose name ends in .md in lower case',
    fixText: 'Give the file a name that ends in .md',
  },
  {
    name: 'a path that leaves the package',
    readme: '../OVERVIEW.md',
    carriedPath: 'README.md',
    leftOutPath: null,
    messageText: 'readme: not a path inside the package',
    fixText: 'no longer fails with "readme: not a path inside the package"',
  },
  {
    name: 'a path with ./ at its start',
    readme: './docs/OVERVIEW.md',
    carriedPath: 'docs/OVERVIEW.md',
    leftOutPath: null,
    messageText: 'readme: "./docs/OVERVIEW.md" is not the path as the archive spells it',
    fixText: 'Write "readme": "docs/OVERVIEW.md" in rattlebell.json',
  },
  {
    name: 'a path with a double slash',
    readme: 'docs//OVERVIEW.md',
    carriedPath: 'docs/OVERVIEW.md',
    leftOutPath: null,
    messageText: 'readme: "docs//OVERVIEW.md" is not the path as the archive spells it',
    fixText: 'Write "readme": "docs/OVERVIEW.md" in rattlebell.json',
  },
  {
    name: 'a path that holds a control character, shown as its escape',
    readme: `docs/${String.fromCodePoint(0x1b)}[2J.md`,
    carriedPath: 'README.md',
    leftOutPath: null,
    messageText: String.raw`readme: "docs/\u001b[2J.md" names no file of the archive`,
    fixText: 'the path of a Markdown file from the root of the package folder',
  },
];

// For what reads the names of the files alone.
export const writeEmptyFolderFiles = (folderPath: string, relativePaths: string[]): Promise<void> =>
{
  return writeFolderFiles(folderPath, Object.fromEntries(relativePaths.map((relativePath) => [relativePath, ''])));
};

// Each file and link below the folder, relative to it with forward slashes and in order.
export const listFolderFilePaths = async (folderPath: string): Promise<string[]> =>
{
  const entries = await fs.readdir(folderPath, { recursive: true, withFileTypes: true });

  return entries
    .filter((entry) => !entry.isDirectory())
    .map((entry) => path.relative(folderPath, path.join(entry.parentPath, entry.name)).replaceAll(path.sep, '/'))
    .toSorted();
};

// Windows keeps no more of the mode of a file than whether it may be written, and answers that for everybody.
export const toSystemFileMode = (mode: number): number =>
{
  if (process.platform !== 'win32')
  {
    return mode;
  }

  return (mode & 0o200) === 0 ? 0o444 : 0o666;
};

export type UnpackedArchiveLink = {
  // Null for a file that is no symbolic link.
  targetName: string | null;
  content: string;
};

export const loadUnpackedArchiveLink = async (linkPath: string): Promise<UnpackedArchiveLink> =>
{
  const stats = await fs.lstat(linkPath);

  return {
    targetName: stats.isSymbolicLink() ? await fs.readlink(linkPath) : null,
    content: await fs.readFile(linkPath, 'utf8'),
  };
};

// On Windows a link of an archive becomes a hard link, which reads as a file and names no target.
export const buildSystemArchiveLink = (targetName: string, content: string): UnpackedArchiveLink =>
{
  return { targetName: process.platform === 'win32' ? null : targetName, content: content };
};

const TAR_BLOCK_BYTE_COUNT = 512;

const getTarPaddingByteCount = (byteCount: number): number =>
{
  return (TAR_BLOCK_BYTE_COUNT - (byteCount % TAR_BLOCK_BYTE_COUNT)) % TAR_BLOCK_BYTE_COUNT;
};

// A pax header that sets the fields of the entry after it (local), or of every entry after it (global).
export const buildPaxBlock = (params: {
  fields: { size: number; } | { linkpath: string; } | { path: string; linkpath?: string; };
  isGlobal: boolean;
}): Buffer =>
{
  return Buffer.from(new Pax(params.fields, params.isGlobal).encode());
};

type ArchiveFixtureEntryFile = {
  path: string;
  type: 'File';
  mode: number;
  // Binary where the content is not text, such as the frame of a zstd stream.
  body: string | Buffer;
};

type ArchiveFixtureEntryDirectory = {
  path: string;
  type: 'Directory';
  mode: number;
  body: string;
};

type ArchiveFixtureEntrySymbolicLink = {
  path: string;
  type: 'SymbolicLink';
  mode: number;
  // The target of the link.
  body: string;
};

export type ArchiveFixtureEntry =
  | ArchiveFixtureEntryFile
  | ArchiveFixtureEntryDirectory
  | ArchiveFixtureEntrySymbolicLink;

// A file for each text, by its path.
export const buildFileEntries = (files: Record<string, string>): ArchiveFixtureEntry[] =>
{
  return Object.entries(files).map(([filePath, text]) =>
  {
    return { path: filePath, type: 'File', mode: 0o644, body: text };
  });
};

export const compilerBuildFixtureEntries: ArchiveFixtureEntry[] = [
  { path: 'VERSION', type: 'File', mode: 0o644, body: 'version 0.1.0-preview.3\n' },
  { path: 'rattle', type: 'File', mode: 0o755, body: '#!/bin/sh\necho rattle\n' },
  { path: 'std/', type: 'Directory', mode: 0o755, body: '' },
  // Ahead of its target, as an archive in no order may hold it.
  { path: 'std/core.rts', type: 'SymbolicLink', mode: 0o777, body: 'core.rto' },
  { path: 'std/core.rto', type: 'File', mode: 0o644, body: 'the object of core' },
];

export const compilerProofKitFixtureEntries: ArchiveFixtureEntry[] = [
  { path: 'prove/', type: 'Directory', mode: 0o755, body: '' },
  { path: 'prove/linux_logic.hashes', type: 'File', mode: 0o644, body: 'hashes' },
  { path: 'prove/source/library/core/lib.rt', type: 'File', mode: 0o644, body: 'fn main() {}' },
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

// The fields of the local pax header of an entry: its whole path, and for a link its whole target. A file and a folder
// get no linkpath, not even an empty one, which the readers refuse.
const buildEntryPaxFields = (entry: ArchiveFixtureEntry): { path: string; linkpath?: string; } =>
{
  if (entry.type === 'SymbolicLink')
  {
    return { path: entry.path, linkpath: entry.body };
  }

  return { path: entry.path };
};

// The blocks of an entry, as tar writes them: a local pax header that holds the whole path and link target where the
// header block cannot, then the header block, then the body of a file padded to whole blocks.
export const buildFixtureEntryBlocks = (entry: ArchiveFixtureEntry): Buffer[] =>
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
  const isPaxHeaderNeeded = header.encode(headerBlock);
  const paxBlocks = isPaxHeaderNeeded
    ? [buildPaxBlock({ fields: buildEntryPaxFields(entry), isGlobal: false })]
    : [];

  if (entry.type !== 'File')
  {
    return [...paxBlocks, headerBlock];
  }

  return [...paxBlocks, headerBlock, body, Buffer.alloc(getTarPaddingByteCount(body.length))];
};

// The tar of the entries with the mode and the type of each as given.
const buildFixtureTarBytes = (entries: ArchiveFixtureEntry[]): Buffer =>
{
  return concatTarBlocks(entries.flatMap(buildFixtureEntryBlocks));
};

export const buildGzipArchive = (entries: ArchiveFixtureEntry[]): Buffer =>
{
  return gzipSync(buildFixtureTarBytes(entries));
};

// The tarball of a package with the manifest and the files, each text by its path.
export const packPackageFiles = (
  manifest: Record<string, unknown>,
  files: Record<string, string>,
): { tarball: Buffer; integrity: Integrity; } =>
{
  const packedFiles = { [MANIFEST_FILE_NAME]: JSON.stringify(manifest), ...files };
  const tarball = buildGzipArchive(buildFileEntries(packedFiles));

  return { tarball: tarball, integrity: computeIntegrity(tarball) };
};

export const buildZstdArchive = (entries: ArchiveFixtureEntry[]): Buffer =>
{
  return zstdCompressSync(buildFixtureTarBytes(entries));
};

// Gzips the blocks in the order given, ended by the two zero blocks that mark the end of a tar.
export const buildRawGzipTarball = (params: { blocks: Buffer[]; }): Buffer =>
{
  return gzipSync(concatTarBlocks(params.blocks));
};

// The tar header of a directory, with the name written as raw bytes so it can hold bytes no path string spells, and the
// checksum computed over the block as tar wants it.
const buildRawDirectoryHeader = (rawName: Buffer): Buffer =>
{
  const block = Buffer.alloc(TAR_BLOCK_BYTE_COUNT);
  rawName.copy(block, 0, 0, 100);
  block.write('0000755\0', 100);
  block.write('0000000\0', 108);
  block.write('0000000\0', 116);
  block.write('00000000000\0', 124);
  block.write('00000000000\0', 136);
  block.write('        ', 148);
  block.write('5', 156);
  block.write('ustar\x0000', 257);
  const checksum = block.reduce((sum, byte) => sum + byte, 0);
  block.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148);

  return block;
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
  const innerTar = buildFixtureTarBytes([
    ...buildFileEntries({
      [MANIFEST_FILE_NAME]: JSON.stringify({ ...PACKAGE_MANIFEST, description: 'inner' }),
      'src/lib.rt': '// the inner source\n',
    }),
    { path: innerOnlyPath, type: 'File', mode: 0o755, body: '#!/bin/sh\necho inner\n' },
  ]);
  const innerFrame = zstdCompressSync(innerTar);

  const outerManifest = PACKAGE_MANIFEST;
  const outerSourceText = '// the outer source\n';
  const outerFileBlocks = buildFileEntries({
    [MANIFEST_FILE_NAME]: JSON.stringify(outerManifest),
    'src/lib.rt': outerSourceText,
  }).flatMap(buildFixtureEntryBlocks);
  const outerFileByteCount = outerFileBlocks.reduce((sum, block) => sum + block.length, 0);

  // Where the body of the carrying entry begins: the first directory header, the two files, and the carrier header.
  const carrierBodyOffset = TAR_BLOCK_BYTE_COUNT + outerFileByteCount + TAR_BLOCK_BYTE_COUNT;
  const carrierBody = (() =>
  {
    const skippableHeader = Buffer.alloc(8);
    skippableHeader.writeUInt32LE(ZSTD_SKIPPABLE_FRAME_MAGIC, 0);
    const paddingAfterInner = getTarPaddingByteCount(innerFrame.length + skippableHeader.length);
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
  const firstBlock = buildRawDirectoryHeader(rawName);
  const carrierBlocks = buildFixtureEntryBlocks({ path: 'README.md', type: 'File', mode: 0o644, body: carrierBody });

  const outerTar = concatTarBlocks([firstBlock, ...outerFileBlocks, ...carrierBlocks]);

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

// Pushes the first bytes, then breaks off at the next read: with the error, or without one for null.
export const buildBrokenSource = (firstBytes: Buffer, error: Error | null): Readable =>
{
  let pushed = false;

  return new Readable({
    read(): void
    {
      if (pushed)
      {
        this.destroy(error ?? undefined);

        return;
      }

      pushed = true;
      this.push(firstBytes);
    },
  });
};
