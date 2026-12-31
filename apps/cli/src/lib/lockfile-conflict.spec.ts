import { describe, expect, it } from 'vitest';

import { buildLockfileDocument } from '@rattlebell/contract/lockfile';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { buildSpecRegistryEntry, specAppLockfile, specAppMacLockfile } from '../testing/project-crates.ts';
import { mergeLockfileConflict } from './lockfile-conflict.ts';

const file = 'rattlebell.lock';
const entry = buildSpecRegistryEntry([], '1.0.0');
const other = buildSpecRegistryEntry([], '1.4.0');
const lock = (value: unknown): string => JSON.stringify({ formatVersion: 2, packages: { json: value } });

const conflict = (ours: string, theirs: string, base?: string): string =>
{
  return [
    '<<<<<<< HEAD',
    ours,
    ...base === undefined ? [] : ['||||||| ancestor', base],
    '=======',
    theirs,
    '>>>>>>> other',
  ].join('\n');
};

describe('mergeLockfileConflict', () =>
{
  it('joins complete sides across several hunks, CRLF and a byte order mark', () =>
  {
    const text = [
      '\uFEFF{"formatVersion":2,"packages":{',
      conflict(`"geometry":${JSON.stringify(entry)},`, `"shapes":${JSON.stringify(other)},`),
      `"json":${JSON.stringify(entry)},`,
      conflict(`"lines":${JSON.stringify(other)}`, `"curve":${JSON.stringify(entry)}`),
      '}}',
    ].join('\n').replaceAll('\n', '\r\n');

    expect(getSpecValue(mergeLockfileConflict(file, text))).toEqual({
      packages: { geometry: entry, shapes: other, json: entry, lines: other, curve: entry },
    });
  });

  it('keeps both toolchains when the branches agree', () =>
  {
    const text = JSON.stringify(buildLockfileDocument(specAppMacLockfile));

    expect(getSpecValue(mergeLockfileConflict(file, conflict(text, text)))).toEqual(specAppMacLockfile);
  });

  it('can take independent additions when git merge-file --zdiff3 trims shared lines from the base', () =>
  {
    const text = [
      '{"formatVersion":2,',
      '"packages": {',
      '<<<<<<< ours',
      '"one": {"source":"path","path":"one",',
      '||||||| base',
      '"packages": {}',
      '=======',
      '"two": {"source":"path","path":"two",',
      '>>>>>>> theirs',
      '"dependencies": []}',
      '}}',
    ].join('\n');

    expect(getSpecValue(mergeLockfileConflict(file, text)).packages).toEqual({
      one: { source: 'path', path: 'one', dependencies: [] },
      two: { source: 'path', path: 'two', dependencies: [] },
    });
  });

  it.each([true, false])('takes a single change from a diff3 base, ours changed %s', (oursChanged) =>
  {
    const ours = lock(oursChanged ? other : entry);
    const theirs = lock(oursChanged ? entry : other);

    expect(getSpecValue(mergeLockfileConflict(file, conflict(ours, theirs, lock(entry))))).toEqual({
      packages: { json: other },
    });
  });

  it('names the toolchains as what differs where one side alone has the one for a Mac', () =>
  {
    const ours = JSON.stringify(buildLockfileDocument(specAppLockfile));
    const theirs = JSON.stringify(buildLockfileDocument(specAppMacLockfile));

    expect(getSpecError(mergeLockfileConflict(file, conflict(ours, theirs))).message).toBe(
      'bell cannot settle the merge conflict in rattlebell.lock. The two sides differ in more than their packages, such as in toolchains or overrides.',
    );
  });

  it.each([
    conflict(lock(entry), lock(other)),
    conflict(lock(entry), lock(other), lock(buildSpecRegistryEntry([], '1.2.0'))),
    conflict(lock(entry), lock({ ...entry, integrity: `sha256-${'B'.repeat(43)}=` }), lock(entry)),
    conflict(lock(entry), lock({ source: 'path', path: './json', dependencies: [] }), lock(entry)),
  ])('names the disputed package and leaves the decision to the person %#', (text) =>
  {
    const error = getSpecError(mergeLockfileConflict(file, text));

    expect(error.code).toBe('invalid-lockfile');
    expect(error.message).toContain('lock json differently');
    expect(error.fix).toContain('by hand');
  });

  it.each([
    conflict(lock(entry), '{"formatVersion":2,"packages":{},"overrides":{"json":"1.0.0"}}'),
    conflict(lock(entry), '{"formatVersion":1,"packages":{}}'),
    conflict(lock(entry), '{"formatVersion":2,"packages":{},"packages":{}}'),
    conflict(lock(entry), '{'),
    conflict(lock(entry), lock(other), '{'),
    conflict(lock(entry), conflict(lock(entry), lock(entry))),
    conflict(lock(entry), lock(entry)).replace('=======', '======= stray'),
    conflict(lock(entry), lock(entry)).replace('>>>>>>> other', ''),
    conflict(lock(entry), lock(entry)) + '\n=======',
    '<<<<<<< HEAD\n>>>>>>> other',
  ])('refuses different settings, invalid files and malformed markers %#', (text) =>
  {
    expect(getSpecError(mergeLockfileConflict(file, text)).code).toBe('invalid-lockfile');
  });
});
