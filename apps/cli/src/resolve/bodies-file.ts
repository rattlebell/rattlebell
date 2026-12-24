import type { OpenAssumption } from '@rattlebell/contract/platform-checks';
import type { WorkspaceCrate } from './workspace-plan.ts';

import { EXTERN_ITEM_MARKER, formatExternItemName, PATH_SEPARATOR } from './open-assumptions.ts';

// How much of a bodies file the check reads; one that reaches it counts as unread. The largest of Rattle's own library,
// core, takes 4.6 MB and the largest of a published crate 342 kB.
export const BODIES_FILE_MAX_BYTES = 32 * 1024 * 1024;

// The file of a built library that holds the bodies of its functions and names the declarations nothing proves.
const BODIES_FILE_EXTENSION = '.rtb';

export type BodiesFile = {
  // Its name in the build events.
  name: string;
  crateName: string;
};

// The crate global of the library of Rattle declares its allocator in an extern "Rattle" block, so a reader that finds
// no declaration in it cannot read the bodies files of this Rattle.
const globalBodiesFile: BodiesFile = {
  name: `external/rattle+/library/global/global${BODIES_FILE_EXTENSION}`,
  crateName: 'global',
};

const buildCrateBodiesFile = (crate: WorkspaceCrate): BodiesFile =>
{
  return {
    name: `${crate.ownTarget.bazelPackage}/${crate.name}${BODIES_FILE_EXTENSION}`,
    crateName: crate.name,
  };
};

// Of a file in the build events.
export const isBodiesFileName = (name: string): boolean =>
{
  return name.endsWith(BODIES_FILE_EXTENSION);
};

// The bodies files whose declarations the outcomes of the crates need.
export const listCheckBodiesFiles = (crates: WorkspaceCrate[]): BodiesFile[] =>
{
  return [globalBodiesFile, ...crates.filter((crate) => crate.kind === 'library').map(buildCrateBodiesFile)];
};

// What the crate declares and nothing proves, or null where that is unread. None for a program, which no other crate
// links, so its verdict decides alone.
export const getCrateDeclarations = (params: {
  crate: WorkspaceCrate;
  // What each of the listed bodies files declares, by its name; a file the shell could not read has no entry.
  declarations: Record<string, OpenAssumption[] | null>;
}): OpenAssumption[] | null =>
{
  if (params.crate.kind === 'program')
  {
    return [];
  }

  const globalDeclarations = params.declarations[globalBodiesFile.name] ?? [];

  if (globalDeclarations.length === 0)
  {
    return null;
  }

  return params.declarations[buildCrateBodiesFile(params.crate).name] ?? null;
};

// A bodies file begins with a line that names its format, eight bytes, a byte 4, and the name of its crate.
const headerLinePattern = /^rattle [0-9a-f]{16} bodies\n$/;
const HEADER_LINE_LENGTH = 31;
const CRATE_NAME_OFFSET = HEADER_LINE_LENGTH + 10;

const hasBodiesFileHeader = (bodies: Buffer, crateName: string): boolean =>
{
  const crateNameBytes = Buffer.from(crateName);

  return headerLinePattern.test(bodies.toString('latin1', 0, HEADER_LINE_LENGTH))
    && bodies[CRATE_NAME_OFFSET - 1] === crateNameBytes.length
    && bodies.subarray(CRATE_NAME_OFFSET, CRATE_NAME_OFFSET + crateNameBytes.length).equals(crateNameBytes);
};

// Each item the crate declares stands as its id, the length of its path, and the path. The length takes one byte up to
// 254, and from 255 on the byte 255 and 32 bits. Every number has its lowest byte first.
const ITEM_ID_BYTE_COUNT = 8;
const WIDE_LENGTH_MARKER = 0xff;
const WIDE_LENGTH_BYTE_COUNT = 5;

const COLON = 0x3a;

const isBetween = (byte: number, first: string, last: string): boolean =>
{
  return byte >= first.charCodeAt(0) && byte <= last.charCodeAt(0);
};

// A byte of a path, such as text::impl-Drop-for-Text::drop or lib::r#match. Rattle takes no letter past ASCII in a name
// today; one that did must not hide a declaration.
const isPathByte = (byte: number): boolean =>
{
  return isBetween(byte, 'a', 'z') || isBetween(byte, 'A', 'Z') || isBetween(byte, '0', '9')
    || byte === '_'.charCodeAt(0) || byte === COLON || byte === '-'.charCodeAt(0) || byte === '#'.charCodeAt(0)
    || (byte >= 0x80 && byte !== WIDE_LENGTH_MARKER);
};

const findPathRunEnd = (bodies: Buffer, fromOffset: number): number =>
{
  let offset = fromOffset;

  while (isPathByte(bodies[offset] ?? 0))
  {
    offset += 1;
  }

  return offset;
};

type LengthPrefixedPath = {
  // Where the length before the path begins.
  lengthOffset: number;
  offset: number;
  endOffset: number;
};

// The paths that a length before the offset spells and that end within the run of path bytes. A run holds no marker of a
// wide length, so no two wide paths share a byte, and reading all of them costs one pass of the file.
const listLengthPrefixedPaths = (params: {
  bodies: Buffer;
  offset: number;
  minEndOffset: number;
  runEndOffset: number;
}): LengthPrefixedPath[] =>
{
  const narrowLengthOffset = params.offset - 1;
  const wideLengthOffset = params.offset - WIDE_LENGTH_BYTE_COUNT;
  const paths: LengthPrefixedPath[] = [];

  const addPath = (lengthOffset: number, length: number): void =>
  {
    const endOffset = params.offset + length;

    if (endOffset >= params.minEndOffset && endOffset <= params.runEndOffset)
    {
      paths.push({ lengthOffset: lengthOffset, offset: params.offset, endOffset: endOffset });
    }
  };

  addPath(narrowLengthOffset, params.bodies[narrowLengthOffset] ?? 0);

  if (params.bodies[wideLengthOffset] === WIDE_LENGTH_MARKER)
  {
    addPath(wideLengthOffset, params.bodies.readUInt32LE(wideLengthOffset + 1));
  }

  return paths;
};

const FNV_OFFSET_BASIS_HIGH = 0xcbf29ce4;
const FNV_OFFSET_BASIS_LOW = 0x84222325;
// The prime is 2 ** 40 plus this.
const FNV_PRIME_LOW = 0x1b3;
const SEGMENT_END = 0xff;

// Whether the id of the path stands before its length: the 64 bits of FNV-1a over its segments, each with a byte 255
// behind it. Counted in halves of 32 bits, because a BigInt per byte costs many times as much.
const hasItemId = (bodies: Buffer, path: LengthPrefixedPath): boolean =>
{
  let high = FNV_OFFSET_BASIS_HIGH;
  let low = FNV_OFFSET_BASIS_LOW;
  let offset = path.offset;

  while (offset <= path.endOffset)
  {
    const isSeparator = offset + 1 < path.endOffset && bodies[offset] === COLON && bodies[offset + 1] === COLON;
    const byte = isSeparator || offset === path.endOffset ? SEGMENT_END : bodies[offset] ?? 0;
    const mixedLow = (low ^ byte) >>> 0;
    const lowProduct = mixedLow * FNV_PRIME_LOW;

    high = (high * FNV_PRIME_LOW + Math.floor(lowProduct / 2 ** 32) + (mixedLow << 8)) >>> 0;
    low = lowProduct >>> 0;
    offset += isSeparator ? PATH_SEPARATOR.length : 1;
  }

  const idOffset = path.lengthOffset - ITEM_ID_BYTE_COUNT;

  return bodies.readUInt32LE(idOffset) === low && bodies.readUInt32LE(idOffset + 4) === high;
};

const pathSeparatorBytes = Buffer.from(PATH_SEPARATOR);
const externItemMarkerBytes = Buffer.from(EXTERN_ITEM_MARKER);
const externSegmentStartBytes = Buffer.from(`${PATH_SEPARATOR}${EXTERN_ITEM_MARKER}`);

// Rattle names what calls a foreign function by a segment below the path of the function, such as
// clock::getpid::adapter, and gives that path no id.
const FOREIGN_ADAPTER_SEGMENT = 'adapter';
const foreignAdapterSegmentBytes = Buffer.from(FOREIGN_ADAPTER_SEGMENT);

type MarkedPathKind = 'extern-item' | 'foreign-adapter' | 'own-adapter';

// What the last segment of a path of the crate marks it as; null for every other path. Only a marked path is hashed,
// since the paths of a crafted file overlap.
const findMarkedPathKind = (bodies: Buffer, path: LengthPrefixedPath): MarkedPathKind | null =>
{
  const separatorOffset = bodies.lastIndexOf(pathSeparatorBytes, path.endOffset - pathSeparatorBytes.length);
  const lastSegment = bodies.subarray(separatorOffset + pathSeparatorBytes.length, path.endOffset);

  if (lastSegment.subarray(0, externItemMarkerBytes.length).equals(externItemMarkerBytes))
  {
    return hasItemId(bodies, path) ? 'extern-item' : null;
  }

  if (!lastSegment.equals(foreignAdapterSegmentBytes))
  {
    return null;
  }

  // An item of the crate that only bears the name. It declares nothing, but it is marked as well, so that no path inside
  // it, which has no id, passes for a foreign adapter.
  if (hasItemId(bodies, path))
  {
    return 'own-adapter';
  }

  const isBelowFunction = bodies.indexOf(pathSeparatorBytes, path.offset) < separatorOffset;

  return isBelowFunction ? 'foreign-adapter' : null;
};

const findPathDeclaration = (path: string, kind: MarkedPathKind): OpenAssumption | null =>
{
  switch (kind)
  {
    case 'extern-item':
      return { kind: 'extern-item', name: formatExternItemName(path) };
    case 'foreign-adapter':
      return { kind: 'foreign', name: path.slice(0, -(PATH_SEPARATOR.length + FOREIGN_ADAPTER_SEGMENT.length)) };
    case 'own-adapter':
      return null;
  }
};

// The declarations of the crate that nothing proves, used or not, each once in the order of its bodies file. The format
// has no documentation: null where the header or an extern item reads otherwise than Rattle 3237c14 writes it, or the
// file reaches the limit. A foreign function that Rattle came to mark another way would go unseen here.
export const findDeclaredAssumptions = (params: {
  bodies: Uint8Array;
  // Of a crate of the check or of the library of Rattle.
  crateName: string;
}): OpenAssumption[] | null =>
{
  // A view of the same bytes, no copy.
  const bodies = Buffer.from(params.bodies.buffer, params.bodies.byteOffset, params.bodies.byteLength);

  // A file that reaches the limit may go on behind it.
  if (bodies.length >= BODIES_FILE_MAX_BYTES || !hasBodiesFileHeader(bodies, params.crateName))
  {
    return null;
  }

  const cratePrefix = Buffer.from(`${params.crateName}${PATH_SEPARATOR}`);
  const itemsByName = new Map<string, OpenAssumption>();

  // Moves forward alone, so the runs of all paths together cost one pass of the file.
  let runEndOffset = 0;
  let markedPathEndOffset = 0;
  let pathOffset = bodies.indexOf(cratePrefix);

  for (; pathOffset !== -1; pathOffset = bodies.indexOf(cratePrefix, pathOffset + 1))
  {
    runEndOffset = findPathRunEnd(bodies, Math.max(runEndOffset, pathOffset));

    const paths = listLengthPrefixedPaths({
      bodies: bodies,
      offset: pathOffset,
      minEndOffset: pathOffset + cratePrefix.length + 1,
      runEndOffset: runEndOffset,
    });

    for (const path of paths)
    {
      const kind = findMarkedPathKind(bodies, path);

      // A path inside a marked one has no id either, such as clock::now::adapter in clock::clock::now::adapter.
      if (kind === null || (kind === 'foreign-adapter' && pathOffset < markedPathEndOffset))
      {
        continue;
      }

      markedPathEndOffset = Math.max(markedPathEndOffset, path.endOffset);

      const declaration = findPathDeclaration(bodies.toString('utf8', path.offset, path.endOffset), kind);

      if (declaration !== null)
      {
        itemsByName.set(declaration.name, declaration);
      }
    }

    // Behind a byte of a path it is the end of a longer one, such as hole_lib::extern-area for the crate lib.
    const isWholePath = pathOffset >= markedPathEndOffset && !isPathByte(bodies[pathOffset - 1] ?? 0);
    const spellsExternItem = isWholePath && bodies.subarray(pathOffset, runEndOffset).includes(externSegmentStartBytes);

    // A string literal of the source that spells a declaration and a changed format look the same.
    if (spellsExternItem && !paths.some((path) => hasItemId(bodies, path)))
    {
      return null;
    }
  }

  return [...itemsByName.values()];
};
