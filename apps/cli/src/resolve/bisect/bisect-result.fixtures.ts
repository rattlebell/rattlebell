import type { CheckAnswer } from '@rattlebell/contract/checks';

import { specCompiler } from '@rattlebell/contract/package-document.fixtures';

import type {
  BisectOutcome,
  BisectOutcomeFound,
  BisectResult,
  Culprit,
  CulpritComparison,
  CulpritPackage,
} from './bisect-result.ts';
import type { LeftOutReason, LeftOutVersion, ReplacedStart } from './changes.ts';
import type { BisectStateRecord } from './found-culprits.ts';
import type { Restore } from './restore.ts';

import { toSpecName, toSpecVersion } from '../../testing/dependency-commands.ts';
import { buildSpecCrateAnswer, specRefusedAnswer } from '../../testing/proof-system.ts';
import { listSpecBisectedVersions } from './bisect.fixtures.ts';
import { buildProvedRecord } from './found-culprits.ts';

const specRefusedCrate = buildSpecCrateAnswer('app', specRefusedAnswer);

// The answer is that of app, the project itself.
export const buildSpecProvedState = (versions: Record<string, string>, answer: CheckAnswer): BisectStateRecord =>
{
  return buildProvedRecord(listSpecBisectedVersions(versions), [buildSpecCrateAnswer('app', answer)]);
};

export const buildSpecUnprovedState = (versions: Record<string, string>, reason: string): BisectStateRecord =>
{
  return { kind: 'not-proved', versions: listSpecBisectedVersions(versions), reason: reason };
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
    name: toSpecName(name),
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
  return { name: toSpecName(name), version: toSpecVersion(version), reason: reason };
};

export const buildSpecReplacedStart = (
  [name, earlierVersion, startVersion]: [name: string, earlierVersion: string, startVersion: string],
  refusal: ReplacedStart['refusal'],
): ReplacedStart =>
{
  return {
    name: toSpecName(name),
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
  addsDependencies: [toSpecName('geometry')],
  movesAlong: [
    {
      kind: 'moved',
      name: toSpecName('acme__http'),
      leftVersion: toSpecVersion('3.0.0'),
      tookVersion: toSpecVersion('2.0.0'),
    },
    { kind: 'removed', name: toSpecName('yaml'), leftVersion: toSpecVersion('1.0.0') },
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
