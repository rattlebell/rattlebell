import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { packageNameSchema } from '@rattlebell/contract/names';
import { afterEach, expect, it } from 'vitest';

import { createTemporaryFolder, removeTemporaryFolders } from './archive.fixtures.ts';
import { buildCargoArchive } from './cargo-archive.ts';
import { writeCargoFolder } from './cargo-folder.ts';
import { packPackageFolder } from './pack.ts';

afterEach(removeTemporaryFolders);
const input = async () =>
{
  const folder = join(await createTemporaryFolder(), 'index');
  const packages = [];
  for (const suffix of ['app', 'shout', 'greeting'])
  {
    const source = fileURLToPath(new URL('../../../examples/bell_example_' + suffix + '/', import.meta.url));
    const packed = await packPackageFolder(source);
    if (!packed.success)
    {
      throw new Error(packed.error.message);
    }
    const zip = await buildCargoArchive(packed.value.bytes, 'a'.repeat(40));
    packages.push({
      owners: [{ id: 1, login: 'alice' }],
      releases: [{ zip, state: 'published' as const, publishedAt: new Date(0).toISOString(), yank: null }],
    });
  }
  return { folder, packages, origin: 'https://example.org', now: Date.now() };
};
it('writes all three packages in reverse dependency order without overwriting an index', async () =>
{
  const params = await input();
  expect(await writeCargoFolder(params)).toEqual([]);
  for (const group of params.packages)
  {
    for (const { zip } of group.releases)
    {
      const { name, version } = zip.manifest;
      expect(await readFile(join(params.folder, 'packages/be', name + '.json'), 'utf8')).toContain(zip.sha256);
      expect(await readFile(join(params.folder, 'archives', name, name + '-' + version + '.zip'))).toEqual(
        Buffer.from(zip.bytes),
      );
    }
  }
  await expect(writeCargoFolder(params)).rejects.toMatchObject({ code: 'EEXIST' });
});
it('omits the whole chain when the minimum is missing', async () =>
{
  const params = await input();
  params.packages.pop();
  expect(await writeCargoFolder(params)).toHaveLength(2);
  await expect(readFile(join(params.folder, 'packages/be/bell_example_app.json'))).rejects.toMatchObject({
    code: 'ENOENT',
  });
});
it('refuses invalid hosts and changed ZIP bytes before writing', async () =>
{
  const params = await input();
  await expect(writeCargoFolder({ ...params, origin: 'https://bad_host.example' })).rejects.toThrow('HTTPS domain');
  const zip = params.packages[0]?.releases[0]?.zip;
  if (!zip)
  {
    throw new Error('Missing fixture');
  }
  zip.bytes[0] = 0;
  await expect(writeCargoFolder(params)).rejects.toThrow('digest');
});
it('reports both sides of a collision and lookalikes of reserved names', async () =>
{
  const params = await input();
  const release = params.packages.at(-1)?.releases[0];
  if (!release)
  {
    throw new Error('Missing fixture');
  }
  for (const name of ['foo_bar', 'foo__bar', 'carg0'])
  {
    const zip = { ...release.zip, manifest: { ...release.zip.manifest, name: packageNameSchema.parse(name) } };
    params.packages.push({ owners: [{ id: 1, login: 'alice' }], releases: [{ ...release, zip }] });
  }
  expect(await writeCargoFolder(params)).toEqual([
    'foo_bar: confusable name',
    'foo__bar: confusable name',
    'carg0: confusable name',
  ]);
  expect(await readFile(join(params.folder, 'packages/be/bell_example_app.json'), 'utf8')).toContain('version');
});
it('keeps a yanked minimum downloadable while holding back its dependants', async () =>
{
  const params = await input();
  const packages = params.packages.map((group) => ({
    ...group,
    releases: group.releases.map((release) => ({
      ...release,
      yank: release.zip.manifest.name.endsWith('greeting')
        ? { message: 'broken', yankedAt: release.publishedAt }
        : null,
    })),
  }));
  expect(await writeCargoFolder({ ...params, packages })).toHaveLength(2);
  expect(await readFile(join(params.folder, 'packages/be/bell_example_greeting.json'), 'utf8')).toContain('"t":"yank"');
});
it('reports releases still in the unpublish window', async () =>
{
  expect(await writeCargoFolder({ ...await input(), now: 1 })).toHaveLength(3);
});
