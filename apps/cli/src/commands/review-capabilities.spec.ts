import { describe, expect, it, vi } from 'vitest';

import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { ProjectManifest } from '@rattlebell/contract/manifest';
import type { SpecPlatform } from '@rattlebell/contract/package-document.fixtures';
import type { FunctionContract } from '@rattlebell/proof-system/proof-system';

import type { CapabilityReview } from '../resolve/capabilities/capability-review.ts';
import type { LoadDocument } from '../resolve/resolve.ts';
import type { SpecCompilerProject, SpecProofSystem } from '../testing/proof-system.ts';

import {
  buildSpecPackageDocumentFromVersions,
  buildSpecPackageVersion,
} from '@rattlebell/contract/package-document.fixtures';
import { buildSpecFunctionContract } from '@rattlebell/proof-system/function-contract.fixtures';

import { loadInstalledManifest } from '../lib/project.ts';
import {
  buildSpecAppLockfile,
  buildSpecCrateManifest,
  buildSpecRegistryEntry,
  specAppManifest,
} from '../testing/project-crates.ts';
import { buildSpecLoadedFunctions, createSpecProofSystem, setUpSpecCompilerProject } from '../testing/proof-system.ts';
import { saveSpecStoredManifest } from '../testing/stored-packages.ts';
import { reviewCapabilities } from './review-capabilities.ts';

vi.mock('../lib/project.ts', { spy: true });
vi.mock('../lib/project-files.ts', { spy: true });

const buildJsonLockfile = (version: string): LockfileFormat2 =>
{
  return buildSpecAppLockfile({ json: buildSpecRegistryEntry([], version) });
};

const connectingFunction: FunctionContract = buildSpecFunctionContract({
  crateName: buildSpecCrateManifest({ name: 'json' }).name,
  path: 'json::fetch',
  proofName: 'fetch',
  place: { path: 'src/net.rt', line: 3, column: 1 },
  body: null,
  signature: 'fn fetch()',
  resultType: { written: null, resolved: '()' },
  io: 'any',
});

type SpecReviewCall = {
  previousLockfile: LockfileFormat2 | null;
  nextLockfile: LockfileFormat2;
  manifest?: ProjectManifest;
  // Of each version of json; left out, the platform accepted it.
  platform?: SpecPlatform;
};

type SpecReviewRun = {
  review: CapabilityReview;
  project: SpecCompilerProject;
  proofSystem: SpecProofSystem;
  loadDocument: LoadDocument;
};

// json 1.1.0 opens a connection, and 1.0.0 does nothing.
const runReview = async (call: SpecReviewCall): Promise<SpecReviewRun> =>
{
  const proofSystem = createSpecProofSystem({
    loadFunctions: (run) =>
    {
      const isLater = run.project.crates.some((crate) => crate.version === '1.1.0');

      return Promise.resolve({ success: true, value: buildSpecLoadedFunctions(isLater ? [connectingFunction] : []) });
    },
  });
  const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });
  const loadDocument = vi.fn<LoadDocument>((name) =>
  {
    return Promise.resolve({
      success: true,
      value: buildSpecPackageDocumentFromVersions({
        name: name,
        versions: ['1.0.0', '1.1.0'].map((version) =>
        {
          return buildSpecPackageVersion({ name: name, version: version, platform: call.platform ?? 'accepted' });
        }),
      }),
    });
  });

  // Reads the manifests of the store itself again.
  vi.mocked(loadInstalledManifest).mockReset();

  for (const version of ['1.0.0', '1.1.0'])
  {
    await saveSpecStoredManifest(project.context.store, buildSpecCrateManifest({ name: 'json', version: version }));
  }

  const review = await reviewCapabilities({
    context: project.context,
    commandText: 'bell update',
    change: {
      previous: {
        project: { folderPath: project.projectFolderPath, manifest: specAppManifest },
        lockfile: call.previousLockfile,
      },
      plan: { manifest: call.manifest ?? specAppManifest, lockfile: call.nextLockfile },
      locals: {},
      loadDocument: loadDocument,
    },
  });

  return { review: review, project: project, proofSystem: proofSystem, loadDocument: loadDocument };
};

const readingEvent = { kind: 'activity', label: 'Reading what the packages may do', progress: null };

const gain = {
  capability: 'any-io',
  state: 'present',
  before: 'absent',
  functions: [{ path: 'json::fetch', place: { path: 'src/net.rt', line: 3, column: 1 } }],
};

describe('reviewCapabilities', () =>
{
  it('names what a new version may do that the one before could not, and says so in one line', async () =>
  {
    const { review, project, proofSystem } = await runReview({
      previousLockfile: buildJsonLockfile('1.0.0'),
      nextLockfile: buildJsonLockfile('1.1.0'),
    });

    expect(review).toEqual({
      gained: [{ name: 'json', previousVersion: '1.0.0', version: '1.1.0', isNew: false, gains: [gain] }],
      unread: [],
    });
    expect(project.reportedEvents).toEqual([
      readingEvent,
      { kind: 'notice', text: 'Gained a capability: json 1.0.0 → 1.1.0 (any IO)' },
    ]);
    expect(proofSystem.contractsRuns.map((run) => run.timeoutSeconds)).toEqual([20, 20]);
  });

  it('counts everything of a new package as gained in a project without a lockfile', async () =>
  {
    const { review } = await runReview({ previousLockfile: null, nextLockfile: buildJsonLockfile('1.1.0') });

    expect(review.gained).toMatchObject([{ previousVersion: null, isNew: true, gains: [gain] }]);
  });

  it('warns of a version the platform has not accepted, which could do IO nothing marks', async () =>
  {
    const quietChange = { previousLockfile: null, nextLockfile: buildJsonLockfile('1.0.0') };
    const accepted = await runReview(quietChange);
    const pending = await runReview({ ...quietChange, platform: 'pending' });

    expect(accepted.review).toEqual({ gained: [], unread: [] });
    expect(accepted.project.reportedEvents).toEqual([readingEvent]);
    expect(pending.review.gained).toMatchObject([{
      gains: [
        { capability: 'any-io', state: 'unknown', before: 'absent', reason: 'not-proved' },
        { capability: 'contract-io', state: 'unknown', before: 'absent', reason: 'not-proved' },
      ],
    }]);
  });

  it('starts no compiler and reads no document where no package changed, also with another compiler', async () =>
  {
    const { review, project, proofSystem, loadDocument } = await runReview({
      previousLockfile: { formatVersion: 2, packages: buildJsonLockfile('1.0.0').packages },
      nextLockfile: buildJsonLockfile('1.0.0'),
    });

    expect(review).toEqual({ gained: [], unread: [] });
    expect(proofSystem.starts).toEqual([]);
    expect(loadDocument).not.toHaveBeenCalled();
    expect(project.reportedEvents).toEqual([]);
  });

  it('names each changed package as unread without a pin, and goes on in silence', async () =>
  {
    const { review, project, proofSystem } = await runReview({
      previousLockfile: { formatVersion: 2, packages: {} },
      nextLockfile: { formatVersion: 2, packages: buildJsonLockfile('1.1.0').packages },
      manifest: buildSpecCrateManifest({ name: 'app', dependencies: { json: '^1.0.0' } }),
    });

    expect(review).toMatchObject({ gained: [], unread: [{ name: 'json', error: { code: 'toolchain-not-pinned' } }] });
    expect(proofSystem.starts).toEqual([]);
    expect(project.reportedEvents.filter((event) => event.kind === 'notice')).toEqual([]);
  });
});
