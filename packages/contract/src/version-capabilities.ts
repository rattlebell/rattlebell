import { z } from 'zod';

import type { Capability, CapabilityFinding, CapabilityReading, ReadPackage } from './capabilities.ts';
import type { CheckIdentity } from './checks.ts';
import type { VersionIdentity } from './version-identity.ts';

import {
  absentCapabilitySchema,
  capabilitySchema,
  computeInheritedCapabilities,
  computePackageCapabilities,
  inheritedCapabilityFoundSchema,
  listPackagesInState,
  presentCapabilitySchema,
  unknownCapabilityReasonSchema,
  unknownCapabilitySchema,
} from './capabilities.ts';
import { checkIdentitySchema, dependencyCombinationSchema } from './checks.ts';
import { compareCodeUnits } from './code-unit-order.ts';
import { foreignLineSchema } from './foreign-text.ts';
import { buildKnownValueSchema } from './known-values.ts';
import { VERSION_CAPABILITY_FUNCTION_MAX_COUNT } from './limits.ts';
import { packageNameSchema } from './names.ts';
import { toReportedName } from './reported-text.ts';
import { buildVersionReadingSchema } from './version-reading.ts';

// What one published version may do to the machine, as the registry says it. The states of a finding are closed: a new
// fact adds a reason or a field, never a state.

// null for a capability this reader does not know. It stays in the list, since one that is left out would read as none.
// For the same reason a list without a capability this reader knows is refused, so the registry names a new one before a
// client that knows it is released.
const buildFindingListSchema = <TFinding extends z.ZodType<{ capability: Capability; }>>(
  finding: TFinding,
): z.ZodType<(z.output<TFinding> | null)[], z.input<TFinding>[]> =>
{
  return z.array(buildKnownValueSchema({ value: finding, marker: z.object({ capability: capabilitySchema }) })).refine(
    (findings) =>
    {
      return capabilitySchema.options.every((capability) =>
      {
        return findings.filter((entry) => entry?.capability === capability).length === 1;
      });
    },
    'does not hold each capability once',
  );
};

const versionFindingSchema = z.discriminatedUnion('state', [
  // With the first functions, at most VERSION_CAPABILITY_FUNCTION_MAX_COUNT, each path cut as toReportedName cuts a name.
  presentCapabilitySchema.extend({
    // Of all functions, so never below the length of functions.
    functionCount: z.number().int().positive(),
  }),
  absentCapabilitySchema,
  unknownCapabilitySchema.extend({
    // null for a reason this reader does not know.
    reason: buildKnownValueSchema({ value: unknownCapabilityReasonSchema, marker: unknownCapabilityReasonSchema }),
  }),
]);

const inheritedVersionFindingSchema = z.discriminatedUnion('state', [
  inheritedCapabilityFoundSchema.extend({
    state: z.literal('present'),
    // Those it is unknown for, beside the ones that have it.
    unknownPackages: z.array(packageNameSchema),
  }),
  absentCapabilitySchema,
  inheritedCapabilityFoundSchema.extend({ state: z.literal('unknown') }),
]);

export const versionCapabilitiesSchema = buildVersionReadingSchema({
  ...checkIdentitySchema.shape,
  // The versions below it was read with. A macro of one of them writes functions into the version, so the answer holds
  // only together with them.
  dependencies: dependencyCombinationSchema,
  // By its own functions.
  own: buildFindingListSchema(versionFindingSchema),
  throughDependencies: buildFindingListSchema(inheritedVersionFindingSchema),
});

export type VersionCapabilities = z.infer<typeof versionCapabilitiesSchema>;

export type VersionCapabilitiesAvailable = Extract<VersionCapabilities, { state: 'available'; }>;

const limitFunctions = (finding: CapabilityFinding): z.infer<typeof versionFindingSchema> =>
{
  if (finding.state !== 'present')
  {
    return finding;
  }

  const listedFunctions = finding.functions.slice(0, VERSION_CAPABILITY_FUNCTION_MAX_COUNT);

  return {
    ...finding,
    functions: listedFunctions.map((listed) =>
    {
      return { path: foreignLineSchema.parse(toReportedName(listed.path)), place: listed.place };
    }),
    functionCount: finding.functions.length,
  };
};

// The answer for a version the compiler read.
export const buildVersionCapabilities = (params: {
  identity: CheckIdentity;
  own: ReadPackage & { reading: CapabilityReading; };
  // Every package below the version, direct or not, with the version it was read with.
  below: (VersionIdentity & ReadPackage)[];
}): VersionCapabilitiesAvailable =>
{
  const below = params.below
    .toSorted((left, right) => compareCodeUnits(left.name, right.name))
    .map((entry) => ({ ...entry, capabilities: computePackageCapabilities(entry) }));

  return {
    state: 'available',
    ...params.identity,
    dependencies: Object.fromEntries(below.map((entry) => [entry.name, entry.version])),
    own: computePackageCapabilities(params.own).map(limitFunctions),
    throughDependencies: computeInheritedCapabilities(below).map((inherited) =>
    {
      switch (inherited.state)
      {
        case 'present':
          return {
            capability: inherited.capability,
            state: 'present',
            packages: inherited.packages,
            unknownPackages: listPackagesInState(below, { capability: inherited.capability, state: 'unknown' }),
          };
        case 'unknown':
          return { capability: inherited.capability, state: 'unknown', packages: inherited.packages };
        case 'absent':
          return inherited;
      }
    }),
  };
};
