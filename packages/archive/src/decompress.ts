import type { Transform } from 'node:stream';
// By the default export, since a Node.js without zstd refuses to load a file that imports createZstdDecompress by name,
// and bell could not say there which Node.js it needs.
import zlib from 'node:zlib';

export type ArchiveCompression = 'gzip' | 'zstd';

export const createArchiveDecompressor = (compression: ArchiveCompression): Transform =>
{
  switch (compression)
  {
    case 'gzip':
      return zlib.createGunzip();
    case 'zstd':
      return zlib.createZstdDecompress();
  }
};
