import type { SourcePlace } from './checks.ts';
import type { PackageName } from './names.ts';

import { z } from 'zod';

import { declarationPlaceSchema } from './contracts-document.ts';
import { foreignLineSchema } from './foreign-text.ts';
import { packageNameSchema } from './names.ts';

// What a package may do to the machine, as the compiler lists its functions. The compiler names nothing narrower than any
// IO, and says nothing at all of the environment and of threads.

// any-io: files, the network, processes, everything. contract-io: IO within a clause Rattle names `io`, whose text does
// not say reliably which. foreign-code: a function whose body does not stand in the Rattle sources of the package.
export const capabilitySchema = z.enum(['any-io', 'contract-io', 'foreign-code']);

export type Capability = z.infer<typeof capabilitySchema>;

const capabilityFunctionSchema = z.object({
  // As the compiler names it.
  path: foreignLineSchema,
  place: declarationPlaceSchema,
});

export type CapabilityFunction = z.infer<typeof capabilityFunctionSchema>;

const capabilityUseSchema = z.object({
  capability: capabilitySchema,
  functions: z.array(capabilityFunctionSchema).min(1),
});

// What the compiler read of one package, whatever is proved of it. A macro of a package below writes functions into this
// one, so a reading holds only together with the sources of everything below.
export const capabilityReadingSchema = z.object({
  // At most one per capability, and none for a capability without a function.
  uses: z.array(capabilityUseSchema),
  // False where a clause a function inherits could not be read, which may be one on its IO.
  isComplete: z.boolean(),
});

export type CapabilityReading = z.infer<typeof capabilityReadingSchema>;

// The part of a function a reading takes, public or private.
export type ReadableFunction = {
  // As the compiler names it, such as geometry::Point::scale; no other function of the project has it.
  path: string;
  place: SourcePlace;
  // What its marks, the default of its crate, and its clauses say of its IO: any for one that may do any, contract for
  // one with a clause on it. Nothing but a proof holds a function to it, and nothing says it of a foreign one.
  io: 'any' | 'contract' | 'none';
  // Whether its body stands outside the Rattle sources of its package: in another language, in Rattle that is linked
  // in, or in a place its adapter does not know.
  isForeignCode: boolean;
  // False where a clause it inherits could not be read, so its contract is not whole.
  isComplete: boolean;
};

// Where several hold, the first of this order is the one named.
export const unknownCapabilityReasonSchema = z.enum(['not-read', 'foreign-code', 'incomplete-contract', 'not-proved']);

export type UnknownCapabilityReason = z.infer<typeof unknownCapabilityReasonSchema>;

export const capabilityFindingPresentSchema = capabilityUseSchema.extend({ state: z.literal('present') });

type CapabilityFindingPresent = z.infer<typeof capabilityFindingPresentSchema>;

export const capabilityFindingAbsentSchema = z.object({ capability: capabilitySchema, state: z.literal('absent') });

type CapabilityFindingAbsent = z.infer<typeof capabilityFindingAbsentSchema>;

export const capabilityFindingUnknownSchema = z.object({
  capability: capabilitySchema,
  state: z.literal('unknown'),
  reason: unknownCapabilityReasonSchema,
});

type CapabilityFindingUnknown = z.infer<typeof capabilityFindingUnknownSchema>;

export type CapabilityFinding = CapabilityFindingPresent | CapabilityFindingAbsent | CapabilityFindingUnknown;

export type StatedCapability = Pick<CapabilityFinding, 'capability' | 'state'>;

const inheritedFieldsSchema = z.object({
  capability: capabilitySchema,
  // Those the state comes from.
  packages: z.array(packageNameSchema).min(1),
});

export const inheritedCapabilityPresentSchema = inheritedFieldsSchema.extend({ state: z.literal('present') });

type InheritedCapabilityPresent = z.infer<typeof inheritedCapabilityPresentSchema>;

export const inheritedCapabilityUnknownSchema = inheritedFieldsSchema.extend({ state: z.literal('unknown') });

type InheritedCapabilityUnknown = z.infer<typeof inheritedCapabilityUnknownSchema>;

export type InheritedCapability = InheritedCapabilityPresent | InheritedCapabilityUnknown | CapabilityFindingAbsent;

type CapabilityGainPresent = CapabilityFindingPresent & {
  before: 'absent' | 'unknown';
};

type CapabilityGainUnknown = {
  capability: Capability;
  state: 'unknown';
  before: 'absent';
  reason: Exclude<UnknownCapabilityReason, 'not-read' | 'foreign-code'>;
};

export type CapabilityGain = CapabilityGainPresent | CapabilityGainUnknown;

const hasCapability = (readableFunction: ReadableFunction, capability: Capability): boolean =>
{
  switch (capability)
  {
    case 'any-io':
      return readableFunction.io === 'any';
    case 'contract-io':
      return readableFunction.io === 'contract';
    case 'foreign-code':
      return readableFunction.isForeignCode;
  }
};

// Raise it with each change after which the same sources give another reading, here or in what an adapter reads into a
// ReadableFunction, so no kept one answers any more.
export const CAPABILITY_READING_RULE_VERSION = 1;

// From every function of one package.
export const buildCapabilityReading = (functions: ReadableFunction[]): CapabilityReading =>
{
  return {
    uses: capabilitySchema.options.flatMap((capability) =>
    {
      const users = functions.filter((readableFunction) => hasCapability(readableFunction, capability));

      return users.length === 0
        ? []
        : [{ capability: capability, functions: users.map((user) => capabilityFunctionSchema.parse(user)) }];
    }),
    isComplete: functions.every((readableFunction) => readableFunction.isComplete),
  };
};

const findFunctions = (reading: CapabilityReading | null, capability: Capability): CapabilityFunction[] =>
{
  return reading?.uses.find((use) => use.capability === capability)?.functions ?? [];
};

export type ReadPackage = {
  // null for a package nobody read. A reading kept under another CAPABILITY_READING_RULE_VERSION is none: it cannot name
  // a capability that rule did not know, which would then read as absent.
  reading: CapabilityReading | null;
  // Whether a proof accepted the very sources of the reading, with its compiler and the versions below.
  isProved: boolean;
};

// Only a proof refuses an unmarked function that does IO, and no proof looks into foreign code, so without the one and
// with the other an unmarked package says nothing about its IO. The compiler itself names each foreign function.
const findUnknownReason = (readPackage: ReadPackage, capability: Capability): UnknownCapabilityReason | null =>
{
  if (readPackage.reading === null)
  {
    return 'not-read';
  }

  if (capability === 'foreign-code')
  {
    return null;
  }

  if (findFunctions(readPackage.reading, 'foreign-code').length > 0)
  {
    return 'foreign-code';
  }

  if (!readPackage.reading.isComplete)
  {
    return 'incomplete-contract';
  }

  return readPackage.isProved ? null : 'not-proved';
};

// One finding for each capability, in one order.
export const computePackageCapabilities = (readPackage: ReadPackage): CapabilityFinding[] =>
{
  return capabilitySchema.options.map((capability): CapabilityFinding =>
  {
    const functions = findFunctions(readPackage.reading, capability);

    if (functions.length > 0)
    {
      return { capability: capability, state: 'present', functions: functions };
    }

    const reason = findUnknownReason(readPackage, capability);

    return reason === null
      ? { capability: capability, state: 'absent' }
      : { capability: capability, state: 'unknown', reason: reason };
  });
};

const findState = (findings: CapabilityFinding[], capability: Capability): CapabilityFinding['state'] | null =>
{
  return findings.find((finding) => finding.capability === capability)?.state ?? null;
};

type PackageCapabilities = {
  name: PackageName;
  capabilities: CapabilityFinding[];
};

export const listPackagesInState = (packages: PackageCapabilities[], stated: StatedCapability): PackageName[] =>
{
  return packages
    .filter((entry) => findState(entry.capabilities, stated.capability) === stated.state)
    .map((entry) => entry.name);
};

// What a package gets through its dependencies, from the findings of every package below it. One that is present
// somewhere outweighs one that is unknown elsewhere.
export const computeInheritedCapabilities = (below: PackageCapabilities[]): InheritedCapability[] =>
{
  return capabilitySchema.options.map((capability): InheritedCapability =>
  {
    for (const state of ['present', 'unknown'] as const)
    {
      const packages = listPackagesInState(below, { capability: capability, state: state });

      if (packages.length > 0)
      {
        return { capability: capability, state: state, packages: packages };
      }
    }

    return { capability: capability, state: 'absent' };
  });
};

// What a package that was read may do beyond what it could before. before is null for a package the project did not hold,
// of which each capability counts as absent.
export const listCapabilityGains = (
  before: CapabilityFinding[] | null,
  after: CapabilityFinding[],
): CapabilityGain[] =>
{
  const mayDoAnyIo = [before ?? [], after].some((findings) => findState(findings, 'any-io') === 'present');

  return after.flatMap((finding): CapabilityGain[] =>
  {
    const stateBefore = (before === null ? null : findState(before, finding.capability)) ?? 'absent';

    // Any IO holds the IO of every contract.
    if (finding.state === 'absent' || stateBefore === 'present' || (finding.capability === 'contract-io' && mayDoAnyIo))
    {
      return [];
    }

    if (finding.state === 'present')
    {
      return [{ ...finding, before: stateBefore }];
    }

    // The foreign code that makes a capability unknown is a gain itself.
    if (stateBefore === 'unknown' || finding.reason === 'not-read' || finding.reason === 'foreign-code')
    {
      return [];
    }

    return [{ capability: finding.capability, state: 'unknown', before: stateBefore, reason: finding.reason }];
  });
};
