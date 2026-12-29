import type { CheckAnswer } from '@rattlebell/contract/checks';

import { specCompiler } from '@rattlebell/contract/package-document.fixtures';

import type { LeftOutReason, LeftOutVersion, ReplacedStart } from './bisect-plan.ts';
import type {
  BisectOutcome,
  BisectOutcomeFound,
  BisectResult,
  Culprit,
  CulpritComparison,
  CulpritPackage,
} from './bisect-result.ts';
import type { BisectStateRecord } from './found-culprits.ts';
import type { Restore } from './restore.ts';

import { gitObjectIdSchema } from '../../lib/committed-file.ts';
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

export const buildSpecCulpritPackage = (params: {
  name: string;
  lastGoodVersion: string;
  firstBadVersion: string;
  // Left out, the two versions are compared.
  notComparedReason?: string;
}): CulpritPackage =>
{
  return {
    name: toSpecName(params.name),
    lastGoodVersion: toSpecVersion(params.lastGoodVersion),
    firstBadVersion: toSpecVersion(params.firstBadVersion),
    comparison: params.notComparedReason === undefined
      ? buildComparison(params.lastGoodVersion, params.firstBadVersion)
      : { kind: 'not-compared', reason: params.notComparedReason },
  };
};

export const buildSpecCulprit = (
  packages: Culprit['packages'],
  changes: Partial<Pick<Culprit, 'broughtAlong' | 'leftOut'>> = {},
): Culprit =>
{
  return { packages: packages, broughtAlong: [], unproved: [specRefusedCrate], leftOut: [], ...changes };
};

export const buildSpecLeftOut = (name: string, version: string, reason: LeftOutReason): LeftOutVersion =>
{
  return { name: toSpecName(name), version: toSpecVersion(version), reason: reason };
};

export const buildSpecReplacedStart = (params: {
  name: string;
  earlierVersion: string;
  startVersion: string;
  refusal: ReplacedStart['refusal'];
}): ReplacedStart =>
{
  return {
    name: toSpecName(params.name),
    earlierVersion: toSpecVersion(params.earlierVersion),
    startVersion: toSpecVersion(params.startVersion),
    refusal: params.refusal,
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
    earlier: { kind: 'commit', commit: gitObjectIdSchema.parse('0123456789abcdef0123456789abcdef01234567') },
    replacedStarts: [],
    states: [],
    outcome: outcome,
    ...changes,
  };
};
