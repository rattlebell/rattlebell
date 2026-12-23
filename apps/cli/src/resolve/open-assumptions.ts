import type { PackageName } from '@rattlebell/contract/names';
import type { OpenAssumption } from '@rattlebell/contract/platform-checks';

import { BODIES_FILE_MAX_BYTES } from '@rattlebell/contract/limits';

const PATH_SEPARATOR = '::';

// Rattle marks an item of an extern "Rattle" block in the last segment of its path, such as hole_lib::extern-claimed_two,
// and names what calls a foreign function by a segment below the path of the function, such as clock::getpid::adapter.
const EXTERN_ITEM_MARKER = 'extern-';
const FOREIGN_ADAPTER_SEGMENT = 'adapter';

// The two texts of a verdict that names an open assumption, as Rattle 3237c14 prints them.
const EXTERN_ITEM_LINE_PATTERN =
  /^error: the program uses `([^`]+)`, which is declared in an `extern "Rattle"` block and which no crate defines/;
const UNPROVED_ITEM_LINE_PATTERN =
  /^error: the program needs `([^`]+)`, which is foreign or which its crate's theorem leaves out/;

type SplitPath = {
  // Empty for a path of one segment.
  parentPath: string;
  lastSegment: string;
};

const splitLastSegment = (path: string): SplitPath =>
{
  const separatorIndex = path.lastIndexOf(PATH_SEPARATOR);

  if (separatorIndex === -1)
  {
    return { parentPath: '', lastSegment: path };
  }

  return {
    parentPath: path.slice(0, separatorIndex),
    lastSegment: path.slice(separatorIndex + PATH_SEPARATOR.length),
  };
};

// The path as the source spells it, without the marker; null for a path that marks no item of an extern "Rattle" block.
const findExternItemName = (path: string): string | null =>
{
  const { parentPath, lastSegment } = splitLastSegment(path);

  if (!lastSegment.startsWith(EXTERN_ITEM_MARKER))
  {
    return null;
  }

  return `${parentPath}${PATH_SEPARATOR}${lastSegment.slice(EXTERN_ITEM_MARKER.length)}`;
};

const findLineAssumption = (line: string, crateNames: ReadonlySet<string>): OpenAssumption | null =>
{
  const externItemPath = EXTERN_ITEM_LINE_PATTERN.exec(line)?.[1];

  if (externItemPath !== undefined)
  {
    return { kind: 'extern-item', name: findExternItemName(externItemPath) ?? externItemPath };
  }

  const unprovedItemPath = UNPROVED_ITEM_LINE_PATTERN.exec(line)?.[1];

  if (unprovedItemPath === undefined)
  {
    return null;
  }

  // bell marks no module of a crate of the check as unproved, and the library of Rattle declares no foreign function.
  const crateName = unprovedItemPath.split(PATH_SEPARATOR, 1)[0] ?? '';

  return { kind: crateNames.has(crateName) ? 'foreign' : 'unproved-module', name: unprovedItemPath };
};

// What the stderr text of a failed verdict names as open; empty for a text that names nothing. Rattle lists every item of
// one kind, and an item of the second text hides those of the first.
export const findVerdictAssumptions = (params: {
  text: string;
  // Every crate of the check.
  crateNames: PackageName[];
}): OpenAssumption[] =>
{
  const crateNames = new Set<string>(params.crateNames);

  return params.text.split('\n').flatMap((line) => findLineAssumption(line, crateNames) ?? []);
};

type DeclaredExternItemsRead = {
  kind: 'read';
  // Each once, in the order of the file.
  items: OpenAssumption[];
};

type DeclaredExternItemsUnreadable = {
  kind: 'unreadable';
};

export type DeclaredExternItems = DeclaredExternItemsRead | DeclaredExternItemsUnreadable;

// A bodies file begins with a line that names its format, eight bytes, a byte 4, and the name of its crate.
const BODIES_HEADER_LINE_PATTERN = /^rattle [0-9a-f]{16} bodies\n$/;
const BODIES_HEADER_LINE_LENGTH = 31;
const BODIES_CRATE_NAME_OFFSET = BODIES_HEADER_LINE_LENGTH + 10;

// A text stands behind its length: one byte up to 254, and from 255 on the byte 255 and 32 bits, the lowest byte first.
const NARROW_LENGTH_MAX = 254;
const WIDE_LENGTH_MARKER = 0xff;
const WIDE_LENGTH_BYTE_COUNT = 5;

// The functions below read bytes and no regular expression, which a crafted run could cost more time than its length.
const isBetween = (byte: number, first: string, last: string): boolean =>
{
  return byte >= first.charCodeAt(0) && byte <= last.charCodeAt(0);
};

const isDigit = (byte: number): boolean =>
{
  return isBetween(byte, '0', '9');
};

// The link symbol of a foreign function is an identifier of C; Rattle refuses every other.
const isSymbolByte = (byte: number): boolean =>
{
  return isBetween(byte, 'a', 'z') || isBetween(byte, 'A', 'Z') || isDigit(byte) || byte === '_'.charCodeAt(0);
};

// A byte of a path, such as text::impl-Drop-for-Text::drop or lib::r#match. Rattle takes no letter past ASCII in a name
// today; one that did must not hide a declaration.
const isPathByte = (byte: number): boolean =>
{
  return isSymbolByte(byte) || byte === ':'.charCodeAt(0) || byte === '-'.charCodeAt(0) || byte === '#'.charCodeAt(0)
    || (byte >= 0x80 && byte !== WIDE_LENGTH_MARKER);
};

const isSequenceAt = (params: {
  bytes: Uint8Array;
  sequence: Uint8Array;
  offset: number;
}): boolean =>
{
  return params.sequence.every((byte, index) => params.bytes[params.offset + index] === byte);
};

const findSequence = (params: {
  bytes: Uint8Array;
  // At least one byte.
  sequence: Uint8Array;
  fromOffset: number;
}): number | null =>
{
  const firstByte = params.sequence[0] ?? 0;
  let offset = params.bytes.indexOf(firstByte, params.fromOffset);

  while (offset !== -1)
  {
    if (isSequenceAt({ bytes: params.bytes, sequence: params.sequence, offset: offset }))
    {
      return offset;
    }

    offset = params.bytes.indexOf(firstByte, offset + 1);
  }

  return null;
};

const hasBodiesFileHeader = (bodies: Uint8Array, crateName: string): boolean =>
{
  const headerLine = new TextDecoder().decode(bodies.subarray(0, BODIES_HEADER_LINE_LENGTH));
  const crateNameBytes = new TextEncoder().encode(crateName);

  return BODIES_HEADER_LINE_PATTERN.test(headerLine)
    && bodies[BODIES_CRATE_NAME_OFFSET - 1] === crateNameBytes.length
    && isSequenceAt({ bytes: bodies, sequence: crateNameBytes, offset: BODIES_CRATE_NAME_OFFSET });
};

const findWideLengthBefore = (bytes: Uint8Array, textOffset: number): number | null =>
{
  const markerOffset = textOffset - WIDE_LENGTH_BYTE_COUNT;

  if (bytes[markerOffset] !== WIDE_LENGTH_MARKER)
  {
    return null;
  }

  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(markerOffset + 1, true);
};

type LengthPrefixedText = {
  // Where the length before the text begins.
  lengthOffset: number;
  endOffset: number;
};

// The text at the offset that its length ends between two offsets, neither smaller nor past the larger; null where the
// bytes before it spell no such length.
const findLengthPrefixedText = (params: {
  bytes: Uint8Array;
  textOffset: number;
  minEndOffset: number;
  maxEndOffset: number;
}): LengthPrefixedText | null =>
{
  const narrowLength = params.bytes[params.textOffset - 1] ?? 0;
  const wideLength = findWideLengthBefore(params.bytes, params.textOffset) ?? 0;
  const candidates: LengthPrefixedText[] = [
    { lengthOffset: params.textOffset - 1, endOffset: params.textOffset + narrowLength },
    { lengthOffset: params.textOffset - WIDE_LENGTH_BYTE_COUNT, endOffset: params.textOffset + wideLength },
  ];

  return candidates.find((candidate) =>
  {
    return candidate.endOffset >= params.minEndOffset && candidate.endOffset <= params.maxEndOffset;
  }) ?? null;
};

// Whether a link symbol with its length before it ends at the offset, in the run of symbol bytes that begins at
// runOffset.
const hasLinkSymbolBefore = (params: {
  bytes: Uint8Array;
  endOffset: number;
  runOffset: number;
}): boolean =>
{
  const firstNarrowOffset = Math.max(params.runOffset, params.endOffset - NARROW_LENGTH_MAX);

  for (let offset = firstNarrowOffset; offset < params.endOffset; offset += 1)
  {
    if (params.bytes[offset - 1] === params.endOffset - offset && !isDigit(params.bytes[offset] ?? 0))
    {
      return true;
    }
  }

  // The last byte of a wide length is none of a symbol, so a symbol behind one begins where the run does.
  const runLength = params.endOffset - params.runOffset;

  return runLength > NARROW_LENGTH_MAX && findWideLengthBefore(params.bytes, params.runOffset) === runLength;
};

// The declarations of the crate that nothing proves, used or not, from the bytes of its bodies file. The file has no
// documented format, so a file that reads otherwise than Rattle 3237c14 writes it is unreadable, never empty: one with
// another header, and one that spells a declaration of the crate without the length that belongs to it. A string literal
// of the source stands in the file too, behind a length of another form. One that spells a declaration makes the file
// unreadable, and one that spells the length as well counts as the declaration, so it costs its author the acceptance.
export const findDeclaredExternItems = (params: {
  bodies: Uint8Array;
  // Of a crate of the check or of the library of Rattle.
  crateName: string;
}): DeclaredExternItems =>
{
  const bodies = params.bodies;

  // A file that reaches the limit may go on behind it.
  if (bodies.length >= BODIES_FILE_MAX_BYTES || !hasBodiesFileHeader(bodies, params.crateName))
  {
    return { kind: 'unreadable' };
  }

  const cratePrefix = new TextEncoder().encode(`${params.crateName}${PATH_SEPARATOR}`);
  const externMarker = new TextEncoder().encode(`${PATH_SEPARATOR}${EXTERN_ITEM_MARKER}`);
  const decoder = new TextDecoder();
  const itemsByName = new Map<string, OpenAssumption>();

  // Each moves forward alone, so the runs of all paths together cost one pass of the file.
  let pathRunEndOffset = 0;
  let symbolReadOffset = 0;
  let symbolRunOffset = 0;

  const findNextPath = (fromOffset: number): number | null =>
  {
    return findSequence({ bytes: bodies, sequence: cratePrefix, fromOffset: fromOffset });
  };

  for (let pathOffset = findNextPath(0); pathOffset !== null; pathOffset = findNextPath(pathOffset + 1))
  {
    pathRunEndOffset = Math.max(pathRunEndOffset, pathOffset);

    while (isPathByte(bodies[pathRunEndOffset] ?? 0))
    {
      pathRunEndOffset += 1;
    }

    const pathText = findLengthPrefixedText({
      bytes: bodies,
      textOffset: pathOffset,
      minEndOffset: pathOffset + cratePrefix.length + 1,
      maxEndOffset: pathRunEndOffset,
    });

    if (pathText === null)
    {
      // Behind a byte of a path it is the end of a longer one, such as hole_lib::extern-area for the crate lib.
      const isWholePath = !isPathByte(bodies[pathOffset - 1] ?? 0);
      const run = bodies.subarray(pathOffset, pathRunEndOffset);

      if (isWholePath && findSequence({ bytes: run, sequence: externMarker, fromOffset: 0 }) !== null)
      {
        return { kind: 'unreadable' };
      }

      continue;
    }

    for (; symbolReadOffset < pathText.lengthOffset; symbolReadOffset += 1)
    {
      if (!isSymbolByte(bodies[symbolReadOffset] ?? 0))
      {
        symbolRunOffset = symbolReadOffset + 1;
      }
    }

    const path = decoder.decode(bodies.subarray(pathOffset, pathText.endOffset));
    const externItemName = findExternItemName(path);

    if (externItemName !== null)
    {
      itemsByName.set(externItemName, { kind: 'extern-item', name: externItemName });

      continue;
    }

    const { parentPath, lastSegment } = splitLastSegment(path);

    // A function of the source may bear the name adapter too, but no link symbol stands before it.
    const isForeignAdapter = lastSegment === FOREIGN_ADAPTER_SEGMENT
      && parentPath.includes(PATH_SEPARATOR)
      && hasLinkSymbolBefore({ bytes: bodies, endOffset: pathText.lengthOffset, runOffset: symbolRunOffset });

    if (isForeignAdapter)
    {
      itemsByName.set(parentPath, { kind: 'foreign', name: parentPath });
    }
  }

  return { kind: 'read', items: [...itemsByName.values()] };
};
