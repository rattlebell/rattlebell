import { Readable } from 'node:stream';

import { describe, expect, it } from 'vitest';

import { buildFileEntries, buildGzipArchive, buildZstdArchive } from './archive.fixtures.ts';
import { compilerArchiveRules } from './compiler-archive-rules.ts';
import { readArchiveEntries } from './inspect.ts';
import { packageArchiveRules } from './rules.ts';

// A tar header holds 100 bytes of a name, so a longer one reaches the reader only through a pax header ahead of it.
describe('archive fixtures', () =>
{
  it('holds the whole path of a file whose name is longer than a tar header holds', async () =>
  {
    const longPath = `src/${'a'.repeat(120)}.rt`;
    const bytes = buildGzipArchive(buildFileEntries({ [longPath]: 'x' }));

    const contents = await readArchiveEntries(Readable.from([bytes]), packageArchiveRules);

    expect(contents.success ? [...contents.value.filePaths] : null).toEqual([longPath]);
  });

  it('holds the whole target of a symbolic link longer than a tar header holds', async () =>
  {
    const targetName = `${'b'.repeat(120)}.rto`;
    const bytes = buildZstdArchive([
      { path: `std/${targetName}`, type: 'File', mode: 0o644, body: 'the object of core' },
      { path: 'std/core.rts', type: 'SymbolicLink', mode: 0o777, body: targetName },
    ]);

    const contents = await readArchiveEntries(Readable.from([bytes]), compilerArchiveRules.build);

    expect(contents.success ? contents.value.siblingLinks.map((link) => link.targetPath) : null).toEqual([
      `std/${targetName}`,
    ]);
  });
});
