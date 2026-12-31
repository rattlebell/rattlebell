import type { BellError, BellResult } from '@rattlebell/contract/errors';
import { formatInvalidFields } from '@rattlebell/contract/errors';
import { getFileName } from '@rattlebell/contract/file-name';
import { formatChoices, formatTextList } from '@rattlebell/contract/format-choices';
import { parseJsonText } from '@rattlebell/contract/json-text';
import {
  ARCHIVE_COMPRESSED_MAX_BYTES,
  ARCHIVE_FILE_MAX_COUNT,
  ARCHIVE_MANIFEST_MAX_BYTES,
  ARCHIVE_PATH_MAX_DEPTH,
  ARCHIVE_PATH_MAX_LENGTH,
  ARCHIVE_UNPACKED_MAX_BYTES,
} from '@rattlebell/contract/limits';
import type { DirectDependency, ProjectManifest, PublishedManifest } from '@rattlebell/contract/manifest';
import {
  findDeclaredRange,
  getDirectDependencies,
  MANIFEST_FILE_NAME,
  projectManifestSchema,
  publishedManifestSchema,
} from '@rattlebell/contract/manifest';
import { findNewCrateNameError, formatPackageDisplayName, listPackageEntries } from '@rattlebell/contract/names';
import { findRepeatedJsonKey, stripByteOrderMark } from '@rattlebell/contract/project-json';
import { sourceExtensions } from '@rattlebell/contract/source-language';

import type { ArchiveCompression } from './decompress.ts';

type ArchiveEntryHeader = {
  // As the archive names it, relative to the root of the package.
  path: string;
  sizeBytes: number;
  // Any execute bit of the mode in the tar header, or of the file a pack takes.
  isExecutable: boolean;
};

type ArchiveEntryWithoutTarget = ArchiveEntryHeader & {
  kind: 'file' | 'directory' | 'link' | 'other';
};

// A symbolic link whose target is a plain name, so it leads to its own folder; every other link is of kind link.
export type ArchiveEntrySiblingLink = ArchiveEntryHeader & {
  kind: 'sibling-link';
  // The path of the target, relative to the root of the package.
  targetPath: string;
};

export type ArchiveEntry = ArchiveEntryWithoutTarget | ArchiveEntrySiblingLink;

export type ArchiveEntryKind = ArchiveEntry['kind'];

// What the archive package refuses; the package writes the code and the message, the rules of the kind of archive write
// the fix, since only they know who reads it.
export type ArchiveRefusal =
  | { kind: 'entry-refused'; entryPath: string; cause: string; }
  | { kind: 'too-many-entries'; }
  | { kind: 'manifest-too-large'; sizeBytes: number; }
  | { kind: 'unpacked-too-large'; entryPath: string; }
  | { kind: 'compressed-too-large'; }
  | { kind: 'decompressed-too-large'; }
  | { kind: 'unreadable'; cause: string; }
  | { kind: 'integrity-mismatch'; actualIntegrity: string; expectedIntegrity: string; }
  // The read stops past the expected size, so no integrity of the whole archive exists to name.
  | { kind: 'longer-than-expected'; expectedSizeBytes: number; };

export type ArchiveLimits = {
  compressedMaxBytes: number;
  unpackedMaxBytes: number;
  entryMaxCount: number;
};

// The rules of one kind of archive as data, beside the rules every kind shares: regular files, directories, and at most
// links to a file beside them, findPathFault, and the path collision index.
export type ArchiveRules = {
  compression: ArchiveCompression;
  canHoldSiblingLinks: boolean;
  // The rule of the kind over the path and the mode of an entry whose kind it can hold; null admits it.
  findEntryFault: (entry: ArchiveEntry) => string | null;
  limits: ArchiveLimits;
  formatFix: (refusal: ArchiveRefusal) => string;
};

// The counts of the entries before the one under check: every entry, file or folder, and the bytes of the files.
export type ArchiveTotals = {
  entryCount: number;
  unpackedBytes: number;
};

// What each path an archive holds so far is, by its collision key, the folders a file implies included. A link is a leaf
// as a file is, so no entry stands below one and no write goes through it.
export type ArchivePathIndex = Map<string, 'leaf' | 'directory'>;

// The running state of a pack or a read: the totals of the files so far, the paths the entries claimed, the file paths
// in their exact case, which the collision key of the index drops, and the links whose targets are still to check.
export type ArchiveLedger = {
  totals: ArchiveTotals;
  pathIndex: ArchivePathIndex;
  filePaths: Set<string>;
  siblingLinks: ArchiveEntrySiblingLink[];
};

const MARKDOWN_FILE_EXTENSION = '.md';
const PACKABLE_FILE_EXTENSIONS = [...sourceExtensions, MARKDOWN_FILE_EXTENSION];
const PACKABLE_FILE_NAMES = [MANIFEST_FILE_NAME, 'antt-project.json', 'BUILD.bazel'];
const LEGAL_FILE_NAMES = ['LICENSE', 'LICENCE', 'COPYING', 'NOTICE', 'UNLICENSE'];
// LICENSE, LICENSE-MIT, LICENCE.txt, NOTICE-APACHE.md: a suffix names a license, never an executable extension.
const LEGAL_FILE_NAME_PATTERN = new RegExp(
  `^(?:${LEGAL_FILE_NAMES.join('|')})(?:-[A-Z0-9][A-Za-z0-9-]*)?(?:\\.(?:txt|md))?$`,
  'u',
);

// The files a package states its licenses and notices in, by their name alone.
export const isLegalFileName = (fileName: string): boolean =>
{
  return LEGAL_FILE_NAME_PATTERN.test(fileName);
};

const legalFileNamesText = formatChoices(LEGAL_FILE_NAMES);
const packableNamesText = [...PACKABLE_FILE_EXTENSIONS, ...PACKABLE_FILE_NAMES].join(', ');
const packableFileNamesText = `${packableNamesText}, or a ${legalFileNamesText} file`;

// The allowlist of a file by its name alone, in exact case: sources, docs, the build files of the package, and its
// license and notice files, so no binary and no script enters a package.
export const isPackableFileName = (fileName: string): boolean =>
{
  if (PACKABLE_FILE_NAMES.includes(fileName))
  {
    return true;
  }

  if (isLegalFileName(fileName))
  {
    return true;
  }

  return PACKABLE_FILE_EXTENSIONS.some((extension) => fileName.endsWith(extension) && fileName !== extension);
};

// Whether the folder that lists these entries is the root of a package. The pack leaves out such a folder at any depth.
export const holdsPackageManifest = (entries: { name: string; isFile: () => boolean; }[]): boolean =>
{
  return entries.some((entry) => entry.name === MANIFEST_FILE_NAME && entry.isFile());
};

// The tar header and the padding of each allowed entry take at most 4096 bytes beside its content.
export const getDecompressedMaxBytes = (limits: ArchiveLimits): number =>
{
  return limits.unpackedMaxBytes + limits.entryMaxCount * 4096;
};

const formatRefusalMessage = (refusal: ArchiveRefusal, rules: ArchiveRules): string =>
{
  const limits = rules.limits;

  switch (refusal.kind)
  {
    case 'entry-refused':
      return `The archive entry "${refusal.entryPath}" is refused: ${refusal.cause}.`;
    case 'too-many-entries':
      return `The archive holds more than ${limits.entryMaxCount} entries, its files and folders together.`;
    case 'manifest-too-large':
      return `The ${MANIFEST_FILE_NAME} of the archive has ${refusal.sizeBytes} bytes, more than ${ARCHIVE_MANIFEST_MAX_BYTES}.`;
    case 'unpacked-too-large':
      return `The files of the archive sum to more than ${limits.unpackedMaxBytes} bytes unpacked, crossed at "${refusal.entryPath}".`;
    case 'compressed-too-large':
      return `The archive is larger than ${limits.compressedMaxBytes} bytes compressed.`;
    case 'decompressed-too-large':
      return `The archive inflates to more than ${getDecompressedMaxBytes(limits)} bytes of tar.`;
    case 'unreadable':
      return `The archive is not a readable ${rules.compression} tar: ${refusal.cause}.`;
    case 'integrity-mismatch':
      return `The archive has the integrity ${refusal.actualIntegrity}, but ${refusal.expectedIntegrity} was expected.`;
    case 'longer-than-expected':
      return `The archive runs past the ${refusal.expectedSizeBytes} bytes expected of it, so it does not match its expected integrity.`;
  }
};

const toRefusalCode = (refusal: ArchiveRefusal): BellError['code'] =>
{
  switch (refusal.kind)
  {
    case 'entry-refused':
    case 'unreadable':
      return 'archive-entry-refused';
    case 'too-many-entries':
    case 'manifest-too-large':
    case 'unpacked-too-large':
    case 'compressed-too-large':
    case 'decompressed-too-large':
      return 'archive-too-large';
    case 'integrity-mismatch':
    case 'longer-than-expected':
      return 'integrity-mismatch';
  }
};

// One escape of four lower-case hex digits per UTF-16 code unit, as JSON writes it, so a character beyond the BMP takes
// two.
const toUnicodeEscapes = (text: string): string =>
{
  return Array.from({ length: text.length }, (_, i) =>
  {
    return `\\u${text.charCodeAt(i).toString(16).padStart(4, '0')}`;
  }).join('');
};

// A control character of an entry path written to a terminal would steer it.
const escapeControlCharacters = (text: string): string =>
{
  return text.replace(/\p{Cc}/gu, (character) => toUnicodeEscapes(character));
};

// An author chose the path, so no character of it may steer the terminal that shows it: U+007F, the one control
// character of ASCII that JSON leaves raw, shows as its escape. So does each character beyond ASCII, since two Unicode
// forms of one path look the same on screen.
export const formatAsciiJsonString = (text: string): string =>
{
  return JSON.stringify(text).replace(/[\p{Cc}\P{ASCII}]/gu, (character) => toUnicodeEscapes(character));
};

const toPrintableRefusal = (refusal: ArchiveRefusal): ArchiveRefusal =>
{
  return 'entryPath' in refusal
    ? { ...refusal, entryPath: escapeControlCharacters(refusal.entryPath) }
    : refusal;
};

// The one error of a refusal: the code and the message of the archive package, the fix of the rules of its kind; every
// kind of archive embeds the entry path with its control characters escaped.
export const buildArchiveRefusalError = (refusal: ArchiveRefusal, rules: ArchiveRules): BellError =>
{
  const printable = toPrintableRefusal(refusal);

  return {
    code: toRefusalCode(printable),
    message: formatRefusalMessage(printable, rules),
    fix: rules.formatFix(printable),
  };
};

// A segment that leads nowhere, so the path without it names the same file.
const isRedundantPathSegment = (segment: string): boolean =>
{
  return segment === '' || segment === '.';
};

// A path of a manifest in the spelling an archive uses, such as src/lib.rt for ./src/lib.rt.
export const removeRedundantPathSegments = (path: string): string =>
{
  return path.split('/').filter((segment) => !isRedundantPathSegment(segment)).join('/');
};

export const findPathFault = (entryPath: string): string | null =>
{
  if (entryPath === '')
  {
    return 'the path is empty';
  }

  if (entryPath.length > ARCHIVE_PATH_MAX_LENGTH)
  {
    return `the path is ${entryPath.length} characters long, more than ${ARCHIVE_PATH_MAX_LENGTH}`;
  }

  if (/\p{Cc}/u.test(entryPath))
  {
    return 'the path holds a control character';
  }

  if (entryPath.startsWith('/'))
  {
    return 'the path is absolute';
  }

  if (entryPath.includes('\\'))
  {
    return 'the path holds a backslash';
  }

  // A colon names a drive (C:) or an alternate data stream on Windows, and no allowed name needs one.
  if (entryPath.includes(':'))
  {
    return 'the path holds a colon, as a drive letter does';
  }

  const segments = entryPath.split('/');

  if (segments.length > ARCHIVE_PATH_MAX_DEPTH)
  {
    return `the path holds ${segments.length} names, more than ${ARCHIVE_PATH_MAX_DEPTH}`;
  }

  if (segments.includes('..'))
  {
    return 'the path climbs out of the package with ..';
  }

  if (segments.some(isRedundantPathSegment))
  {
    return 'the path holds an empty segment or a segment .';
  }

  // Windows drops a trailing dot or space of a segment, so `src./a.rt` and `src/a.rt` would be one file there.
  if (segments.some((segment) => segment.endsWith('.') || segment.endsWith(' ')))
  {
    return 'a segment of the path ends in a dot or a space';
  }

  return null;
};

// Apart from findPathFault, which every kind of archive shares: nobody who installs a toolchain or a proof kit can
// rename its files.
export const findCompilerPathFault = (path: string): string | null =>
{
  return path.includes('=')
    ? 'the path holds an equals sign, and the compiler, which takes a file as NAME=PATH and names it by its path, cannot tell which one ends the name'
    : null;
};

const stripDirectorySlash = (entryPath: string): string =>
{
  return entryPath.endsWith('/') ? entryPath.slice(0, -1) : entryPath;
};

const findArchiveEntryRefusal = (
  entry: ArchiveEntry,
  totals: ArchiveTotals,
  rules: ArchiveRules,
): ArchiveRefusal | null =>
{
  const path = entry.kind === 'directory' ? stripDirectorySlash(entry.path) : entry.path;
  const pathFault = findPathFault(path);

  if (pathFault !== null)
  {
    return { kind: 'entry-refused', entryPath: entry.path, cause: pathFault };
  }

  const hasRefusedKind = entry.kind === 'link' || entry.kind === 'other'
    || (entry.kind === 'sibling-link' && !rules.canHoldSiblingLinks);

  if (hasRefusedKind)
  {
    return { kind: 'entry-refused', entryPath: entry.path, cause: 'it is neither a regular file nor a directory' };
  }

  const entryFault = rules.findEntryFault(entry);

  if (entryFault !== null)
  {
    return { kind: 'entry-refused', entryPath: entry.path, cause: entryFault };
  }

  if (totals.entryCount + 1 > rules.limits.entryMaxCount)
  {
    return { kind: 'too-many-entries' };
  }

  if (entry.kind === 'file' && entry.path === MANIFEST_FILE_NAME && entry.sizeBytes > ARCHIVE_MANIFEST_MAX_BYTES)
  {
    return { kind: 'manifest-too-large', sizeBytes: entry.sizeBytes };
  }

  if (entry.kind === 'directory')
  {
    return null;
  }

  if (totals.unpackedBytes + entry.sizeBytes > rules.limits.unpackedMaxBytes)
  {
    return { kind: 'unpacked-too-large', entryPath: entry.path };
  }

  return null;
};

export const checkArchiveEntry = (entry: ArchiveEntry, totals: ArchiveTotals, rules: ArchiveRules): BellError | null =>
{
  const refusal = findArchiveEntryRefusal(entry, totals, rules);

  return refusal === null ? null : buildArchiveRefusalError(refusal, rules);
};

// One file on a file system that ignores case or normalizes Unicode, as macOS and Windows do, takes one key. The lower
// case alone keeps a final sigma apart from the other sigmas; the upper case after it joins them. The form is NFD,
// because some composed small letters have no composed capital.
const toPathCollisionKey = (entryPath: string): string =>
{
  return stripDirectorySlash(entryPath).normalize('NFD').toLowerCase().toUpperCase();
};

// Records the path of an entry checkArchiveEntry passed, or answers its refusal and records nothing: a file or a link at
// a path an earlier entry holds, or a path below an earlier one, would overwrite or break it on unpack. A folder that
// only the path of a file names counts as an entry, since it stands on the disk as well.
export const claimArchivePath = (
  entry: ArchiveEntry,
  index: ArchivePathIndex,
  entryMaxCount: number,
): ArchiveRefusal | null =>
{
  const key = toPathCollisionKey(entry.path);
  const claim = entry.kind === 'directory' ? 'directory' : 'leaf';
  const claimSeen = index.get(key);

  if (claimSeen !== undefined && (claimSeen === 'leaf' || claim === 'leaf'))
  {
    return {
      kind: 'entry-refused',
      entryPath: entry.path,
      cause: 'an earlier entry holds the same path, ignoring case and Unicode form',
    };
  }

  const newFolderKeys: string[] = [];

  // Upwards, to the first folder an earlier entry claimed, since that entry claimed the folders above it too.
  for (let end = key.lastIndexOf('/'); end !== -1; end = key.lastIndexOf('/', end - 1))
  {
    const folderKey = key.slice(0, end);
    const folderClaim = index.get(folderKey);

    if (folderClaim === 'leaf')
    {
      return {
        kind: 'entry-refused',
        entryPath: entry.path,
        cause: 'it lies below a path an earlier entry holds as a file or a link',
      };
    }

    if (folderClaim === 'directory')
    {
      break;
    }

    newFolderKeys.push(folderKey);
  }

  if (index.size + newFolderKeys.length + (claimSeen === undefined ? 1 : 0) > entryMaxCount)
  {
    return { kind: 'too-many-entries' };
  }

  for (const folderKey of newFolderKeys)
  {
    index.set(folderKey, 'directory');
  }

  index.set(key, claim);

  return null;
};

export const packageArchiveRules: ArchiveRules = {
  compression: 'gzip',
  canHoldSiblingLinks: false,
  findEntryFault: (entry: ArchiveEntry): string | null =>
  {
    const compilerPathFault = findCompilerPathFault(entry.path);

    if (compilerPathFault !== null)
    {
      return compilerPathFault;
    }

    const fileName = getFileName(entry.path);

    return entry.kind === 'directory' || isPackableFileName(fileName)
      ? null
      : 'its file name is outside the allowlist of a package';
  },
  limits: {
    compressedMaxBytes: ARCHIVE_COMPRESSED_MAX_BYTES,
    unpackedMaxBytes: ARCHIVE_UNPACKED_MAX_BYTES,
    entryMaxCount: ARCHIVE_FILE_MAX_COUNT,
  },
  formatFix: (refusal: ArchiveRefusal): string =>
  {
    switch (refusal.kind)
    {
      // Without the path, which a stranger chose where bell unpacks a package.
      case 'entry-refused':
        return `Rename the file or the folder the message names to a plain relative path whose file name the archive allows (${packableFileNamesText}), replace a link by a regular file, or remove it from the package folder, then pack and publish the package again.`;
      case 'too-many-entries':
        return `Reduce the package to at most ${ARCHIVE_FILE_MAX_COUNT} files and folders together, such as by splitting it into several packages, then pack and publish it again.`;
      case 'manifest-too-large':
        return `Reduce ${MANIFEST_FILE_NAME} to at most ${ARCHIVE_MANIFEST_MAX_BYTES} bytes, then pack and publish the package again.`;
      case 'unpacked-too-large':
        return `Reduce the files of the package to at most ${ARCHIVE_UNPACKED_MAX_BYTES} bytes in sum, such as by removing generated or large files, then pack and publish it again.`;
      case 'compressed-too-large':
        return `Reduce the package to at most ${ARCHIVE_COMPRESSED_MAX_BYTES} bytes as a gzip tarball, such as by removing large or generated files from the package folder, then pack and publish it again.`;
      case 'decompressed-too-large':
        return `Reduce the files of the package to at most ${ARCHIVE_UNPACKED_MAX_BYTES} bytes in sum and ${ARCHIVE_FILE_MAX_COUNT} files and folders together, then pack the package with bell publish and publish it again.`;
      case 'unreadable':
        return 'Pack the package folder again with bell publish, which writes a complete gzip tarball, and upload that tarball unchanged.';
      case 'integrity-mismatch':
      case 'longer-than-expected':
        return 'Download the package again; if the integrity still differs, the registry or the lockfile holds a wrong value, so update the lockfile with bell install and report the package to the maintainers of rattlebell.';
    }
  },
};

export const createArchiveLedger = (): ArchiveLedger =>
{
  return {
    totals: { entryCount: 0, unpackedBytes: 0 },
    pathIndex: new Map(),
    filePaths: new Set(),
    siblingLinks: [],
  };
};

// Checks an entry against the rules and the entries before it, then counts it in the ledger; a refusal counts nothing.
export const admitArchiveEntry = (entry: ArchiveEntry, ledger: ArchiveLedger, rules: ArchiveRules): BellError | null =>
{
  const refusal = findArchiveEntryRefusal(entry, ledger.totals, rules)
    ?? claimArchivePath(entry, ledger.pathIndex, rules.limits.entryMaxCount);

  if (refusal !== null)
  {
    return buildArchiveRefusalError(refusal, rules);
  }

  ledger.totals.entryCount += 1;

  if (entry.kind === 'file')
  {
    ledger.totals.unpackedBytes += entry.sizeBytes;
    ledger.filePaths.add(entry.path);
  }

  if (entry.kind === 'sibling-link')
  {
    ledger.siblingLinks.push(entry);
  }

  return null;
};

// Runs once every entry is admitted, since an archive may hold a link before its target.
export const checkSiblingLinkTargets = (ledger: ArchiveLedger, rules: ArchiveRules): BellError | null =>
{
  const danglingLink = ledger.siblingLinks.find((link) => !ledger.filePaths.has(link.targetPath));

  if (danglingLink === undefined)
  {
    return null;
  }

  return buildArchiveRefusalError(
    { kind: 'entry-refused', entryPath: danglingLink.path, cause: 'it links to no file of the archive' },
    rules,
  );
};

export const checkCompressedArchiveSize = (byteCount: number, rules: ArchiveRules): BellError | null =>
{
  if (byteCount <= rules.limits.compressedMaxBytes)
  {
    return null;
  }

  return buildArchiveRefusalError({ kind: 'compressed-too-large' }, rules);
};

const buildInvalidManifest = (
  cause: string,
  correction =
    `Correct ${MANIFEST_FILE_NAME} at the root of the package folder so that it no longer fails with "${cause}"`,
): BellError =>
{
  return {
    code: 'invalid-manifest',
    message: `${MANIFEST_FILE_NAME} of the package is invalid: ${cause}.`,
    fix: `${correction}, then pack and publish the package again.`,
  };
};

const README_KEY_REMOVAL_TEXT =
  'remove the key, so that the package page shows the README.md the package carries at its root, if any';

// Runs once every entry is admitted. The paths are those of the archive and never those of the disk, because a pack
// leaves files out without a word, and the registry looks the file up at the path as it stands.
export const checkReadmeFile = (manifest: PublishedManifest, filePaths: Set<string>): BellError | null =>
{
  if (manifest.readme === null)
  {
    return null;
  }

  const isMarkdownPath = manifest.readme.endsWith(MARKDOWN_FILE_EXTENSION);

  if (isMarkdownPath && filePaths.has(manifest.readme))
  {
    return null;
  }

  const shown = `readme: "${escapeControlCharacters(manifest.readme)}"`;
  const collisionKey = toPathCollisionKey(removeRedundantPathSegments(manifest.readme));
  const archivePath = [...filePaths].find((filePath) => toPathCollisionKey(filePath) === collisionKey);

  if (archivePath?.endsWith(MARKDOWN_FILE_EXTENSION))
  {
    return buildInvalidManifest(
      `${shown} is not the path as the archive spells it`,
      `Write "readme": ${formatAsciiJsonString(archivePath)} in ${MANIFEST_FILE_NAME}`,
    );
  }

  if (!isMarkdownPath)
  {
    return buildInvalidManifest(
      `${shown} is no Markdown file, whose name ends in ${MARKDOWN_FILE_EXTENSION} in lower case`,
      `Give the file a name that ends in ${MARKDOWN_FILE_EXTENSION} and write its new path as "readme" in ${MANIFEST_FILE_NAME}, or ${README_KEY_REMOVAL_TEXT}`,
    );
  }

  return buildInvalidManifest(
    `${shown} names no file of the archive`,
    `Write as "readme" in ${MANIFEST_FILE_NAME} the path of a Markdown file from the root of the package folder, through no file or folder whose name starts with a dot and no folder with a ${MANIFEST_FILE_NAME} of its own, which a pack leaves out. Or ${README_KEY_REMOVAL_TEXT}`,
  );
};

// The one decision over the key private, for this reading and for bell publish ahead of its checks of path dependencies.
export const findPrivatePackageRefusal = (manifest: ProjectManifest): BellError | null =>
{
  if (!manifest.private)
  {
    return null;
  }

  const shown = formatPackageDisplayName(manifest.name);

  return {
    code: 'private-package-refused',
    message:
      `The ${MANIFEST_FILE_NAME} of ${shown} says "private": true, which marks a package that is never published.`,
    fix:
      `If ${shown} is an application, publish nothing from its folder. If ${shown} is meant for the registry, remove "private": true from its ${MANIFEST_FILE_NAME}, then run \`bell publish\` again, with \`--private\` where only the members of its scope may read it.`,
  };
};

type SourcedDependency = Exclude<DirectDependency, string>;

// What a fix calls the place each kind of dependency takes its package from.
const dependencySourceTexts: Record<'path' | 'git', string> = { path: 'path', git: 'repository' };

// The fields of the dependency with a range beside them, on one line as an author writes them.
const formatRangedDependency = (dependency: SourcedDependency): string =>
{
  const fieldTexts = Object.entries({ ...dependency, version: '^1.0.0' })
    .map(([key, value]) => `"${key}": ${JSON.stringify(value)}`);

  return `{ ${fieldTexts.join(', ')} }`;
};

// The refusal of a manifest that takes a dependency from another source than the registry.
const findDependencySourceRefusal = (manifest: ProjectManifest): BellError | null =>
{
  const sourced = listPackageEntries(getDirectDependencies(manifest)).flatMap(([name, dependency]) =>
  {
    return typeof dependency === 'string' ? [] : [{ name: name, dependency: dependency }];
  });
  // A pack replaces each source that names a range, so the author has to add one to the others alone.
  const withoutRange = sourced.filter(({ dependency }) => findDeclaredRange(dependency) === null);
  const refused = withoutRange.length === 0 ? sourced : withoutRange;
  const [first] = refused;

  if (first === undefined)
  {
    return null;
  }

  const sourceKinds = [...new Set(refused.map(({ dependency }) => 'path' in dependency ? 'path' : 'git'))];
  const kindsText = formatTextList(sourceKinds.map((kind) => `a ${kind}`));
  const sourcesText = formatTextList(sourceKinds.map((kind) => dependencySourceTexts[kind]));

  return {
    // A git repository alone has no code of its own, since scripts read path-dependency-refused as a path.
    code: sourceKinds.includes('path') ? 'path-dependency-refused' : 'invalid-manifest',
    message:
      `${MANIFEST_FILE_NAME} declares ${kindsText} dependency, but a published package names a range of the registry for each dependency: ${
        refused.map(({ name }) => name).join(', ')
      }.`,
    fix: `In ${MANIFEST_FILE_NAME}, name the range of the published version beside each ${sourcesText}, such as ${
      formatRangedDependency(first.dependency)
    }, which \`bell publish\` packs in place of the ${sourcesText} while the file stays as it is. Publish such a dependency first if the registry lacks it, then pack and publish the package again.`,
  };
};

// The one reading of rattlebell.json as it leaves the machine, for the pack of the CLI and the inspection of the
// registry alike, so nothing is packed that finalize refuses: a dependency of another source left in the text is refused.
export const parsePublishedManifestText = (text: string): BellResult<PublishedManifest> =>
{
  const json = parseJsonText(text);

  if (json === undefined)
  {
    return { success: false, error: buildInvalidManifest('it is no JSON') };
  }

  const local = projectManifestSchema.safeParse(json);

  if (local.success)
  {
    const privateRefusal = findPrivatePackageRefusal(local.data);

    if (privateRefusal !== null)
    {
      return { success: false, error: privateRefusal };
    }

    const sourceRefusal = findDependencySourceRefusal(local.data);

    if (sourceRefusal !== null)
    {
      return { success: false, error: sourceRefusal };
    }
  }

  const published = publishedManifestSchema.safeParse(json);

  if (!published.success)
  {
    return { success: false, error: buildInvalidManifest(formatInvalidFields(published.error.issues)) };
  }

  return { success: true, value: published.data };
};

const publishedManifestKeys = new Set(Object.keys(publishedManifestSchema.shape));

// The text a pack carries as rattlebell.json, in the published form alone, since older bell versions refuse any other
// key. A waiver is a decision of the project that builds, so its entry becomes a plain dependency. A file with nothing to
// change keeps its bytes, and with them the integrity of its tarball, and so does one parsePublishedManifestText refuses.
const preparePublishedManifestText = (fileText: string, json: unknown): string =>
{
  const local = projectManifestSchema.safeParse(json);

  if (!local.success || typeof json !== 'object' || json === null || local.data.private)
  {
    return fileText;
  }

  const dependencyEntries = listPackageEntries(getDirectDependencies(local.data));
  const rangeEntries = dependencyEntries.map(([name, dependency]) => [name, findDeclaredRange(dependency)] as const);
  const hasSourcedDependency = dependencyEntries.some(([, dependency]) => typeof dependency !== 'string');
  const hasProjectOnlyKey = Object.keys(json).some((key) => !publishedManifestKeys.has(key));

  if (rangeEntries.some(([, range]) => range === null) || (!hasSourcedDependency && !hasProjectOnlyKey))
  {
    return fileText;
  }

  const publishedDependencies = Object.fromEntries(rangeEntries);
  const hasDependenciesKey = Object.hasOwn(json, 'dependencies');
  const publishedFields = Object.entries(json).flatMap(([key, value]: [string, unknown]) =>
  {
    if (key === 'dependencies')
    {
      return [[key, publishedDependencies] as const];
    }

    // A manifest that lists only unsafe dependencies gains its "dependencies" key where they stood.
    if (key === 'unsafeDependencies' && !hasDependenciesKey)
    {
      return [['dependencies', publishedDependencies] as const];
    }

    if (!publishedManifestKeys.has(key))
    {
      return [];
    }

    return [[key, value] as const];
  });

  return `${JSON.stringify(Object.fromEntries(publishedFields), null, 2)}\n`;
};

export type PackedManifest = {
  text: string;
  manifest: PublishedManifest;
};

// The reading of rattlebell.json for a pack: the text the tarball carries, and the published manifest it holds.
export const parsePackedManifestText = (fileText: string): BellResult<PackedManifest> =>
{
  const original = stripByteOrderMark(fileText);
  const json = parseJsonText(original);

  if (json === undefined)
  {
    return { success: false, error: buildInvalidManifest('it is no JSON') };
  }

  const repeated = findRepeatedJsonKey(original);

  if (repeated !== null)
  {
    return { success: false, error: buildInvalidManifest(repeated) };
  }

  const text = preparePublishedManifestText(original, json);
  const manifest = parsePublishedManifestText(text);

  if (!manifest.success)
  {
    return manifest;
  }

  const nameError = findNewCrateNameError(manifest.value.name);

  return nameError === null
    ? { success: true, value: { text: text, manifest: manifest.value } }
    : { success: false, error: nameError };
};
