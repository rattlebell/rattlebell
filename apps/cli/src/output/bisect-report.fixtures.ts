import type { CheckAnswer } from '@rattlebell/contract/checks';
import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';

import { packageNameSchema } from '@rattlebell/contract/names';
import { specCompiler } from '@rattlebell/contract/package-document.fixtures';
import { versionSchema } from '@rattlebell/contract/versions';

import type {
  BisectOutcome,
  BisectOutcomeFound,
  BisectResult,
  Culprit,
  CulpritComparison,
  CulpritPackage,
} from '../resolve/bisect/bisect-result.ts';
import type { LeftOutReason, LeftOutVersion, ReplacedStart } from '../resolve/bisect/changes.ts';
import type { BisectStateRecord } from '../resolve/bisect/found-culprits.ts';
import type { Restore } from '../resolve/bisect/restore.ts';

import { buildProvedRecord } from '../resolve/bisect/found-culprits.ts';
import { buildSpecCrateAnswer, buildSpecGoalsAnswer, specOpenGoal } from '../testing/proof-system.ts';

export const toSpecPackageName = (name: string): PackageName =>
{
  return packageNameSchema.parse(name);
};

const toSpecVersion = (version: string): Version =>
{
  return versionSchema.parse(version);
};

const specRefusedCrate = buildSpecCrateAnswer('app', buildSpecGoalsAnswer([specOpenGoal]));

export const specTimedOutAnswer: CheckAnswer = {
  state: 'undecided',
  cause: { kind: 'timed-out', timeoutSeconds: 60 },
};

const buildStateVersions = (versions: Record<string, string>): BisectStateRecord['versions'] =>
{
  return Object.entries(versions).map(([name, version]) =>
  {
    return { name: toSpecPackageName(name), version: toSpecVersion(version) };
  });
};

// The answer is that of app, the project itself.
export const buildSpecProvedState = (versions: Record<string, string>, answer: CheckAnswer): BisectStateRecord =>
{
  return buildProvedRecord(buildStateVersions(versions), [buildSpecCrateAnswer('app', answer)]);
};

export const buildSpecUnprovedState = (versions: Record<string, string>, reason: string): BisectStateRecord =>
{
  return { kind: 'not-proved', versions: buildStateVersions(versions), reason: reason };
};

const buildComparison = (before: string, after: string): CulpritComparison =>
{
  return {
    kind: 'compared',
    changes: [{
      subject: 'function',
      path: 'geometry::scale',
      tier: 'weaker',
      detail: { kind: 'part-removed', part: { kind: 'clause', name: 'ensures' }, before: 'result ≡ x + x' },
      canStemFromCompilers: false,
    }],
    unchangedFunctionCount: 12,
    unchangedTypeCount: 1,
    before: { version: toSpecVersion(before), compiler: specCompiler, origin: 'version-build' },
    after: { version: toSpecVersion(after), compiler: specCompiler, origin: 'version-build' },
  };
};

// Without a reason, the two versions are compared.
export const buildSpecCulpritPackage = (
  [name, lastGoodVersion, firstBadVersion]: [name: string, lastGoodVersion: string, firstBadVersion: string],
  notComparedReason: string | null = null,
): CulpritPackage =>
{
  return {
    name: toSpecPackageName(name),
    lastGoodVersion: toSpecVersion(lastGoodVersion),
    firstBadVersion: toSpecVersion(firstBadVersion),
    comparison: notComparedReason === null
      ? buildComparison(lastGoodVersion, firstBadVersion)
      : { kind: 'not-compared', reason: notComparedReason },
  };
};

export const buildSpecCulprit = (
  packages: Culprit['packages'],
  leftOut: LeftOutVersion[] = [],
): Culprit =>
{
  return { packages: packages, unproved: [specRefusedCrate], leftOut: leftOut };
};

export const buildSpecLeftOut = (name: string, version: string, reason: LeftOutReason): LeftOutVersion =>
{
  return { name: toSpecPackageName(name), version: toSpecVersion(version), reason: reason };
};

export const buildSpecReplacedStart = (
  [name, earlierVersion, startVersion]: [name: string, earlierVersion: string, startVersion: string],
  refusal: ReplacedStart['refusal'],
): ReplacedStart =>
{
  return {
    name: toSpecPackageName(name),
    earlierVersion: toSpecVersion(earlierVersion),
    startVersion: toSpecVersion(startVersion),
    refusal: refusal,
  };
};

const specRestore: Restore = {
  kind: 'command',
  command: 'bell add geometry@=2.0.0',
  addsDependencies: [],
  movesAlong: [],
};

export const specWideRestore: Restore = {
  kind: 'command',
  command: 'bell add geometry@=2.0.0',
  addsDependencies: [toSpecPackageName('geometry')],
  movesAlong: [
    {
      kind: 'moved',
      name: toSpecPackageName('acme__http'),
      leftVersion: toSpecVersion('3.0.0'),
      tookVersion: toSpecVersion('2.0.0'),
    },
    { kind: 'removed', name: toSpecPackageName('yaml'), leftVersion: toSpecVersion('1.0.0') },
  ],
};

export const buildSpecFoundOutcome = (
  culprits: BisectOutcomeFound['culprits'],
  changes: Partial<Pick<BisectOutcomeFound, 'openPartners' | 'restore'>> = {},
): BisectOutcomeFound =>
{
  return { kind: 'found', culprits: culprits, openPartners: [], restore: specRestore, ...changes };
};

export const buildSpecBisectResult = (
  outcome: BisectOutcome,
  changes: Partial<Pick<BisectResult, 'states' | 'replacedStarts'>> = {},
): BisectResult =>
{
  return {
    compiler: specCompiler,
    earlier: { kind: 'commit', commit: '0123456789abcdef0123456789abcdef01234567' },
    replacedStarts: [],
    states: [],
    outcome: outcome,
    ...changes,
  };
};
