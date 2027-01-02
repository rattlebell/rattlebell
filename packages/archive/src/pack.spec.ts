import type * as FileSystem from 'node:fs/promises';

import { createHash } from 'node:crypto';
import { access, chmod, rm, symlink, truncate, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { gunzipSync } from 'node:zlib';

import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import { ARCHIVE_UNPACKED_MAX_BYTES } from '@rattlebell/contract/limits';
import { packageNameSchema } from '@rattlebell/contract/names';
import { versionSchema } from '@rattlebell/contract/versions';
import { create, entries } from 'tar';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { PACKAGE_MANIFEST, refusedReadmes } from './archive.fixtures.ts';
import { writeFolderFiles } from './folder-files.ts';
import { readArchiveEntries } from './inspect.ts';
import { formatArchiveFileName, packPackageFolder } from './pack.ts';
import { isLegalFileName, isPackableFileName, packageArchiveRules, parsePublishedManifestText } from './rules.ts';

// What another command does right after the pack listed a folder.
const listing = vi.hoisted(() => ({ afterEach: (): Promise<void> => Promise.resolve() }));

vi.mock('node:fs/promises', async (importOriginal) =>
{
  const actual = await importOriginal<typeof FileSystem>();

  return {
    ...actual,
    readdir: async (...parameters: Parameters<typeof actual.readdir>) =>
    {
      const entries = await actual.readdir(...parameters);
      await listing.afterEach();

      return entries;
    },
  };
});

type ListedEntry = {
  path: string;
  text: string;
  mode: number | undefined;
  mtime: Date | undefined;
  uid: number | undefined;
  gid: number | undefined;
  uname: string | undefined;
  gname: string | undefined;
};

// Root reads a folder and a file of any mode, and Windows knows no such mode.
const isReadPermissionIgnored = process.getuid === undefined || process.getuid() === 0;

let folderPath = '';

const listTarballEntries = async (bytes: Uint8Array): Promise<ListedEntry[]> =>
{
  const listed: ListedEntry[] = [];

  for await (const entry of entries(bytes, { strict: true }))
  {
    listed.push({
      path: entry.path,
      text: Buffer.from(await entry.bytes()).toString('utf8'),
      mode: entry.mode,
      mtime: entry.mtime,
      uid: entry.uid,
      gid: entry.gid,
      uname: entry.uname,
      gname: entry.gname,
    });
  }

  return listed;
};

const isFileSystemCaseInsensitive = async (): Promise<boolean> =>
{
  const probePath = path.join(folderPath, 'CaseProbe');
  await writeFile(probePath, '');
  const caseInsensitive = await access(path.join(folderPath, 'caseprobe')).then(
    () => true,
    () => false,
  );
  await rm(probePath);

  return caseInsensitive;
};

beforeEach(async () =>
{
  folderPath = await createTemporaryFolder();
  listing.afterEach = () => Promise.resolve();
});

describe('packPackageFolder', () =>
{
  it.each(['con', 'prn', 'aux', 'nul', 'com0', 'com9', 'lpt0', 'lpt9'])(
    'refuses a new pack named %s while an existing manifest of that name remains readable',
    async (name) =>
    {
      const manifest = JSON.stringify({ ...PACKAGE_MANIFEST, name: name });

      await writeFolderFiles(folderPath, { 'rattlebell.json': manifest, 'src/lib.rt': 'lib' });

      expect(parsePublishedManifestText(manifest).success).toBe(true);
      const packed = await packPackageFolder(folderPath);

      expect(packed.success ? null : packed.error.code).toBe('invalid-package-name');
      expect(packed.success ? null : packed.error.message).toContain(name);
    },
  );

  it.each([
    'proofs/-x.antt',
    'lemmas/@local/X.antt',
    'specs/a/-b/L.antt',
    'bins/serve/proofs/@Lib.antt',
    'crates/codec/lemmas/-x.antt',
  ])('names a proof file that the compiler cannot take as an argument, %s', async (entryPath) =>
  {
    await writeFolderFiles(folderPath, {
      'rattlebell.json': JSON.stringify(PACKAGE_MANIFEST),
      'src/lib.rt': 'lib',
      [entryPath]: 'a proof',
    });

    const packed = await packPackageFolder(folderPath);

    expect(packed.success ? null : packed.error.code).toBe('archive-entry-refused');
    expect(packed.success ? null : packed.error.message).toContain(entryPath);
  });

  it.each(['acme__aux', 'com10', 'auxiliary'])('keeps %s and names outside the logic of a crate', async (name) =>
  {
    await writeFolderFiles(folderPath, {
      'rattlebell.json': JSON.stringify({ ...PACKAGE_MANIFEST, name: name }),
      'src/lib.rt': 'lib',
      'src/-data.rt': 'data',
      'docs/proofs/-x.antt': 'example',
      'proofs/@notes.md': 'notes',
      'proofs/x-y.antt': 'a proof',
    });

    expect((await packPackageFolder(folderPath)).success).toBe(true);
  });

  it('packs the allowed files in code-unit order and skips dot entries and files outside the allowlist', async () =>
  {
    await writeFolderFiles(folderPath, {
      'rattlebell.json': JSON.stringify(PACKAGE_MANIFEST),
      'src/lib.rt': 'lib',
      'src/a-b.rt': 'ab',
      'README.md': 'readme',
      'LICENSE': 'mit',
      'build.sh': 'echo',
      'Rattle.json': '{}',
      '.gitignore': 'x',
      '.git/HEAD.md': 'x',
      '.rattlebell/cache.rt': 'x',
      'src/.hidden.rt': 'x',
    });

    const packed = await packPackageFolder(folderPath);

    expect(packed.success).toBe(true);

    if (!packed.success)
    {
      return;
    }

    expect(packed.value.entryPaths).toEqual(['LICENSE', 'README.md', 'rattlebell.json', 'src/a-b.rt', 'src/lib.rt']);
    expect(packed.value.nestedPackagePaths).toEqual([]);
    expect(packed.value.manifest.name).toBe(PACKAGE_MANIFEST.name);
  });

  it('leaves out each folder with a rattlebell.json of its own, at any depth, and names it', async () =>
  {
    const otherManifestText = JSON.stringify({ ...PACKAGE_MANIFEST, name: 'acme__other' });

    await writeFolderFiles(folderPath, {
      'rattlebell.json': JSON.stringify(PACKAGE_MANIFEST),
      'src/lib.rt': 'lib',
      'src/net/rattlebell.json': otherManifestText,
      'src/net/src/lib.rt': 'other',
      'samples/demo/rattlebell.json': 'no manifest at all',
      'samples/demo/deep/rattlebell.json': otherManifestText,
      'samples/README.md': 'samples',
      '.rattlebell/packages/other/rattlebell.json': otherManifestText,
      'crates/codec/src/lib.rt': 'codec',
      'crates/rattlebell.json.md': 'notes',
    });
    // Below a package of its own nothing is read, so a link there refuses nothing either.
    await symlink(path.join(folderPath, 'src/lib.rt'), path.join(folderPath, 'samples/demo/link.rt'));

    const packed = await packPackageFolder(folderPath);

    expect(packed.success && packed.value.entryPaths).toEqual([
      'crates/codec/src/lib.rt',
      'crates/rattlebell.json.md',
      'rattlebell.json',
      'samples/README.md',
      'src/lib.rt',
    ]);
    expect(packed.success && packed.value.nestedPackagePaths).toEqual(['samples/demo', 'src/net']);
  });

  it('packs a folder from which another command deletes an entry no pack holds', async () =>
  {
    await writeFolderFiles(folderPath, {
      'rattlebell.json': JSON.stringify(PACKAGE_MANIFEST),
      'src/.bell-a1b2c3/lib.rt': 'new',
      'src/lib.rt': 'lib',
      'src/lib.rt.swp': 'editor',
    });
    listing.afterEach = async () =>
    {
      await rm(path.join(folderPath, 'src/.bell-a1b2c3'), { recursive: true, force: true });
      await rm(path.join(folderPath, 'src/lib.rt.swp'), { force: true });
    };

    const packed = await packPackageFolder(folderPath);

    expect(packed.success && packed.value.entryPaths).toEqual(['rattlebell.json', 'src/lib.rt']);
  });

  it('gives equal bytes and integrity when the files on disk change their mtime and mode', async () =>
  {
    await writeFolderFiles(folderPath, { 'rattlebell.json': JSON.stringify(PACKAGE_MANIFEST), 'src/lib.rt': 'lib' });

    const first = await packPackageFolder(folderPath);
    await utimes(path.join(folderPath, 'src/lib.rt'), new Date('2001-02-03'), new Date('2001-02-03'));
    await chmod(path.join(folderPath, 'src/lib.rt'), 0o600);
    const second = await packPackageFolder(folderPath);

    expect(first.success && second.success).toBe(true);

    if (!first.success || !second.success)
    {
      return;
    }

    expect(Buffer.from(second.value.bytes).equals(Buffer.from(first.value.bytes))).toBe(true);
    expect(second.value.integrity).toBe(first.value.integrity);
  });

  it('answers the integrity as sha256- and the base64 SHA-256 of the bytes', async () =>
  {
    await writeFolderFiles(folderPath, { 'rattlebell.json': JSON.stringify(PACKAGE_MANIFEST) });

    const packed = await packPackageFolder(folderPath);

    expect(packed.success).toBe(true);

    if (!packed.success)
    {
      return;
    }

    const digest = createHash('sha256').update(packed.value.bytes).digest('base64');

    expect(packed.value.integrity).toBe(`sha256-${digest}`);
  });

  it('writes exactly the entry paths with mode 0o644, the fixed mtime, and no owner', async () =>
  {
    await writeFolderFiles(folderPath, { 'rattlebell.json': JSON.stringify(PACKAGE_MANIFEST), 'src/lib.rt': 'lib' });
    await chmod(path.join(folderPath, 'src/lib.rt'), 0o755);

    const packed = await packPackageFolder(folderPath);

    expect(packed.success).toBe(true);

    if (!packed.success)
    {
      return;
    }

    const entries = await listTarballEntries(packed.value.bytes);

    expect(entries.map((entry) => entry.path)).toEqual(packed.value.entryPaths);

    for (const entry of entries)
    {
      expect(entry.mode).toBe(0o644);
      expect(entry.mtime?.toISOString()).toBe(entries[0]?.mtime?.toISOString());
      expect(entry.uid).toBeUndefined();
      expect(entry.gid).toBeUndefined();
      expect(entry.uname ?? '').toBe('');
      expect(entry.gname ?? '').toBe('');
    }
  });

  it('carries rattlebell.json byte for byte as the file holds it when no path dependency names a range', async () =>
  {
    const manifestText =
      `{\n\t"name": "acme__demo", "version": "1.0.0",\n\t"description": "A demo package.",\n\t"license": "MIT"\n}`;
    await writeFolderFiles(folderPath, { 'rattlebell.json': manifestText, 'src/lib.rt': 'lib' });

    const packed = await packPackageFolder(folderPath);

    expect(packed.success).toBe(true);

    if (!packed.success)
    {
      return;
    }

    const contents = await readArchiveEntries(Readable.from([Buffer.from(packed.value.bytes)]), packageArchiveRules);

    expect(contents.success ? contents.value.manifestText : null).toBe(manifestText);
  });

  it('carries rattlebell.json without "private": false, which the file on disk keeps', async () =>
  {
    const manifestText = JSON.stringify({ ...PACKAGE_MANIFEST, private: false });
    await writeFolderFiles(folderPath, { 'rattlebell.json': manifestText, 'src/lib.rt': 'lib' });

    const packed = await packPackageFolder(folderPath);

    expect(packed.success).toBe(true);

    if (!packed.success)
    {
      return;
    }

    const contents = await readArchiveEntries(Readable.from([Buffer.from(packed.value.bytes)]), packageArchiveRules);

    expect(contents.success ? contents.value.manifestText : null).toBe(
      `${JSON.stringify(PACKAGE_MANIFEST, null, 2)}\n`,
    );
  });

  it('answers manifest-not-found for a folder without rattlebell.json', async () =>
  {
    await writeFolderFiles(folderPath, { 'src/lib.rt': 'lib' });

    const packed = await packPackageFolder(folderPath);

    expect(packed.success ? null : packed.error.code).toBe('manifest-not-found');
  });

  it.each([
    ['path-dependency-refused', { ...PACKAGE_MANIFEST, dependencies: { acme__other: { path: '../other' } } }],
    ['private-package-refused', { ...PACKAGE_MANIFEST, private: true }],
    ['invalid-manifest', { ...PACKAGE_MANIFEST, version: 'one' }],
  ])('answers %s for its manifest', async (code, manifest) =>
  {
    await writeFolderFiles(folderPath, { 'rattlebell.json': JSON.stringify(manifest) });

    const packed = await packPackageFolder(folderPath);

    expect(packed.success ? null : packed.error.code).toBe(code);
  });

  it.each([null, 'docs/OVERVIEW.md'])('packs a folder without a README.md whose readme is %j', async (readme) =>
  {
    await writeFolderFiles(folderPath, {
      'rattlebell.json': JSON.stringify({ ...PACKAGE_MANIFEST, readme: readme ?? undefined }),
      'docs/OVERVIEW.md': 'overview',
    });

    const packed = await packPackageFolder(folderPath);

    expect(packed.success ? packed.value.manifest.readme : packed.error).toBe(readme);
  });

  it.each(refusedReadmes)('answers invalid-manifest for a readme that names $name', async (refused) =>
  {
    const files: Record<string, string> = {
      'rattlebell.json': JSON.stringify({ ...PACKAGE_MANIFEST, readme: refused.readme }),
      [refused.carriedPath]: 'text',
    };

    if (refused.leftOutPath !== null)
    {
      files[refused.leftOutPath] = 'text';
    }

    await writeFolderFiles(folderPath, files);

    const packed = await packPackageFolder(folderPath);

    expect(packed.success ? null : packed.error).toEqual({
      code: 'invalid-manifest',
      message: `rattlebell.json of the package is invalid: ${refused.messageText}.`,
      fix: expect.stringContaining(refused.fixText) as unknown,
    });
  });

  it.each(['src/link.rt', 'src/.hidden-link'])('answers archive-entry-refused for the symlink %s', async (linkPath) =>
  {
    await writeFolderFiles(folderPath, { 'rattlebell.json': JSON.stringify(PACKAGE_MANIFEST), 'src/lib.rt': 'lib' });
    await symlink(path.join(folderPath, 'src/lib.rt'), path.join(folderPath, linkPath));

    const packed = await packPackageFolder(folderPath);

    expect(packed.success ? null : packed.error.code).toBe('archive-entry-refused');
  });

  it.skipIf(isReadPermissionIgnored).each([
    { read: 'the listing of a folder', changedPath: 'build', mode: 0o000, failedPath: 'build' },
    { read: 'the type of an entry', changedPath: 'build', mode: 0o444, failedPath: 'build/notes.md' },
    { read: 'the bytes of a file', changedPath: 'src/lib.rt', mode: 0o000, failedPath: 'src/lib.rt' },
  ])('answers file-system-failed with the path and the system code when $read is refused', async (refused) =>
  {
    await writeFolderFiles(folderPath, {
      'rattlebell.json': JSON.stringify(PACKAGE_MANIFEST),
      'src/lib.rt': 'lib',
      'build/notes.md': 'notes',
    });
    await chmod(path.join(folderPath, refused.changedPath), refused.mode);

    const packed = await packPackageFolder(folderPath).finally(async () =>
    {
      // The cleanup of the spec has to list the folder.
      await chmod(path.join(folderPath, refused.changedPath), 0o755);
    });

    expect(packed.success ? null : packed.error.code).toBe('file-system-failed');
    expect(packed.success ? null : packed.error.message).toContain(`"${path.join(folderPath, refused.failedPath)}"`);
    expect(packed.success ? null : packed.error.message).toContain('EACCES');
  });

  it('answers archive-entry-refused for A.md beside a.md', async (context) =>
  {
    if (await isFileSystemCaseInsensitive())
    {
      context.skip();
    }

    await writeFolderFiles(folderPath, {
      'rattlebell.json': JSON.stringify(PACKAGE_MANIFEST),
      'A.md': 'upper',
      'a.md': 'lower',
    });

    const packed = await packPackageFolder(folderPath);

    expect(packed.success ? null : packed.error.code).toBe('archive-entry-refused');
  });

  it('packs the same bytes and entry paths again in a folder that holds the tarball of its earlier pack', async () =>
  {
    await writeFolderFiles(folderPath, { 'rattlebell.json': JSON.stringify(PACKAGE_MANIFEST), 'src/lib.rt': 'lib' });

    const first = await packPackageFolder(folderPath);

    expect(first.success).toBe(true);

    if (!first.success)
    {
      return;
    }

    const fileName = formatArchiveFileName(first.value.manifest.name, first.value.manifest.version);
    await writeFile(path.join(folderPath, fileName), first.value.bytes);
    const second = await packPackageFolder(folderPath);

    expect(second.success).toBe(true);

    if (!second.success)
    {
      return;
    }

    expect(Buffer.from(second.value.bytes).equals(Buffer.from(first.value.bytes))).toBe(true);
    expect(second.value.entryPaths).toEqual(first.value.entryPaths);
  });

  it('packs rattlebell.json without overrides, to the bytes of a folder that holds the stripped manifest', async () =>
  {
    const manifestText = JSON.stringify({ ...PACKAGE_MANIFEST, overrides: { acme__other: '^2.0.0' } });
    const strippedFolderPath = await createTemporaryFolder();
    await writeFolderFiles(folderPath, { 'rattlebell.json': manifestText, 'src/lib.rt': 'lib' });
    await writeFolderFiles(strippedFolderPath, {
      'rattlebell.json': `${JSON.stringify(PACKAGE_MANIFEST, null, 2)}\n`,
      'src/lib.rt': 'lib',
    });

    const packed = await packPackageFolder(folderPath);
    const strippedPacked = await packPackageFolder(strippedFolderPath);

    expect(packed.success && strippedPacked.success).toBe(true);

    if (!packed.success || !strippedPacked.success)
    {
      return;
    }

    const entries = await listTarballEntries(packed.value.bytes);
    const manifestEntryText = entries.find((entry) => entry.path === 'rattlebell.json')?.text ?? '';

    expect(JSON.parse(manifestEntryText)).toEqual(PACKAGE_MANIFEST);
    expect(parsePublishedManifestText(manifestEntryText).success).toBe(true);
    expect(packed.value.manifest.name).toBe(PACKAGE_MANIFEST.name);
    expect(Buffer.from(packed.value.bytes).equals(Buffer.from(strippedPacked.value.bytes))).toBe(true);
  });

  it('keeps the tar bytes of tar 7 for a long name, a name with an accent and a file with no body', async () =>
  {
    await writeFolderFiles(folderPath, {
      'rattlebell.json': '{"name":"acme__demo","version":"1.0.0","description":"A demo package.","license":"MIT"}',
      'src/lib.rt': 'lib',
      'docs/déjà vu.md': 'Hello',
      [`docs/${'a'.repeat(117)}.md`]: 'lorem ipsum',
      'src/empty.rt': '',
      '@words.md': 'a',
    });

    const packed = await packPackageFolder(folderPath);

    expect(packed.success).toBe(true);

    if (packed.success)
    {
      // The uncompressed tar from bell with tar 7.5.22, independent of the compression library of Node.js.
      const hash = createHash('sha256').update(gunzipSync(packed.value.bytes)).digest('hex');
      expect(hash).toBe('97241de6e243af246fca3f8f268b0f3206316d5c43f68c190dfb9500cdf42c5d');
    }
  });

  it('packs a manifest that needs no change to the tar bytes of its file on disk', async () =>
  {
    await writeFolderFiles(folderPath, { 'rattlebell.json': JSON.stringify(PACKAGE_MANIFEST), 'src/lib.rt': 'lib' });

    const packed = await packPackageFolder(folderPath);

    expect(packed.success).toBe(true);

    if (!packed.success)
    {
      return;
    }

    const expectedTarBytes = await buffer(create(
      {
        cwd: folderPath,
        portable: true,
        mtime: new Date('1985-10-26T08:15:00.000Z'),
        noDirRecurse: true,
        onWriteEntry: (entry) =>
        {
          entry.mode = 0o644;
        },
      },
      packed.value.entryPaths,
    ));

    expect(gunzipSync(packed.value.bytes).equals(expectedTarBytes)).toBe(true);
  });

  it('counts rattlebell.json in the unpacked size at its packed length', async () =>
  {
    const manifestText = JSON.stringify({ ...PACKAGE_MANIFEST, overrides: { acme__other: '^2.0.0' } });
    const packedManifestLength = Buffer.byteLength(`${JSON.stringify(PACKAGE_MANIFEST, null, 2)}\n`);
    await writeFolderFiles(folderPath, { 'rattlebell.json': manifestText, 'README.md': '' });
    await truncate(path.join(folderPath, 'README.md'), ARCHIVE_UNPACKED_MAX_BYTES - packedManifestLength);
    // A link after rattlebell.json in the walk: reaching it proves the manifest was admitted within the limit.
    await symlink(path.join(folderPath, 'README.md'), path.join(folderPath, 'src-link.rt'));

    const packed = await packPackageFolder(folderPath);

    expect(packed.success ? null : packed.error.code).toBe('archive-entry-refused');
  });
});

describe('isLegalFileName', () =>
{
  it.each([
    ['LICENSE', true],
    ['LICENSE-MIT', true],
    ['LICENCE.txt', true],
    ['LICENSE-MIT.md', true],
    ['NOTICE', true],
    ['README.md', false],
    ['LICENSE.rt', false],
    ['copying.rt', false],
  ])('says of %s %s', (fileName, isLegal) =>
  {
    expect(isLegalFileName(fileName)).toBe(isLegal);
  });
});

describe('formatArchiveFileName', () =>
{
  it.each([
    ['acme', '1.0.0'],
    ['acme__file_path', '1.2.0'],
    ['acme__file_path', '1.0.0-rc.md'],
    ['acme__file_path', '1.0.0-x.rt'],
    ['acme__file_path', '1.0.0-x.rs'],
    ['acme__file_path', '1.0.0-x.antt'],
  ])('names a tarball of %s %s that no pack takes in', (name, version) =>
  {
    const fileName = formatArchiveFileName(packageNameSchema.parse(name), versionSchema.parse(version));

    expect(isPackableFileName(fileName)).toBe(false);
  });
});
