import { describe, expect, it, vi } from 'vitest';

import { createSpecProgram } from '@rattlebell/child-process/program.fixtures';

import { loadInstalledManifest } from '../lib/project.ts';
import { listLockedSources } from '../resolve/capabilities/locked-sources.ts';
import { SPEC_CONTAINER_HOST } from '../testing/command-context.ts';
import { specLockedRelease } from '../testing/compiler-release.ts';
import {
  buildSpecAppLockfile,
  buildSpecCrateManifest,
  buildSpecRegistryEntry,
  specAppManifest,
} from '../testing/project-crates.ts';
import { createSpecProofSystem, setUpSpecCompilerProject } from '../testing/proof-system.ts';
import { saveSpecStoredManifest } from '../testing/stored-packages.ts';
import { loadLockedReadings } from './capability-readings.ts';

vi.mock('../lib/project.ts', { spy: true });
vi.mock('../lib/project-files.ts', { spy: true });

// A bound of one second and the grace of a probe, with room for a slow machine, and still below one sleep of docker.
const ENDED_WITHIN_MS = 5000;

const SPEC_TIMEOUT_MS = 30_000;

describe('the bound of loadLockedReadings', () =>
{
  it.each([
    { title: 'its engine does not answer', script: 'exec sleep 8' },
    { title: 'it does not say whether it holds the image', script: '[ "$1" = version ] || exec sleep 8' },
  ])('holds the opening of the toolchain in Docker, where $title', async ({ script }) =>
  {
    const jsonManifest = buildSpecCrateManifest({ name: 'json' });
    const proofSystem = createSpecProofSystem({});
    const { context, projectFolderPath } = await setUpSpecCompilerProject({
      proofSystem: proofSystem,
      host: SPEC_CONTAINER_HOST,
      env: { PATH: `${await createSpecProgram('docker', script)}:/usr/bin:/bin` },
    });

    // Reads the manifests of the store itself again.
    vi.mocked(loadInstalledManifest).mockReset();

    for (const version of ['1.0.0', '1.1.0'])
    {
      await saveSpecStoredManifest(context.store, buildSpecCrateManifest({ name: 'json', version: version }));
    }

    const previousLockfile = buildSpecAppLockfile({ json: buildSpecRegistryEntry([], '1.0.0') });
    const nextLockfile = buildSpecAppLockfile({ json: buildSpecRegistryEntry([], '1.1.0') });
    const startedAtMs = performance.now();

    const loaded = await loadLockedReadings({
      context: { ...context, now: () => new Date() },
      commandText: 'bell update',
      files: { project: { folderPath: projectFolderPath, manifest: specAppManifest }, lockfile: nextLockfile },
      names: [jsonManifest.name],
      previous: {
        packages: previousLockfile.packages,
        locals: {},
        sources: listLockedSources(previousLockfile, specLockedRelease.compilerIntegrity),
      },
      next: {
        packages: nextLockfile.packages,
        locals: {},
        sources: listLockedSources(nextLockfile, specLockedRelease.compilerIntegrity),
      },
      timeoutSeconds: 1,
    });

    // First, so the time alone fails the case where nothing bounds the opening.
    expect(performance.now() - startedAtMs).toBeLessThan(ENDED_WITHIN_MS);

    const unread = new Map([[jsonManifest.name, {
      success: false,
      error: {
        code: 'build-failed',
        message: 'The time of 1 second for reading the changed packages is over.',
        fix: 'Run `bell capabilities`, which reads without a bound.',
      },
    }]]);

    expect(loaded).toEqual({ success: true, value: { previous: unread, next: unread } });
    expect(proofSystem.starts).toEqual([]);
  }, SPEC_TIMEOUT_MS);
});
