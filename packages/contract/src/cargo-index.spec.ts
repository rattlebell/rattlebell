import { describe, expect, it } from 'vitest';

import type { CargoArchive } from './cargo-index.ts';
import type { Version } from './versions.ts';

import {
  buildCargoIndexPath,
  buildCargoIndexText,
  cargoArchiveSchema,
  cargoIndexConfig,
  cargoIndexOriginSchema,
  parseCargoIndexPath,
} from './cargo-index.ts';
import { buildSpecAnthropicCompiler, buildSpecFoundationCompiler } from './compilers.fixtures.ts';
import { packageNameSchema } from './names.ts';
import { buildSpecVersionEntry } from './package-document.fixtures.ts';
import { packageDocumentSchema } from './package-document.ts';
import { versionSchema } from './versions.ts';

const archive = cargoArchiveSchema.parse({
  integrity: 'sha256-QjmWZPf5/iM6T/dqIXiEgIzJ3a9LYGdq67Nswew/3Ho=',
  sizeBytes: 48_211,
  requires: { json: '1.4.0', acme__ascii: '0.2.0' },
});

describe('buildCargoIndexText', () =>
{
  const compiler = buildSpecFoundationCompiler();
  const olderCompiler = buildSpecFoundationCompiler('0.1.0-preview.2');

  const acceptedCheck = {
    compiler: compiler,
    state: 'accepted',
    acceptedCombinations: [{}],
    proofSystem: { name: 'cargo-rattle', methodVersion: 1 },
  };

  // Accepted, unless the fields give other checks.
  const buildSpecEntry = (version: string, fields: object = {}): object =>
  {
    return buildSpecVersionEntry(version, { checks: [acceptedCheck], ...fields });
  };

  // With an archive for each version, unless the archives are given.
  const buildSpecText = (params: {
    entries: object[];
    name?: string;
    archives?: ReadonlyMap<Version, CargoArchive>;
  }): string | null =>
  {
    const document = packageDocumentSchema.parse({
      name: params.name ?? 'acme__http',
      owner: 'acme',
      versions: params.entries,
    });

    return buildCargoIndexText({
      document: document,
      archives: params.archives ?? new Map(document.versions.map((entry) => [entry.version, archive])),
      origin: cargoIndexOriginSchema.parse('https://rattlebell.com'),
    });
  };

  const listSpecRecords = (entries: object[]): unknown[] =>
  {
    const lines = (buildSpecText({ entries: entries }) ?? '').split('\n').filter((line) => line !== '');

    return lines.map((line): unknown => JSON.parse(line));
  };

  const versionLine =
    '{"t":"version","vers":"1.2.0","url":"https://rattlebell.com/registry/cargo-archives/acme__http/1.2.0.zip","sha256":"42399664f7f9fe233a4ff76a217884808cc9ddaf4b60676aebb36cc1ec3fdc7a","size":48211,"crates":["acme__http"],"requires":{"acme__ascii":"0.2.0","json":"1.4.0"},"license":"Apache-2.0 OR MIT","rattlebell_check":{"state":"accepted","compiler":{"distribution":"rattle-foundation","version":"0.1.0-preview.3","commit":"5e4eded2ac5599c3f13a62d70219694c4853e85e"},"proof_system":{"name":"cargo-rattle","method_version":1}}}\n';

  it('writes the record of an accepted version', () =>
  {
    expect(buildSpecText({ entries: [buildSpecEntry('1.2.0')] })).toBe(versionLine);
  });

  it('writes the yank of a version right after it', () =>
  {
    const yank = { message: 'unsound contract of parse', yankedAt: '2026-02-01T00:00:00.000Z' };

    expect(buildSpecText({ entries: [buildSpecEntry('1.2.0', { yank: yank })] })).toBe(
      `${versionLine}{"t":"yank","vers":"1.2.0","reason":"unsound contract of parse"}\n`,
    );
  });

  it('lists the oldest version first, by precedence', () =>
  {
    const entries = ['1.10.0', '0.3.0', '1.9.0'].map((version) => buildSpecEntry(version));

    expect(listSpecRecords(entries)).toMatchObject([{ vers: '0.3.0' }, { vers: '1.9.0' }, { vers: '1.10.0' }]);
  });

  it.each([
    { case: 'refused', fields: { checks: [{ compiler: compiler, state: 'refused' }] } },
    { case: 'uncheckable', fields: { checks: [{ compiler: compiler, state: 'uncheckable' }] } },
    { case: 'undecided', fields: { checks: [{ compiler: compiler, state: 'undecided' }] } },
    { case: 'pending', fields: { checks: [{ compiler: compiler, state: 'pending' }] } },
    { case: 'without a check', fields: { checks: [] } },
    { case: 'unpublished', fields: { state: 'unpublished' } },
    {
      case: 'accepted with a compiler of another distribution alone',
      fields: { checks: [{ ...acceptedCheck, compiler: buildSpecAnthropicCompiler() }] },
    },
    {
      case: 'refused with a newer compiler',
      fields: { checks: [{ compiler: compiler, state: 'refused' }, { ...acceptedCheck, compiler: olderCompiler }] },
    },
    { case: 'a prerelease', fields: { version: '1.2.0-rc.1' } },
    { case: 'of a number with ten digits', fields: { version: '1.2.1234567890' } },
  ])('leaves out a version that is $case', (testCase) =>
  {
    const entries = [buildSpecEntry('1.2.0', testCase.fields), buildSpecEntry('1.3.0')];

    expect(listSpecRecords(entries)).toMatchObject([{ vers: '1.3.0' }]);
  });

  it('names the older compiler that accepted a version while the check with a newer one is pending', () =>
  {
    const checks = [{ compiler: compiler, state: 'pending' }, { ...acceptedCheck, compiler: olderCompiler }];

    expect(listSpecRecords([buildSpecEntry('1.2.0', { checks: checks })])).toMatchObject([
      { rattlebell_check: { compiler: { version: '0.1.0-preview.2' } } },
    ]);
  });

  it('lists a version whose check names no proof system', () =>
  {
    const checks = [{ ...acceptedCheck, proofSystem: undefined }];

    expect(listSpecRecords([buildSpecEntry('1.2.0', { checks: checks })])).toMatchObject([
      { rattlebell_check: { state: 'accepted', proof_system: null } },
    ]);
  });

  it('answers null when the registry holds no archive of an accepted version', () =>
  {
    expect(buildSpecText({ entries: [buildSpecEntry('1.2.0')], archives: new Map() })).toBeNull();
  });

  it.each(['ab', 'rattle', 'cargo', 'antt', 'con', 'com1', `acme__${'a'.repeat(59)}`])(
    'answers null for the package %s, which the format cannot name',
    (name) =>
    {
      expect(buildSpecText({ entries: [buildSpecEntry('1.2.0')], name: name })).toBeNull();
    },
  );

  it.each(['abc', 'conn', `acme__${'a'.repeat(58)}`])('names the package %s', (name) =>
  {
    expect(buildSpecText({ entries: [buildSpecEntry('1.2.0')], name: name })).toContain(`"crates":["${name}"]`);
  });

  const buildSpecTextWithCrates = (internalCrateNames: string[]): string | null =>
  {
    const archiveWithCrates = cargoArchiveSchema.parse({ ...archive, internalCrateNames: internalCrateNames });

    return buildSpecText({
      entries: [buildSpecEntry('1.2.0')],
      archives: new Map([[versionSchema.parse('1.2.0'), archiveWithCrates]]),
    });
  };

  it('names the internal crates of a version after its main crate, in the order cargo-rattle takes', () =>
  {
    expect(buildSpecTextWithCrates(['acme__http___wire', 'acme__http___codec', 'acme__http___2d'])).toContain(
      '"crates":["acme__http","acme__http___2d","acme__http___codec","acme__http___wire"]',
    );
  });

  it('leaves out a version whose archive names an internal crate of another package', () =>
  {
    expect(buildSpecTextWithCrates(['acme__http___codec', 'acme__json___codec'])).toBeNull();
  });

  it.each([
    { case: 'keeps letters of any script, signs, and emoji', message: 'größe ≠ 0, 壊れた 🧨', isKept: true },
    { case: 'keeps 280 characters', message: '🧨'.repeat(280), isKept: true },
    { case: 'replaces 281 characters', message: 'a'.repeat(281), isKept: false },
    { case: 'replaces one that begins with a space', message: ' broken', isKept: false },
    { case: 'replaces one that ends with a space', message: 'broken ', isKept: false },
    { case: 'replaces a single space', message: ' ', isKept: false },
    { case: 'replaces one with a joiner', message: `a${String.fromCodePoint(0x200D)}b`, isKept: false },
    { case: 'replaces one with a no-break space', message: `a${String.fromCodePoint(0xA0)}b`, isKept: false },
    { case: 'replaces one with a blank Braille cell', message: `a${String.fromCodePoint(0x2800)}b`, isKept: false },
  ])('$case as the reason of a yank', (testCase) =>
  {
    const yank = { message: testCase.message, yankedAt: '2026-02-01T00:00:00.000Z' };

    expect(listSpecRecords([buildSpecEntry('1.2.0', { yank: yank })])[1]).toEqual({
      t: 'yank',
      vers: '1.2.0',
      reason: testCase.isKept ? testCase.message : 'Yanked by the publisher',
    });
  });
});

describe('cargoArchiveSchema', () =>
{
  it.each([
    { case: 'over 32 MiB', fields: { sizeBytes: 32 * 1024 * 1024 + 1 } },
    { case: 'that requires a prerelease', fields: { requires: { json: '1.0.0-rc.1' } } },
    { case: 'that requires a package the format cannot name', fields: { requires: { con: '1.0.0' } } },
    {
      case: 'with an internal crate of 65 characters',
      fields: { internalCrateNames: [`acme__http___${'a'.repeat(52)}`] },
    },
    { case: 'with a package as an internal crate', fields: { internalCrateNames: ['acme__http'] } },
    {
      case: 'with one internal crate twice',
      fields: { internalCrateNames: ['acme__http___codec', 'acme__http___codec'] },
    },
  ])('refuses an archive $case', (testCase) =>
  {
    expect(cargoArchiveSchema.safeParse({ ...archive, ...testCase.fields }).success).toBe(false);
  });

  it('takes an internal crate of 64 characters', () =>
  {
    const internalCrateNames = [`acme__http___${'a'.repeat(51)}`];

    expect(cargoArchiveSchema.parse({ ...archive, internalCrateNames: internalCrateNames })).toMatchObject({
      internalCrateNames: internalCrateNames,
    });
  });
});

describe('cargoIndexOriginSchema', () =>
{
  it.each([
    'http://rattlebell.com',
    'https://localhost',
    'https://127.0.0.1',
    'https://EXAMPLE.com',
    'https://rattlebell.com:8443',
    'https://user@rattlebell.com',
    'https://rattlebell.com/',
    'https://rattlebell.com?a=b',
  ])('refuses %s', (text) =>
  {
    expect(cargoIndexOriginSchema.safeParse(text).success).toBe(false);
  });
});

describe('parseCargoIndexPath', () =>
{
  it.each([
    { name: 'acme__http', path: '/index/packages/ac/acme__http.json' },
    { name: 'a', path: '/index/packages/a/a.json' },
  ])('takes back the name $name from its path', (testCase) =>
  {
    const name = packageNameSchema.parse(testCase.name);

    expect(buildCargoIndexPath(name)).toBe(testCase.path);
    expect(parseCargoIndexPath(testCase.path)).toBe(name);
  });

  it.each([
    cargoIndexConfig.path,
    '/index/packages/ht/acme__http.json',
    '/index/packages/ac/acme__http',
    '/index/packages/ac/acme__http.json.json',
    '/index/packages/ac/acme__http.json/',
    '/index/packages/acme__http.json',
    '/index/packages/AC/ACME__http.json',
    '/packages/ac/acme__http.json',
    '/index/',
    '',
  ])('answers null for %j, which no name builds', (path) =>
  {
    expect(parseCargoIndexPath(path)).toBeNull();
  });
});
