import {
  ARCHIVE_COMPRESSED_MAX_BYTES,
  ARCHIVE_FILE_MAX_COUNT,
  ARCHIVE_MANIFEST_MAX_BYTES,
  ARCHIVE_PATH_MAX_DEPTH,
  ARCHIVE_PATH_MAX_LENGTH,
  ARCHIVE_UNPACKED_MAX_BYTES,
} from '@rattlebell/contract/limits';
import { publishedManifestSchema } from '@rattlebell/contract/manifest';
import { describe, expect, it } from 'vitest';

import { PACKAGE_MANIFEST } from './archive.fixtures.ts';
import { compilerArchiveRules } from './compiler-archive-rules.ts';
import type { ArchiveEntry, ArchiveEntryKind, ArchivePathIndex, ArchiveRules } from './rules.ts';
import {
  admitArchiveEntry,
  checkArchiveEntry,
  checkCompressedArchiveSize,
  checkReadmeFile,
  checkSiblingLinkTargets,
  claimArchivePath,
  createArchiveLedger,
  formatAsciiJsonString,
  packageArchiveRules,
  parsePackedManifestText,
  parsePublishedManifestText,
} from './rules.ts';

const emptyTotals = { entryCount: 0, unpackedBytes: 0 };

// A sibling link points at `<path>.target`.
const buildEntry = (entryPath: string, kind: ArchiveEntryKind, isExecutable = false): ArchiveEntry =>
{
  const header = { path: entryPath, sizeBytes: 1, isExecutable: isExecutable };

  return kind === 'sibling-link'
    ? { ...header, kind: kind, targetPath: `${entryPath}.target` }
    : { ...header, kind: kind };
};

describe('formatAsciiJsonString', () =>
{
  it.each([
    { title: 'a C0 control character', text: 'a\u001Bb', formatted: String.raw`"a\u001bb"` },
    { title: 'the delete character', text: 'a\u007Fb', formatted: String.raw`"a\u007fb"` },
    { title: 'a C1 control character', text: 'a\u009Bb', formatted: String.raw`"a\u009bb"` },
    { title: 'a direction character', text: 'a\u202Eb', formatted: String.raw`"a\u202eb"` },
    { title: 'a character beyond the BMP', text: 'a\u{1F600}b', formatted: String.raw`"a\ud83d\ude00b"` },
  ])('writes $title as its escape, which JSON reads back', (testCase) =>
  {
    expect(formatAsciiJsonString(testCase.text)).toBe(testCase.formatted);
    expect(JSON.parse(testCase.formatted)).toBe(testCase.text);
  });
});

describe('checkArchiveEntry', () =>
{
  it.each([
    'lib.rt',
    'lib.rs',
    'view.antt',
    'README.md',
    'LICENSE',
    'LICENSE-MIT',
    'LICENCE.txt',
    'COPYING',
    'NOTICE',
    'rattlebell.json',
    'antt-project.json',
    'BUILD.bazel',
    'src/deep/lib.rt',
    'docs/LICENSE',
  ])('passes the file %s', (entryPath) =>
  {
    expect(checkArchiveEntry(buildEntry(entryPath, 'file'), emptyTotals, packageArchiveRules)).toBeNull();
  });

  it.each(['src', 'src/'])('passes the directory %s', (entryPath) =>
  {
    expect(checkArchiveEntry(buildEntry(entryPath, 'directory'), emptyTotals, packageArchiveRules)).toBeNull();
  });

  it.each<[string, ArchiveEntryKind]>([
    ['symlink.rt', 'link'],
    ['hardlink.rt', 'link'],
    ['sibling.rt', 'sibling-link'],
    ['device.rt', 'other'],
    ['/abs/lib.rt', 'file'],
    ['../lib.rt', 'file'],
    ['src/../../lib.rt', 'file'],
    ['src\\lib.rt', 'file'],
    ['C:/x.md', 'file'],
    ['a/C:/x.md', 'file'],
    ['docs/c:x.md', 'file'],
    ['', 'file'],
    ['a//b.md', 'file'],
    ['./a.md', 'file'],
    ['build.sh', 'file'],
    ['a.out', 'file'],
    ['x.so', 'file'],
    ['Makefile', 'file'],
    ['LICENSE.sh', 'file'],
    ['readme.MD', 'file'],
    ['build.bazel', 'file'],
    ['RATTLEBELL.json', 'file'],
    ['Rattle.json', 'file'],
  ])('refuses "%s" of kind %s', (entryPath, kind) =>
  {
    expect(checkArchiveEntry(buildEntry(entryPath, kind), emptyTotals, packageArchiveRules)?.code).toBe(
      'archive-entry-refused',
    );
  });

  it.each<[string, ArchiveEntryKind]>([
    ['specs/a=b.antt', 'file'],
    ['specs/a=b/lib.antt', 'file'],
    ['specs/a=b/', 'directory'],
  ])('refuses "%s" of kind %s in a package for its equals sign, and tells to rename it', (entryPath, kind) =>
  {
    const error = checkArchiveEntry(buildEntry(entryPath, kind), emptyTotals, packageArchiveRules);

    expect(error?.code).toBe('archive-entry-refused');
    expect(error?.message).toContain(`"${entryPath}" is refused: the path holds an equals sign`);
    expect(error?.fix).toContain('Rename the file or the folder the message names');
    expect(error?.fix).not.toContain(entryPath);
  });

  // Nobody who installs one of these can rename its files.
  it.each<[string, string, ArchiveRules]>([
    ['toolchain', 'std/a=b.rt', compilerArchiveRules.build],
    ['proof kit', 'prove/a=b.rt', compilerArchiveRules['proof-kit']],
  ])('passes a path with an equals sign in a %s', (_, entryPath, rules) =>
  {
    expect(checkArchiveEntry(buildEntry(entryPath, 'file'), emptyTotals, rules)).toBeNull();
  });

  it('passes a path of the longest length and refuses one character more', () =>
  {
    const longestPath = 'a'.repeat(ARCHIVE_PATH_MAX_LENGTH - 3) + '.md';

    expect(checkArchiveEntry(buildEntry(longestPath, 'file'), emptyTotals, packageArchiveRules)).toBeNull();
    expect(checkArchiveEntry(buildEntry(`a${longestPath}`, 'file'), emptyTotals, packageArchiveRules)?.code).toBe(
      'archive-entry-refused',
    );
  });

  it('passes a path of the most names and refuses one name more', () =>
  {
    const deepestPath = `${'a/'.repeat(ARCHIVE_PATH_MAX_DEPTH - 1)}lib.rt`;

    expect(checkArchiveEntry(buildEntry(deepestPath, 'file'), emptyTotals, packageArchiveRules)).toBeNull();
    expect(checkArchiveEntry(buildEntry(`a/${deepestPath}`, 'file'), emptyTotals, packageArchiveRules)?.message).toBe(
      `The archive entry "a/${deepestPath}" is refused: the path holds 65 names, more than 64.`,
    );
  });

  it('passes a manifest of the largest size and refuses one byte more, at the root alone', () =>
  {
    const manifest = { ...buildEntry('rattlebell.json', 'file'), sizeBytes: ARCHIVE_MANIFEST_MAX_BYTES };
    const largerManifest = { ...manifest, sizeBytes: ARCHIVE_MANIFEST_MAX_BYTES + 1 };

    expect(checkArchiveEntry(manifest, emptyTotals, packageArchiveRules)).toBeNull();
    expect(checkArchiveEntry(largerManifest, emptyTotals, packageArchiveRules)).toEqual({
      code: 'archive-too-large',
      message: 'The rattlebell.json of the archive has 262145 bytes, more than 262144.',
      fix: 'Reduce rattlebell.json to at most 262144 bytes, then pack and publish the package again.',
    });
    expect(checkArchiveEntry({ ...largerManifest, path: 'docs/rattlebell.json' }, emptyTotals, packageArchiveRules))
      .toBeNull();
  });

  it.each<[string, ArchiveEntryKind]>([
    ['lib.rt', 'file'],
    ['src/', 'directory'],
  ])('passes the last entry "%s" of kind %s the count allows and refuses the one after it', (entryPath, kind) =>
  {
    const entry = buildEntry(entryPath, kind);
    const lastTotals = { entryCount: ARCHIVE_FILE_MAX_COUNT - 1, unpackedBytes: 0 };
    const fullTotals = { entryCount: ARCHIVE_FILE_MAX_COUNT, unpackedBytes: 0 };

    expect(checkArchiveEntry(entry, lastTotals, packageArchiveRules)).toBeNull();
    expect(checkArchiveEntry(entry, fullTotals, packageArchiveRules)?.code).toBe('archive-too-large');
  });

  it.each<[string, ArchiveEntryKind, ArchiveRules]>([
    ['file', 'file', packageArchiveRules],
    ['link', 'link', packageArchiveRules],
    ['file', 'file', compilerArchiveRules.build],
    ['link', 'link', compilerArchiveRules.build],
  ])('refuses a %s whose path holds a control character, and writes none to the error', (_, kind, rules) =>
  {
    const entryPath = `src/${String.fromCodePoint(0x1b)}[2J${String.fromCodePoint(0x7)}lib.rt`;
    const error = checkArchiveEntry(buildEntry(entryPath, kind), emptyTotals, rules);

    expect(error?.code).toBe('archive-entry-refused');
    expect(error?.message).toContain('the path holds a control character');
    expect(error?.message).not.toMatch(/\p{Cc}/u);
    expect(error?.fix).not.toMatch(/\p{Cc}/u);
  });

  it('refuses a file that crosses the unpacked limit by its totals', () =>
  {
    const entry = { path: 'lib.rt', kind: 'file' as const, sizeBytes: 2, isExecutable: false };
    const totals = { entryCount: 1, unpackedBytes: ARCHIVE_UNPACKED_MAX_BYTES - 1 };

    expect(checkArchiveEntry(entry, totals, packageArchiveRules)?.code).toBe('archive-too-large');
  });
});

describe('claimArchivePath', () =>
{
  const nfcName = `${String.fromCodePoint(0xe9)}.md`;
  const nfdName = `e${String.fromCodePoint(0x301)}.md`;
  // One Greek word in capitals and in small letters.
  const capitalName = `${String.fromCodePoint(0x39f, 0x394, 0x39f, 0x3a3)}.md`;
  const finalSigmaName = `${String.fromCodePoint(0x3bf, 0x3b4, 0x3bf, 0x3c2)}.md`;
  // An iota with a dialytika and a tonos, which Unicode composes as a small letter alone.
  const composedSmallName = `${String.fromCodePoint(0x390)}.md`;
  const partlyComposedCapitalName = `${String.fromCodePoint(0x3aa, 0x301)}.md`;

  it.each<[string, ArchiveEntry, ArchiveEntry]>([
    ['a path twice', buildEntry('a.rt', 'file'), buildEntry('a.rt', 'file')],
    ['a path in another case', buildEntry('a.rt', 'file'), buildEntry('A.rt', 'file')],
    ['a path in another case with a final sigma', buildEntry(capitalName, 'file'), buildEntry(finalSigmaName, 'file')],
    ['a path in another Unicode form', buildEntry(nfcName, 'file'), buildEntry(nfdName, 'file')],
    [
      'a path in another case without a composed capital',
      buildEntry(composedSmallName, 'file'),
      buildEntry(partlyComposedCapitalName, 'file'),
    ],
    ['a file below a file', buildEntry('a.md', 'file'), buildEntry('a.md/b.md', 'file')],
    ['a file where a directory was implied', buildEntry('a/b.md', 'file'), buildEntry('a', 'file')],
    ['a file at a link', buildEntry('a', 'sibling-link'), buildEntry('a', 'file')],
    ['a file below a link', buildEntry('a', 'sibling-link'), buildEntry('a/b.md', 'file')],
    ['a directory at a link', buildEntry('a', 'sibling-link'), buildEntry('a/', 'directory')],
    ['a link where a directory was implied', buildEntry('a/b.md', 'file'), buildEntry('a', 'sibling-link')],
  ])('refuses %s', (_, first, second) =>
  {
    const index: ArchivePathIndex = new Map();

    expect(claimArchivePath(first, index, ARCHIVE_FILE_MAX_COUNT)).toBeNull();
    expect(claimArchivePath(second, index, ARCHIVE_FILE_MAX_COUNT)?.kind).toBe('entry-refused');
  });

  it.each<[string, ArchiveEntry, ArchiveEntry]>([
    ['a directory twice', buildEntry('src/', 'directory'), buildEntry('src', 'directory')],
    ['a directory after a file below it', buildEntry('src/lib.rt', 'file'), buildEntry('src/', 'directory')],
  ])('passes %s', (_, first, second) =>
  {
    const index: ArchivePathIndex = new Map();

    expect(claimArchivePath(first, index, ARCHIVE_FILE_MAX_COUNT)).toBeNull();
    expect(claimArchivePath(second, index, ARCHIVE_FILE_MAX_COUNT)).toBeNull();
  });

  it('counts each folder a path names once, and records nothing past the count', () =>
  {
    const index: ArchivePathIndex = new Map();

    expect(claimArchivePath(buildEntry('a/b/1.rt', 'file'), index, 5)).toBeNull();
    expect(claimArchivePath(buildEntry('a/b/2.rt', 'file'), index, 5)).toBeNull();
    expect(claimArchivePath(buildEntry('a/c/3.rt', 'file'), index, 5)).toEqual({ kind: 'too-many-entries' });
    expect([...index.keys()]).toEqual(['A/B', 'A', 'A/B/1.RT', 'A/B/2.RT']);
    expect(claimArchivePath(buildEntry('a/b/', 'directory'), index, 5)).toBeNull();
    expect(claimArchivePath(buildEntry('a/3.rt', 'file'), index, 5)).toBeNull();
    expect(claimArchivePath(buildEntry('a/b/', 'directory'), index, 5)).toBeNull();
  });
});

describe('admitArchiveEntry', () =>
{
  it('counts every admitted entry, and the bytes of a file alone', () =>
  {
    const ledger = createArchiveLedger();

    expect(admitArchiveEntry({ ...buildEntry('src/', 'directory'), sizeBytes: 0 }, ledger, packageArchiveRules))
      .toBeNull();
    expect(admitArchiveEntry({ ...buildEntry('src/lib.rt', 'file'), sizeBytes: 12 }, ledger, packageArchiveRules))
      .toBeNull();
    expect(ledger.totals).toEqual({ entryCount: 2, unpackedBytes: 12 });
  });

  it('counts nothing for a refused entry, by the rules or by a collision', () =>
  {
    const ledger = createArchiveLedger();
    admitArchiveEntry({ ...buildEntry('lib.rt', 'file'), sizeBytes: 12 }, ledger, packageArchiveRules);

    expect(admitArchiveEntry(buildEntry('build.sh', 'file'), ledger, packageArchiveRules)?.code).toBe(
      'archive-entry-refused',
    );
    expect(admitArchiveEntry(buildEntry('LIB.rt', 'file'), ledger, packageArchiveRules)?.code).toBe(
      'archive-entry-refused',
    );
    expect(ledger.totals).toEqual({ entryCount: 1, unpackedBytes: 12 });
  });

  it('refuses an archive of folders alone past the entry limit', () =>
  {
    const ledger = createArchiveLedger();
    const smallRules: ArchiveRules = {
      ...packageArchiveRules,
      limits: { ...packageArchiveRules.limits, entryMaxCount: 2 },
    };

    expect(admitArchiveEntry(buildEntry('a/', 'directory'), ledger, smallRules)).toBeNull();
    expect(admitArchiveEntry(buildEntry('b/', 'directory'), ledger, smallRules)).toBeNull();
    expect(admitArchiveEntry(buildEntry('c/', 'directory'), ledger, smallRules)?.code).toBe('archive-too-large');
  });
});

describe('checkSiblingLinkTargets', () =>
{
  it.each<[string, ArchiveEntry[], string | null]>([
    ['a file after the link', [buildEntry('a', 'sibling-link'), buildEntry('a.target', 'file')], null],
    ['a file before the link', [buildEntry('a.target', 'file'), buildEntry('a', 'sibling-link')], null],
    ['no entry', [buildEntry('a', 'sibling-link')], 'archive-entry-refused'],
    ['a folder', [buildEntry('a', 'sibling-link'), buildEntry('a.target/', 'directory')], 'archive-entry-refused'],
    [
      'another link',
      [buildEntry('a', 'sibling-link'), buildEntry('a.target', 'sibling-link'), buildEntry('a.target.target', 'file')],
      'archive-entry-refused',
    ],
    [
      'a file in another case',
      [buildEntry('a', 'sibling-link'), buildEntry('A.target', 'file')],
      'archive-entry-refused',
    ],
  ])('answers for a link whose target is %s', (_, entries, code) =>
  {
    const ledger = createArchiveLedger();

    for (const entry of entries)
    {
      expect(admitArchiveEntry(entry, ledger, compilerArchiveRules.build)).toBeNull();
    }

    expect(checkSiblingLinkTargets(ledger, compilerArchiveRules.build)?.code ?? null).toBe(code);
  });
});

describe('checkCompressedArchiveSize', () =>
{
  it('passes the limit itself and refuses one byte more', () =>
  {
    expect(checkCompressedArchiveSize(ARCHIVE_COMPRESSED_MAX_BYTES, packageArchiveRules)).toBeNull();
    expect(checkCompressedArchiveSize(ARCHIVE_COMPRESSED_MAX_BYTES + 1, packageArchiveRules)?.code).toBe(
      'archive-too-large',
    );
  });
});

describe('checkReadmeFile', () =>
{
  const composedPath = `docs/${String.fromCodePoint(0xdc)}bersicht.md`;
  const decomposedPath = `docs/U${String.fromCodePoint(0x308)}bersicht.md`;
  const beyondBmpPath = `docs/${String.fromCodePoint(0x1f514)}.md`;

  it.each([
    {
      name: 'composed for a decomposed file',
      readme: composedPath,
      archivePath: decomposedPath,
      shownPath: String.raw`"docs/U\u0308bersicht.md"`,
    },
    {
      name: 'decomposed for a composed file',
      readme: decomposedPath,
      archivePath: composedPath,
      shownPath: String.raw`"docs/\u00dcbersicht.md"`,
    },
    {
      name: 'with ./ for a file whose name holds a character beyond the BMP',
      readme: `./${beyondBmpPath}`,
      archivePath: beyondBmpPath,
      shownPath: String.raw`"docs/\ud83d\udd14.md"`,
    },
    {
      name: 'with the extension in another case',
      readme: 'README.MD',
      archivePath: 'README.md',
      shownPath: '"README.md"',
    },
  ])('refuses a readme $name, and names the path of the archive', (testCase) =>
  {
    const manifest = publishedManifestSchema.parse({ ...PACKAGE_MANIFEST, readme: testCase.readme });

    expect(checkReadmeFile(manifest, new Set(['rattlebell.json', testCase.archivePath]))).toEqual({
      code: 'invalid-manifest',
      message:
        `rattlebell.json of the package is invalid: readme: "${testCase.readme}" is not the path as the archive spells it.`,
      fix: `Write "readme": ${testCase.shownPath} in rattlebell.json, then pack and publish the package again.`,
    });
  });
});

type EntryCase = [entryPath: string, kind: ArchiveEntryKind, isExecutable: boolean];

type ServedArchive = {
  name: string;
  rules: ArchiveRules;
  held: EntryCase[];
  refused: EntryCase[];
  // What the fix of every refused entry holds.
  fixTexts: string[];
};

const servedArchives: ServedArchive[] = [
  {
    name: 'compilerArchiveRules.build',
    rules: compilerArchiveRules.build,
    held: [
      ['rattle', 'file', true],
      ['cargo-rattle', 'file', true],
      ['VERSION', 'file', false],
      ['std/', 'directory', false],
      ['std/core.rts', 'sibling-link', true],
      ['provenance.json', 'file', false],
    ],
    refused: [
      ['rattle', 'file', false],
      ['rattle', 'sibling-link', true],
      ['rattle/', 'directory', false],
      ['rattle/x', 'file', false],
      ['prove/', 'directory', false],
      ['prove/linux_logic.hashes', 'file', false],
      ['std/core.rts', 'link', true],
      ['std/../x', 'file', false],
    ],
    fixTexts: ['report the toolchain', 'meanwhile, pin another release that `bell toolchain ls` lists.'],
  },
  {
    name: "compilerArchiveRules['proof-kit']",
    rules: compilerArchiveRules['proof-kit'],
    held: [
      ['prove/', 'directory', false],
      ['prove', 'directory', false],
      ['prove/linux_logic.hashes', 'file', false],
    ],
    refused: [
      ['rattle', 'file', true],
      ['provenance.json', 'file', false],
      ['prove', 'file', false],
      ['prove/core.rts', 'sibling-link', true],
    ],
    fixTexts: ['report the proof kit', 'meanwhile, pin another release that `bell toolchain ls` lists.'],
  },
];

describe.each(servedArchives)('$name', (archive) =>
{
  it.each(archive.held)('passes "%s" of kind %s, executable %s', (entryPath, kind, isExecutable) =>
  {
    const entry = buildEntry(entryPath, kind, isExecutable);

    expect(checkArchiveEntry(entry, emptyTotals, archive.rules)).toBeNull();
  });

  it.each(archive.refused)('refuses "%s" of kind %s, executable %s', (entryPath, kind, isExecutable) =>
  {
    const entry = buildEntry(entryPath, kind, isExecutable);
    const error = checkArchiveEntry(entry, emptyTotals, archive.rules);

    expect(error?.code).toBe('archive-entry-refused');

    for (const fixText of archive.fixTexts)
    {
      expect(error?.fix).toContain(fixText);
    }

    expect(error?.fix).not.toContain('repack');
  });
});

describe('compilerArchiveRules', () =>
{
  const smallRules: ArchiveRules = {
    ...compilerArchiveRules.build,
    limits: { compressedMaxBytes: 10, unpackedMaxBytes: 4, entryMaxCount: 1 },
  };

  it('refuses by the entry count, the unpacked size, and the compressed size of its limits', () =>
  {
    const entry = buildEntry('LICENSE', 'file', false);

    expect(checkArchiveEntry(entry, { entryCount: 1, unpackedBytes: 0 }, smallRules)?.message).toBe(
      'The archive holds more than 1 entries, its files and folders together.',
    );
    expect(checkArchiveEntry({ ...entry, sizeBytes: 5 }, emptyTotals, smallRules)?.code).toBe('archive-too-large');
    expect(checkCompressedArchiveSize(10, smallRules)).toBeNull();
    expect(checkCompressedArchiveSize(11, smallRules)?.fix).toContain('maintainers of rattlebell');
  });
});

describe('parsePublishedManifestText', () =>
{
  it('parses a valid manifest', () =>
  {
    const parsed = parsePublishedManifestText(JSON.stringify(PACKAGE_MANIFEST));

    expect(parsed.success ? parsed.value.name : null).toBe(PACKAGE_MANIFEST.name);
  });

  it('answers invalid-manifest for text that is no JSON', () =>
  {
    const parsed = parsePublishedManifestText('{ name');

    expect(parsed.success ? null : parsed.error.code).toBe('invalid-manifest');
  });

  it('answers invalid-manifest naming the missing field', () =>
  {
    const parsed = parsePublishedManifestText(JSON.stringify({ ...PACKAGE_MANIFEST, description: undefined }));

    expect(parsed.success ? null : parsed.error.code).toBe('invalid-manifest');
    expect(parsed.success ? null : parsed.error.message).toContain('description');
  });

  it('answers path-dependency-refused for a path dependency', () =>
  {
    const manifest = { ...PACKAGE_MANIFEST, dependencies: { acme__other: { path: '../x' } } };
    const parsed = parsePublishedManifestText(JSON.stringify(manifest));

    expect(parsed.success ? null : parsed.error.code).toBe('path-dependency-refused');
  });

  it('answers path-dependency-refused naming each path that no pack replaced by its range', () =>
  {
    const manifest = {
      ...PACKAGE_MANIFEST,
      dependencies: {
        acme__other: { path: '../x', version: '^1.0.0' },
        acme__strings: { path: '../y', version: '^2.0.0' },
      },
    };
    const parsed = parsePublishedManifestText(JSON.stringify(manifest));

    expect(parsed.success ? null : parsed.error.code).toBe('path-dependency-refused');
    expect(parsed.success ? null : parsed.error.message).toContain('acme__other, acme__strings');
  });

  it('answers private-package-refused naming the key for "private": true', () =>
  {
    const parsed = parsePublishedManifestText(JSON.stringify({ ...PACKAGE_MANIFEST, private: true }));

    expect(parsed.success ? null : parsed.error.code).toBe('private-package-refused');
    expect(parsed.success ? null : parsed.error.message).toContain('"private": true');
  });

  it('answers private-package-refused ahead of path-dependency-refused', () =>
  {
    const manifest = { ...PACKAGE_MANIFEST, private: true, dependencies: { acme__other: { path: '../x' } } };
    const parsed = parsePublishedManifestText(JSON.stringify(manifest));

    expect(parsed.success ? null : parsed.error.code).toBe('private-package-refused');
  });

  it('answers invalid-manifest naming the key for "private": false, which a packed manifest never carries', () =>
  {
    const parsed = parsePublishedManifestText(JSON.stringify({ ...PACKAGE_MANIFEST, private: false }));

    expect(parsed.success ? null : parsed.error.code).toBe('invalid-manifest');
    expect(parsed.success ? null : parsed.error.message).toContain('private');
  });
});

describe('parsePackedManifestText', () =>
{
  it('refuses a duplicate before rewriting project fields, while an existing release stays readable', () =>
  {
    const text = JSON.stringify(PACKAGE_MANIFEST).slice(0, -1)
      + ',\n"dependencies":{"alpha":"1.0.0"},\n"dependencies":{}}';
    const packed = parsePackedManifestText(text.replace('{', '{"scripts":{"dev":"hello"},'));

    expect(packed.success ? '' : packed.error.code).toBe('invalid-manifest');
    expect(packed.success ? '' : packed.error.message).toContain('the key "dependencies" appears on lines 2 and 3');
    expect(parsePublishedManifestText(text)).toMatchObject({ success: true, value: { dependencies: {} } });
  });

  it('leaves a leading byte order mark out of the packed manifest', () =>
  {
    const text = JSON.stringify(PACKAGE_MANIFEST);
    const packed = parsePackedManifestText(`\uFEFF${text}`);

    expect(packed.success && packed.value.text).toBe(text);
  });

  it('keeps a text without a path dependency byte for byte', () =>
  {
    const text = `{"name":"acme__demo",\t"version": "1.0.0","description":"A demo package.","license":"MIT",
  "dependencies": { "acme__other": "^1.0.0" } }`;
    const packed = parsePackedManifestText(text);

    expect(packed.success ? packed.value.text : null).toBe(text);
  });

  it('packs a path dependency that names a range as that range, keys in their order and other fields untouched', () =>
  {
    const manifest = {
      version: '1.0.0',
      name: 'acme__demo',
      dependencies: {
        acme__zeta: '^3.0.0',
        acme__strings: { path: '../strings', version: '^2.1.0' },
        acme__alpha: '~1.4.0',
      },
      description: 'A demo package.',
      license: 'MIT',
      keywords: ['demo'],
    };
    const packed = parsePackedManifestText(JSON.stringify(manifest));

    expect(packed.success ? packed.value.text : null).toBe(`${
      JSON.stringify(
        { ...manifest, dependencies: { acme__zeta: '^3.0.0', acme__strings: '^2.1.0', acme__alpha: '~1.4.0' } },
        null,
        2,
      )
    }\n`);
    expect(packed.success ? packed.value.manifest.dependencies : null).toEqual({
      acme__zeta: '^3.0.0',
      acme__strings: '^2.1.0',
      acme__alpha: '~1.4.0',
    });
  });

  it.each([
    { key: 'overrides', value: { acme__other: '^2.0.0' } },
    { key: 'scripts', value: { dev: 'bell run --bin serve' } },
  ])('leaves $key out and writes the rest as indented JSON with a final line break', (testCase) =>
  {
    const packed = parsePackedManifestText(
      JSON.stringify({ ...PACKAGE_MANIFEST, [testCase.key]: testCase.value }),
    );

    expect(packed.success ? packed.value.text : null).toBe(`${JSON.stringify(PACKAGE_MANIFEST, null, 2)}\n`);
  });

  it('leaves overrides out beside a path dependency it packs as its range', () =>
  {
    const manifest = {
      ...PACKAGE_MANIFEST,
      dependencies: { acme__strings: { path: '../strings', version: '^2.1.0' } },
      overrides: { acme__other: '^2.0.0' },
    };
    const packed = parsePackedManifestText(JSON.stringify(manifest));

    expect(packed.success ? packed.value.text : null).toBe(
      `${JSON.stringify({ ...PACKAGE_MANIFEST, dependencies: { acme__strings: '^2.1.0' } }, null, 2)}\n`,
    );
  });

  it('refuses a path dependency without a range beside one with a range, naming only the one without', () =>
  {
    const manifest = {
      ...PACKAGE_MANIFEST,
      dependencies: {
        acme__strings: { path: '../strings', version: '^2.1.0' },
        acme__other: { path: '../other' },
      },
    };
    const packed = parsePackedManifestText(JSON.stringify(manifest));

    expect(packed.success ? null : packed.error.code).toBe('path-dependency-refused');
    expect(packed.success ? null : packed.error.message).toContain('acme__other');
    expect(packed.success ? null : packed.error.message).not.toContain('acme__strings');
    expect(packed.success ? null : packed.error.fix).toContain('"path": "../other"');
  });

  it('refuses a range of a path dependency that is no range as invalid-manifest', () =>
  {
    const manifest = { ...PACKAGE_MANIFEST, dependencies: { acme__other: { path: '../other', version: 'latest' } } };
    const packed = parsePackedManifestText(JSON.stringify(manifest));

    expect(packed.success ? null : packed.error.code).toBe('invalid-manifest');
  });

  it('refuses a path dependency with a range on the package itself', () =>
  {
    const manifest = { ...PACKAGE_MANIFEST, dependencies: { acme__demo: { path: '.', version: '^1.0.0' } } };
    const packed = parsePackedManifestText(JSON.stringify(manifest));

    expect(packed.success ? null : packed.error.code).toBe('invalid-manifest');
    expect(packed.success ? null : packed.error.message).toContain('a package cannot depend on itself');
  });

  it('packs "private": false as a text without the key, the other fields in their order', () =>
  {
    const manifest = {
      name: 'acme__demo',
      private: false,
      version: '1.0.0',
      description: 'A demo package.',
      license: 'MIT',
      dependencies: { acme__strings: { path: '../strings', version: '^2.1.0' } },
    };
    const packed = parsePackedManifestText(JSON.stringify(manifest));
    const published = {
      name: 'acme__demo',
      version: '1.0.0',
      description: 'A demo package.',
      license: 'MIT',
      dependencies: { acme__strings: '^2.1.0' },
    };

    expect(packed.success ? packed.value.text : null).toBe(`${JSON.stringify(published, null, 2)}\n`);
  });

  it('packs the pin "rattle" as a text without the key, which only the project form knows', () =>
  {
    const manifest = { ...PACKAGE_MANIFEST, rattle: 'rattle-foundation@0.1.0-preview.3' };
    const packed = parsePackedManifestText(JSON.stringify(manifest));

    expect(packed.success ? packed.value.text : null).toBe(`${JSON.stringify(PACKAGE_MANIFEST, null, 2)}\n`);
  });

  it('moves unsafeDependencies after the dependencies, which keep their order, and leaves the key out', () =>
  {
    const manifest = {
      ...PACKAGE_MANIFEST,
      dependencies: { acme__zeta: '^3.0.0', acme__alpha: '~1.4.0' },
      unsafeDependencies: { acme__beta: '^2.0.0' },
    };
    const packed = parsePackedManifestText(JSON.stringify(manifest));
    const dependencies = { acme__zeta: '^3.0.0', acme__alpha: '~1.4.0', acme__beta: '^2.0.0' };

    expect(packed.success ? packed.value.text : null).toBe(
      `${JSON.stringify({ ...PACKAGE_MANIFEST, dependencies: dependencies }, null, 2)}\n`,
    );
    expect(packed.success ? packed.value.manifest.dependencies : null).toEqual(dependencies);
  });

  it('writes a dependencies key in the place of unsafeDependencies when the manifest lists only those', () =>
  {
    const manifest = {
      name: 'acme__demo',
      version: '1.0.0',
      unsafeDependencies: { acme__beta: '^2.0.0' },
      description: 'A demo package.',
      license: 'MIT',
    };
    const packed = parsePackedManifestText(JSON.stringify(manifest));
    const published = {
      name: 'acme__demo',
      version: '1.0.0',
      dependencies: { acme__beta: '^2.0.0' },
      description: 'A demo package.',
      license: 'MIT',
    };

    expect(packed.success ? packed.value.text : null).toBe(`${JSON.stringify(published, null, 2)}\n`);
  });

  it('refuses more than 64 dependencies counted over both lists as invalid-manifest', () =>
  {
    const buildDependencies = (prefix: string): Record<string, string> =>
    {
      return Object.fromEntries(Array.from({ length: 32 }, (_, i) => [`acme__${prefix}${i}`, '^1.0.0']));
    };
    const manifest = {
      ...PACKAGE_MANIFEST,
      dependencies: buildDependencies('safe'),
      unsafeDependencies: { ...buildDependencies('unsafe'), acme__extra: '^1.0.0' },
    };
    const packed = parsePackedManifestText(JSON.stringify(manifest));

    expect(packed.success ? null : packed.error.code).toBe('invalid-manifest');
    expect(packed.success ? null : packed.error.message).toContain('more than 64 dependencies');
  });

  it('refuses "private": true as private-package-refused', () =>
  {
    const packed = parsePackedManifestText(JSON.stringify({ ...PACKAGE_MANIFEST, private: true }));

    expect(packed.success ? null : packed.error.code).toBe('private-package-refused');
  });
});
