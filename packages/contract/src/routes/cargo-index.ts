import type { PackageName } from '../names.ts';
import type { Version } from '../versions.ts';

export const cargoIndexMissing = { status: 404, body: '' } as const;

export const cargoIndexOrigin = (address: string): string =>
{
  const url = new URL(address);
  const labels = url.hostname.split('.');
  if (
    url.protocol !== 'https:' || url.port || url.username || url.password || url.hostname.length > 253
    || labels.length < 2 || !(/^[a-z]/u.test(labels.at(-1) ?? ''))
    || labels.some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(label))
  )
  {
    throw new Error('Expected an HTTPS domain.');
  }
  return url.origin;
};

// GET returns these bytes or an empty 404, including for a wrong shard. Never fall through to the site.
export const cargoIndexRoutes = {
  config: { path: '/index/config.json', contentType: 'application/json', text: '{"schema":1}\n' },
  records: {
    path: (name: PackageName) => `/index/packages/${name.slice(0, 2)}/${name}.json`,
    contentType: 'application/x-ndjson',
  },
  archive: {
    path: (name: PackageName, version: Version) => `/index/archives/${name}/${name}-${version}.zip`,
    contentType: 'application/zip',
  },
};
