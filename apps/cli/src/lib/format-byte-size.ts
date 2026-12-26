import { formatCount } from './format-count.ts';

const UNIT_STEP = 1000;

const largeUnits = ['kB', 'MB', 'GB', 'TB'] as const;

// A size as a person reads it, such as 812 bytes, 1.2 kB, or 34 MB, in steps of 1,000 as macOS and the disks count.
export const formatByteSize = (sizeBytes: number): string =>
{
  let size = sizeBytes;
  let unit: string | null = null;

  for (const largerUnit of largeUnits)
  {
    // What rounds to 1,000 reads as 1 of the next unit.
    if (Math.round(size) < UNIT_STEP)
    {
      break;
    }

    size /= UNIT_STEP;
    unit = largerUnit;
  }

  if (unit === null)
  {
    return formatCount(sizeBytes, 'byte', 'bytes');
  }

  return `${size < 9.95 ? size.toFixed(1) : String(Math.round(size))} ${unit}`;
};
