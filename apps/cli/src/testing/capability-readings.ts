import type { Capability, CapabilityReading, ReadableFunction } from '@rattlebell/contract/capabilities';
import type { BellError } from '@rattlebell/contract/errors';

import type { PackageReadings } from '../resolve/capabilities/package-reads.ts';

import { buildCapabilityReading } from '@rattlebell/contract/capabilities';
import { packageNameSchema } from '@rattlebell/contract/names';

const functionFields: Record<Capability, Partial<ReadableFunction>> = {
  'any-io': { io: 'any' },
  'contract-io': { io: 'contract' },
  'foreign-code': { isForeignCode: true },
};

// Of one function with each capability named, in this order, a line apart.
export const buildSpecReading = (
  packageName: string,
  capabilities: Capability[] = [],
  isComplete: boolean = true,
): CapabilityReading =>
{
  const quietFunction: ReadableFunction = {
    path: `${packageName}::quiet`,
    place: { path: 'src/lib.rt', line: 1, column: 1 },
    io: 'none',
    isForeignCode: false,
    isComplete: isComplete,
  };

  return buildCapabilityReading([
    quietFunction,
    ...capabilities.map((capability, index): ReadableFunction =>
    {
      return {
        ...quietFunction,
        path: `${packageName}::reach_${index + 1}`,
        place: { path: 'src/net.rt', line: index + 2, column: 3 },
        ...functionFields[capability],
      };
    }),
  ]);
};

export const specUnreadError: BellError = {
  code: 'build-failed',
  message: 'The compiler ended early.',
  fix: 'Run `bell capabilities` again.',
};

export const buildSpecReadings = (readings: Record<string, CapabilityReading | BellError>): PackageReadings =>
{
  return new Map(
    Object.entries(readings).map(([name, reading]) =>
    {
      return [
        packageNameSchema.parse(name),
        'code' in reading ? { success: false, error: reading } : { success: true, value: reading },
      ] as const;
    }),
  );
};
