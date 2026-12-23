import { expect, it } from 'vitest';

import { buildCargoIndex } from './cargo-index.ts';
import { packageNameSchema } from './names.ts';
import { rangeSchema, versionSchema } from './versions.ts';

const release = {
  version: versionSchema.parse('1.0.0'),
  state: 'published' as const,
  publishedAt: new Date(0).toISOString(),
  dependencies: { other: rangeSchema.parse('^2.1.0') },
  license: 'MIT',
  yank: null,
};
const name = packageNameSchema.parse('abc__def');
const sha256 = 'a'.repeat(64);
const input = {
  document: { name, versions: [release] },
  owners: [{ login: 'alice', id: 1 }],
  now: 72 * 3600000,
  origin: 'https://example.org',
  available: () => true,
  archive: () => ({ sha256, size: 123 }),
};

it('writes the first eligible version in schema order', () =>
{
  expect(buildCargoIndex({ ...input, now: input.now - 1 }).text).toBe('');
  expect(buildCargoIndex({ ...input, document: { name, versions: [{ ...release, state: 'unpublished' }] } }).text).toBe(
    '',
  );
  expect(buildCargoIndex(input).text).toBe(`{"t":"owners","github":[{"id":1,"login":"alice"}]}
{"t":"version","vers":"1.0.0","url":"https://example.org/index/archives/abc__def/abc__def-1.0.0.zip","sha256":"${sha256}","size":123,"crates":["abc__def"],"requires":{"other":"2.1.0"},"license":"MIT"}
`);
});
it('appends changes without rebuilding old archives', () =>
{
  const previous = buildCargoIndex(input).text;
  const changed = {
    ...input,
    previous,
    archive: (): never =>
    {
      throw new Error('rebuilt');
    },
    document: { name, versions: [{ ...release, yank: { message: 'broken', yankedAt: release.publishedAt } }] },
  };
  const yanked = buildCargoIndex(changed).text;
  expect(yanked).toBe(previous + '{"t":"yank","vers":"1.0.0","reason":"broken"}\n');
  expect(buildCargoIndex({ ...changed, previous: yanked }).text).toBe(yanked);
  expect(buildCargoIndex({ ...input, previous: yanked }).text).toBe(yanked + '{"t":"unyank","vers":"1.0.0"}\n');
});
it('reports incompatible releases without losing the others', () =>
{
  const prerelease = { ...release, version: versionSchema.parse('2.0.0-rc.1') };
  const result = buildCargoIndex({ ...input, document: { name, versions: [prerelease, release] } });
  expect(result.text).toBe(buildCargoIndex(input).text);
  expect(result.omitted).toHaveLength(1);
  expect(buildCargoIndex({ ...input, available: () => false }).text).toBe('');
  const long = packageNameSchema.parse('verylongscope__verylongpackagename');
  expect(buildCargoIndex({ ...input, document: { name: long, versions: [release] } }).omitted).toEqual([long]);
});
it('keeps the previous file as a prefix after an owner change and another release', () =>
{
  const previous = buildCargoIndex(input).text;
  const next = { ...release, version: versionSchema.parse('1.0.1') };
  const result = buildCargoIndex({
    ...input,
    previous,
    owners: [{ id: 2, login: 'bob' }],
    document: { name, versions: [next, release] },
  });
  expect(result.text.startsWith(previous + '{"t":"owners","github":[{"id":2,"login":"bob"}]}\n')).toBe(true);
  expect(result.listed).toEqual(['1.0.0', '1.0.1']);
});
