import type { ContractChange, ContractChangeTier } from '@rattlebell/contracts-comparison/contract-change';

import { specCompiler } from '@rattlebell/contract/package-document.fixtures';

import type { ContractsOrigin } from '../loaded-contracts.ts';
import type { ReviewComparisonNotCompared, ReviewedPackage } from './contract-review.ts';
import type { PackageComparisonCompared } from './versions-comparison.ts';

import { toSpecName, toSpecVersion } from '../../testing/dependency-commands.ts';
import { formatDiffCommand } from './diff-command.ts';

type SpecMove = {
  name: string;
  previousVersion: string;
  version: string;
};

const formatSpecDiffCommand = (move: SpecMove): string =>
{
  return formatDiffCommand({
    name: toSpecName(move.name),
    before: toSpecVersion(move.previousVersion),
    after: toSpecVersion(move.version),
    registry: null,
  });
};

// The function lost the clause that says what it returns.
export const buildSpecLostClause = (path: string, tier: ContractChangeTier = 'weaker'): ContractChange =>
{
  return {
    subject: 'function',
    path: path,
    beforePlace: { path: 'src/lib.rt', line: 1, column: 1 },
    afterPlace: { path: 'src/lib.rt', line: 1, column: 1 },
    tier: tier,
    detail: { kind: 'part-removed', part: { kind: 'clause', name: 'ensures' }, before: 'result ≡ x + x' },
    canStemFromCompilers: false,
  };
};

export const buildSpecComparison = (params: {
  before: string;
  after: string;
  origin: ContractsOrigin;
  changes: ContractChange[];
}): PackageComparisonCompared =>
{
  return {
    kind: 'compared',
    changes: params.changes,
    unchangedFunctionCount: 12,
    unchangedTypeCount: 1,
    before: { version: toSpecVersion(params.before), compiler: specCompiler, origin: params.origin },
    after: { version: toSpecVersion(params.after), compiler: specCompiler, origin: params.origin },
  };
};

export const buildSpecReviewedPackage = (move: SpecMove, changes: ContractChange[]): ReviewedPackage =>
{
  return {
    name: toSpecName(move.name),
    previousVersion: toSpecVersion(move.previousVersion),
    version: toSpecVersion(move.version),
    diffCommand: formatSpecDiffCommand(move),
    comparison: buildSpecComparison({
      before: move.previousVersion,
      after: move.version,
      origin: 'registry',
      changes: changes,
    }),
  };
};

// The registry holds no contracts of the later version, unless the fields say something else.
export const buildSpecUncomparedPackage = (
  move: SpecMove,
  fields: Partial<Omit<ReviewComparisonNotCompared, 'kind'>> = {},
): ReviewedPackage =>
{
  return {
    name: toSpecName(move.name),
    previousVersion: toSpecVersion(move.previousVersion),
    version: toSpecVersion(move.version),
    diffCommand: formatSpecDiffCommand(move),
    comparison: {
      kind: 'not-compared',
      reason: `The registry holds no contracts of ${move.name} ${move.version}.`,
      versionWithoutContracts: toSpecVersion(move.version),
      cause: 'none',
      fix: `Run \`${formatSpecDiffCommand(move)}\`.`,
      ...fields,
    },
  };
};
