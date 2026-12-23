import { readdir } from 'node:fs/promises';
import { resolve } from 'node:path';

import { buildCargoArchive } from './cargo-archive.ts';
import { writeCargoFolder } from './cargo-folder.ts';
import { packPackageFolder } from './pack.ts';

const folder = process.argv[2];
if (!folder)
{
  throw new Error('Pass a new folder for the example index.');
}
const examples = new URL('../../../examples/', import.meta.url);
const packages = [];
for (const entry of await readdir(examples, { withFileTypes: true }))
{
  if (!entry.isDirectory())
  {
    continue;
  }
  const packed = await packPackageFolder(resolve(entry.parentPath, entry.name));
  if (!packed.success)
  {
    throw new Error(packed.error.message);
  }
  const zip = await buildCargoArchive(packed.value.bytes, '57318d650629bd6132e010705795f61ebf44e219');
  packages.push({
    owners: [{ id: 1, login: 'example' }],
    releases: [{ zip, state: 'published' as const, publishedAt: new Date(0).toISOString(), yank: null }],
  });
}
const omitted = await writeCargoFolder({ folder, origin: 'https://rattlebell.example', now: Date.now(), packages });
if (omitted.length)
{
  throw new Error(omitted.join('\n'));
}
