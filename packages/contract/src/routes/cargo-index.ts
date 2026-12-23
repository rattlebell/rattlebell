import type { PackageName } from '../names.ts';
import type { Version } from '../versions.ts';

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
