import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { buildCargoIndex, isCargoRelease } from '@rattlebell/contract/cargo-index';
import type { CargoOwner } from '@rattlebell/contract/cargo-index';
import type { IndexVersion } from '@rattlebell/contract/index-document';
import { packageNameSchema } from '@rattlebell/contract/names';
import { cargoIndexOrigin, cargoIndexRoutes } from '@rattlebell/contract/routes/cargo-index';

import type { CargoZip } from './cargo-archive.ts';

export type FolderRelease = Pick<IndexVersion, 'state' | 'publishedAt' | 'yank'> & { zip: CargoZip; };

const reserved = ['rattle', 'cargo', 'antt'];
const confusableKey = (name: string): string =>
  name.replaceAll('__', '_').replaceAll('0', 'o').replaceAll('1', 'l').replaceAll('rn', 'm');

// A fresh snapshot for local use. A live registry keeps the previous records instead.
export const writeCargoFolder = async (params: {
  folder: string;
  origin: string;
  now: number;
  packages: { owners: CargoOwner[]; releases: FolderRelease[]; }[];
}): Promise<string[]> =>
{
  const origin = new URL(cargoIndexOrigin(params.origin));
  const available = new Set<string>();
  const seen = new Set<string>();
  const omitted: string[] = [];
  const keys = new Set(reserved.map(confusableKey));
  const collisions = new Set<string>();
  const candidates = params.packages.map(({ owners, releases }) =>
  {
    const name = releases[0]?.zip.manifest.name;

    if (!name || seen.has(name))
    {
      throw new Error('Expected one group per package.');
    }
    seen.add(name);
    packageNameSchema.parse(name);
    for (const { zip } of releases)
    {
      if (zip.size !== zip.bytes.length || createHash('sha256').update(zip.bytes).digest('hex') !== zip.sha256)
      {
        throw new Error('Archive digest or size mismatch.');
      }
    }
    const archives = new Map(releases.map(({ zip }) => [zip.manifest.version, zip]));
    if (archives.size !== releases.length || releases.some(({ zip }) => zip.manifest.name !== name))
    {
      throw new Error(`Invalid release group for ${name}`);
    }
    const versions = releases.map(({ zip, state, publishedAt, yank }) => ({
      ...zip.manifest,
      state,
      publishedAt,
      yank,
    }));
    const eligible = versions.filter((version) =>
    {
      if (isCargoRelease(version, params.now))
      {
        return true;
      }
      omitted.push(
        `${name}@${version.version}: ${version.state === 'unpublished' ? 'unpublished' : 'under 72 hours old'}`,
      );
      return false;
    });
    const key = confusableKey(name);
    if (eligible.length)
    {
      if (keys.has(key))
      {
        collisions.add(key);
      }
      keys.add(key);
    }
    return { owners, name, archives, versions: eligible, key };
  });
  const groups = candidates.filter(({ name, key, versions }) =>
  {
    if (!versions.length)
    {
      return false;
    }
    if (!collisions.has(key))
    {
      return true;
    }
    omitted.push(`${name}: confusable name`);
    return false;
  });
  const render = ({ name, owners, versions, archives }: typeof groups[number]) =>
  {
    const file = buildCargoIndex({
      document: { name, versions },
      owners,
      origin: origin.origin,
      now: params.now,
      available: (dependency, version) => available.has(dependency + '@' + version),
      archive: ({ version }) =>
      {
        const zip = archives.get(version);
        if (!zip)
        {
          throw new Error('Missing archive.');
        }

        return zip;
      },
    });
    return file;
  };
  // A minimum may itself depend on another minimum. Stop when no new version qualifies.
  let count;
  do
  {
    count = available.size;
    for (const group of groups)
    {
      const file = render(group);
      for (const version of group.versions)
      {
        if (!version.yank && file.listed.includes(version.version))
        {
          available.add(group.name + '@' + version.version);
        }
      }
    }
  }
  while (count !== available.size);
  await mkdir(params.folder);
  const write = async (route: string, data: string | Uint8Array): Promise<void> =>
  {
    const path = join(params.folder, route.slice('/index/'.length));
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, data, { flag: 'wx' });
  };
  await write(cargoIndexRoutes.config.path, cargoIndexRoutes.config.text);
  await write('/index/hosts.txt', origin.hostname + '\n');
  await write('/index/reserved.txt', reserved.join('\n') + '\n');

  for (const group of groups)
  {
    const file = render(group);
    omitted.push(...file.omitted);
    if (!file.text)
    {
      continue;
    }
    await write(cargoIndexRoutes.records.path(group.name), file.text);
    for (const zip of group.archives.values())
    {
      if (file.listed.includes(zip.manifest.version))
      {
        await write(cargoIndexRoutes.archive.path(group.name, zip.manifest.version), zip.bytes);
      }
    }
  }
  return omitted;
};
