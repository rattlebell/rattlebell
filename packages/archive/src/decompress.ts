import type { Transform } from 'node:stream';
import { createGunzip, createZstdDecompress } from 'node:zlib';

export type ArchiveCompression = 'gzip' | 'zstd';

export const createArchiveDecompressor = (compression: ArchiveCompression): Transform =>
{
  switch (compression)
  {
    case 'gzip':
      return createGunzip();
    case 'zstd':
      return createZstdDecompress();
  }
};
