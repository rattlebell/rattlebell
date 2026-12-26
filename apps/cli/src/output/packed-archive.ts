import type { Integrity } from '@rattlebell/contract/versions';

import type { RichText } from './blocks.ts';

import { formatByteSize } from '../lib/format-byte-size.ts';
import { formatCount } from '../lib/format-count.ts';
import { buildAside } from './blocks.ts';

const FACT_GAP = ' · ';

// The facts of a packed archive below the line that names it.
export const listArchiveLines = (archive: {
  // Left out where no file stands on the disk.
  fileName?: string;
  sizeBytes: number;
  integrity: Integrity;
  // Left out where the result does not hold them.
  entryPaths?: string[];
}): RichText[] =>
{
  const facts = [
    ...(archive.fileName === undefined ? [] : [archive.fileName]),
    formatByteSize(archive.sizeBytes),
    ...(archive.entryPaths === undefined ? [] : [formatCount(archive.entryPaths.length, 'file', 'files')]),
  ];

  return [facts.join(FACT_GAP), buildAside(archive.integrity)];
};
