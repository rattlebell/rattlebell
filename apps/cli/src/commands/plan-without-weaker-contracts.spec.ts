import { beforeEach, describe, expect, it } from 'vitest';

import type { BellError, BellResult } from '@rattlebell/contract/errors';

import type { ReviewedPackage } from '../resolve/contracts/contract-review.ts';
import type { ReleasedNames } from '../resolve/contracts/held-back-packages.ts';
import type { ReviewedInstallPlan } from './plan-without-weaker-contracts.ts';

import { fakeRegistry } from '@rattlebell/contract/client.fixtures';

import {
  buildSpecLostClause,
  buildSpecReviewedPackage,
  buildSpecUncomparedPackage,
} from '../resolve/contracts/contract-review.fixtures.ts';
import { buildFakeRegistrySpecContext } from '../testing/command-context.ts';
import { buildSpecContractsDocument, serveSpecContracts } from '../testing/contracts.ts';
import {
  buildLockedRegistryPackage,
  buildSpecLockfile,
  buildSpecManifest,
  buildSpecPackageDocument,
  toSpecName,
  toSpecVersion,
} from '../testing/dependency-commands.ts';
import { buildSpecDocumentLoader, specDocumentError } from '../testing/resolver-world.ts';
import { createServedContractsReader } from '../toolchain/served-contracts.ts';
import { planWithoutWeakerContracts } from './plan-without-weaker-contracts.ts';

const lockedJson = { name: 'json', version: '1.0.0' };
const jsonMove = { name: 'json', previousVersion: '1.0.0', version: '1.2.0' };
const weakerJson = buildSpecReviewedPackage(jsonMove, [buildSpecLostClause('json::parse')]);
const noGraphError: BellError = {
  code: 'resolution-conflict',
  message: 'No versions fit together.',
  fix: 'Widen a range.',
};

// The first plan takes json 1.2.0, reviewed so; the next one fails with the error.
const planWithFailingRound = (
  error: BellError,
  reviewed: ReviewedPackage = weakerJson,
): { planned: ReturnType<typeof planWithoutWeakerContracts>; rounds: ReviewedPackage[][]; } =>
{
  const { context } = buildFakeRegistrySpecContext({});
  const firstPlan: ReviewedInstallPlan = {
    manifest: buildSpecManifest({ json: '^1.0.0' }),
    lockfile: buildSpecLockfile({ json: buildLockedRegistryPackage('json', '1.2.0') }),
    requirements: [],
    passedOver: [],
    releaseAgeHold: null,
    waitingFixes: [],
    contracts: { packages: [reviewed] },
  };
  const rounds: ReviewedPackage[][] = [];
  const planned = planWithoutWeakerContracts({
    source: { reader: createServedContractsReader(context), registry: null },
    loadDocument: buildSpecDocumentLoader([buildSpecPackageDocument('json', ['1.0.0', '1.1.0', '1.2.0'])]),
    now: context.now(),
    previousLockfile: buildSpecLockfile({ json: buildLockedRegistryPackage('json', '1.0.0') }),
    loadReviewedPlan: (leftOut): Promise<BellResult<ReviewedInstallPlan>> =>
    {
      rounds.push(leftOut);

      return Promise.resolve(
        rounds.length === 1 ? { success: true, value: firstPlan } : { success: false, error: error },
      );
    },
    resolveNextCall: () => Promise.resolve({ success: false, error: error }),
    updateOptions: {},
    updateNames: null,
    unrestrictedCommand: 'bell update',
  });

  return { planned: planned, rounds: rounds };
};

const buildJsonPlan = (jsonVersion: string, packages: ReviewedPackage[]): ReviewedInstallPlan =>
{
  return {
    manifest: buildSpecManifest({ json: '^1.0.0', yaml: '^1.0.0' }),
    lockfile: buildSpecLockfile({
      json: buildLockedRegistryPackage('json', jsonVersion),
      yaml: buildLockedRegistryPackage('yaml', '1.0.0'),
    }),
    requirements: [],
    passedOver: [],
    releaseAgeHold: null,
    waitingFixes: [],
    contracts: { packages: packages },
  };
};

// Holds json back from 1.2.0, beside a yaml that stays. The calls stand in the order they were tried.
const planWithCalls = async (
  resolveCall: (names: ReleasedNames) => BellResult<ReviewedInstallPlan>,
): Promise<{ planned: Awaited<ReturnType<typeof planWithoutWeakerContracts>>; calls: ReleasedNames[]; }> =>
{
  const { context } = buildFakeRegistrySpecContext({});
  const plan = buildJsonPlan('1.0.0', []);
  const calls: ReleasedNames[] = [];
  const planned = await planWithoutWeakerContracts({
    source: { reader: createServedContractsReader(context), registry: null },
    loadDocument: buildSpecDocumentLoader([
      buildSpecPackageDocument('json', ['1.0.0', '1.1.0', '1.2.0']),
      buildSpecPackageDocument('yaml', ['1.0.0']),
    ]),
    now: context.now(),
    previousLockfile: plan.lockfile,
    loadReviewedPlan: (leftOut) =>
    {
      return Promise.resolve({
        success: true,
        value: leftOut.length === 0 ? buildJsonPlan('1.2.0', [weakerJson]) : plan,
      });
    },
    resolveNextCall: (_plan, names) =>
    {
      calls.push(names);

      return Promise.resolve(resolveCall(names));
    },
    updateOptions: { latest: true },
    updateNames: [toSpecName('json'), toSpecName('yaml')],
    unrestrictedCommand: 'bell update --latest --dry-run json yaml',
  });

  return { planned: planned, calls: calls };
};

describe('planWithoutWeakerContracts', () =>
{
  beforeEach(() =>
  {
    fakeRegistry.reset();
    serveSpecContracts(lockedJson, buildSpecContractsDocument(lockedJson));
    serveSpecContracts({ name: 'json', version: '1.1.0' }, null);
  });

  it('says after a search that gave up that a graph may still exist, and which version nobody compared', async () =>
  {
    const { planned, rounds } = planWithFailingRound({
      code: 'resolution-gave-up',
      message: 'The search gave up.',
      fix: 'Narrow a range.',
    });

    expect(await planned).toEqual({
      success: false,
      error: {
        code: 'resolution-gave-up',
        message:
          'With --no-weaker-contracts, the search for versions that fit together gave up, so a set of them may still exist. The option held back for their contracts: json 1.2.0, json 1.1.0 (not compared). The registry holds no contracts of json 1.1.0.',
        fix: 'Run `bell update` without the option, which takes the newest versions and warns of each weaker contract.',
      },
    });
    expect(rounds).toMatchObject([[], [{ version: '1.2.0' }, { version: '1.1.0' }]]);
  });

  it('says why nobody compared a package whose locked version has no contracts', async () =>
  {
    const uncompared = buildSpecUncomparedPackage(jsonMove, {
      versionWithoutContracts: toSpecVersion('1.0.0'),
      cause: 'offline',
      reason: 'This run is offline.',
    });

    expect(await planWithFailingRound(noGraphError, uncompared).planned).toMatchObject({
      error: {
        message:
          'With --no-weaker-contracts, no set of versions fits together. The option held back for their contracts: every version of json but 1.0.0 (not compared). This run is offline.',
      },
    });
  });

  it.each<BellError>([
    specDocumentError,
    { code: 'integrity-mismatch', message: 'The archive differs.', fix: 'Report it.' },
  ])('passes on $code as it stands', async (error) =>
  {
    expect(await planWithFailingRound(error).planned).toEqual({ success: false, error: error });
  });

  it.each<BellError>([noGraphError, specDocumentError])(
    'states the call of the update on the project before it where each resolution fails with $code',
    async (error) =>
    {
      const { planned, calls } = await planWithCalls(() => ({ success: false, error: error }));

      expect(calls).toEqual([['json'], null]);
      expect(planned).toMatchObject({
        success: true,
        value: {
          heldBack: [
            { name: 'json', updateCommand: 'bell update --latest json yaml', updateCommandProject: 'previous' },
          ],
        },
      });
    },
  );

  it('goes on to the next call after one whose resolution fails', async () =>
  {
    const { planned } = await planWithCalls((names) =>
    {
      return names === null
        ? { success: true, value: buildJsonPlan('1.2.0', []) }
        : { success: false, error: noGraphError };
    });

    expect(planned).toMatchObject({
      value: { heldBack: [{ updateCommand: 'bell update --latest', updateCommandProject: 'updated' }] },
    });
  });

  it('states no call that takes another version', async () =>
  {
    const { planned } = await planWithCalls(() => ({ success: true, value: buildJsonPlan('1.1.0', []) }));

    expect(planned).toMatchObject({ value: { heldBack: [{ updateCommandProject: 'previous' }] } });
  });
});
