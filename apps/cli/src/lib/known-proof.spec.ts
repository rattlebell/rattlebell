import { join } from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { CheckAnswer } from '@rattlebell/contract/checks';

import type { CommandEvent } from '../command.ts';
import type { KnownProof } from '../resolve/known-proof.ts';
import type { PackageStore } from './store.ts';

import { computeIntegrity } from '@rattlebell/archive/integrity';

import { getSpecValue } from '../testing/bell-result.ts';
import { listSpecNoticeTexts } from '../testing/command-context.ts';
import { buildSpecCrateAnswer, specAcceptedAnswer } from '../testing/proof-system.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { findKnownProof, rememberProof } from './known-proof.ts';
import { createPackageStore, STORE_FOLDER_NAME } from './store.ts';

const timedOutAnswer: CheckAnswer = { state: 'undecided', cause: { kind: 'timed-out', timeoutSeconds: 60 } };

const sourcesDigest = computeIntegrity(new TextEncoder().encode('the sources'));
const otherSourcesDigest = computeIntegrity(new TextEncoder().encode('other sources'));

const checkedProof: KnownProof = {
  proofInputDigest: sourcesDigest,
  provedBy: 'bell check',
  packages: [buildSpecCrateAnswer('app', specAcceptedAnswer)],
};

let store: PackageStore;
let projectFolderPath = '';
let reportedEvents: CommandEvent[] = [];

beforeEach(async () =>
{
  store = createPackageStore(join(await createTemporaryFolder(), STORE_FOLDER_NAME));
  projectFolderPath = await createTemporaryFolder();
  reportedEvents = [];
});

const rememberSpecProof = async (proof: {
  proofInputDigest: KnownProof['proofInputDigest'] | null;
  provedBy: KnownProof['provedBy'];
  packages: KnownProof['packages'];
}): Promise<void> =>
{
  await rememberProof({
    store: store,
    projectFolderPath: projectFolderPath,
    provedBy: proof.provedBy,
    outcome: { crates: proof.packages, proofInputDigest: proof.proofInputDigest },
    report: (event) =>
    {
      reportedEvents.push(event);
    },
  });
};

describe('rememberProof', () =>
{
  it('keeps the first proof of a project, without a word', async () =>
  {
    await rememberSpecProof(checkedProof);

    expect(await store.loadKnownProof(projectFolderPath)).toEqual(checkedProof);
    expect(reportedEvents).toEqual([]);
  });

  it('leaves the record alone for a proof without a digest', async () =>
  {
    await rememberSpecProof(checkedProof);
    await rememberSpecProof({ ...checkedProof, proofInputDigest: null, provedBy: 'bell prove' });

    expect(await store.loadKnownProof(projectFolderPath)).toEqual(checkedProof);
  });

  it('replaces the proof of other sources', async () =>
  {
    const latest: KnownProof = {
      proofInputDigest: otherSourcesDigest,
      provedBy: 'bell prove',
      packages: [buildSpecCrateAnswer('app', timedOutAnswer)],
    };

    await rememberSpecProof(checkedProof);
    await rememberSpecProof(latest);

    expect(await store.loadKnownProof(projectFolderPath)).toEqual(latest);
  });

  it.each<{ title: string; latest: KnownProof; }>([
    { title: 'the same proof', latest: checkedProof },
    {
      title: 'a run over the same sources that ended early',
      latest: { ...checkedProof, packages: [buildSpecCrateAnswer('app', timedOutAnswer)] },
    },
  ])('writes nothing after $title', async (testCase) =>
  {
    await rememberSpecProof(checkedProof);

    const saveKnownProof = vi.spyOn(store, 'saveKnownProof');
    await rememberSpecProof(testCase.latest);

    expect(saveKnownProof).not.toHaveBeenCalled();
    expect(await store.loadKnownProof(projectFolderPath)).toEqual(checkedProof);
  });

  it('turns an error of the file system into one notice', async () =>
  {
    projectFolderPath = join(projectFolderPath, 'missing');

    await rememberSpecProof(checkedProof);

    expect(listSpecNoticeTexts(reportedEvents)).toEqual([
      `rattlebell could not resolve the project folder ${projectFolderPath}: the file system answered ENOENT.`,
    ]);
    expect(reportedEvents).toHaveLength(1);
  });
});

describe('findKnownProof', () =>
{
  const findSpecProof = (): Promise<KnownProof | null> =>
  {
    return findKnownProof({ store: store, projectFolderPath: projectFolderPath, proofInputDigest: sourcesDigest });
  };

  it('answers the proof of the very sources', async () =>
  {
    getSpecValue(await store.saveKnownProof(projectFolderPath, checkedProof));

    expect(await findSpecProof()).toEqual(checkedProof);
  });

  it('knows none where nothing is recorded', async () =>
  {
    expect(await findSpecProof()).toBeNull();
  });

  it.each<{ title: string; recorded: KnownProof; }>([
    { title: 'of other sources', recorded: { ...checkedProof, proofInputDigest: otherSourcesDigest } },
    {
      title: 'that accepted no package',
      recorded: { ...checkedProof, packages: [buildSpecCrateAnswer('app', timedOutAnswer)] },
    },
  ])('answers no proof $title', async (testCase) =>
  {
    getSpecValue(await store.saveKnownProof(projectFolderPath, testCase.recorded));

    expect(await findSpecProof()).toBeNull();
  });
});
